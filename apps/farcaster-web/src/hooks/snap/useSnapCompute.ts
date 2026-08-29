import type { SnapSpec } from '@farcaster/snap';
import type {
  JsonValue,
  SnapCompute,
  SnapInputSink,
  SnapPage,
} from '@farcaster/snap/react';
import type { SnapActivationTrigger } from 'farcaster-client-hooks';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useCachedCurrentUser } from '~/hooks/data/useCachedCurrentUser';
import {
  type ContinuousSnapSession,
  useContinuousSnapSession,
} from '~/hooks/snap/useContinuousSnapSession';
import {
  capabilitiesNeedingApproval,
  isContinuousCompute,
  snapComputeEnvelope,
} from '~/lib/snap/computeSnap';
import {
  computeStoreScope,
  createMemoryComputeStore,
  createPersistentComputeStore,
} from '~/lib/snap/computeSnapStore';
import {
  type ComputeEmission,
  runFiniteComputeSnap,
} from '~/lib/snap/runComputeSnap';

/**
 * Runs the compute program of a snap that has one (FIP-21).
 *
 * Rendering is not this hook's business — spec `2.1` rides on the 2.0 element
 * set, so `SnapCard` draws a compute snap like any other. What is left is
 * everything a host owes the program: calling its entrypoint where an HTTP
 * request would have gone, answering its syscalls, keeping its state, pacing a
 * continuous session, and asking the viewer before it acts in their name.
 *
 * Callers keep their own action handlers and override only `submit`, so a
 * compute snap still opens URLs, composes casts, and sends transactions
 * through the same paths as every other snap.
 *
 * Inert for a snap with no `compute` envelope: `page` is the snap it was
 * given, `submit` is null, and nothing runs.
 */

export type SnapComputeRuntime = {
  /** True when the snap carries a compute program. */
  active: boolean;
  /** Envelope, or null when inactive. */
  compute: SnapCompute | null;
  /**
   * The page to render: program output, live scene, or the static fallback.
   *
   * Null exactly when the snap handed in was — the hook has to run before a
   * snap has loaded, so it reports that rather than inventing a page.
   */
  page: SnapPage | null;
  /**
   * Replacement for `handlers.submit`, or null when inactive.
   *
   * Null rather than a pass-through so a caller cannot accidentally route an
   * ordinary snap's POST through the VM by forgetting to check.
   */
  submit: ((target: string, inputs: Record<string, JsonValue>) => void) | null;
  /** Passed to `SnapCard`; set only while a session can consume input. */
  onInput: SnapInputSink | undefined;
  /** A program is executing, or a session is starting. */
  loading: boolean;
  error: string | null;
  /** Protocol messages the last run asked to emit. Recorded, never published. */
  emissions: ComputeEmission[];
  session: ContinuousSnapSession;
  /** Begins a continuous session, after capability approval if needed. */
  startSession: () => void;
  approval: {
    /** Capabilities still awaiting a yes; empty once approved. */
    pending: string[];
    open: boolean;
    confirm: () => void;
    cancel: () => void;
  };
};

export type UseSnapComputeOptions = {
  /** The snap being rendered, or null while it loads. */
  snap: SnapPage | null;
  /** URL it was loaded from; scopes its stored state. */
  snapUrl: string;
  /** Cast it is embedded in, when there is one. */
  castContext?: { hash: string; authorFid: number };
  /** Called when the viewer first drives the snap, for analytics parity. */
  onActivation?: (trigger: SnapActivationTrigger) => void;
};

