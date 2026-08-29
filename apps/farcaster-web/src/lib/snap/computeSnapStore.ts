/**
 * Key–value stores backing a compute snap's `state.*` and `shared.*` syscalls.
 *
 * The VM keeps an overlay of a run's own writes so a program always observes
 * itself, and reports them as `userStateWrites` / `sharedStateWrites` for the
 * checkpoint. What it does *not* do is remember anything between runs — that
 * is the host's job, and this is the host's side of it.
 *
 * Values are plain JSON, as produced by `snapValueToJSON`. Keeping the store
 * in JSON rather than in `SnapValue`s means it does not depend on the VM
 * package, which the app loads lazily and only for compute snaps.
 */

export type ComputeJsonStore = {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  keys(): string[];
};

/**
 * Ceiling on one snap's persisted state.
 *
 * localStorage is a single small quota shared with the rest of the app, and a
 * snap writes to it on every interaction. Past the cap, writes stop reaching
 * disk and the store degrades to memory for the rest of the page's life —
 * the snap keeps working, it just stops remembering.
 */
const MAX_PERSISTED_BYTES = 256 * 1024;

const STORAGE_PREFIX = 'snap-compute-state';

function storageKey(scope: string): string {
  return `${STORAGE_PREFIX}:${scope}`;
}

export function createMemoryComputeStore(
  initial: Record<string, unknown> = {},
): ComputeJsonStore {
  const map = new Map<string, unknown>(Object.entries(initial));
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      map.set(key, value);
    },
    delete: (key) => {
      map.delete(key);
    },
    keys: () => [...map.keys()],
  };
}

/**
 * A store that survives reloads, scoped to one snap and one viewer.
 *
 * Scoping by fid as well as by URL matters because `state.*` is defined as
 * per-user state: two accounts on the same browser must not read each other's
 * progress, and signing out must not hand the next viewer the last one's.
 *
 * Falls back to memory whenever storage is unavailable (private mode, storage
 * disabled, quota exhausted). A compute snap that cannot persist is still a
 * working snap, so this is not surfaced as an error.
 */
export function createPersistentComputeStore(scope: string): ComputeJsonStore {
  const key = storageKey(scope);

  let backing: Record<string, unknown>;
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    backing =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
  } catch {
    return createMemoryComputeStore();
  }

  let persistent = true;

  const flush = (): void => {
    if (!persistent) {
      return;
    }
    try {
      const serialized = JSON.stringify(backing);
      if (serialized.length > MAX_PERSISTED_BYTES) {
        persistent = false;
        window.localStorage.removeItem(key);
        return;
      }
      window.localStorage.setItem(key, serialized);
    } catch {
      persistent = false;
    }
  };

  return {
    get: (stateKey) =>
      Object.prototype.hasOwnProperty.call(backing, stateKey)
        ? backing[stateKey]
        : undefined,
    set: (stateKey, value) => {
      backing[stateKey] = value;
      flush();
    },
    delete: (stateKey) => {
      delete backing[stateKey];
      flush();
    },
    keys: () => Object.keys(backing),
  };
}

/** Storage scope for a snap's per-user state. */
export function computeStoreScope(
  snapUrl: string,
  fid: number | undefined,
): string {
  return `${fid ?? 0}|${snapUrl}`;
}

/** Drop every persisted compute state entry. Used by the developer tools. */
export function clearPersistedComputeState(): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(`${STORAGE_PREFIX}:`)) {
        doomed.push(key);
      }
    }
    for (const key of doomed) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Storage unavailable — nothing was persisted to clear.
  }
}
