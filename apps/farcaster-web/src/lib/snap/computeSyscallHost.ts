import { keccak256 } from 'viem';

import type { ComputeJsonStore } from '~/lib/snap/computeSnapStore';

/**
 * The host side of the SnapVM syscall interface (FIP-21 §4).
 *
 * SnapVM owns deterministic simulation and nothing else. Everything that
 * touches the world outside the program — who is watching, what time it is,
 * what was stored last time — arrives through a syscall the host answers, and
 * this is that answer.
 *
 * The VM package is loaded lazily (it is large, and only compute snaps need
 * it), so the module namespace is threaded in rather than imported here.
 */
export type ComputeModule = typeof import('@farcaster/snap-compute');
type SnapValue = Parameters<ComputeModule['snapValueToJSON']>[0];

/** Seconds between the Unix epoch and the Farcaster epoch (2021-01-01). */
const FARCASTER_EPOCH_SECONDS = 1609459200;

export function farcasterTimestampNow(): number {
  return Math.floor(Date.now() / 1000) - FARCASTER_EPOCH_SECONDS;
}

export type ComputeSyscallHostOptions = {
  sc: ComputeModule;
  /** Viewer the program is running for; 0 when signed out. */
  fid: number;
  /** Per-viewer state behind `state.*`. */
  userStore: ComputeJsonStore;
  /**
   * State behind `shared.*`.
   *
   * Shared state is defined as state every viewer of the snap sees, reconciled
   * by the network from checkpoints. Nothing in this client submits
   * checkpoints yet, so there is no shared view to read: this store is local,
   * and a snap leaning on it will see only its own writes. Passed in rather
   * than assumed so the caller decides how loudly to say so.
   */
  sharedStore: ComputeJsonStore;
  /**
   * Called for each protocol message the program emits (`cast`, `react`, …).
   *
   * Emission is not publication. The VM records these for the checkpoint that
   * would carry them; actually writing to the network in the viewer's name is
   * a separate, capability-gated step this client does not perform yet, so the
   * default is to collect them and show them rather than to act.
   */
  onEmit?: (type: string, args: readonly SnapValue[]) => void;
  /** Reports a syscall the host does not implement, for diagnostics. */
  onUnsupported?: (index: number, name: string) => void;
};

/**
 * Build the syscall handler for one execution or session.
 *
 * Unimplemented syscalls return null rather than trapping. §4 lets a host
 * decline to answer, and a program that asks for a follower count on a client
 * that cannot supply one should degrade, not die mid-frame — which is the
 * difference between a game that hides a leaderboard and a game that stops.
 */