export function useSnapCompute({
  snap,
  snapUrl,
  castContext,
  onActivation,
}: UseSnapComputeOptions): SnapComputeRuntime {
  const currentUser = useCachedCurrentUser();
  const fid = currentUser?.fid ?? 0;

  const compute = snapComputeEnvelope(snap);
  const continuous = isContinuousCompute(compute);

  const [renderedUi, setRenderedUi] = useState<SnapSpec | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [emissions, setEmissions] = useState<ComputeEmission[]>([]);

  /**
   * Per-viewer state survives reloads; shared state does not.
   *
   * `shared.*` is defined as state every viewer of a snap sees, reconciled by
   * the network from submitted checkpoints. Nothing in this client submits
   * them, so persisting a private copy would be a lie that outlives the tab —
   * it stays in memory, where it is obviously local.
   */
  const userStore = useMemo(
    () => createPersistentComputeStore(computeStoreScope(snapUrl, fid)),
    [fid, snapUrl],
  );
  const sharedStore = useMemo(() => createMemoryComputeStore(), []);

  const session = useContinuousSnapSession({
    compute: continuous ? compute : null,
    fid,
    snapUrl,
    castHash: castContext?.hash,
    userStore,
    sharedStore,
  });

  // ─── Capability approval (§4.5) ──────────────────────
  // State access is implicit; acting in the viewer's name is not. The program
  // does not run until they have said yes once for this snap.
  const pendingApproval = useMemo(
    () => capabilitiesNeedingApproval(compute),
    [compute],
  );
  const [approved, setApproved] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);
  const afterApprovalRef = useRef<(() => void) | null>(null);

  // A different snap is a different grant.
  useEffect(() => {
    setApproved(false);
    setApprovalOpen(false);
    afterApprovalRef.current = null;
  }, [snapUrl]);

  const needsApproval = pendingApproval.length > 0 && !approved;

  const withApproval = useCallback(
    (action: () => void) => {
      if (!needsApproval) {
        action();
        return;
      }
      afterApprovalRef.current = action;
      setApprovalOpen(true);
    },
    [needsApproval],
  );

  const confirmApproval = useCallback(() => {
    setApproved(true);
    setApprovalOpen(false);
    const action = afterApprovalRef.current;
    afterApprovalRef.current = null;
    action?.();
  }, []);

  const cancelApproval = useCallback(() => {
    setApprovalOpen(false);
    afterApprovalRef.current = null;
    setError('This snap needs permission to run.');
  }, []);

  // ─── Finite execution ────────────────────────────────
  const runRef = useRef(0);

  const run = useCallback(
    async (action: 'get' | 'post', inputs: Record<string, unknown>) => {
      if (!compute) {
        return;
      }
      const runId = ++runRef.current;
      setRunning(true);

      const outcome = await runFiniteComputeSnap({
        compute,
        action,
        inputs,
        fid,
        userStore,
        sharedStore,
      });

      // A later interaction has already superseded this one; its page is stale
      // by definition and must not overwrite the current one.
      if (runId !== runRef.current) {
        return;
      }

      setRunning(false);
      setEmissions(outcome.emitted);
      if (outcome.success) {
        setError(null);
        if (outcome.ui) {
          setRenderedUi(outcome.ui);
        }
      } else {
        setError(outcome.error ?? 'This snap could not run.');
      }
    },
    [compute, fid, sharedStore, userStore],
  );

  /**
   * The initial render.
   *
   * A finite compute snap's `ui` is a fallback for clients that cannot run the
   * program (§8.5); the real first page comes from `main("get", …)`. A
   * continuous snap has no finite entrypoint to call, so its fallback stands
   * until the viewer starts a session.
   */
  useEffect(() => {
    setRenderedUi(null);
    if (!compute || continuous) {
      return;
    }
    void run('get', {});
  }, [compute, continuous, run]);

  const submit = useCallback(
    (_target: string, inputs: Record<string, JsonValue>) => {
      onActivation?.('submit');
      withApproval(() => void run('post', inputs));
    },
    [onActivation, run, withApproval],
  );

  const startSession = useCallback(() => {
    onActivation?.('submit');
    withApproval(() => void session.start());
  }, [onActivation, session, withApproval]);

  const onInput = useCallback<SnapInputSink>(
    (signal) => {
      if (signal.kind === 'button') {
        session.setButton(signal.name, signal.pressed);
      } else {
        session.moveAxis(signal.name, signal.value);
      }
    },
    [session],
  );

  /**
   * What to draw.
   *
   * A live session renders its retained scene; a finite run renders whatever it
   * last returned; failing both, the publisher's static fallback.
   */
  const activeUi = continuous
    ? ((session.sceneSpec?.root ? session.sceneSpec : null) as SnapSpec | null)
    : renderedUi;

  const page = useMemo(
    () =>
      snap && activeUi && compute
        ? { ...snap, ui: activeUi }
        : (snap as SnapPage),
    [activeUi, compute, snap],
  );

  return {
    active: compute !== null,
    compute,
    page,
    submit: compute ? submit : null,
    onInput: continuous ? onInput : undefined,
    loading: running || session.status === 'starting',
    error: error ?? session.error,
    emissions,
    session,
    startSession,
    approval: {
      pending: needsApproval ? pendingApproval : [],
      open: approvalOpen,
      confirm: confirmApproval,
      cancel: cancelApproval,
    },
  };
}
