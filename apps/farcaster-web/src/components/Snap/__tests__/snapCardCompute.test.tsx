// @vitest-environment jsdom

import { SPEC_VERSION_COMPUTE } from '@farcaster/snap';
import { SnapCard } from '@farcaster/snap/react';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The snap presenter, mounted in this app.
 *
 * Its value is less about the pixels than about the wiring: `SnapCard` now
 * comes from a package linked out of a sibling checkout, and it reads React
 * context and json-render state. If those resolved to that checkout's own
 * copies instead of this app's, every hook in it would throw on first render.
 * This test fails loudly if that ever regresses, and covers the elements Snap
 * Compute added — `canvas` and its on-surface controls — which nothing else in
 * the app exercises.
 */

const noopHandlers = {
  submit: vi.fn(),
  open_url: vi.fn(),
  open_snap: vi.fn(),
  open_mini_app: vi.fn(),
  view_cast: vi.fn(),
  view_profile: vi.fn(),
  view_channel: vi.fn(),
  compose_cast: vi.fn(),
  view_token: vi.fn(),
  send_token: vi.fn(),
  swap_token: vi.fn(),
};

describe('SnapCard', () => {
  it('renders an ordinary element tree', () => {
    render(
      <SnapCard
        snap={{
          version: SPEC_VERSION_COMPUTE,
          ui: {
            root: 'r',
            elements: {
              r: { type: 'text', props: { content: 'hello from the vm' } },
            },
          },
        }}
        handlers={noopHandlers}
      />,
    );

    expect(screen.getByText('hello from the vm')).toBeTruthy();
  });

  it('draws a canvas scene as scaled SVG', () => {
    const { container } = render(
      <SnapCard
        snap={{
          version: SPEC_VERSION_COMPUTE,
          ui: {
            root: 'stage',
            elements: {
              stage: {
                type: 'canvas',
                props: {
                  width: 320,
                  height: 240,
                  background: 'gray',
                  ops: [
                    { op: 'rect', x: 10, y: 20, w: 30, h: 40, color: 'blue' },
                    { op: 'circle', x: 100, y: 100, r: 12, color: 'red' },
                  ],
                },
              },
            },
          },
        }}
        handlers={noopHandlers}
      />,
    );

    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    // The coordinate space is logical: the ops' numbers reach the viewBox
    // unchanged and the browser does the scaling.
    expect(svg?.getAttribute('viewBox')).toBe('0 0 320 240');
    expect(container.querySelector('rect[x="10"][y="20"]')).not.toBeNull();
    expect(container.querySelector('circle[r="12"]')).not.toBeNull();
  });

  it('routes an on-surface control to the input sink', () => {
    const onInput = vi.fn();

    /*
     * jsdom supplies neither of the two things a hit test needs: it has no
     * `PointerEvent`, so the fired event would carry no coordinates, and it
     * lays nothing out, so the surface would measure zero by zero. Supplying
     * both is what makes this an assertion about the canvas rather than about
     * the test environment.
     */
    const originalPointerEvent = globalThis.PointerEvent;
    globalThis.PointerEvent = class extends MouseEvent {
      readonly pointerId: number;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    } as unknown as typeof PointerEvent;

    const box = { top: 0, left: 0, width: 100, height: 100 } as DOMRect;
    const originalRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function getRect(this: Element) {
      return this instanceof SVGSVGElement ? box : originalRect.call(this);
    };
    Element.prototype.setPointerCapture ??= () => {};

    try {
      const { container } = render(
        <SnapCard
          snap={{
            version: SPEC_VERSION_COMPUTE,
            ui: {
              root: 'stage',
              elements: {
                stage: {
                  type: 'canvas',
                  props: {
                    width: 100,
                    height: 100,
                    ops: [],
                    controls: [
                      { control: 'button', name: 'fire', x: 20, y: 20, r: 10 },
                    ],
                  },
                },
              },
            },
          }}
          handlers={noopHandlers}
          onInput={onInput}
        />,
      );

      const svg = container.querySelector('svg');
      expect(svg).not.toBeNull();

      fireEvent.pointerDown(svg!, { pointerId: 1, clientX: 20, clientY: 20 });
      expect(onInput).toHaveBeenCalledWith({
        name: 'fire',
        kind: 'button',
        pressed: true,
      });

      // Press and release are separate reports, so a program can read a held
      // button rather than only its edge.
      fireEvent.pointerUp(svg!, { pointerId: 1, clientX: 20, clientY: 20 });
      expect(onInput).toHaveBeenLastCalledWith({
        name: 'fire',
        kind: 'button',
        pressed: false,
      });
    } finally {
      Element.prototype.getBoundingClientRect = originalRect;
      globalThis.PointerEvent = originalPointerEvent;
    }
  });
});