export function createComputeSyscallHandler({
  sc,
  fid,
  userStore,
  sharedStore,
  onEmit,
  onUnsupported,
}: ComputeSyscallHostOptions): (index: number, args: SnapValue[]) => SnapValue {
  const { SYSCALL, snapNull, snapI64, snapString, snapArray, jsonToSnapValue } =
    sc;

  const keyOf = (arg: SnapValue | undefined): string | null =>
    arg?.type === 'string' ? arg.value : null;

  /**
   * Bytes of a hashing argument.
   *
   * A string hashes as its UTF-8 encoding — the only reading that makes
   * `@sha256("x")` mean the same thing on every client — and anything else is
   * not hashable, which is a null rather than a trap.
   */
  const bytesArg = (arg: SnapValue | undefined): Uint8Array | null => {
    if (arg?.type === 'bytes') {
      return arg.value;
    }
    if (arg?.type === 'string') {
      return new TextEncoder().encode(arg.value);
    }
    return null;
  };

  const readFrom = (store: ComputeJsonStore, key: string | null): SnapValue => {
    if (key === null) {
      return snapNull();
    }
    const stored = store.get(key);
    return stored === undefined ? snapNull() : jsonToSnapValue(stored);
  };

  return (index, args) => {
    switch (index) {
      // ─── Identity and time ───────────────────────────
      case SYSCALL.SELF_FID:
        return snapI64(BigInt(fid));

      case SYSCALL.FARCASTER_TIMESTAMP:
        return snapI64(BigInt(farcasterTimestampNow()));

      // ─── Per-user state ──────────────────────────────
      // The VM has already folded writes into its own overlay by the time it
      // calls out, so these persist rather than decide what the program sees
      // this run.
      case SYSCALL.STATE_GET:
        return readFrom(userStore, keyOf(args[0]));

      case SYSCALL.STATE_SET: {
        const key = keyOf(args[0]);
        if (key !== null && args[1]) {
          userStore.set(key, sc.snapValueToJSON(args[1]));
        }
        return snapNull();
      }

      case SYSCALL.STATE_DEL: {
        const key = keyOf(args[0]);
        if (key !== null) {
          userStore.delete(key);
        }
        return snapNull();
      }

      case SYSCALL.STATE_KEYS:
        return snapArray(userStore.keys().map((key) => snapString(key)));

      // ─── Shared state ────────────────────────────────
      case SYSCALL.SHARED_GET:
        return readFrom(sharedStore, keyOf(args[0]));

      case SYSCALL.SHARED_SET: {
        const key = keyOf(args[0]);
        if (key !== null && args[1]) {
          sharedStore.set(key, sc.snapValueToJSON(args[1]));
        }
        return snapNull();
      }

      case SYSCALL.SHARED_DEL: {
        const key = keyOf(args[0]);
        if (key !== null) {
          sharedStore.delete(key);
        }
        return snapNull();
      }

      case SYSCALL.SHARED_KEYS:
        return snapArray(sharedStore.keys().map((key) => snapString(key)));

      case SYSCALL.SHARED_COUNT: {
        const key = keyOf(args[0]);
        const stored = key === null ? undefined : sharedStore.get(key);
        return snapI64(BigInt(stored === undefined || stored === null ? 0 : 1));
      }

      // ─── UI ──────────────────────────────────────────
      // The VM captures the rendered spec and the scene deltas itself; the
      // host only has to not object.
      case SYSCALL.UI_RENDER:
      case SYSCALL.UI_EFFECT:
      case SYSCALL.UI_SCENE:
      case SYSCALL.UI_CREATE:
      case SYSCALL.UI_UPDATE:
      case SYSCALL.UI_DESTROY:
        return snapNull();

      // ─── Message emission ────────────────────────────
      case SYSCALL.EMIT_CAST:
      case SYSCALL.EMIT_REACT:
      case SYSCALL.EMIT_UNREACT:
      case SYSCALL.EMIT_FOLLOW:
      case SYSCALL.EMIT_UNFOLLOW:
      case SYSCALL.EMIT_USER_DATA: {
        onEmit?.(EMIT_NAMES[index] ?? 'unknown', args);
        return snapNull();
      }

      // ─── Crypto ──────────────────────────────────────
      // Answered because they are pure functions of their argument: the same
      // input gives the same bytes on every client, which is the only bar a
      // syscall feeding the session state root has to clear.
      case SYSCALL.CRYPTO_SHA256: {
        const input = bytesArg(args[0]);
        return input === null ? snapNull() : sc.snapBytes(sc.sha256(input));
      }

      case SYSCALL.CRYPTO_KECCAK256: {
        const input = bytesArg(args[0]);
        return input === null
          ? snapNull()
          : sc.snapBytes(keccak256(input, 'bytes'));
      }

      // ─── Not answered by this client ─────────────────
      // Protocol reads (`GET_CAST`, `IS_FOLLOWING`, …), `snap.call`, crypto,
      // and HTTP all need host wiring this client does not have. Naming them
      // in one place means adding one is a visible decision rather than a
      // silent change to the fallthrough.
      default:
        onUnsupported?.(
          index,
          SYSCALL_NAMES[index] ?? `0x${index.toString(16)}`,
        );
        return snapNull();
    }
  };
}

/**
 * Human names for the message-emitting syscalls, matching the `type` the VM
 * records on `emittedMessages`.
 */
const EMIT_NAMES: Record<number, string> = {
  0x0310: 'cast',
  0x0311: 'react',
  0x0312: 'unreact',
  0x0313: 'follow',
  0x0314: 'unfollow',
  0x0315: 'user_data',
};

/** Names for the syscalls this host declines, so diagnostics read clearly. */
const SYSCALL_NAMES: Record<number, string> = {
  0x0001: 'user.data',
  0x0002: 'cast.get',
  0x0003: 'cast.by_fid',
  0x0004: 'followers',
  0x0005: 'following',
  0x0006: 'reactions',
  0x0007: 'is_following',
  0x0009: 'channel.get',
  0x000a: 'verifications',
  0x0300: 'snap.call',
  0x0301: 'snap.exists',
  0x0402: 'crypto.verify_ed25519',
  0x0500: 'http.get',
  0x0501: 'http.post',
};
