import { useSyncExternalStore } from 'react';
import type { ModifierAction } from '../types/settings';

/** What dragging on the canvas does while a key from the shortcut list is held. */
export type HeldCanvasAction = Extract<
  ModifierAction,
  'none' | 'pan' | 'rotate' | 'zoom-drag' | 'brush-size'
>;

let current: HeldCanvasAction = 'none';
let heldCode: string | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

function set(action: HeldCanvasAction, code: string | null): void {
  heldCode = code;
  if (action === current) return;
  current = action;
  listeners.forEach((listener) => listener());
}

export const getHeldCanvasAction = (): HeldCanvasAction => current;

/** The key pressed last wins when two of them are held. */
export const holdCanvasAction = (code: string, action: HeldCanvasAction): void => set(action, code);

/** Without a code it lets go of any key, for when its keyup can not be trusted to come. */
export function releaseCanvasAction(code?: string): void {
  if (code === undefined || code === heldCode) set('none', null);
}

export const useHeldCanvasAction = (): HeldCanvasAction =>
  useSyncExternalStore(subscribe, getHeldCanvasAction, getHeldCanvasAction);
