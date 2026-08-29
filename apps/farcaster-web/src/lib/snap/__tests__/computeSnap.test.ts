import { SPEC_VERSION_COMPUTE } from '@farcaster/snap';
import { compile } from '@farcaster/snap-compute';
import { describe, expect, it } from 'vitest';

import { quantizeAxis } from '~/hooks/snap/useContinuousSnapSession';
import {
  capabilitiesNeedingApproval,
  computeEntrypoint,
  isContinuousCompute,
  snapComputeEnvelope,
} from '~/lib/snap/computeSnap';
import { createMemoryComputeStore } from '~/lib/snap/computeSnapStore';
import { runFiniteComputeSnap } from '~/lib/snap/runComputeSnap';
import { validateAndParseSnap } from '~/lib/snap/snapUtils';

/**
 * A finite compute snap that reads and writes per-user state, so a single
 * program exercises the parts a host is responsible for: the entrypoint call
 * shape, the syscall bridge, and the rendered page coming back.
 */
const COUNTER_SOURCE = `
export fn main(action: string, inputs: map, button_index: i64) {
  var visits = @state_get("visits") ?? 0
  if action == "post" {
    visits = visits + 1
    @state_set("visits", visits)
  }
  @render({
    "root": "r",
    "elements": {
      "r": { "type": "text", "props": { "content": "visits=" + to_str(visits) } }
    }
  })
}
`;

function computeSnap(source: string) {
  const bytecode = compile(source);
  let binary = '';
  for (const byte of bytecode) {
    binary += String.fromCharCode(byte);
  }
  return {
    version: SPEC_VERSION_COMPUTE,
    compute: {
      bytecode: btoa(binary)
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, ''),
    },
    ui: {
      root: 'r',
      elements: { r: { type: 'text', props: { content: 'fallback' } } },
    },
  };
}

/** The `content` of the single text element the counter program renders. */
function renderedText(ui: unknown): string {
  const spec = ui as {
    elements: Record<string, { props: { content: string } }>;
  } | null;
  return spec?.elements.r?.props.content ?? '';
}

describe('snapComputeEnvelope', () => {
  it('reads a compute program off a page that carries one', () => {
    const snap = computeSnap(COUNTER_SOURCE);
    expect(snapComputeEnvelope(snap as never)?.bytecode).toBeTruthy();
  });

  it('reads nothing off an ordinary snap', () => {
    expect(snapComputeEnvelope({ version: '2.0', ui: {} } as never)).toBeNull();
    expect(snapComputeEnvelope(null)).toBeNull();
  });

  it('ignores a compute field with no bytecode to run', () => {
    expect(
      snapComputeEnvelope({ version: '2.1', compute: {}, ui: {} } as never),
    ).toBeNull();
  });
});

describe('envelope defaults', () => {
  it('defaults the entrypoint per execution mode', () => {
    expect(computeEntrypoint({ bytecode: '' })).toBe('main');
    expect(
      computeEntrypoint({ bytecode: '', execution_mode: 'continuous' }),
    ).toBe('tick');
  });

  it('treats only continuous envelopes as continuous', () => {
    expect(isContinuousCompute({ bytecode: '' })).toBe(false);
    expect(
      isContinuousCompute({ bytecode: '', execution_mode: 'continuous' }),
    ).toBe(true);
  });

  it('asks for approval only for capabilities that act as the viewer', () => {
    expect(
      capabilitiesNeedingApproval({
        bytecode: '',
        capabilities: ['user_state', 'shared_state', 'cast', 'react'],
      }),
    ).toEqual(['cast', 'react']);
  });
});

describe('validateAndParseSnap', () => {
  // One envelope schema spans 1.0, 2.0 and 2.1 — a compute snap is not a
  // separate document type, just a 2.0 one carrying a program.
  it('accepts a compute snap', () => {
    expect(() =>
      validateAndParseSnap(computeSnap(COUNTER_SOURCE)),
    ).not.toThrow();
  });

  it('still accepts an ordinary v2 snap', () => {
    expect(() =>
      validateAndParseSnap({
        version: '2.0',
        ui: {
          root: 'r',
          elements: { r: { type: 'text', props: { content: 'hi' } } },
        },
      }),
    ).not.toThrow();
  });

  it('rejects a compute snap with a malformed envelope', () => {
    expect(() =>
      validateAndParseSnap({
        version: SPEC_VERSION_COMPUTE,
        compute: {},
        ui: { root: 'r', elements: {} },
      }),
    ).toThrow(/Invalid snap/);
  });
});

describe('runFiniteComputeSnap', () => {
  it('renders the page the program produced, not the static fallback', async () => {
    const snap = computeSnap(COUNTER_SOURCE);
    const outcome = await runFiniteComputeSnap({
      compute: snap.compute,
      action: 'get',
      fid: 3,
      userStore: createMemoryComputeStore(),
      sharedStore: createMemoryComputeStore(),
    });

    expect(outcome.error).toBeUndefined();
    expect(outcome.success).toBe(true);
    expect(outcome.gasUsed).toBeGreaterThan(0);
    expect(renderedText(outcome.ui)).toBe('visits=0');
  });

  it('persists state writes through the host store across runs', async () => {
    const snap = computeSnap(COUNTER_SOURCE);
    const userStore = createMemoryComputeStore();
    const sharedStore = createMemoryComputeStore();

    for (const expected of ['visits=1', 'visits=2']) {
      const outcome = await runFiniteComputeSnap({
        compute: snap.compute,
        action: 'post',
        fid: 3,
        userStore,
        sharedStore,
      });
      expect(outcome.error).toBeUndefined();
      expect(renderedText(outcome.ui)).toBe(expected);
    }
  });

  it('reports a bad program instead of throwing', async () => {
    const outcome = await runFiniteComputeSnap({
      compute: { bytecode: 'bm90LWJ5dGVjb2Rl' },
      action: 'get',
      fid: 0,
      userStore: createMemoryComputeStore(),
      sharedStore: createMemoryComputeStore(),
    });

    expect(outcome.success).toBe(false);
    expect(outcome.ui).toBeNull();
    expect(outcome.error).toMatch(/Invalid compute program/);
  });
});

describe('quantizeAxis', () => {
  it('maps the ends of the range to the i16 extremes', () => {
    expect(quantizeAxis(1)).toBe(32767);
    expect(quantizeAxis(-1)).toBe(-32768);
    expect(quantizeAxis(0)).toBe(0);
  });

  it('is symmetric about zero, so a stick reads the same both ways', () => {
    expect(quantizeAxis(0.5)).toBe(-quantizeAxis(-0.5));
  });

  it('clamps out-of-range and non-finite values', () => {
    expect(quantizeAxis(4)).toBe(32767);
    expect(quantizeAxis(Number.NaN)).toBe(0);
  });
});
