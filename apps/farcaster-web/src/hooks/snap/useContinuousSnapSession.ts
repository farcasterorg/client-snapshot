import type { SnapCompute } from '@farcaster/snap/react';
import type {
  ContinuousSnapHarness,
  SnapExecutionBundle,
} from '@farcaster/snap-compute';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  computeCheckpointInterval,
  computeGasLimit,
  computeSessionGasLimit,
  computeTickGasLimit,
  computeTickRate,
} from '~/lib/snap/computeSnap';
import type { ComputeJsonStore } from '~/lib/snap/computeSnapStore';
import {
  createComputeSyscallHandler,
  farcasterTimestampNow,
} from '~/lib/snap/computeSyscallHost';
import { loadComputeRuntime } from '~/lib/snap/runComputeSnap';

/**
 * Drives a continuous Snap Compute session in the browser (FIP-21 §6.3).
 *
 * The harness in `@farcaster/snap-compute` owns the fixed-timestep loop,
 * checkpoint construction, and session lifecycle. This hook supplies the parts
 * that are genuinely platform-specific: the animation frame that paces it, the
 * page-visibility events that background it, and the local stores standing in
 * for protocol state.
 *
 * Wall-clock time enters through `advance` and stops there — it decides how
 * many ticks to run, never what a tick sees.
 */

export type ContinuousStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'suspended'
  | 'ended';

/** A retained scene serialized as a json-render spec. */
export type SceneSpec = {
  root: string | null;
  elements: Record<string, unknown>;
};

export type CheckpointSummary = {
  tickStart: number;
  tickEnd: number;
  stateWrites: number;
  messages: number;
  inputEvents: number;
  /** Leading bytes of the final session root, enough to eyeball continuity. */
  finalSessionRoot: string;
};

export type ContinuousSnapSession = {
  status: ContinuousStatus;
  tick: number;
  /** Retained scene, or null before `init` has run. */
  sceneSpec: SceneSpec | null;
  checkpoints: CheckpointSummary[];
  error: string | null;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  setButton: (name: string, pressed: boolean) => void;
  moveAxis: (name: string, value: number) => void;
};

export type UseContinuousSnapSessionOptions = {
  /** Envelope of the snap being run, or null when it is not continuous. */
  compute: SnapCompute | null;
  /** Viewer the session runs for; 0 when signed out. */
  fid: number;
  /** URL the snap was loaded from; identifies the instance when standalone. */
  snapUrl: string | null;
  /** Cast the snap is embedded in, when there is one. */
  castHash?: string;
  userStore: ComputeJsonStore;
  sharedStore: ComputeJsonStore;
};

/**
 * Axis quantization (§6.4).
 *
 * An axis travels as an i16 in units of 1/32768 so that two devices sampling
 * the same physical stick position produce identical bytes — which is what
 * makes the input trace replayable, and therefore the session verifiable.
 */
const AXIS_QUANTIZATION_SCALE = 32768;

