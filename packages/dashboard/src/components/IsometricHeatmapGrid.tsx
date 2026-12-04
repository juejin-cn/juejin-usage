import { memo, useMemo, type FocusEvent, type PointerEvent } from 'react';
import type { HeatmapCell } from '@/lib/activity-heatmap';

interface IsometricHeatmapGridProps {
  visible: (HeatmapCell | null)[][];
  monthMarkers: readonly { index: number; label: string }[];
  heatmapColors: readonly string[];
  selectedDate: string | null;
  onSelectDate?: (date: string) => void;
  onPointerOver: (event: PointerEvent<SVGElement>) => void;
  onPointerLeave: () => void;
  onFocus: (event: FocusEvent<SVGElement>) => void;
  onBlur: () => void;
}

/**
 * Classic Obelisk.js / jasonlong/isometric-contributions 30° isometric geometry.
 * Clean floating cubes with crisp 3-face directional lighting in a blue palette.
 */
const TILE_RX = 9.5;
const TILE_RY = 5.2;
const STEP_X = 10.2;
const STEP_Y = 5.6;
const EMPTY_HEIGHT = 3;
const MIN_ACTIVE_HEIGHT = 10;
const MAX_COLUMN_HEIGHT = 76;
const PADDING_X = 20;
const PADDING_TOP = 12;
const PADDING_BOTTOM = 16;

interface CubePalette {
  top: string;
  left: string;
  right: string;
  border: string;
}

/**
 * Blue-scale 3-face shading modeled after jasonlong/isometric-contributions:
 * top = brightest highlight, left = mid-tone, right = deep shadow.
 */
const BLUE_CUBE_PALETTE: readonly CubePalette[] = [
  {
    top: 'var(--heatmap-0)',
    left: 'color-mix(in oklab, var(--heatmap-0) 90%, black)',
    right: 'color-mix(in oklab, var(--heatmap-0) 80%, black)',
    border: 'color-mix(in oklab, var(--heatmap-0) 84%, black)',
  },
  {
    top: '#cde4ff',
    left: '#9bc5fe',
    right: '#73aafb',
    border: '#b8d6fe',
  },
  {
    top: '#7eb6ff',
    left: '#4f96f9',
    right: '#2d7ae8',
    border: '#69a7fe',
  },
  {
    top: '#388bff',
    left: '#1c6ee8',
    right: '#1354bd',
    border: '#2c7ef7',
  },
  {
    top: '#1a6eff',
    left: '#0f52d6',
    right: '#09399e',
    border: '#145feb',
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

/**
 * Pure-SVG isometric 3D contribution graph styled after
 * jasonlong/isometric-contributions in a blue palette.
 */
export const IsometricHeatmapGrid = memo(function IsometricHeatmapGrid({
  visible,
  selectedDate,
  onSelectDate,
  onPointerOver,
  onPointerLeave,
  onFocus,
  onBlur,
}: IsometricHeatmapGridProps) {
  const { width, height, columns } = useMemo(() => {
    const weeks = Math.max(1, visible.length);
    const days = 7;
    let maxVal = 0;

    for (const week of visible) {
      for (const cell of week) {
        if (cell && cell.value > maxVal) maxVal = cell.value;
      }
    }
    const maxLog = maxVal > 0 ? Math.log1p(maxVal) : 0;

    const minIsoX = -(days - 1) * STEP_X - TILE_RX;
    const maxIsoX = (weeks - 1) * STEP_X + TILE_RX;
    const maxIsoY = (weeks - 1 + days - 1) * STEP_Y + TILE_RY;

    const originX = -minIsoX + PADDING_X;
    const originY = MAX_COLUMN_HEIGHT + PADDING_TOP;
    const svgWidth = Math.ceil(maxIsoX - minIsoX + PADDING_X * 2);
    const svgHeight = Math.ceil(originY + maxIsoY + EMPTY_HEIGHT + PADDING_BOTTOM);

    const items: Array<{
      cell: HeatmapCell;
      weekIndex: number;
      dayIndex: number;
      topPoints: string;
      leftPoints: string;
      rightPoints: string;
      palette: CubePalette;
      selected: boolean;
    }> = [];

    // Painter's order: back-to-front (week ascending, weekday ascending)
    for (let w = 0; w < visible.length; w += 1) {
      const week = visible[w];
      if (!week) continue;
      for (let d = 0; d < week.length; d += 1) {
        const cell = week[d];
        if (!cell) continue;

        const cx = originX + (w - d) * STEP_X;
        const baseCy = originY + (w + d) * STEP_Y;
        const colH = columnHeightForCell(cell, maxLog);
        const topCy = baseCy - colH;

        // Top diamond vertices: N, E, S, W
        const nx = cx;
        const ny = topCy - TILE_RY;
        const ex = cx + TILE_RX;
        const ey = topCy;
        const sx = cx;
        const sy = topCy + TILE_RY;
        const wx = cx - TILE_RX;
        const wy = topCy;

        // Base vertices: E', S', W'
        const eby = baseCy;
        const sby = baseCy + TILE_RY;
        const wby = baseCy;

        items.push({
          cell,
          weekIndex: w,
          dayIndex: d,
          topPoints: `${nx},${ny} ${ex},${ey} ${sx},${sy} ${wx},${wy}`,
          leftPoints: `${wx},${wy} ${sx},${sy} ${sx},${sby} ${wx},${wby}`,
          rightPoints: `${sx},${sy} ${ex},${ey} ${ex},${eby} ${sx},${sby}`,
          palette: BLUE_CUBE_PALETTE[cell.level] ?? BLUE_CUBE_PALETTE[0]!,
          selected: selectedDate === cell.day,
        });
      }
    }

    return { width: svgWidth, height: svgHeight, columns: items };
  }, [selectedDate, visible]);

  return (
    <div className="panel-fade-in flex w-full justify-center overflow-hidden">
      <svg
        aria-label="3D 活跃度热力图"
        className="block h-auto max-h-[380px] w-full max-w-[780px] select-none"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        viewBox={`0 0 ${width} ${height}`}
        onBlur={onBlur}
        onFocus={onFocus}
        onPointerLeave={onPointerLeave}
        onPointerOver={onPointerOver}
      >
        {columns.map((item) => (
          <g
            key={item.cell.day}
            className="cursor-pointer transition-transform duration-150 ease-out hover:-translate-y-1 focus:outline-none"
            data-day={item.cell.day}
            data-day-index={item.dayIndex}
            data-week-index={item.weekIndex}
            role={onSelectDate ? 'button' : undefined}
            tabIndex={0}
            onClick={() => onSelectDate?.(item.cell.day)}
            onKeyDown={(event) => {
              if (!onSelectDate) return;
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onSelectDate(item.cell.day);
              }
            }}
          >
            <polygon
              points={item.leftPoints}
              fill={item.palette.left}
              stroke={item.palette.border}
              strokeLinejoin="round"
              strokeWidth={0.35}
            />
            <polygon
              points={item.rightPoints}
              fill={item.palette.right}
              stroke={item.palette.border}
              strokeLinejoin="round"
              strokeWidth={0.35}
            />
            <polygon
              points={item.topPoints}
              fill={item.palette.top}
              stroke={item.selected ? 'var(--foreground)' : item.palette.border}
              strokeLinejoin="round"
              strokeWidth={item.selected ? 1.4 : 0.45}
            />
          </g>
        ))}
      </svg>
    </div>
  );
});
