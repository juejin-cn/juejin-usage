import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const hookSource = readFileSync(new URL('./useAnimatedNumber.ts', import.meta.url), 'utf8');
const transpiled = ts.transpileModule(hookSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function createHarness(options?: { visibilityState?: 'visible' | 'hidden'; reducedMotion?: boolean }) {
  const slots: unknown[] = [];
  let cursor = 0;
  const effects: Array<() => void | (() => void)> = [];
  let cleanup: (() => void) | void;
  let nextFrameId = 0;
  const frames = new Map<number, (now: number) => void>();
  const documentObj = { visibilityState: options?.visibilityState ?? 'visible' };

  const react = {
    useRef: (initial: unknown) => {
      const index = cursor++;
      return (slots[index] ??= { current: initial });
    },
    useState: (initial: unknown) => {
      const index = cursor++;
      if (!(index in slots)) {
        slots[index] = typeof initial === 'function' ? initial() : initial;
      }
      return [
        slots[index],
        (value: unknown) => {
          slots[index] = typeof value === 'function' ? value(slots[index]) : value;
        },
      ];
    },
    useEffect: (fn: () => void | (() => void)) => {
      effects.push(fn);
    },
  };

  const exports: {
    useAnimatedNumber?: (target: number, duration?: number, initialValue?: number) => number;
  } = {};

  runInNewContext(transpiled, {
    exports,
    require: (name: string) => {
      if (name === 'react') return react;
      throw new Error(`Unexpected dependency ${name}`);
    },
    window: {
      matchMedia: () => ({ matches: options?.reducedMotion ?? false }),
    },
    document: documentObj,
    requestAnimationFrame: (cb: (now: number) => void) => {
      const id = ++nextFrameId;
      frames.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      frames.delete(id);
    },
  });

  const render = (target: number, duration = 1_200, initialValue = 0) => {
    cursor = 0;
    effects.length = 0;
    const value = exports.useAnimatedNumber!(target, duration, initialValue);
    cleanup?.();
    cleanup = effects[0]?.();
    return value;
  };

  const currentValue = () => slots[0] as number;

  const stepFrame = (timestamp: number) => {
    const pending = [...frames.entries()];
    frames.clear();
    for (const [, cb] of pending) {
      cb(timestamp);
    }
  };

  return { render, currentValue, stepFrame, frames, documentObj };
}

test('anchors animation start to first rAF timestamp so initial frame delay does not speed up tween', () => {
  const harness = createHarness();
  harness.render(1_000, 1_200, 0);
  assert.equal(harness.frames.size, 1);

  // Even if the first frame arrives 5_000ms after mount, progress starts at 0.
  harness.stepFrame(5_000);
  assert.equal(harness.currentValue(), 0);
  assert.equal(harness.frames.size, 1);

  // Halfway through duration (600ms after first frame), ease-out cubic reaches 87.5%.
  harness.stepFrame(5_600);
  assert.equal(harness.currentValue(), 875);
  assert.equal(harness.frames.size, 1);

  // At 1200ms after first frame, animation settles cleanly on target.
  harness.stepFrame(6_200);
  assert.equal(harness.currentValue(), 1_000);
  assert.equal(harness.frames.size, 0);
});

test('settles immediately without scheduling rAF when document is hidden', () => {
  const harness = createHarness({ visibilityState: 'hidden' });
  harness.render(500, 1_200, 0);
  assert.equal(harness.currentValue(), 500);
  assert.equal(harness.frames.size, 0);
});

test('skips rAF when initialValue already equals target', () => {
  const harness = createHarness();
  const rendered = harness.render(2_500, 1_200, 2_500);
  assert.equal(rendered, 2_500);
  assert.equal(harness.currentValue(), 2_500);
  assert.equal(harness.frames.size, 0);
});
