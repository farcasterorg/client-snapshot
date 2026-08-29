import {
  COMPUTE_DEFAULT_CHECKPOINT_INTERVAL,
  COMPUTE_DEFAULT_ENTRYPOINT,
  COMPUTE_DEFAULT_GAS_LIMIT,
  COMPUTE_DEFAULT_SESSION_GAS_LIMIT,
  COMPUTE_DEFAULT_TICK_GAS_LIMIT,
  COMPUTE_DEFAULT_TICK_RATE,
} from '@farcaster/snap';
import type { SnapCompute, SnapPage } from '@farcaster/snap/react';

/**
 * Snap Compute (FIP-21) support for the web client.
 *
 * A compute snap is spec version `2.1`: the 2.0 element set plus a `compute`
 * envelope carrying a bytecode program the *client* runs, instead of POSTing
 * every interaction back to the publisher's server. Two execution modes exist:
 *
 *   - `finite`     — one bounded run per interaction (`get`, then `post`),
 *                    ending in a single `ui.render`. Replaces the HTTP round
 *                    trip; everything else about the snap is unchanged.
 *   - `continuous` — a persistent VM session ticking at a fixed rate, folding
 *                    per-tick deltas into a retained scene and closing periodic
 *                    checkpoints. This is what makes a snap a simulation or a
 *                    game rather than a form.
 *
 * Rendering needs nothing special: `2.1` rides on the 2.0 presenter, so
 * `SnapCard` draws a compute snap — `canvas` included — the same way it draws
 * any other. What is left for the host is *execution*, which is what the rest
 * of this directory and `useSnapCompute` provide.
 */

/**
 * The compute envelope of a snap, or null for an ordinary one.
 *
 * The single place the rest of the app asks "is this a compute snap?".
 */
export function snapComputeEnvelope(
  snap: SnapPage | null | undefined,
): SnapCompute | null {
  const compute = snap?.compute;
  return typeof compute?.bytecode === 'string' ? compute : null;
}

/** True if the envelope declares a persistent, ticking session (§6.2). */
export function isContinuousCompute(
  compute: SnapCompute | null | undefined,
): boolean {
  return compute?.execution_mode === 'continuous';
}

/**
 * Compute snaps the finite path may execute.
 *
 * A continuous snap's entrypoint is `tick(tick, dt, inputs)`, which the finite
 * path would call as `("get", {}, 0)` — the wrong arity *and* the wrong types,
 * failing somewhere inside the program rather than at the call. Continuous
 * snaps run only through the session harness, and render their static fallback
 * until a session starts.
 */
export function isFiniteCompute(
  compute: SnapCompute | null | undefined,
): boolean {
  return Boolean(compute) && !isContinuousCompute(compute);
}

/**
 * Resolved envelope parameters.
 *
 * `snapComputeSchema` resolves these defaults during validation, but only
 * inside its parsed output, and the app keeps the raw response object (so the
 * cached snap stays exactly what the publisher sent). Reading them through
 * these helpers keeps the defaults in one place instead of scattering `??`
 * fallbacks — and keeps them tied to the spec's own constants rather than to
 * numbers copied out of it.
 */
export function computeEntrypoint(compute: SnapCompute): string {
  return (
    compute.entrypoint ??
    COMPUTE_DEFAULT_ENTRYPOINT[compute.execution_mode ?? 'finite']
  );
}

export function computeGasLimit(compute: SnapCompute): number {
  return compute.gas_limit ?? COMPUTE_DEFAULT_GAS_LIMIT;
}

export function computeTickRate(compute: SnapCompute): number {
  return compute.tick_rate ?? COMPUTE_DEFAULT_TICK_RATE;
}

export function computeTickGasLimit(compute: SnapCompute): number {
  return compute.tick_gas_limit ?? COMPUTE_DEFAULT_TICK_GAS_LIMIT;
}

export function computeSessionGasLimit(compute: SnapCompute): number {
  return compute.session_gas_limit ?? COMPUTE_DEFAULT_SESSION_GAS_LIMIT;
}

export function computeCheckpointInterval(compute: SnapCompute): number {
  return compute.checkpoint_interval ?? COMPUTE_DEFAULT_CHECKPOINT_INTERVAL;
}

/**
 * Capabilities that require the viewer to say yes before the program runs.
 *
 * State access is implicit: it is scoped to this snap and this viewer, and
 * cannot be observed by anyone else. What needs approval is the set of
 * capabilities that emit *protocol* messages in the viewer's name — a cast, a
 * reaction, a follow, a profile change.
 */
export function capabilitiesNeedingApproval(
  compute: SnapCompute | null | undefined,
): string[] {
  return (compute?.capabilities ?? []).filter(
    (capability) =>
      capability !== 'user_state' && capability !== 'shared_state',
  );
}
