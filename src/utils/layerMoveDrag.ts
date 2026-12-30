/** What one drag of the Move tool does in the engine. Offsets are whole document pixels. */
export interface LayerMoveSteps {
  /** Takes the pixels up. `false` when there is nothing to move. */
  begin: () => Promise<boolean>;
  moveTo: (dx: number, dy: number) => Promise<unknown>;
  finish: (dx: number, dy: number) => Promise<unknown>;
  cancel: () => Promise<unknown>;
}

export interface LayerMoveDrag {
  setOffset: (dx: number, dy: number) => void;
  finish: () => void;
  cancel: () => void;
}

let pending: Promise<void> | null = null;

/** Resolves when the last move has been stored. `null` when there is none on its way. */
export function whenLayerMoveIsDone(): Promise<void> | null {
  return pending;
}

/**
 * Runs the steps of a drag strictly one after another, also behind the drag before it. The pointer
 * is faster than the engine, so only the newest offset is sent.
 */
export function startLayerMoveDrag(steps: LayerMoveSteps): LayerMoveDrag {
  let offset = { x: 0, y: 0 };
  let sent = offset;
  let end: 'finish' | 'cancel' | null = null;
  let wake: (() => void) | null = null;
  const before = pending;

  const run = async () => {
    await before;
    if (!(await steps.begin())) return;
    try {
      while (end !== 'cancel') {
        if (sent !== offset) {
          const next = offset;
          await steps.moveTo(next.x, next.y);
          sent = next;
        } else if (end) {
          break;
        } else {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      }
      if (end === 'finish' && (sent.x !== 0 || sent.y !== 0)) await steps.finish(sent.x, sent.y);
      else await steps.cancel();
    } catch (err) {
      console.warn('[MoveTool] move failed:', err);
      await steps.cancel();
    }
  };

  const mine = run()
    .catch((err) => console.warn('[MoveTool] move failed:', err))
    .finally(() => {
      if (pending === mine) pending = null;
    });
  pending = mine;

  const stop = (how: 'finish' | 'cancel') => {
    end ??= how;
    wake?.();
  };
  return {
    setOffset: (dx, dy) => {
      if (end || (dx === offset.x && dy === offset.y)) return;
      offset = { x: dx, y: dy };
      wake?.();
    },
    finish: () => stop('finish'),
    cancel: () => stop('cancel'),
  };
}
