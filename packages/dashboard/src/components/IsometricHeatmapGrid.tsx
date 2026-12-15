import { memo, useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { HeatmapCell } from '@/lib/activity-heatmap';

export interface HeatmapOrbitHover {
  day: string;
  weekIndex: number;
  dayIndex: number;
  clientX: number;
  clientY: number;
}

interface IsometricHeatmapGridProps {
  visible: (HeatmapCell | null)[][];
  monthMarkers: readonly { index: number; label: string }[];
  heatmapColors: readonly string[];
  selectedDate: string | null;
  onSelectDate?: (date: string) => void;
  onHoverCell?: (hover: HeatmapOrbitHover | null) => void;
}

/** Match the old SVG column proportions (empty / active / max). */
const EMPTY_HEIGHT = 0.22;
const MIN_ACTIVE_HEIGHT = 0.72;
const MAX_COLUMN_HEIGHT = 5.4;
const CELL_SIZE = 0.88;
const CELL_GAP = 0.12;
const DRAG_THRESHOLD_PX = 5;

interface CubePalette {
  top: THREE.Color;
  left: THREE.Color;
  right: THREE.Color;
}

/**
 * Same blue 3-face palette as the original SVG isometric grid
 * (jasonlong / Obelisk style): top highlight, left mid, right shadow.
 */
const BLUE_CUBE_PALETTE: readonly CubePalette[] = [
  {
    top: new THREE.Color('#eeeeee'),
    left: new THREE.Color('#d6d6d6'),
    right: new THREE.Color('#bebebe'),
  },
  {
    top: new THREE.Color('#cde4ff'),
    left: new THREE.Color('#9bc5fe'),
    right: new THREE.Color('#73aafb'),
  },
  {
    top: new THREE.Color('#7eb6ff'),
    left: new THREE.Color('#4f96f9'),
    right: new THREE.Color('#2d7ae8'),
  },
  {
    top: new THREE.Color('#388bff'),
    left: new THREE.Color('#1c6ee8'),
    right: new THREE.Color('#1354bd'),
  },
  {
    top: new THREE.Color('#1a6eff'),
    left: new THREE.Color('#0f52d6'),
    right: new THREE.Color('#09399e'),
  },
];

function columnHeightForCell(cell: HeatmapCell, maxLog: number): number {
  if (cell.value <= 0 || maxLog <= 0) return EMPTY_HEIGHT;
  const logRatio = Math.log1p(cell.value) / maxLog;
  const height =
    MIN_ACTIVE_HEIGHT +
    Math.pow(logRatio, 1.4) * (MAX_COLUMN_HEIGHT - MIN_ACTIVE_HEIGHT);
  return Math.min(MAX_COLUMN_HEIGHT, Math.max(MIN_ACTIVE_HEIGHT, height));
}

interface BarMeta {
  day: string;
  weekIndex: number;
  dayIndex: number;
  level: number;
  palette: CubePalette;
}

interface SceneApi {
  syncSelection: (selected: string | null) => void;
}

function buildCubeGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(CELL_SIZE, 1, CELL_SIZE).toNonIndexed();
  geometry.translate(0, 0.5, 0);

  // BoxGeometry face groups (6 verts each after toNonIndexed):
  // 0 +X, 1 -X, 2 +Y, 3 -Y, 4 +Z, 5 -Z
  const faceIndex = new Float32Array(36);
  for (let face = 0; face < 6; face += 1) {
    for (let v = 0; v < 6; v += 1) faceIndex[face * 6 + v] = face;
  }
  geometry.setAttribute('faceIndex', new THREE.BufferAttribute(faceIndex, 1));
  return geometry;
}

