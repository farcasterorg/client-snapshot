import cn from 'classnames';
import React, { useCallback } from 'react';

import { DefaultButton } from '~/components/forms/buttons/DefaultButton';
import { ConfirmationModal } from '~/components/modals/ConfirmationModal';
import type { SnapComputeRuntime } from '~/hooks/snap/useSnapCompute';
import { computeTickRate, isContinuousCompute } from '~/lib/snap/computeSnap';

/**
 * Everything a compute snap needs around the card that the card cannot supply.
 *
 * `SnapCard` draws a `2.1` snap exactly as it draws a `2.0` one, which is the
 * point — the difference is not in the elements but in who runs them. What is
 * left over is host business, and it lives here:
 *
 *   - Starting and stopping a continuous session. A session is a VM ticking
 *     sixty times a second; starting one because a cast scrolled into view
 *     would be a poor trade for the viewer's battery, so it is an explicit act.
 *   - Driving declared inputs. A snap names the inputs it listens for (§2), and
 *     many draw their own on-surface controls — those route through the canvas
 *     and never reach here. These are for the ones that don't: without them, a
 *     snap that declares `left`/`right` and draws no buttons would be
 *     unplayable on a device with no keyboard.
 *   - The capability prompt, and saying plainly what became of anything the
 *     program asked to post.
 *
 * Renders nothing for a snap without a compute program.
 */
export const SnapComputeSurface = React.memo(
  ({ runtime }: { runtime: SnapComputeRuntime }) => {
    const { compute, session, approval } = runtime;

    const onAxisChange = useCallback(
      (name: string, event: React.ChangeEvent<HTMLInputElement>) => {
        session.moveAxis(name, Number(event.target.value));
      },
      [session],
    );

    if (!compute) {
      return null;
    }

    const continuous = isContinuousCompute(compute);
    const { status } = session;
    const live = status === 'running' || status === 'suspended';
    const declaredInputs = compute.inputs ?? [];
    const emittedKinds = [...new Set(runtime.emissions.map((e) => e.type))];

    return (
      <>
        {continuous ? (
          <div className="flex flex-col gap-2 border-t px-3 py-2 border-default">
            <div className="flex items-center gap-3 text-xs text-muted">
              <DefaultButton
                size="sm"
                variant={live ? 'muted' : 'normal'}
                isLoading={status === 'starting'}
                disabled={status === 'starting'}
                onClick={() =>
                  live ? void session.stop() : runtime.startSession()
                }
              >
                {live ? 'Stop' : 'Play'}
              </DefaultButton>

              {live ? (
                <>
                  <span
                    className={cn(
                      status === 'suspended'
                        ? 'text-muted'
                        : 'text-action-green',
                    )}
                  >
                    ●
                  </span>
                  <span>
                    {status === 'suspended' ? 'paused' : 'live'} · tick{' '}
                    {session.tick} @ {computeTickRate(compute)} Hz
                  </span>
                  {session.checkpoints.length > 0 ? (
                    <span>
                      {session.checkpoints.length} checkpoint
                      {session.checkpoints.length === 1 ? '' : 's'}
                    </span>
                  ) : null}
                </>
              ) : (
                <span>
                  {status === 'ended'
                    ? 'Session ended'
                    : 'Runs in your browser while you watch'}
                </span>
              )}
            </div>

            {live && declaredInputs.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                {declaredInputs.map((input) =>
                  input.kind === 'axis' ? (
                    <label
                      key={input.name}
                      className="flex items-center gap-1.5 text-xs text-muted"
                    >
                      {input.label ?? input.name}
                      <input
                        type="range"
                        min={-1}
                        max={1}
                        step={0.01}
                        defaultValue={0}
                        className="w-24"
                        onChange={(event) => onAxisChange(input.name, event)}
                      />
                    </label>
                  ) : (
                    <DefaultButton
                      key={input.name}
                      size="sm"
                      variant="secondary"
                      // Press and release are reported separately so a program
                      // can read a held button, not just an edge — the
                      // difference between steering and tapping.
                      onPointerDown={() => session.setButton(input.name, true)}
                      onPointerUp={() => session.setButton(input.name, false)}
                      onPointerLeave={() =>
                        session.setButton(input.name, false)
                      }
                      onPointerCancel={() =>
                        session.setButton(input.name, false)
                      }
                    >
                      {input.label ?? input.name}
                    </DefaultButton>
                  ),
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {emittedKinds.length > 0 ? (
          // Emission is not publication: the program asked to act in the
          // viewer's name, and this client records the request rather than
          // performing it. Saying so is the honest thing to show.
          <div className="px-3 pb-3 text-xs text-muted">
            This snap wanted to {emittedKinds.join(', ')} on your behalf.
            Publishing from snaps isn&apos;t supported yet, so nothing was
            posted.
          </div>
        ) : null}

        {approval.open ? (
          <ConfirmationModal
            title="Allow this snap?"
            body={
              <div className="text-sm text-default">
                This snap is asking to {approval.pending.join(', ')} as you.
              </div>
            }
            confirmText="Allow"
            hideAreYouSure
            onCancel={approval.cancel}
            onConfirm={approval.confirm}
          />
        ) : null}
      </>
    );
  },
);

SnapComputeSurface.displayName = 'SnapComputeSurface';
