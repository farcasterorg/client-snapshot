import type { SnapSpec } from '@farcaster/snap';
import type { SnapCompute } from '@farcaster/snap/react';

import { computeEntrypoint, computeGasLimit } from '~/lib/snap/computeSnap';
import type { ComputeJsonStore } from '~/lib/snap/computeSnapStore';
import {
  type ComputeModule,
  createComputeSyscallHandler,
} from '~/lib/snap/computeSyscallHost';

/**
 * One finite Snap Compute execution (FIP-21 §4).
 *
 * A finite snap replaces the HTTP round trip, not the interaction model: the
 * client calls `main(action, inputs, button_index)` where it would have sent a
 * GET or a POST, and the program renders exactly one page in reply. So the
 * shape here mirrors a snap response — a new `ui`, or an error — plus the
 * execution facts (gas, emissions) that only exist because the run happened
 * locally.
 */

/** Actions a finite entrypoint is called with, matching the HTTP verbs. */
export type ComputeAction = 'get' | 'post';

export type ComputeEmission = {
  type: string;
  /** JSON-ified syscall arguments, for display and diagnostics. */
  args: unknown[];
};

export type ComputeRunOutcome = {
  success: boolean;
  /** The page the program rendered, or null if it rendered none. */
  ui: SnapSpec | null;
  gasUsed: number;
  error?: string;
  /**
   * Protocol messages the program asked to emit.
   *
   * Collected, not published — see `ComputeSyscallHostOptions.onEmit`.
   */
  emitted: ComputeEmission[];
  /** Syscalls this client declined to answer, by name. */
  unsupported: string[];
};

export type RunFiniteComputeSnapOptions = {
  compute: SnapCompute;
  action: ComputeAction;
  /** POST inputs collected from the rendered page; empty for `get`. */
  inputs?: Record<string, unknown>;
  /**
   * Index of the pressed button.
   *
   * Always 0: the renderer routes a press as `submit(target, inputs)` and does
   * not carry which button it was, so there is no honest value to report. A
   * snap that needs to tell its buttons apart distinguishes them by target or
   * by a named input, both of which do arrive.
   */
  buttonIndex?: number;
  fid: number;
  userStore: ComputeJsonStore;
  sharedStore: ComputeJsonStore;
};

/**
 * Load the VM.
 *
 * Deliberately dynamic. The VM, its floating-point reference module, and the
 * checkpoint machinery are large and matter to exactly one kind of snap; every
 * other snap in the feed should not pay for them. The import is cached by the
 * module system, so the cost lands once, on the first compute snap a viewer
 * scrolls past.
 */
export async function loadComputeRuntime(): Promise<ComputeModule> {
  return import('@farcaster/snap-compute');
}

export async function runFiniteComputeSnap({
  compute,
  action,
  inputs = {},
  buttonIndex = 0,
  fid,
  userStore,
  sharedStore,
}: RunFiniteComputeSnapOptions): Promise<ComputeRunOutcome> {
  const emitted: ComputeEmission[] = [];
  const unsupported = new Set<string>();

  let sc: ComputeModule;
  try {
    sc = await loadComputeRuntime();
  } catch (e) {
    return {
      success: false,
      ui: null,
      gasUsed: 0,
      error: `Could not load the snap runtime: ${errorMessage(e)}`,
      emitted,
      unsupported: [],
    };
  }

  let loaded;
  try {
    // Rejects bytecode whose header disagrees with the envelope that shipped
    // it (§3.4). The header wins, so this is the one place that has to care.
    loaded = sc.loadComputeModule(compute);
  } catch (e) {
    return {
      success: false,
      ui: null,
      gasUsed: 0,
      error: `Invalid compute program: ${errorMessage(e)}`,
      emitted,
      unsupported: [],
    };
  }

  const vm = new sc.SnapVM(loaded.module, {
    gasLimit: computeGasLimit(compute),
    syscallHandler: createComputeSyscallHandler({
      sc,
      fid,
      userStore,
      sharedStore,
      onEmit: (type, args) => {
        emitted.push({ type, args: args.map((a) => sc.snapValueToJSON(a)) });
      },
      onUnsupported: (_index, name) => unsupported.add(name),
    }),
  });

  try {
    const result = await vm.execute(computeEntrypoint(compute), [
      sc.snapString(action),
      sc.jsonToSnapValue(inputs),
      sc.snapI64(BigInt(buttonIndex)),
    ]);

    return {
      success: result.success,
      // A run that failed may still have rendered before it failed; that page
      // is not the snap's answer, so it is dropped rather than shown.
      ui: result.success
        ? ((result.renderedUi as SnapSpec | null) ?? null)
        : null,
      gasUsed: result.gasUsed,
      error: result.success ? undefined : (result.error ?? 'Execution failed'),
      emitted,
      unsupported: [...unsupported],
    };
  } catch (e) {
    return {
      success: false,
      ui: null,
      gasUsed: 0,
      error: errorMessage(e),
      emitted,
      unsupported: [...unsupported],
    };
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
