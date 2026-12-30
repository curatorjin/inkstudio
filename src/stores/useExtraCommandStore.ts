import { createStore } from './createStore';
import type { CommandDefinition } from '../utils/shortcutManager';

/** Menu items and Auto Actions that can have a shortcut, kept current by GlobalShortcutListener. */
export const useExtraCommandStore = createStore<{ commands: readonly CommandDefinition[] }>(() => ({
  commands: [],
}));
