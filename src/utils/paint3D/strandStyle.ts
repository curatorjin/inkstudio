/** How a stroke with volume looks. Can be changed after it was drawn. */
export interface StrandStyle {
  /** 0 is a round tube, 1 a flat ribbon that lies on the surface */
  flatness: number;
  /** Shares of the length over which it gets thin */
  taperStart: number;
  taperEnd: number;
  /** Height above the surface in stroke widths. 0 sinks half of it into the surface. */
  lift: number;
  /** Strands that make up one stroke, and how far they lie apart in stroke widths */
  count: number;
  spread: number;
  /** `surface` follows the body along the whole stroke. `root` hangs on its first point, like hair. */
  attach: 'surface' | 'root';
}

export const DEFAULT_STRAND_STYLE: StrandStyle = {
  flatness: 0.25,
  taperStart: 0.15,
  taperEnd: 0.6,
  lift: 0.3,
  count: 1,
  spread: 0.6,
  attach: 'surface',
};
