# Ink Studio

Painting, comics and animation software for Windows, macOS and Linux. Free, open source, works offline. No account, no generative AI.

[Website](https://praisesora.github.io/inkstudio/) · [Download](https://github.com/praisesora/inkstudio/releases/latest) · [Changelog](./CHANGELOG.md) · [Discord](https://discord.gg/37dYhgBePe) · [X](https://x.com/inkstudio_app) · [Issues](https://github.com/praisesora/inkstudio/issues)

![Ink Studio workspace](./docs/images/01-workspace.webp)

## Download

Current version: [**2.5.0**](https://github.com/praisesora/inkstudio/releases/latest)

| System | File | Updates |
| --- | --- | --- |
| Windows 10, 11 | `x64-setup.exe` | Automatic |
| Windows, portable | `x64-portable.zip` | Manual |
| macOS 12+, Apple Silicon (beta) | `aarch64.dmg` | Manual |
| Linux, any distro | `.AppImage` | Automatic |
| Debian, Ubuntu, Mint | `.deb` | Manual |
| Fedora | `.rpm` | Manual |
| Arch Linux | `.pkg.tar.zst` | Manual |

The macOS build is not notarized. After moving it to Applications, run once:

```bash
xattr -cr "/Applications/Ink Studio.app"
```

<details>
<summary>Platform notes</summary>

- **macOS:** Intel Macs are not supported. CPU mode and time-lapse of the whole window are not available.
- **Linux:** Wayland and X11, 64-bit. Time-lapse needs `ffmpeg`. If the window is blank or flickers on NVIDIA under Wayland, change `Preferences` → `Performance` → `Interface Renderer (WebKit)`.
- **Windows, portable:** settings, brushes and recovery files are kept in the `data` folder next to the program. To back up or move to another PC, close Ink Studio and copy the whole folder. To update, extract the new version over the old one.
- **No supported GPU:** on Windows and Linux the canvas falls back to CPU mode.
- **Bug reports:** attach the output of `Copy Diagnostics`.

</details>

## Features

| | |
| --- | --- |
| **Brushes** | 104 brushes, 40 decoration brushes, 3 erasers, Brush Studio, dual tips, custom tips from an image or the canvas, QuickShape. Import from Photoshop, Clip Studio, Krita, Procreate, MyPaint and Moko |
| **Color** | Pigment mixing, impasto, color wheel, 3D color sphere, OKLCH disc, color sets |
| **Editing** | Vector layers with lines you can reshape after drawing, adjustment layers, border effect, filters with live preview, Liquify, Puppet Warp, Mesh and Cage transforms, gap-closing fill |
| **Comics** | Multi-page projects, reading mode, spreads, print guides, page numbers, panels, vertical text, screentones, perspective rulers, layer and symmetry rulers |
| **3D** | Poseable figures, hands and heads, painting on models with your own brushes, 3D strokes for hair and folds, face and body sliders, skeleton view, hand scanner for your camera, custom models posed by every joint, poses from files, ink outline, camera with perspective control, lighting studio |
| **Animation** | Tracks, onion skin, motion keys, symbols, camera, sound, motion blur |
| **Collaboration** | Shared canvas by room code, live strokes, chat, roles, layer locking |
| **Clip Studio** | Import of brushes, fonts, `.clip` files and `.cmc` projects, saving raster layers back to `.clip` |
| **Other programs** | Layered files of Krita, Procreate, PaintTool SAI, GIMP and Photoshop, with a list of what could not be carried over |
| **Workspace** | Three interface designs, icon packs, themes, layout presets, remappable shortcuts, Photoshop, Clip Studio and Krita key presets, time-lapse |

Interface languages: English, Simplified Chinese, Japanese, Spanish.

| | |
| :---: | :---: |
| ![Clip Studio layout](./docs/images/05-clip-studio.webp) | ![Manga page](./docs/images/08-manga-studio.webp) |
| ![Brush Studio](./docs/images/06-brush-studio.webp) | ![Drawing together](./docs/images/09-collab.webp) |

## File formats

| | |
| --- | --- |
| Open | `.ink` `.psd` `.psb` `.clip` `.csp` `.lip` `.cmc` `.kra` `.krz` `.ora` `.procreate` `.sai` `.sai2` `.xcf` `.png` `.jpg` `.webp` `.gif` `.bmp` `.svg` `.tif` `.heic` `.avif` |
| Save | `.ink` `.psd` `.psb` `.clip` (raster layers of an opened file) `.png` `.jpg` `.webp` |
| Comic export | `.png` `.jpg` `.cbz` `.pdf` |
| Animation export | `.gif` `.apng` `.webm` `.mp4` `.mov` PNG sequence |
| Brushes | `.inkb` `.sut` `.sutg` `.abr` `.kpp` `.bundle` `.gbr` `.gih` `.brush` `.brushset` `.mokobrushes` `.myb` `.tpl` |
| Palettes | `.cls` `.png` `.swatches` `.aco` `.ase` `.gpl` `.kpl` `.act` |
| 3D models | `.glb` `.gltf` `.obj` `.fbx` |
| 3D poses | `.bvh` `.jsmp` |
| Fonts | `.ttf` `.otf` `.ttc` `.otc` |

## Building

Rust engine on `wgpu` ([`crates/ink-engine`](./crates/ink-engine)), React and TypeScript interface, Tauri v2.

Requires [Node.js 22+](https://nodejs.org/), [Rust stable](https://www.rust-lang.org/tools/install) and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

On Windows the build also needs `dxcompiler.dll` 1.8.2505 or newer. It is taken from the Windows SDK. If yours is older, download a [DirectX Shader Compiler release](https://github.com/microsoft/DirectXShaderCompiler/releases) and set `INK_DXC_DIR` to its `bin\x64` folder.

```bash
npm install
npm run tauri dev      # development
npm run tauri build    # installers and packages
```

```bash
npm test
cargo test --workspace
```

<details>
<summary>Ubuntu packages</summary>

```bash
sudo apt-get install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev patchelf pkg-config libssl-dev \
  libwayland-dev libxkbcommon-dev libvulkan-dev libxi-dev libxdo-dev libfuse2
```

</details>

## License

[GPL-3.0](./LICENSE). Copyright (c) 2026 Sora. Network use is described in [PRIVACY.md](./PRIVACY.md), signing of the Windows files in the [code signing policy](./CODE_SIGNING.md).

3D models:

- Mannequin, hands and heads: [MakeHuman](https://github.com/makehumancommunity/makehuman) base mesh and targets, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/).
- Skeleton: [BodyParts3D](https://dbarchive.biosciencedbc.jp/en/bodyparts3d/desc.html), © The Database Center for Life Science licensed under [CC Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). Changes: simplified, reshaped to fit the mannequin and attached to its joints.

Shader compiler (Windows):

- [DirectX Shader Compiler](https://github.com/microsoft/DirectXShaderCompiler) by Microsoft, [University of Illinois/NCSA Open Source License](https://github.com/microsoft/DirectXShaderCompiler/blob/main/LICENSE.TXT).

Files of other programs:

- [libmypaint](https://github.com/mypaint/libmypaint) by Martin Renold and contributors, ISC License. Changes: ported to Rust. It paints imported MyPaint brushes.
- [libsai](https://github.com/Wunkolo/libsai) by Wunkolo, MIT License. The structure of PaintTool SAI files comes from it.

Hand scanner:

- [MediaPipe](https://github.com/google-ai-edge/mediapipe) and its Hand Landmarker model by Google, [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Changes: the usage reports to Google are removed. It finds the points of your hand in the camera picture, on your computer, and generates nothing. The license texts come with the app in `licenses/mediapipe`.
