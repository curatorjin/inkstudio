import { createContext } from 'react';

/** Free place in the header of the panel around, for a control that belongs next to its title. */
export const PanelHeaderSlot = createContext<HTMLElement | null>(null);
