/** A base value plus curves that add to it, one per input (pressure, speed and so on). */
export interface MyPaintSetting {
  base: number;
  inputs: Record<string, Array<[number, number]>>;
}

/**
 * MyPaint's own brush settings, by the names of the `.myb` file, kept next to the ordinary fields
 * of an imported brush. The engine mirrors them in `crates/ink-engine/src/mypaint/spec.rs`. Size,
 * opacity and hardness stay in the ordinary fields, so they can be edited.
 */
export interface MyPaintBrushSpec {
  settings: Record<string, MyPaintSetting>;
}
