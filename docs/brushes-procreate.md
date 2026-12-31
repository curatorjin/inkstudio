# Procreate brushes

`.brush` and `.brushset` files are zips with a folder per brush: `Brush.archive` (settings, a binary property list), `Shape.png`, `Grain.png`, `Sub01/` (second brush) and `QuickLook/Thumbnail.png`, the stroke preview made by Procreate itself.

- Reading: `src/utils/procreateFile.ts` (containers), `procreateParser.ts` (meaning of the settings), `procreateSpec.ts` (cleaning settings from `.inkb` files).
- Painting: `crates/ink-engine/src/procreate/`, on the CPU with both renderers.

## Measured on Procreate's previews

The previews are 1060 × 324 pixels, and all show the same S-shaped line with the same pressure.

| What | Rule |
| --- | --- |
| Step between stamps | (`plotSpacing` × √2 + 0.01) × tip width |
| Canvas grain | one tile is picture size × `textureScale` / √2 pixels, counted from the bottom left corner |
| Tip direction | along the line from the stamp before |
| Pressure to size | straight |
| Pressure to opacity and flow | thins every stamp by one S-shaped curve (`INK` in `dab.rs`); stamps add up as usual |
| Light Glaze | never denser than its densest stamp |
| Taper | reaches 0.7 of the length in the file, power 0.55 |
| Height grain | depth is taken away from the tip |

## Not measured

The previews are white on nothing and have no tilt, speed or canvas under them. Wet mixing, color changes, tilt, speed, burnt and wet edges follow the handbook, but their strength is our choice. The size of a brush at 100% is not in the file either: 256 pixels are assumed, because one brush named "7px" stores 0.0285.

Not carried over: Procreate's own library pictures (they are not in the files), metallic and rough paint, luminance blending. The import warns about these.

## Comparing

`cargo run --release -p ink-engine --example procreate_bench` paints pen lines with converted brushes and writes their alpha. Never add downloaded brushes to the project.
