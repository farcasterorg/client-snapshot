// @vitest-environment jsdom

import { compile } from '@farcaster/snap-compute';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useContinuousSnapSession } from '~/hooks/snap/useContinuousSnapSession';
import { createMemoryComputeStore } from '~/lib/snap/computeSnapStore';

/**
 * A continuous program that establishes a scene in `init` and mutates it every
 * tick — the smallest thing that proves the harness, the scene, and this
 * hook's frame loop are wired to each other.
 */
const TICKER_SOURCE = `
session var n = 0

export fn init() {
  @ui_scene({
    "root": "r",
    "elements": {
      "r": { "type": "text", "props": { "content": "ready" } }
    }
  })
}

export fn tick(tick: i64, dt: f64, inputs: array) {
  n = n + 1
  @ui_update("r", { "content": "tick " + to_str(n) })
}
`;

const TICK_RATE = 60;
const HEAP_SIZE = 4096;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const compute = {
  bytecode: toBase64Url(
    compile(TICKER_SOURCE, { tickRate: TICK_RATE, heapSize: HEAP_SIZE }),
  ),
  execution_mode: 'continuous' as const,
  entrypoint: 'tick',
  tick_rate: TICK_RATE,
  heap_size: HEAP_SIZE,
};

/**
 * Frame pacing under test control.
 *
 * The loop is driven by `requestAnimationFrame` and by wall time, neither of
 * which a test can wait on honestly: jsdom fires frames on a real timer, so a
 * test that waited for them would be slow and flaky in the same breath. Both
 * are replaced by a queue the test steps by hand, which also makes "how much
 * simulated time passed" an assertion rather than a hope.
 */
function createFrameDriver() {
  const pending: FrameRequestCallback[] = [];
  let now = 0;

  const originals = {
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    performanceNow: performance.now,
  };

  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    pending.push(cb);
    return pending.length;
  }) as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame =
    (() => {}) as typeof globalThis.cancelAnimationFrame;
  performance.now = () => now;

  return {
    /** Run one frame, advancing wall time by `ms`. */
    async step(ms: number) {
      now += ms;
      const frame = pending.shift();
      if (frame) {
        await act(async () => {
          await frame(now);
        });
      }
    },
    restore() {
      globalThis.requestAnimationFrame = originals.requestAnimationFrame;
      globalThis.cancelAnimationFrame = originals.cancelAnimationFrame;
      performance.now = originals.performanceNow;
    },
  };
}

function renderSession() {
  return renderHook(() =>
    useContinuousSnapSession({
      compute,
      fid: 3,
      snapUrl: 'https://example.com/snap',
      userStore: createMemoryComputeStore(),
      sharedStore: createMemoryComputeStore(),
    }),
  );
}

describe('useContinuousSnapSession', () => {
  let frames: ReturnType<typeof createFrameDriver>;

  beforeEach(() => {
    frames = createFrameDriver();
  });

  afterEach(() => {
    frames.restore();
  });

  it('starts a session and publishes the scene `init` established', async () => {
    const { result } = renderSession();

    expect(result.current.status).toBe('idle');

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.error).toBeNull();
    expect(result.current.status).toBe('running');
    expect(result.current.sceneSpec?.root).toBe('r');
    expect(result.current.tick).toBe(0);
  });

  it('advances one tick per fixed timestep, not per frame', async () => {
    const { result } = renderSession();
    await act(async () => {
      await result.current.start();
    });

    // A quarter second at 60 Hz is fifteen ticks, however many frames it
    // arrives in — this is the whole point of the fixed timestep.
    await frames.step(250);

    expect(result.current.tick).toBe(15);
    const rendered = result.current.sceneSpec?.elements.r as {
      props: { content: string };
    };
    expect(rendered.props.content).toBe('tick 15');
  });

  it('stops the session on request', async () => {
    const { result } = renderSession();
    await act(async () => {
      await result.current.start();
    });
    await frames.step(100);

    await act(async () => {
      await result.current.stop();
    });

    expect(result.current.status).toBe('ended');

    // A stopped session must not keep simulating: stepping again does nothing.
    const stoppedAt = result.current.tick;
    await frames.step(500);
    expect(result.current.tick).toBe(stoppedAt);
  });

  it('accepts queued input without disturbing the loop', async () => {
    const { result } = renderSession();
    await act(async () => {
      await result.current.start();
    });

    act(() => {
      result.current.setButton('fire', true);
      result.current.moveAxis('steer', -0.5);
    });
    await frames.step(100);

    expect(result.current.error).toBeNull();
    expect(result.current.tick).toBe(6);
  });

  it('reports a program it cannot load instead of hanging', async () => {
    const { result } = renderHook(() =>
      useContinuousSnapSession({
        compute: { ...compute, bytecode: 'bm90LWJ5dGVjb2Rl' },
        fid: 3,
        snapUrl: 'https://example.com/snap',
        userStore: createMemoryComputeStore(),
        sharedStore: createMemoryComputeStore(),
      }),
    );

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.status).toBe('ended');
    expect(result.current.error).toMatch(/Invalid compute program/);
  });
});