export function useContinuousSnapSession({
  compute,
  fid,
  snapUrl,
  castHash,
  userStore,
  sharedStore,
}: UseContinuousSnapSessionOptions): ContinuousSnapSession {
  const [status, setStatus] = useState<ContinuousStatus>('idle');
  const [tick, setTick] = useState(0);
  const [sceneSpec, setSceneSpec] = useState<SceneSpec | null>(null);
  const [checkpoints, setCheckpoints] = useState<CheckpointSummary[]>([]);
  const [error, setError] = useState<string | null>(null);

  const harnessRef = useRef<ContinuousSnapHarness | null>(null);
  const frameRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const runningRef = useRef(false);

  const instanceHash = useMemo(
    () => snapInstanceHash(castHash, snapUrl),
    [castHash, snapUrl],
  );

  const teardown = useCallback(() => {
    runningRef.current = false;
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  const stop = useCallback(async () => {
    teardown();
    const harness = harnessRef.current;
    harnessRef.current = null;
    if (harness) {
      await harness.end('stopped by viewer');
    }
    setStatus('ended');
  }, [teardown]);

  const start = useCallback(async () => {
    if (!compute || !snapUrl || runningRef.current) {
      return;
    }

    setError(null);
    setCheckpoints([]);
    setTick(0);
    setStatus('starting');

    let sc;
    try {
      sc = await loadComputeRuntime();
    } catch (e) {
      setError(`Could not load the snap runtime: ${errorMessage(e)}`);
      setStatus('ended');
      return;
    }

    let loaded;
    try {
      // Rejects bytecode whose header disagrees with the envelope (§3.4).
      loaded = sc.loadComputeModule(compute);
    } catch (e) {
      setError(`Invalid compute program: ${errorMessage(e)}`);
      setStatus('ended');
      return;
    }

    const sessionId = crypto.getRandomValues(new Uint8Array(32));

    const vm = new sc.SnapVM(loaded.module, {
      gasLimit: computeGasLimit(compute),
      session: {
        sessionId,
        snapCastHash: instanceHash,
        fid: BigInt(fid),
        checkpointNonce: new Uint8Array(32),
        tickGasLimit: computeTickGasLimit(compute),
        sessionGasLimit: computeSessionGasLimit(compute),
      },
      syscallHandler: createComputeSyscallHandler({
        sc,
        fid,
        userStore,
        sharedStore,
      }),
    });

    const harness = new sc.ContinuousSnapHarness({
      vm,
      identity: {
        snapCastHash: instanceHash,
        fid: BigInt(fid),
        sessionId,
        bytecodeHash: loaded.bytecodeHash,
        approval: {
          snapCastHash: instanceHash,
          fid: BigInt(fid),
          capabilities: compute.capabilities ?? [],
          // Unsigned: an approval is signed by the viewer's Farcaster key, and
          // nothing here submits checkpoints to the network, so there is no
          // counterparty to prove anything to yet. The session runs locally
          // and its bundles stay local — see `onCheckpoint` below.
          signature: new Uint8Array(64),
        },
      },
      clock: {
        randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
        now: farcasterTimestampNow,
      },
      // Likewise a placeholder: the base state a checkpoint reads against comes
      // from the protocol snapshot the client is synced to.
      baseState: { baseBlock: 0n, baseStateRoot: new Uint8Array(32) },
      tickRate: computeTickRate(compute),
      checkpointInterval: computeCheckpointInterval(compute),
      onCheckpoint: (bundle) => {
        setCheckpoints((prev) => [...prev, summarizeCheckpoint(sc, bundle)]);
      },
      onError: (e) => setError(e.message),
    });

    harnessRef.current = harness;
    await harness.start();

    if (harness.state !== 'running') {
      setStatus('ended');
      setError((prev) => prev ?? harness.reason ?? 'Session failed to start');
      return;
    }

    setStatus('running');
    setSceneSpec(harness.scene.toSpec());
    runningRef.current = true;
    lastFrameRef.current = performance.now();

    const frame = async (now: number) => {
      if (!runningRef.current || harnessRef.current !== harness) {
        return;
      }

      const elapsed = (now - lastFrameRef.current) / 1000;
      lastFrameRef.current = now;

      // A suspended session keeps its frame loop but runs no simulation, so
      // resuming is a state change rather than a restart. Tearing the loop
      // down instead would leave nothing to notice the resume.
      if (harness.state === 'running') {
        await harness.advance(elapsed);

        // Re-check before touching state: `advance` is async, and a session
        // stopped mid-tick that still paints is a leak with a visible symptom.
        if (!runningRef.current || harnessRef.current !== harness) {
          return;
        }

        setTick(harness.tick);
        setSceneSpec(harness.scene.toSpec());
      }

      if (harness.state !== 'running' && harness.state !== 'suspended') {
        runningRef.current = false;
        setStatus('ended');
        setError((prev) => prev ?? harness.reason);
        return;
      }

      frameRef.current = requestAnimationFrame((t) => void frame(t));
    };

    frameRef.current = requestAnimationFrame((t) => void frame(t));
  }, [compute, fid, instanceHash, sharedStore, snapUrl, userStore]);

  /**
   * Backgrounding (§6.2).
   *
   * A continuous snap must not assume uninterrupted execution. Suspending
   * keeps the in-memory continuation, so resuming is free and the intervening
   * wall time is not experienced as simulation — a tab left open over lunch
   * comes back where it was, not an hour of ticks later.
   */
  useEffect(() => {
    const onVisibility = () => {
      const harness = harnessRef.current;
      if (!harness) {
        return;
      }

      if (document.hidden) {
        harness.suspend();
        setStatus('suspended');
        return;
      }

      if (harness.state === 'suspended') {
        harness.resume();
        // Without this, the first frame back would hand the harness the whole
        // backgrounded interval as elapsed time.
        lastFrameRef.current = performance.now();
        setStatus('running');
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // A session outliving its component would keep ticking a VM nobody watches.
  useEffect(() => teardown, [teardown]);

  const setButton = useCallback((name: string, pressed: boolean) => {
    harnessRef.current?.queueInput(name, Uint8Array.of(pressed ? 1 : 0));
  }, []);

  const moveAxis = useCallback((name: string, value: number) => {
    const harness = harnessRef.current;
    if (!harness) {
      return;
    }
    const bytes = new Uint8Array(2);
    new DataView(bytes.buffer).setInt16(0, quantizeAxis(value), true);
    harness.queueInput(name, bytes);
  }, []);

  return {
    status,
    tick,
    sceneSpec,
    checkpoints,
    error,
    start,
    stop,
    setButton,
    moveAxis,
  };
}

/** Quantize an axis in [-1, 1] to the i16 units the wire format uses (§6.4). */
export function quantizeAxis(value: number): number {
  const clamped = Math.max(-1, Math.min(1, Number.isFinite(value) ? value : 0));
  const scaled = clamped * AXIS_QUANTIZATION_SCALE;
  // Round away from zero symmetrically: `Math.round` breaks ties upward, which
  // would map -0.5 and +0.5 to magnitudes that differ by one.
  const rounded = scaled < 0 ? -Math.round(-scaled) : Math.round(scaled);
  return Math.max(-32768, Math.min(32767, rounded));
}

/**
 * The 20-byte instance identity a session is bound to.
 *
 * A snap in a cast is identified by that cast: two viewers of the same cast are
 * running the same snap instance, and the checkpoint chain says so. A snap
 * opened on its own has no cast, so the URL stands in — enough to keep two
 * different snaps apart, which is all the identity a purely local session
 * needs.
 */
function snapInstanceHash(
  castHash: string | undefined,
  snapUrl: string | null,
): Uint8Array {
  const out = new Uint8Array(20);

  const hex = castHash?.startsWith('0x') ? castHash.slice(2) : castHash;
  if (hex && /^[0-9a-fA-F]{40}$/.test(hex)) {
    for (let i = 0; i < 20; i++) {
      out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }

  for (const [i, byte] of new TextEncoder().encode(snapUrl ?? '').entries()) {
    out[i % 20] = (out[i % 20]! + byte) & 0xff;
  }
  return out;
}

function summarizeCheckpoint(
  sc: { toHex: (bytes: Uint8Array) => string },
  bundle: SnapExecutionBundle,
): CheckpointSummary {
  return {
    tickStart: bundle.tickStart ?? 0,
    tickEnd: bundle.tickEnd ?? 0,
    stateWrites:
      bundle.userStateWrites.length + bundle.sharedStateWrites.length,
    messages: bundle.embeddedMessages.length,
    inputEvents: bundle.inputEvents?.length ?? 0,
    finalSessionRoot: bundle.finalSessionRoot
      ? sc.toHex(bundle.finalSessionRoot).slice(0, 16)
      : '',
  };
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
