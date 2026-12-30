import { useSyncExternalStore } from 'react';
import type { IconPackId } from '../types/appearance';

let current: IconPackId = 'line';
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const getIconPack = (): IconPackId => current;

/** Called when the appearance is applied. Icons follow without re-rendering what is around them. */
export function setIconPack(pack: IconPackId): void {
  if (pack === current) return;
  current = pack;
  listeners.forEach((listener) => listener());
}

export const useIconPack = (): IconPackId =>
  useSyncExternalStore(subscribe, getIconPack, getIconPack);