function createCubeMaterial(): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({
    toneMapped: false,
  });

  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute float faceIndex;
        attribute vec3 instanceTop;
        attribute vec3 instanceLeft;
        attribute vec3 instanceRight;
        varying vec3 vFaceColor;
        `,
      )
      .replace(
        '#include <color_vertex>',
        /* glsl */ `
        #include <color_vertex>
        // Camera starts in +X+Y+Z octant: +Y top, +Z left, +X right.
        int fi = int(faceIndex + 0.1);
        if (fi == 2) vFaceColor = instanceTop;
        else if (fi == 4 || fi == 1) vFaceColor = instanceLeft;
        else if (fi == 0 || fi == 5) vFaceColor = instanceRight;
        else vFaceColor = instanceTop * 0.72;
        `,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vFaceColor;
        `,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        diffuseColor.rgb = vFaceColor;
        `,
      );
  };

  // Ensure shader recompiles if material is reused across HMR.
  material.customProgramCacheKey = () => 'isometric-cube-faces-v1';
  return material;
}

/**
 * WebGL contribution wall with the original isometric palette / framing,
 * plus OrbitControls for free view.
 */
export const IsometricHeatmapGrid = memo(function IsometricHeatmapGrid({
  visible,
  selectedDate,
  onSelectDate,
  onHoverCell,
}: IsometricHeatmapGridProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const selectedDateRef = useRef(selectedDate);
  const onSelectDateRef = useRef(onSelectDate);
  const onHoverCellRef = useRef(onHoverCell);
  const apiRef = useRef<SceneApi | null>(null);

  selectedDateRef.current = selectedDate;
  onSelectDateRef.current = onSelectDate;
  onHoverCellRef.current = onHoverCell;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const weeks = Math.max(1, visible.length);
    const days = 7;
    let maxVal = 0;
    const bars: BarMeta[] = [];
    const heights: number[] = [];

    for (const week of visible) {
      if (!week) continue;
      for (const cell of week) {
        if (cell && cell.value > maxVal) maxVal = cell.value;
      }
    }
    const maxLog = maxVal > 0 ? Math.log1p(maxVal) : 0;

    for (let w = 0; w < visible.length; w += 1) {
      const week = visible[w];
      if (!week) continue;
      for (let d = 0; d < week.length; d += 1) {
        const cell = week[d];
        if (!cell) continue;
        const level = Math.max(0, Math.min(4, cell.level));
        bars.push({
          day: cell.day,
          weekIndex: w,
          dayIndex: d,
          level,
          palette: BLUE_CUBE_PALETTE[level]!,
        });
        heights.push(columnHeightForCell(cell, maxLog));
      }
    }

    const count = bars.length;
    const step = CELL_SIZE + CELL_GAP;
    const gridW = (weeks - 1) * step;
    const gridD = (days - 1) * step;

    const scene = new THREE.Scene();
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.setAttribute('aria-label', '3D 活跃度热力图，拖动可旋转');
    host.appendChild(renderer.domElement);

    const geometry = buildCubeGeometry();
    const material = createCubeMaterial();
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(count, 1));
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const tops = new Float32Array(Math.max(count, 1) * 3);
    const lefts = new Float32Array(Math.max(count, 1) * 3);
    const rights = new Float32Array(Math.max(count, 1) * 3);
    const topAttr = new THREE.InstancedBufferAttribute(tops, 3);
    const leftAttr = new THREE.InstancedBufferAttribute(lefts, 3);
    const rightAttr = new THREE.InstancedBufferAttribute(rights, 3);
    geometry.setAttribute('instanceTop', topAttr);
    geometry.setAttribute('instanceLeft', leftAttr);
    geometry.setAttribute('instanceRight', rightAttr);

    const dummy = new THREE.Object3D();
    const writePalette = (index: number, palette: CubePalette, boost = 0) => {
      const top = palette.top.clone();
      const left = palette.left.clone();
      const right = palette.right.clone();
      if (boost > 0) {
        top.offsetHSL(0, 0, boost);
        left.offsetHSL(0, 0, boost);
        right.offsetHSL(0, 0, boost);
      }
      tops[index * 3] = top.r;
      tops[index * 3 + 1] = top.g;
      tops[index * 3 + 2] = top.b;
      lefts[index * 3] = left.r;
      lefts[index * 3 + 1] = left.g;
      lefts[index * 3 + 2] = left.b;
      rights[index * 3] = right.r;
      rights[index * 3 + 1] = right.g;
      rights[index * 3 + 2] = right.b;
    };

    for (let i = 0; i < count; i += 1) {
      const bar = bars[i]!;
      const h = heights[i]!;
      // Flip Z so day-0 reads like the old SVG near-edge orientation.
      dummy.position.set(
        bar.weekIndex * step - gridW / 2,
        0,
        gridD / 2 - bar.dayIndex * step,
      );
      dummy.scale.set(1, h, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      writePalette(i, bar.palette);
    }
    mesh.instanceMatrix.needsUpdate = true;
    topAttr.needsUpdate = true;
    leftAttr.needsUpdate = true;
    rightAttr.needsUpdate = true;
    if (count > 0) scene.add(mesh);

    // Orthographic = same locked isometric look as the old SVG at rest.
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.target.set(0, MAX_COLUMN_HEIGHT * 0.08, 0);

    const fitCamera = (width: number, height: number) => {
      const aspect = width / Math.max(height, 1);
      // True isometric: equal axis distance → 35.264° elevation, 45° azimuth.
      const dist = 40;
      camera.position.set(dist, dist, dist);
      controls.target.set(0, MAX_COLUMN_HEIGHT * 0.08, 0);
      controls.update();

      const halfSpan = Math.max(gridW, gridD) * 0.72 + MAX_COLUMN_HEIGHT * 0.35;
      const viewSize = halfSpan * 1.05;
      camera.left = -viewSize * aspect;
      camera.right = viewSize * aspect;
      camera.top = viewSize;
      camera.bottom = -viewSize;
      // Start at the largest scroll-wheel zoom so the wall fills the frame.
      controls.minZoom = 0.45;
      controls.maxZoom = 2.8;
      camera.zoom = controls.maxZoom;
      camera.updateProjectionMatrix();
      controls.minDistance = 10;
      controls.maxDistance = 80;
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let hoverIndex = -1;
    let frame = 0;
    let disposed = false;
    let pointerDown: { x: number; y: number; moved: boolean } | null = null;
    let didUserOrbit = false;

    const paint = (index: number, mode: 'base' | 'hover' | 'selected') => {
      if (index < 0 || index >= count) return;
      const boost = mode === 'hover' ? 0.06 : mode === 'selected' ? 0.04 : 0;
      writePalette(index, bars[index]!.palette, boost);
      topAttr.needsUpdate = true;
      leftAttr.needsUpdate = true;
      rightAttr.needsUpdate = true;
    };

    const syncSelection = (selected: string | null) => {
      for (let i = 0; i < count; i += 1) {
        const mode =
          bars[i]?.day === selected ? 'selected' : i === hoverIndex ? 'hover' : 'base';
        paint(i, mode);
      }
    };

    apiRef.current = { syncSelection };
    syncSelection(selectedDateRef.current);

    const fit = () => {
      const width = Math.max(1, host.clientWidth);
      const height = Math.max(1, host.clientHeight);
      renderer.setSize(width, height, false);
      // Keep the default isometric framing until the user orbits/zooms.
      if (!didUserOrbit) fitCamera(width, height);
      else {
        const aspect = width / Math.max(height, 1);
        const viewSize = (camera.top - camera.bottom) / 2;
        camera.left = -viewSize * aspect;
        camera.right = viewSize * aspect;
        camera.top = viewSize;
        camera.bottom = -viewSize;
        camera.updateProjectionMatrix();
      }
    };
    fit();

    const resizeObserver = new ResizeObserver(fit);
    resizeObserver.observe(host);

    const markOrbit = () => {
      didUserOrbit = true;
    };
    controls.addEventListener('start', markOrbit);

    const setHover = (index: number, clientX: number, clientY: number) => {
      if (index === hoverIndex) {
        if (index >= 0) {
          const bar = bars[index]!;
          onHoverCellRef.current?.({
            day: bar.day,
            weekIndex: bar.weekIndex,
            dayIndex: bar.dayIndex,
            clientX,
            clientY,
          });
        }
        return;
      }
      const prev = hoverIndex;
      hoverIndex = index;
      if (prev >= 0) {
        paint(prev, bars[prev]?.day === selectedDateRef.current ? 'selected' : 'base');
      }
      if (index >= 0) {
        paint(index, 'hover');
        const bar = bars[index]!;
        onHoverCellRef.current?.({
          day: bar.day,
          weekIndex: bar.weekIndex,
          dayIndex: bar.dayIndex,
          clientX,
          clientY,
        });
        renderer.domElement.style.cursor = 'pointer';
      } else {
        onHoverCellRef.current?.(null);
        renderer.domElement.style.cursor = 'grab';
      }
    };

    const pickIndex = (event: PointerEvent): number => {
      if (count === 0) return -1;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hit = raycaster.intersectObject(mesh)[0];
      return hit?.instanceId ?? -1;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (pointerDown) {
        const dx = event.clientX - pointerDown.x;
        const dy = event.clientY - pointerDown.y;
        if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) pointerDown.moved = true;
      }
      if (pointerDown?.moved) {
        if (hoverIndex >= 0) setHover(-1, event.clientX, event.clientY);
        return;
      }
      setHover(pickIndex(event), event.clientX, event.clientY);
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      pointerDown = { x: event.clientX, y: event.clientY, moved: false };
      renderer.domElement.style.cursor = 'grabbing';
    };

    const onPointerUp = (event: PointerEvent) => {
      const down = pointerDown;
      pointerDown = null;
      renderer.domElement.style.cursor = hoverIndex >= 0 ? 'pointer' : 'grab';
      if (!down || down.moved || event.button !== 0) return;
      const index = pickIndex(event);
      if (index < 0) return;
      const bar = bars[index];
      if (bar) onSelectDateRef.current?.(bar.day);
    };

    const onPointerLeave = () => {
      pointerDown = null;
      setHover(-1, 0, 0);
      renderer.domElement.style.cursor = 'grab';
    };

    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.style.cursor = 'grab';

    const tick = () => {
      if (disposed) return;
      frame = requestAnimationFrame(tick);
      controls.update();
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      apiRef.current = null;
      resizeObserver.disconnect();
      controls.removeEventListener('start', markOrbit);
      controls.dispose();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      geometry.dispose();
      material.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === host) {
        host.removeChild(renderer.domElement);
      }
      onHoverCellRef.current?.(null);
    };
  }, [visible]);

  useEffect(() => {
    apiRef.current?.syncSelection(selectedDate);
  }, [selectedDate]);

  return (
    <div
      ref={hostRef}
      className="panel-fade-in relative mx-auto h-[min(380px,52vw)] w-full max-w-[780px] overflow-hidden"
    />
  );
});
