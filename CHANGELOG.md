# Changelog

## v2.5.0

### New
- 3D models can be painted right on the canvas with your own brushes: `Paint on Model` in the 3D bar or the `3D Layers` panel. It works on figures, heads, hands, primitives, and imported models, also ones without texture coordinates. The paint stays in place when you turn the camera, change the pose, or change the body. Turn the view with the right mouse button while you paint. Each model has its own paint layers with blending modes, opacity, and locks; the eraser brings back the model's own texture; `Symmetry` paints both sides in any pose; undo works as usual
- `3D Strokes` give brush strokes a volume of their own on a 3D model: hair, brows, cords, straps, and folds. They have light and cast shadows, follow the pose, and can be thin at the ends, flat or round, and drawn as many strands at once. The shape can still be changed after drawing with `Apply to Layer`
- `Save Painted Model` keeps a painted 3D model with all its layers in your 3D materials. The finished texture can be saved as `.png` and the whole model as `.glb` for other 3D programs
- Hand scanner: hold your hand in front of the camera, and the 3D hand takes its pose live. Open it with `Hand Scanner` on the `Hands` tab of a figure or a separate hand, press `Pause` when the pose is right, then `OK`. Either of your hands can pose either 3D hand. With `Both`, one hand poses both, and two hands pose one each; the timer button pauses when no hand is free for the mouse. It works offline, and the camera picture never leaves your computer
- The portable version for Windows is now truly portable: settings, brushes, and recovery files are kept in the `data` folder next to the program, so you can back up or move everything by copying one folder. On the first launch it offers to copy your existing data from `AppData`. To update, extract the new version over the old one
- Photoshop brushes (`.abr`) can be imported, from the oldest files to the newest: tips, shape and color dynamics, scattering, textures with all their modes, the second brush, wet edges, noise, and erasers and smudge tools saved in the file. Hardness, spacing, and textures were matched against Photoshop itself. Use `Import Brush` or drop the file on the Sub Tool list. Bristle and erodible tips keep one shape, and build-up while the pen stands still is not imported
- Krita brushes (`.kpp`, `.bundle`) can be imported and paint the way they do in Krita: its pixel and color smudge brush engines are built in, with sensors and their curves, textures, masked brushes, and erasers. GIMP brush tips (`.gbr`, `.gih`) work too. Use `Import Brush` or drop the file on the Sub Tool list. Brushes made with other Krita engines are skipped, and the import says which ones
- Procreate brushes (`.brush`, `.brushset`) can be imported and paint close to how they do in Procreate: shape, grain, taper, pressure and tilt, color changes, wet mixing, wet and burnt edges, and dual brushes. Use `Import Brush` or drop the file on the Sub Tool list. Tips and grains from Procreate's own library are not in the files, so brushes that need them get a round tip or no grain, and the brush says so. Metallic paint and luminance blending are not imported
- Files of other drawing programs open with their layers: Krita (`.kra`), Procreate (`.procreate`), PaintTool SAI (`.sai`, `.sai2`), GIMP (`.xcf`), and OpenRaster (`.ora`). Folders, masks, clipping, opacity, and blending modes stay, and so do Krita's adjustment layers and animation where InkStudio has the same. They are saved as `.ink`. If something has no counterpart, a message after opening names what looks different and on which layers. Dropped on an open picture, such a file becomes one layer
- `.tif`, `.heic`, and `.avif` pictures can be opened, including 16-bit, CMYK, and Photoshop's layered TIFF files
- Lines on vector layers can be reshaped after drawing and keep the texture of their brush. The new `Edit Lines` tool has `Line Points` to drag, add, and delete points or move whole lines, and brushes that bend, thicken, thin, fade, and smooth the lines you paint over. For selected lines you can also set the thickness, opacity, and color, or paint them with another brush. A shortcut for it can be set in `Preferences` -> `Shortcuts` -> `Tools`
- `New Vector Layer` in the `Layer` menu and in the menu beside the new layer button. Vector layers can be drawn on with any brush, and the lines look almost the same as on a raster layer. Move and Transform also move the lines, so they stay sharp when scaled and can be edited afterwards. The eraser can take away the touched part of a line, everything up to the next crossing, or the whole line: `On Vector Layers, Erase` in the eraser settings
- Palettes from Procreate (`.swatches`), Photoshop (`.aco`, `.act`), Adobe (`.ase`), GIMP (`.gpl`), and Krita (`.kpl`) can be imported as color sets
- Poses for the 3D figure can be loaded from files: motion recordings (`.bvh`), where you choose the frame, and JustSketchMe poses (`.jsmp`). Use `Import 3D Model or Pose` or drop the file on the canvas
- MyPaint brushes (`.myb`) can be imported and paint the way they do in MyPaint. Several files picked at once go into one group
- Brushes from Photoshop tool presets (`.tpl`) can be imported. Other tools in the file are skipped, and the import says which ones
- Brushes from Moko (`.mokobrushes`) can be imported and draw close to how they do in Moko, including oil paint and watercolor. Use `Import Brush` or drop the file on the Sub Tool list. Each Moko group becomes its own group, and importing the same file again replaces its brushes instead of adding copies
- 82 more brushes, all drawn for InkStudio. For drawing and painting: concept chalks, hard square, textured round, oil pastel, colored pencil, ballpoint pen, wax crayon, willow charcoal, painter's round, block-in flat, rough concept, torn gouache, dry bristle, wet oil, anime shading, hair, fur, marker, and grain airbrush. They paint with exactly the color you pick
- Brushes from version 1 are back: `Concept Chalk` (rebuilt), `Silky Portrait Round`, `Canvas Scumble`, `Atmospheric Grain`, and `Wet Finger Tip`
- Two new brush groups: `Watercolor` (round, sky wash, wet-in-wet, granulating pigment, dry, and ink wash) and `Texture` (halftone dots and lines, automatic cross-hatching, sponge, concrete, canvas, scratches, stipple, and ink splatter)
- The `Decoration` tool is back with 40 shaded brushes: grass, leaves, foliage, ferns, firs, flowers, roses, ivy, rocks, water, clouds, and stars; lace, ruffles, stitches, chains, pearls, rope, braids, zipper, knit, and fishnet; sparkles, magic dust, glow, petals, hearts, butterflies, bubbles, bokeh, smoke, flames, embers, lightning, snow, rain, feathers, and confetti. The main color is the shade and the sub color the light
- The moving outline around a selection can be hidden with `Ctrl+H`, `Select` -> `Show Selection Outline`, the selection tool options, or the eye button on the selection bar. The selection keeps working while its outline is hidden
- The mouse wheel over the frame numbers of the animation timeline moves between frames. Over the tracks it still scrolls the timeline
- Comic projects have a reading mode: `Read` in the `Pages` panel, `View` -> `Read Comic`, or `Ctrl+Shift+B` shows the pages on the whole screen as readers see them, trimmed, with page numbers and unsaved changes, without an export. Read them as a printed book with turning pages or as one long scroll
- 3D models in `.fbx` format can be imported, for example characters from Mixamo. Drop the file on the canvas or use `Import 3D Model`. Textures show if they are packed into the file
- Your own 3D models with a skeleton (`.fbx`, `.glb`, `.gltf`) can be posed right on the canvas by every joint, including fingers, tails, and wings. Animals and creatures can be posed too
- The 3D camera has its own controls: the `Camera` button on the 3D bar, or the `Camera` tab of the tool settings. Set the perspective from flat to strongly distorted with the lens slider or four ready lenses, and the model keeps its size. `Parallel` turns perspective off. There are ten angles, sliders for turning, height, tilt, and zoom, and `To Model` and `Show All` bring models into view without changing the angle. Save your own cameras and use them in any document
- 3D models can have a thin ink outline: `Outline` in the 3D tool options, or `3D Outline` on the `View` tab of the tool settings. It works on figures, hands, heads, bones, primitives, and your own models, follows the pose, and stays on the baked layer. Off by default
- The interface has a second design, `Old`: raised buttons, sunken fields, title bars, check boxes, and wide scrollbars like programs of the 2000s. Switch it in `Appearance Studio` or in `Preferences` -> `Appearance`. Each design remembers its own look, so you can go back and forth
- A third design, `Simplified`: larger text and rows, almost no borders, brush groups in a menu in the panel header, full brush names beside their strokes, and panel buttons that show when you point at the panel. The status bar, the size strip beside the canvas, and the brush size grid can be turned off right under the design choice
- Icon packs: `Line`, `Solid`, `Old Color`, and `Old Gray`. Any pack works with any design
- New looks `Old Beige`, `Old Silver`, `Simple Dark`, `Simple Gray`, and `Simple Light`, and an `Old` font. All looks work with all designs, dark ones too
- The `Color` panel has an OKLCH disc in the style of Munsell charts, with its own button beside the 3D sphere: hue around, saturation outwards, and a lightness bar. All hues on the disc look equally light, so you can change the hue and keep the value
- The built-in sub tool groups (`Pen`, `Sketch`, `Brush`, `Blend`, `Watercolor`, `Natural Paint`, `Texture`, `Eraser`, and `Imported`) can have keyboard shortcuts: right-click a group -> `Set Shortcut...`, or use `Preferences` -> `Shortcuts`. The shortcut opens the group with the brush you last used in it
- A `Move` tool (`V`): drag anywhere on the canvas to move the current layer, several selected layers, or a folder. With a selection it moves only the selected pixels. `Shift` keeps to a straight line, `Esc` puts everything back. Hold `V` to use it for a moment. Moved text can still be edited
- Rotating, zooming, and moving the canvas and resizing the brush by dragging can be put on any key: `Preferences` -> `Shortcuts` -> `Canvas View`, the commands marked `Hold`. Hold the key and drag. The `Photoshop` shortcut preset uses `R`, `Z`, and `H` for this, the `Clip Studio Paint` one `R` and `H`
- Zooming by dragging (`Ctrl+Space`, or your own key for `Zoom Canvas`) also works with a click: a click or a pen tap zooms in to the next step, such as 100%, right where you click. With `Alt` it zooms out
- `Quick Palette` shows brushes: the ones from the `Quick Brush Panel`, or the group of the current brush if nothing is pinned there. To open it with the right mouse button, set `Right Click` in `Preferences` -> `Modifier Keys`. The brushes can be turned off with `Edit` in the palette
- Icons can be made bigger without scaling the whole interface: `Preferences` -> `Appearance` -> `Icon Size`
- QuickShape is back: hold the pen still at the end of a stroke, and it turns into a clean line, arc, circle, ellipse, triangle, or rectangle painted with the same brush. Move the pen before lifting it to adjust the shape, with `Shift` and `Alt` for more control; `Esc` cancels. Turn it on with `QuickShape` in `Preferences`, next to the pen pressure setting
- `Clear Active Layer` can have its own keyboard shortcut in `Preferences` -> `Shortcuts`. It clears the whole layer even when there is a selection
- Every shape and tool mode has its own command and can have its own shortcut: line, rectangle, ellipse and the other shapes, `Enclose and Fill`, `Lasso Fill`, `Paint Unfilled Area`, and the types of `Gradient`, `Retouch`, and `Liquify`. Find them with `Ctrl+F` or in `Preferences` -> `Shortcuts` -> `Tools`
- `Solo / Isolate Layer` can have a shortcut, and it is in the `Layer` menu and in `Search Commands`. Press it again to bring the other layers back
- Menu items without a shortcut can get one in `Preferences` -> `Shortcuts` -> `Menu`: filters, layer masks, rulers, workspaces, and more. The key is then shown in the menu
- Auto Actions can be started with a shortcut or from `Search Commands`
- The cursor can be hidden for single brushes: `Hide cursor` under `Brush Tip` in the `Tool Property` panel, or in `Brush Studio`
- Linux: a package for Arch Linux and distributions based on it, `.pkg.tar.zst`. Download it and install it with `sudo pacman -U` and the file name. It does not update itself: install the new version the same way
- Composition guides over the canvas: `View` -> `Composition Guides`, or `Ctrl+;`. Choose the rule of thirds, the golden ratio, or a golden spiral that can start from any corner. They only help while you draw: they are not saved or exported. The crop guides of `Resize Canvas` have the golden spiral too
- Rulers that belong to a layer: radial, parallel, and concentric rulers, and horizontal and vertical guides. Add them with `Ruler` -> `Layer Rulers`, and strokes snap to them. They can apply to their layer, its folder, or all layers, and are moved, turned, and resized with handles on the canvas. Such rulers in Clip Studio files (`.clip`) are imported, together with the first perspective ruler. Curve rulers are not imported
- `Border Effect` in the `Layer` panel: an outline around a layer or a whole folder, with its width and color. Folders can have layer styles now too. The border effect in Clip Studio files (`.clip`) is imported, up to 100 px wide
- Sizes can be shown and typed in millimeters: choose the unit under `Units` in `Preferences` -> `Canvas`. It works for brush sizes, line widths, the cursor position, and the measures of shapes and gradients, and uses the resolution of the canvas. `12px` still means pixels when you type it
- `Quiet Panels` hides values and buttons that are shown twice, for example the size and opacity strip on the canvas while `Tool Property` shows the same. It is on in the `Clip Studio` workspace once you choose it, and can be switched in the `Window` menu
- A `Manga Grays` color set with black, white, and grays named by their ink density, from 5 to 90 percent
- Symmetry rulers that belong to a layer: `Ruler` -> `Symmetry Ruler of Layer`. Choose vertical, horizontal, quadrant, radial, or kaleidoscope, and from 2 to 16 lines, and move or turn it with its handles on the canvas. It can apply to its layer, its folder, or all layers, so every layer can have its own symmetry. Symmetry rulers in Clip Studio files (`.clip`) are imported too
- A cel of an animation can be made of several layers: select them in the `Layer` panel and choose `Make Cel from Selected Layers` in the right-click menu, in the `Animation` menu, or beside `+ Add Cel`. They go into one folder that shows on its frames, with onion skin, and can be duplicated and deleted as one cel. When you go to another cel, the layer with the same name is selected

### Improvements
- Moving the 3D camera or a 3D model by dragging keeps it right under the cursor at any zoom and with any lens
- Comic projects can have safety margins: turn on `Safety Margin` under `Print Guides` in the project settings and set the top, bottom, inside, and outside distances from the trim edge. The safe area is shown over the page, with the inside always at the binding, and is saved in your own presets
- The `Natural Paint` brushes are rebuilt to look like real paint: fine hairs, color streaks, thin paint that lets the canvas through, frayed ends, soft raised rims, and shadows that keep their color
- New brushes: `Smooth Thick Paint`, `Soft Sable Round`, and four blenders, `Soft Mop Blender`, `Fan Blender`, `Finger Smudge`, and `Knife Scraper`. `Matte Casein & Tempera` and `Gilded Trowel Knife` are gone, they were too close to `Velvet Gouache` and `Palette Knife`
- `Brush Studio` has three new sliders for bristle brushes: `Fine Hairs`, `Paint Body`, and `Paint Streaks`. Your own brushes start with them at 0, so the shape of their strokes stays the same
- `Brush Studio` has a new `Oil Stamp` render mode, and two new blend modes for the second brush: `Height (Linear)` and `Col Burn (Solid)`
- Mixed paint stays clear instead of turning almost black: blue and yellow give green, blue and red give violet
- Your changes to the built-in `Natural Paint` brushes are reset once, because the brushes under them are new
- The `Layer` panel leaves more room for layers: the buttons are in one bar, the layer count is gone, and search with its filters opens with the magnifier button
- Screentone, 3D, and adjustment layers are created from the arrow beside `New Layer`. They are no longer in the right-click menu of a layer
- Layers inside a locked group are now locked too: drawing, masks, filters, transforms, and layer settings no longer change them, and a dimmed lock marks them in the `Layer` panel. Drag a layer out of the group to edit it again. Locked layers and groups can still be reordered, hidden, and shown
- `Transform` and `Liquify` on an unlocked folder skip the locked layers inside it
- New, pasted, and duplicated layers no longer end up inside a locked group, they are placed right above it
- Editing tools show a "not allowed" cursor over the canvas when the current layer is locked
- Opacity, blend mode, name, and color label of a locked layer can no longer be changed until you unlock it. This includes the `Background` layer, which is locked by default
- The color panel now says when the canvas is monochrome or grayscale, so it is clear why a picked color turns black, white, or gray
- The hint over a key in the `Keyboard` view of `Preferences` -> `Shortcuts` is wide enough to show the full names of all its commands
- Auto Actions record more steps: deleting, renaming, hiding, clearing, and filling the layer, `Lock Transparent Pixels`, `Screentone`, `Layer Tint`, and tonal corrections
- Correction layers in Clip Studio files (`.clip`) are imported as adjustment layers, all nine kinds, with their masks and clipping. Before, they were left out and the colors looked different. A message after opening counts the ones that could not be taken over
- Every panel can be as narrow as 72 px, which leaves more room for the canvas on small screens
- `Color Sets` and `Color History` can show up to 20 colors in a row
- The page list of a comic project stays open when you choose another workspace
- The button for collaboration is back in the top bar. If you changed the buttons there yourself, they stay as they are
- The animation timeline fits the workspace: in a narrow window its buttons take more lines and its menus stay inside. Drag its top edge to make it higher or lower, and double-click the edge to reset it
- `Export` of animations says in plain words what each format is good for, and shows the length in seconds
- `Copy` and `Paste` are in the right-click menu of a layer. They take all selected layers and whole folders, so a drawing can be copied from one cel to another. A layer keeps its name in the new folder
- With the `Eraser`, the `Sub Tool` panel lists only erasers, and with the `Brush` only brushes, so you always see which eraser is in use. A group with both shows in both lists. The preview in `Tool Property` shows an eraser as a stroke cutting through gray
- Erasers in Clip Studio brush files (`.sut`, `.sutg`) are imported as erasers. Before, they painted. Import the ones you already have again to turn them into erasers, your adjustments to them stay

### Bug Fixes
- The `FOV` slider in the 3D tool options now changes the perspective, before it did nothing
- The perspective ruler taken from the 3D camera follows the model when it is seen straight from the front or side
- Filling an animation frame no longer leaves gaps along the lines of other frames. `Easy Fill Brush`, `Fill`, and the other fill tools, the magic wand, the eyedropper, and clone and heal now only see the cels shown on the current frame
- The portable version no longer offers to update itself through the installer, which set up a second copy. It now links to the download page. If you use the portable 2.4.1 or older, download the new ZIP yourself this time instead of pressing `Download & Install`
- Closing the last monochrome or grayscale canvas no longer leaves the color panels limited to black and white or gray
- Linux: a time-lapse of the app window no longer shows the canvas at half size and in the wrong place on monitors with 200% scale
- `Save New Preset` in `Brush Studio` no longer leaves your changes in the default brush you started from. The default brush gets its own texture and settings back, and the changes stay only in the new brush. If a default brush was already changed this way, use `Reset brush to default` in `Brush Studio`
- Linux: pinching with two fingers on a touchscreen zooms the canvas and no longer the whole interface, and undo and redo with a two or three finger tap work
- The side buttons of the pen follow their settings in `Preferences` -> `Modifier Keys` also when the tablet driver sends them as mouse clicks
- Scrolling through a long brush list no longer makes the brush you are using paint plain round dabs until you select it again
- The canvas no longer turns blurry when you stop moving it while zoomed in. This happened with the `CPU (Compatibility)` renderer
- Brush groups that don't fit in the `Sub Tool` panel can be reached without a mouse wheel: arrows at both ends of the row scroll it with a pen, finger, or mouse
- Linux: the canvas no longer flickers over the panels or leaves an empty dark area beside it when the system uses larger text or a font DPI other than 96
- Windows: the brush cursor shows over the canvas as soon as the mouse comes back from another window or monitor. Before, it stayed invisible until you clicked the canvas
- Hands, legs, and the head of imported 3D characters follow their handles. Before, many skeletons were recognized wrong, and dragging a foot or a hand moved the wrong part
- Brushes and erasers work while a 3D model is open. Before, strokes over or beside the model did not appear, and in an animation only an empty cel was added
- The first stroke on a new animation track is no longer lost. Before, it only added the cel, and you had to draw it again
- Sizes in the settings of a comic project are shown with two decimals. Before, they were rounded to one, so 328.98 mm turned into 329
- Oil paint no longer leaves gray marks after it is erased, cleared, or cut. Before, the relief of the paint stayed on the layer, kept casting shadows, and showed up again in blocks while you drew. Marks in files you already have disappear too
- Collaboration: text and vector layers that are locked or in a locked group are no longer empty for people who join the room, and clearing or deleting a layer reaches everyone even if it was locked in the meantime
- On grayscale and monochrome canvases the color you pick stays selected. Before, it was replaced with the closest color the canvas allows. The tools still draw with that closest color
- The stroke of a layer style no longer fills the whole view with its color on integrated graphics cards and 4K displays
- Changing a layer style now marks the picture as unsaved. Before, closing it lost the change without asking
- A copied folder is pasted with its layers. Before, it became one empty layer
- A copied layer is pasted where the `Layer` panel shows it, also in another folder
- A quick tap on the shortcut of a tool or brush no longer switches back to the previous tool when the interface is busy, for example with a large brush library

### Contributors
- @alexrayu (11 pull requests)
- @FMHemerli (5 pull requests)
- @gui-milky (1 pull request)

## v2.4.1

### New
- Added a `Bones` view for 3D figures, separate hands, and heads: switch between `Body` and `Bones` at the top of the figure settings to see the same pose as a skeleton. It follows the pose, fingers, and body sliders. The skull also follows the head, jaw, and chin sliders, and its jaw opens with `Open Mouth`. Made from BodyParts3D, © The Database Center for Life Science, CC BY 4.0
- Added tracks to the animation timeline: `+ Track` adds a row with its own drawings and frame lengths, so a character, effects, and a background can be animated separately without duplicating folders. Each track is a folder in the Layers panel, and their order there is the order they are drawn in. Click a track to edit it. Onion skin shows the drawings of the selected track
- Text can be rotated and stretched right in the text editor, without the Transform tool: drag the round handle to rotate (`Shift` snaps to 15°), drag the side and corner handles to stretch (`Shift` on a corner keeps proportions), and `Ctrl`+drag the top or bottom handle to slant. The text stays editable. Setting the word-wrap width is now `Ctrl`+drag on the right handle, and the corner handle no longer changes the font size
- Several brushes can be deleted at once: `Ctrl`+click brushes in the Sub Tool list, `Shift`+click to select everything in between, or choose `Select Several Brushes` in the brush menu, then click the trash can below the list
- The question before deleting brushes can be turned off, until restart or for good. It can be turned back on in the settings with `Confirm before deleting brushes`
- Added the `Walrus Manga` font to the `Text` tool and page numbers, in regular, italic, bold, and bold italic. It comes with the app, so nothing has to be installed. Japanese characters use the fonts of your system
- `Ctrl`+drag a corner in `Free Transform` to move just that corner and distort the picture, without switching to another mode first
- Added a `Delete Layer` shortcut, `Shift+Del` by default. You can change it in the keyboard shortcuts

### Improvements
- The first strokes after launch no longer freeze the canvas: their shaders are ready before you start drawing
- The first line with a newly picked brush starts smoothly, most noticeably with textured brushes like pencil and charcoal: its tip and paper are prepared when you select it
- Ink Studio starts faster on Windows: the graphics engine now loads while the windows are being created
- `engine.log` now shows how many milliseconds after launch each thing happened, and names any shader that made the canvas wait
- Drag the Sub Tool list with the mouse or pen to scroll it. To move a brush, hold `Ctrl` or `Alt` while dragging, or hold the pen or finger on it for a moment first
- GPU errors and details about the graphics card and its driver are now written to `engine.log`, so problems like a blank canvas are easier to track down. Repeated errors don't flood the file
- The floating `Quick Brush` panel is now hidden by default, turn it on with `Shift+B`. If you already use Ink Studio, it stays the way you left it
- The `Brush Size` panel can now be as narrow as a single column of sizes, which leaves more room for the canvas
- Layer and folder colors in Clip Studio files (`.clip`) are now imported as the nearest color label, and reference layers stay reference layers
- While you drag a layer, the drop line is now indented to show which folder it will land in. Drop it at the bottom edge of the last layer in a folder to move it out of the folder
- The `Navigator` no longer tints the art red inside the view frame, only the frame itself is drawn
- `Layer Style` now shows stroke, drop shadow, and outer glow on the canvas while you change them. `Cancel` brings the layer back, and the dialog no longer darkens the canvas
- The handles of manga panels are bigger and easier to grab
- The selection tools share one `Selection` button in the `Tool` panel. It brings back the one you used last, and you switch between them in `Tool Property` or with the same shortcuts as before

### Bug Fixes
- `Enclose and Fill` and `Paint Unfilled Area` no longer paint outside of round and slanted lines when `Close Gap` is on, and no longer leave a light seam between the line and the fill
- Thin straight lines, like quick hatching, no longer swerve to the side at the tip when you lift the pen
- If the tablet driver (WinTab) refuses to start at launch, Ink Studio now keeps trying instead of staying on Windows Ink, where thin lines came out less even
- The canvas grid no longer draws over palettes that pop out of a collapsed dock. Rulers and the size and opacity slider no longer cover them either
- Locked layers, layers in locked folders, and folders with locked layers inside can no longer be deleted, and neither can their masks. The message now says whether the layer or the group is locked
- Dropping a layer below an open folder no longer puts it between the folder and its layers in the list
- Rotated text in Clip Studio files no longer comes in too low on the page

### Contributors
- @alexrayu (4 pull requests)
- @gui-milky (2 pull requests)

## v2.4.0

### New
- Added the `Easy Fill Brush`, next to `Fill` in the toolbar: drag it over the lineart, and every area the stroke crosses is filled up to its outline when you release. The areas light up with a contour while you are still drawing, so you see exactly what is going to be filled. It fills hatching and texture lines inside an area without leaving holes, closes small gaps in the lineart, and recolors areas that are already painted. Small details you have already painted in another color keep it when you fill around them. It can follow the reference layer, all layers, or the active layer
- Added `Merge Selected Layers`: select several layers or folders and press `Ctrl+E`, or use the right-click menu or the `Layer` menu, to merge them into one layer at once. It takes the place of the topmost one and keeps its name. Masks, clipping, screentones, and layer styles become part of its pixels, vector and text layers turn into raster, hidden layers are left as they are, and one undo brings everything back
- Added comic projects: `File` -> `New Comic Project...` creates a folder with one `.ink` file per page, with presets for manga, doujinshi, US comics, albums, and webtoons that set the paper size, resolution, color mode, and binding. The new `Pages` panel shows single or facing pages, where you can add, duplicate, remove, and drag pages into a new order. `Ctrl+PageUp` and `Ctrl+PageDown` open the previous and next page. Desktop app only
- Added your own presets for comic projects: save the paper size, print guides, resolution, tone, and binding under a name in `New Comic Project`, and export or import them as a file to share with others
- Added two-page spreads for comic projects: `Combine Facing Pages` in the `Pages` panel joins two pages into one canvas, with the layers of each page in a folder, and `Split Spread` turns them into two pages again
- Added `Project Settings` for comic projects: change the paper size, print guides, and binding later, and the existing pages are fitted to them. The files from before are kept in the `removed` folder of the project
- Added print guides for comic projects: bleed, trim, and inner frame are shown over the page and are never part of the artwork
- Added `File` -> `Export Pages...` for comic projects: export all pages, the selected ones, or a range like `1-4, 7` as PNG or JPEG images in a new folder, as one CBZ, or as one PDF. Projects with print guides can be cropped to the bleed or trim size. It needs a supported graphics card, and pages with an animation can't be exported yet
- Added `File` -> `Page Numbers...` for comic projects: choose the first number, the page it starts on, the font, size, color, outline, and position. Numbers follow the page order and the outer or inner edge of the book, and a spread gets one on each half. They are shown over the page and drawn on export, and your page files stay unchanged
- Clip Studio Paint multi-page works (`.cmc`) now open as comic projects, with their page order, spreads, binding, paper size, and print sizes. They are converted into a new project, and the original files are only read. Page number settings are not taken over
- `Ctrl+S` on an opened Clip Studio file (`.clip`) now saves what you drew on its raster layers back into the same file, and everything else in it stays as it was. The file from before is kept next to it as `.clip.bak`. Changes that can't be stored there, such as new layers, are refused with the reason, and you can save an `.ink` copy instead. Desktop app only
- Added your own fonts for the `Text` tool without installing them: click the button next to the font list and add `.ttf`, `.otf`, `.ttc`, or `.otc` files. Ink Studio keeps its own copies until you remove them. They are not sent to others in a room or saved inside `.ink` files. Desktop app only
- Added sound to the animation timeline: put audio files on it with `+ Sound`, see their waveforms, drag them to move, drag their edges to trim, and set the volume or mute each one. `Match Length` ends the animation together with the sound. Sounds are saved inside the `.ink` file, up to 32 per animation, each up to 15 minutes and 200 MB
- Added an animation `Camera` that moves, zooms, and rotates the picture between keys. Drag its frame right on the canvas, look through it to see the final picture, and choose the size of the exported picture
- Added `Motion` for layers and folders: move, scale, and rotate them between keys instead of redrawing every frame. You can move the point they turn around, and a folder takes everything inside along. Click a moving drawing on the canvas to select it
- Camera and motion keys have easing: `Linear`, `Ease in`, `Ease out`, `Ease in and out`, or `Hold, then jump`. Hold `Shift` while rotating to snap to 15° steps
- Added `Symbol`: give a layer or folder several drawings, like mouth shapes or hands, and choose which one shows from each frame on. Together with `Motion` and nested folders you can build rigs
- Added MP4 export for animations, on systems that have an encoder for it
- Added MOV export (ProRes 4444) with transparency and sound, for Premiere and other video editors
- Animations now export with sound: inside WebM, MP4, and MOV, or as an `audio.wav` next to a PNG sequence
- Added `Motion Blur` to animation export, which blurs layers and the camera while they move between keys
- Added a `Transparent background` option to animation export
- Added timeline zoom with a slider or `Ctrl+wheel`
- Cels can now be renamed with a double-click or from the right-click menu
- Added a `Keep cels in a folder` option, so cels no longer fill up the layer list. It is off by default
- Added a `New cel when drawing on an empty frame` option, so you can turn automatic cels off
- Added two workspace layouts for animators: `Animate Studio`, in the style of Adobe Animate, and `Toonz Studio`, in the style of OpenToonz
- Added five new adjustment layers: `Brightness/Contrast`, `Hue/Saturation/Luminosity`, `Posterization`, `Reverse Gradient`, and `Binarization`
- Speech balloons in Clip Studio files (`.clip`) are now imported together with their tails, line width, and colors, with the text inside. The outline of a balloon can't be edited yet
- Clip Studio layers with a tone now open with the same dot shape, frequency, angle, and density instead of plain gray. Dot position, posterization, and tones on folders are not read yet
- The `Density` of a tone can now follow the color of the image, its brightness, or a value you set. With color, the space between the dots is white like in Clip Studio, and with brightness the layers below show through
- Added `Posterization` for tones, which turns shading into a few flat steps of density that you can move and change
- Added `Move tone pattern` for tones: drag the dots right on the canvas while the drawing stays in place
- Added `View` -> `Show Tone Area`, which highlights where tones are, for the selected tone or all of them. It is never part of the exported picture
- Added `Combine with a tone of the same settings` to `Simple Tone Settings`: with a selection, the tone is added to a matching tone layer instead of making a new one
- The second brush of a dual brush can now have its own paper texture and anti-aliasing, and can blend its color into the stroke. These settings come from imported Clip Studio brushes
- Added the `Add (Glow)` and `Color Dodge` blend modes for dual brushes, and `Height (Linear)`, `Color Dodge`, and `Hard Mix` for paper textures
- Added the `Studio Grey` look: medium grey panels with clear edges and solid blue-grey selections. `Ink Noir` stays the default
- Added `File` -> `Import from Clip Studio...`, which brings in all your Clip Studio Paint brushes at once instead of one exported file at a time. On Windows it finds the installation by itself, and on every system you can pick a folder or a file. You choose which groups to import, and brushes you already have stay as they are unless you turn on `Replace brushes that are already there`. Clip Studio's own files are only read. Desktop app only
- `Import from Clip Studio...` also brings in the fonts you added inside Clip Studio Paint, together with the brushes or on their own. You choose which font families to import, and fonts that Ink Studio or your computer already has are marked. Fonts on network drives have to be copied to your computer first
- Added `Selection Mode` buttons for Marquee, Lasso, and Magic Wand, in `Tool Property` and the tool options bar: start a new selection, add to it, subtract from it, or intersect with it, without holding any keys. Shift, Alt, and Shift+Alt still switch the mode while you hold them
- Added a 3D mannequin and separate hands. Change the gender, age, muscle, and weight of the body with sliders, then pose it by dragging the limbs, turning single joints, or bending the fingers
- Elbows and knees of the 3D mannequin no longer bend backwards or sideways, both when you turn a joint and when you drag a hand or foot. `Mirror Pose` swaps the left and right sides of a pose, fingers included
- Added male and female 3D heads with a fully adjustable face: over 100 sliders for the head shape, eyebrows, eyes, nose, mouth, cheeks, jaw, ears, neck, and expression. Eyes, eyebrows, cheeks, and ears can be changed on both sides or one at a time, and the neck and head can be turned by hand. The two heads made of planes are still in `3D Materials`
- The settings of 3D figures are in tabs with icons: `Pose`, `Body`, `Face`, and `Hands`. Click a part of a 3D head to open its sliders, pick a face shape by its picture, and drag the pupil to choose where the eyes look. The main sliders come first and the rest are under `Fine-Tuning`; most sliders show what their ends mean, and a double-click resets any of them. `All Fingers` closes a hand into a fist with one slider
- Added your own 3D presets: `Save as Preset...` in the model settings keeps a pose, a hand, a body shape, a face, an expression, or the whole model in `My Presets` of the `3D Materials` panel. Drag a preset onto a model to change it, or onto an empty spot to add a new model with it. A hand pose fits both hands
- Added the `3D Materials` panel with bodies, hands, heads, simple shapes, and the models you import: drag one onto the canvas, or double-click it
- The 3D stage can now hold several models at once. The new `3D Layers` panel lists them, so you can select, hide, rename, duplicate, or delete each one

### Improvements
- Animations can now be up to 3600 frames long instead of 240
- Animation playback now keeps its real speed: when frames can't be drawn in time, they are skipped instead of slowing the animation down
- Animated GIFs now keep their exact colors when a frame has few enough of them, and get a much closer palette when it has more. They are properly compressed too, so files are smaller
- `Pigment` color blending now works with every brush on raster layers, not only with brushes that mix color. If you want the plain look back, switch `Color Blending` to `Regular`
- Imported Clip Studio brushes now look much closer to the original: opacity, density, spacing, textured tips, paper textures, color changes, and dual brushes follow Clip Studio's rules. Import your brushes again to get this
- More dual brush settings are now read from Clip Studio 5 brushes, including size, spacing, angle, density, and pen pressure
- Marquee, Lasso, and Magic Wand now show a small badge on the cursor while you hold Shift, Alt, or Shift+Alt, so you can see whether you are adding to the selection, subtracting from it, or intersecting with it
- Correction layers in Clip Studio files, such as tone curves, are now left out with a message that says how many are missing. Before, they came in as white layers and could cover the whole page
- Clip Studio files larger than 20000 px per side now show a clear message instead of opening cut off and broken
- When a Clip Studio brush can't be imported, the message now says why
- Error messages while opening files now wait for each other instead of replacing the one you are reading
- The CPU compatibility mode now draws folder masks, blend modes, opacity, and clipping the same way as the graphics card, and layer previews show adjustment layers
- Macs with Apple Silicon and more than 8 GB of memory now get a larger graphics cache in the recommended settings
- The adjustment layer window now fits on small screens, with its buttons always in reach
- Screentones now follow Clip Studio's rules: every dot is repeated pixel for pixel, circles turn into round white holes above 50% density, and colors get the same density as there. Dots in your older files stay in place, but dark circle tones and tones on colored paint can look a little different
- Tone settings now have a list of common frequencies and angles from 0 to 359°
- Saved `.ink` files are now noticeably smaller, often by about a third. Saving very large pages takes a little longer, and older versions can still open the files
- `Stabilization` is now right below `Size` and `Opacity` in `Tool Property` instead of inside a closed section. Its slider in the tool options bar now ends at 50, because higher values never had any effect
- Deleting and exporting a brush is now only in its menu (`...` or right-click), so you can't hit the delete button by accident while picking a brush. The menu also opens beside the pointer and stays inside the window
- File previews now show comic frames with their clipping, fill, and border
- Thumbnails in the `Pages` panel can now be made smaller or larger with two buttons or `Ctrl+wheel`, and small ones sit side by side
- The list of recent files now shows a comic project once instead of all its pages. Pages you starred stay in the list
- The font list now marks a font that is not on this computer as `(missing)`, and text in such a font keeps its look when you resize the canvas
- Shortcuts you set yourself now win over default ones with the same keys
- Panels are easier to move: drag them by the empty part of their header with a mouse or pen, not only by the tab, and drop them in a wider area beside the docks to make a new column. Tabs can now be dragged by touch too
- The brush list now shows more brushes at once: group tabs are in one scrolling row instead of two or three, and rows and tiles take less space. There is now a single `New Group` button, which you can also drop a brush on
- Added `Delete Group and Brushes` to the menu of a brush group, and `Delete All Imported Brushes` to a new menu on `Imported`, both with a single confirmation. Deleting only the group still keeps its brushes, and the message now says that they move to `Imported`
- The `Clip Studio` workspace layout now has the color panels below the brushes, like in Clip Studio Paint, so the layers get much more room. `Brush Size` is now a tab next to `Tool Property`. Choose the layout again to get the new one
- Drawing together now keeps everyone's work when several people draw in the same place of the same layer at the same moment: the strokes are combined instead of the last one replacing the others. Everyone in the room needs this version for it
- What you draw while the connection is down is now sent to the others after reconnecting, together with your changes to layers, layer masks, rulers, and the animation
- Several people can now paint on the same layer mask at the same time: their changes are combined instead of the last one replacing the others
- After a lost connection, InkStudio now keeps trying to return to the room until you leave it, instead of giving up after 12 attempts
- A connection that stopped responding is now noticed and restored by itself
- With the 3D tool active, `Delete` and `Backspace` now remove the selected 3D model instead of clearing the layer, and undo brings it back
- Removed the 3D pose presets. Poses are now made by hand

### Bug Fixes
- Fixed strokes on vector layers being erased by the next stroke after saving and reopening a file, or after a crash. Files saved in older versions don't contain these strokes, so they are still affected
- Fixed undo and `Clear Canvas` bringing old strokes back on vector layers
- Fixed square blocks of a layer showing with the mask of another layer on large pages with many masks
- Fixed exported pictures sometimes coming out blank on pages with many masks
- Fixed `.sutg` brush packs from Clip Studio 5 not importing
- Fixed paper textures of some Clip Studio brushes having no effect
- Fixed only the first text of a Clip Studio text layer being imported, and balloon text landing in the top left corner of the page
- Fixed panels of moved frame folders in Clip Studio files opening in the wrong place, and frame borders being too thin and always black
- Fixed layers inside nested folders coming out empty when a comic frame is divided in two
- Fixed the app switching to the slower CPU mode after it was closed once before the canvas appeared. It now takes two failed starts in a row
- Improved the interface rendering on Linux with NVIDIA cards, which should fix closed dialogs and dragged panels staying printed over the canvas
- Fixed Shift, Alt, and Shift+Alt picking a color or resizing the brush instead of changing the selection while Marquee, Lasso, or Magic Wand is active
- Fixed not being able to stay on another layer while working on an animation, because the timeline kept switching back to the cel
- Fixed cel lengths getting lost when the timeline was turned off, saved, and turned on again
- Fixed the frame count of an animation changing while you are still typing it
- Fixed exported videos running longer or shorter than the animation, and GIFs drifting from its real length
- Fixed the `Navigator` not refreshing after clearing the graphics cache
- Fixed the `Text` tool on Windows showing only the built-in fonts. It now lists the fonts installed on your computer, including the ones installed only for your user
- Fixed a layer with a screentone, layer color, or gray or monochrome expression color losing that look while being transformed, so a screentone layer could turn solid black
- Fixed changes to tone settings in the layer panel not being undoable
- Fixed undoing a text edit removing the new drawing without bringing the old text back. Text and drawing are now one undo step
- Fixed undoing `Rasterize Layer` not bringing the text or vector strokes of the layer back
- Fixed a hole in the artwork when a file was saved or exported, or recovered after a crash, while a selection was being moved
- Fixed text, vector strokes, and comic frames staying at their old place after resizing or cropping the canvas. They now move and scale together with the pixels, and one undo brings everything back
- Fixed a saved or closed file sometimes coming back as a crashed session
- Fixed text you were still editing getting lost when you switched to another tool, opened another text, or started a transform
- Fixed changes to layers, such as renaming or adding one, getting lost while an image was being pasted or imported, and the new layer sometimes disappearing
- Fixed some imported Clip Studio brushes getting a plain round tip instead of their own. Import these brushes again to get the right tip
- Fixed the brush list staying empty after the last brush in `Imported` was deleted
- Fixed previews of spray brushes with large particles showing as a solid gray box in the brush list
- Fixed the `Tool Options Bar` and the `Tool Property` panel showing different ranges and options for the same setting, such as the Magic Wand tolerance, its `Ref` mode, and brush sizes. The bar now also has `Contract` for selections
- Fixed another participant's stroke disappearing when you finished or undid your own stroke in the same place, or while you were using `Transform`, `Liquify`, or a retouch tool on that layer. Their finished strokes now stay visible over the layer while you use these tools
- Fixed parts of the picture disappearing for a participant whose connection had fallen far behind
- Fixed participants being disconnected from a room for drawing too fast
- Fixed a participant sometimes being shown as gone right after reconnecting
- Fixed a layer mask that one person deleted still hiding parts of the picture for the others
- Fixed bits of the old picture staying along the edges of a stroke when one person moved a layer while another was drawing on it

### Contributors
- @alexrayu (30 pull requests)
- @gui-milky (2 pull requests)

## v2.3.0

### New
- Ink Studio now runs on macOS (beta), available as a `.dmg` for Macs with Apple Silicon (M1 or newer) and macOS 12 or later. Intel Macs are not supported. It draws with Metal, so there is no CPU mode on Mac
- On macOS, drawing tablets work with pen pressure, tilt, rotation, and the eraser end, and you can pan and pinch zoom on the trackpad
- On macOS you also get the native menu bar, `Cmd` shortcuts shown everywhere in the app, native file dialogs, your installed system fonts in the `Text` tool, collab invite links, and `.ink` / `.inkb` file associations
- The macOS beta is not notarized by Apple yet, so macOS blocks it the first time. After moving it to Applications, run `xattr -cr "/Applications/Ink Studio.app"` once in Terminal. New versions show a link to GitHub Releases instead of installing themselves
- Added 11 new filters to the `Filter` menu: `Sharpen`, `HSV/HSL Adjustment` (with separate settings for reds, yellows, greens, cyans, blues, and magentas, plus `Colorize`), `Auto Contrast`, `Desaturate`, `Color to Alpha`, `Halftone` (one color, artwork colors, or CMYK print), `Oil Paint`, `Pixelize`, `Reduce Colors`, `Edge Detection`, and `Emboss`
- `Tone Curves`, `Gradient Map`, and `Color Balance` can now be applied straight to a layer from `Filter` -> `Color Adjustments`, without creating an adjustment layer
- Filters now show a live preview on the canvas while you change their settings, and their window can be dragged out of the way
- Added everyday brushes: `Soft Airbrush`, `Hard Round`, `Soft Round`, and `Flat Color / Cel Shading` in the `Brush` section, `Maru Pen`, `Monoline Fineliner`, and `Fude Brush Pen` in the `Pen` section, and a texture-free `Simple Blender` in the `Blend` section
- Added a new `Eraser` section with three erasers: `Hard Eraser`, `Soft Eraser`, and `Kneaded Eraser`, which lightens pencil a little with every pass. Each one keeps its own settings, and the `Eraser` tool remembers the last one you used
- You can now save your own eraser presets from `Brush Studio`
- You can now import Clip Studio tool groups (`.sutg`): every brush in the pack lands in its own sub tool group
- Saved brush tips can now be renamed: hover a tip in the `Tip` tab of Brush Studio and click the pencil
- Added an `Edit` mode to the `Frame` tool: click a comic panel, then drag its corners, edges, or inside. Neighboring panels follow, so the gutter stays the same, and the yellow triangles extend a panel to the next one or to the page edge. You can also change its border width, border color, and fill, or delete it
- Hold `Shift` while dividing a comic frame to keep the dividing line straight, in 15° steps
- Added `Tate-chu-yoko` (縦中横) for vertical text: short runs of digits, letters, or `!?` sit side by side in one cell. You can choose how many characters to combine, or turn it off
- Text layers in Clip Studio files (`.clip`) now open as editable text with their position, size, and font. The text color is not read yet, so text turns black once you edit it
- Clip Studio frame border folders that were saved without an image of their panels now open as editable frame folders
- Added shortcut presets in `Preferences`: switch to `Photoshop`, `Clip Studio Paint`, or `Krita` keys in one click, or save your own. Presets and exported files also include modifier keys and the mouse wheel
- Layer masks can now be made from a selection: select an area and add a mask, and only that area stays visible. `Alt+click` the mask button, or use `Add Inverted Layer Mask`, to hide it instead
- You can now choose which buttons show on the right side of the top bar, under `Right Side Buttons` in the `Customize Command Bar` menu
- Added a `Canvas Drop Shadow` setting in `Preferences`, off by default

### Improvements
- `Tool Property` now has the settings that were only in the tool options bar, so you can keep the bar hidden: `Source` and `Area` for the `Eyedropper`, `Opacity` for bucket fill, `Erase Ink` for brushes, `Lasso Erase` for the `Eraser`, `Free Transform`, brush sizes up to 1000 px, and your installed system fonts for `Text`
- `Delete` and `Backspace` with nothing selected now clear the layer instead of deleting it
- While a transform is active, the rest of the interface is locked so you can't switch tools by accident, and the tool options bar shows `Apply` and `Cancel`. Undo, zoom, rotate, and flip still work
- With a layer mask selected, deleting, deleting outside, and filling a selection now change the mask instead of the picture
- Dividing a comic frame now gives each half its own frame folder by default. To keep both panels in one folder, pick `Divide Frame Border (Same Folder)` in `Tool Property`
- `Lasso` selection, `Lasso Fill`, and `Lasso Erase` now follow fast pen strokes smoothly instead of cutting corners, also when zoomed in, and the `Lasso` selection no longer drags a straight line back to its starting point while you draw
- The `Lasso Fill` preview now matches the opacity of the layer, so it no longer hides the lineart you are tracing
- `Selection Pen` and `Selection Eraser` now show the moving outline while you are still drawing
- The expand, contract, and feather selection buttons now ask how many pixels to use instead of always applying 5 px
- The `Filter` menu is now grouped into `Color Adjustments`, `Blur`, `Sharpen`, `Artistic`, and `Edges & Relief`
- Textured brushes now have smooth edges at any angle, and flattened tips stay sharp instead of turning blurry. Ribbon brushes have smooth sides, closed corners, and soft ends
- Layer masks now look smooth when you zoom out, without jagged or shimmering edges
- Brush names in the `Sub Tool` list are bigger and no longer cut off, with the stroke preview below the name. Small windows switch to compact rows
- Brush previews now follow the theme color, so they are easy to see on light themes too
- The top bar is simpler by default: `Save`, `Undo`, `Redo`, and `Flip Horizontal`. A command bar you customized stays as it was, and the other right side buttons can be turned back on in `Customize Command Bar`. `Collaborative Session` can now also be opened from the `Window` menu
- Removed the thin dark border and the shadow around the canvas, so the edges of your artwork are easier to judge
- Quick P2P rooms are now safer: nobody can find and enter your room without the full code or link, and guests check that the host is real. Because of this, everyone in a Quick P2P room needs version 2.3.0 or newer
- The shortcut list in `Preferences` no longer shows every brush: sub tools without a shortcut are tucked behind a button
- The `Icons` color in `Appearance Studio` now really changes toolbar and panel icons, and dialog icons have their own `Dialog Icons` color
- More of the app is now translated into Spanish and Japanese, including messages, import warnings, collab notices, new layer and folder names, and the 3D Studio

### Bug Fixes
- Fixed pen pressure disappearing in the middle of a session with Wintab, for example after switching to another app, and tablets plugged in after launch having no pressure until a restart
- Fixed wrong pen pressure or tilt with Wintab when several tablets are connected, or when the tablet has no tilt
- Fixed a palm resting on a touchscreen moving the canvas or triggering undo while you draw with a pen
- Fixed faint square tints appearing around strokes, and staying in the layer, on Intel graphics
- Fixed undoing a moved selection leaving a cloned copy of its pixels
- Fixed not being able to draw on the canvas while a panel popover was open
- Fixed creating and dividing comic frames not being undoable
- Fixed dividing a comic frame only working on the selected frame folder, even when the line was drawn across another one
- Fixed the `Vert Gutter` and `Horiz Gutter` sliders doing nothing when dividing a comic frame
- Fixed layers inside nested folders missing from the second panel after dividing a frame into 2 folders
- Fixed thin comic frame borders disappearing when zoomed out
- Fixed some Clip Studio pages opening blank because the contents of their frame border folders were hidden
- Fixed commas and full stops sitting in the wrong place in vertical text, and the middle dot (`・`) being off center
- Fixed `Unsharp Mask` having almost no visible effect
- Fixed gradients not drawing after picking some `Repeat` or blend mode options in the tool options bar
- Fixed the `R`, `G`, and `B` channel buttons in `Level Correction` being ignored
- Fixed raising the saturation in `Hue/Saturation/Luminosity` tinting grays red
- Fixed the rest of the layer disappearing while previewing a tonal correction inside a selection
- Fixed the `Brush Name` field in Brush Studio resetting while you type or paste, so only the first letter could be entered
- Fixed deleted brushes sometimes coming back
- Fixed the workspace and customize menus in the top bar getting cut off
- Fixed document tabs being partly covered by the canvas area
- Fixed Quick P2P rooms not working on Linux
- Fixed menus, panels, and brush previews leaving trails and ghost copies over the canvas on Linux
- Fixed blank or flickering windows with the `AppImage` on NVIDIA cards under Wayland

### Other
- Removed the two full-body Asaro models from the 3D Studio, which makes the app about 26 MB smaller. The male and female heads are still there

## v2.2.0

### New
- Ink Studio now runs on Linux (64-bit), available as `.deb`, `.rpm`, and `AppImage` packages. It works on both Wayland and X11, draws with Vulkan, and falls back to CPU mode on graphics cards that can't run it
- On Linux, drawing tablets work with pen pressure, tilt, rotation, barrel buttons, and the eraser end, and you can use a touchscreen, or pan and pinch zoom on a touchpad
- On Linux you also get native file dialogs, your installed system fonts in the `Text` tool, collab invite links, Timelapse recording (needs `ffmpeg`), and `.ink` / `.inkb` file associations with the `.deb` and `.rpm` packages
- On Linux, the `AppImage` updates itself, while `.deb` and `.rpm` installs show a link to the new version on GitHub Releases
- Added an `Interface Renderer (WebKit)` setting in `Preferences` -> `Performance` on Linux, which can fix a blank or flickering window on NVIDIA cards under Wayland
- Line art brushes whose size follows pen pressure now start and end in a natural sharp point, with no blob where the pen touches down and no blunt cap where it lifts. Brushes with their own `Starting` / `Ending` taper keep using theirs
- Collaborators' strokes now appear live while they are still drawing them, with their brush tip, size, opacity, eraser, and symmetry, on the correct layer, and turn into the final stroke without a flash
- Added `Lasso Erase`: draw a freehand shape to erase everything inside it. Find it in the `Fill` tool methods, from the `Eraser` tool options, or give it your own shortcut
- You can now use `Brush Studio` with the `Eraser`
- Added `Alt + Space + Drag` as its own combination you can assign in `Preferences` -> `Modifier Keys`
- Added `Fit` and `Fill` buttons to `Free Transform` to fit an image inside the canvas or cover it in one click, plus a live readout of its size in pixels
- Added custom `Layer Tint` swatches: save your favorite `Main` / `Sub` color pairs and apply them in one click, with blue and red animation presets included
- The button bar in the `Layer` panel can now be moved to the top or back to the bottom (with its new button, or by right-clicking the bar)
- `Quick Access` can now hold panels and menu commands as well as tools, commands, and brushes, and has a new search box
- Added more tools to `Quick Access` (`Gradient`, `Retouch / Blend`, `Pen / Vector`, `Selection Eraser`, `Object`, and `3D`)
- Added a `Symmetry Ruler` button that you can put on the top command bar or in `Quick Access` to turn symmetry on and off
- If a broken graphics driver crashes Ink Studio while it is starting, the next launch now opens in CPU mode with a notice that explains what doesn't work there, and a `Try Graphics Card Again & Restart` button

### Improvements
- Stroke ends now follow the way you actually release the pen, including with stabilization on, so lines no longer stop blunt with a hair-thin tail behind them
- With stabilization on, line width now matches the pressure you used at that exact spot instead of running ahead of the line
- Lifting the pen no longer visibly reshapes the line you were just looking at, and if you rest the pen before lifting, the end stays exactly as drawn
- Dropping, importing, or pasting an image from outside the app now opens `Free Transform` on it right away
- The selection toolbar and the 3D toolbar can now be dragged anywhere on screen
- The 3D toolbar now sits at the bottom of the screen, and its popups open up or down depending on where you put it
- Selection tools now have their own high contrast cursors that stay visible on light, dark, and gray artwork, and each one shows which tool you're using
- The selection outline is easier to see while you are drawing it
- The eraser now has `Brush Studio` and pressure settings within reach from the tool options and `Tool Property`
- Brush blend mode can now be changed right from `Tool Property`
- Added an `Anti-Alias` toggle for `Lasso Fill` and `Lasso Erase`
- Exporting and saving PNG, JPEG, and WebP images now uses much less memory, because files are written straight to disk
- The top bar now fits better in narrow windows
- `Copy Diagnostics` now also includes the log from the previous launch, so a crash can still be tracked down after restarting
- Spanish and Japanese translations for the new features, plus many older buttons and messages that were still in English

### Bug Fixes
- Fixed fast curved lines (like a quickly drawn `3`) sometimes getting little ink bumps or hooks, while real sharp corners still stay sharp
- Fixed the `Transform` button on the selection toolbar, tool options bar, and `Tool Property` not starting a transform
- Fixed transforming a whole layer cutting off everything outside the canvas, including large imported images
- Fixed pixels copied or cut from the selection toolbar not being pasted by `Ctrl+V`
- Fixed pasting a copied layer into another document not bringing its pixels along
- Fixed selections being invisible in CPU mode: the moving outline and the preview of floating pixels now show
- Fixed custom brushes not remembering their blend mode
- Fixed the eraser losing its custom tip or texture after switching tools
- Fixed the layer right-click menu being hidden behind the next panel column or running off the window
- Fixed the layer color label popup getting cut off at the panel edge
- Fixed the mouse wheel zooming the canvas instead of scrolling popups like the `Quick Palette` editor, which now also stays inside the window
- Fixed size and opacity tooltips on the floating brush bar sometimes staying on screen after switching to another app
- Fixed `Alt+Space` opening the Windows window menu
- Fixed collab undo and redo not always reaching everyone, especially on areas that were empty before
- Fixed `Ctrl+Z` in a collab session wiping what other people had painted over your stroke. Their pixels are now kept, and you get a notice
- Fixed fills, shapes, gradients, filters, Liquify, transforms, selection edits, layer merges, and background color changes not syncing properly to other people
- Fixed strokes or layers sometimes going missing for people who had just joined a session
- Fixed cleared or deleted content sometimes coming back on other people's screens
- Fixed symmetry and diagonal strokes sometimes erasing other people's paint
- Fixed partial layer mask changes erasing the whole mask for collaborators
- Fixed `Clear Canvas` from the menu not syncing to other people
- Fixed grayscale and monochrome canvases not syncing correctly in collab
- Fixed viewers, and people without access to a locked layer, being able to change their own copy of the canvas and drift out of sync. They now see a message instead

### Other
- Removed the `3D Reference Stage` start card. Import models and create primitives from the 3D toolbar
- The installers no longer include an extra developer tool (`sut_inspect`) next to the app

## v2.1.0

### New
- Added a new CPU compatibility renderer: PCs that can't run the graphics engine (older Intel graphics like 4th-gen Core / Haswell, older GeForce cards, virtual machines, and Remote Desktop) now draw the canvas on the processor instead of showing a black canvas
- Ink Studio switches to CPU mode automatically if your graphics card isn't supported or keeps crashing, and you can also pick it yourself in `Preferences` -> `Performance` -> `CPU (Compatibility)`
- `Free Transform` and `Perspective` (`Ctrl+T`) now work in CPU mode too, on a layer or a selection, with full undo. Mesh, Puppet and Cage warps and Liquify still need a graphics card and now show a clear notice instead of silently failing
- Canvases can now be up to 20000 × 20000 px (in `New Canvas`, `Resize Canvas`, and collab sessions). PNG and JPEG export and image import also go up to 20000 px (WebP stays at its format limit of 16384 px)
- Added worldwide invite links for collab: hosting now opens a secure Cloudflare tunnel, and anyone on any network can join with one link (up to 16 people). Opening the link launches Ink Studio and connects automatically, or you can paste it in the `Join` tab
- Opening an invite link in a browser without the app now shows a download page for the latest Ink Studio
- New `Tone` settings for halftone layers with 26 dot shapes (`Circle`, `Square`, `Lozenge`, `Line`, `Cross`, `Ellipse`, `Noise`, `Star`, `Heart`, `Club`, `Spade`, `Diamond`, `Ninja star`, `Flower`, `Clover`, `Cherry`, and more) and texture tones (`Pebble leather`, `Sand grain`, `Cloud`, `Drawing paper`, `Rough print`, and more)
- You can now import your own pictures as tone textures (or drop them in), with `Seamless import` to hide tile edges and `Flatten lighting` to clean uneven light and blotches from scans and photos
- Added `Texture roughness` to roughen tone dot edges with paper or grain, plus `Offset X` / `Offset Y` and `Reflect layer opacity` (choose whether layer opacity lowers tone density or fades the 1-bit tone)
- Added `Startup Mode` in `Preferences` -> `Appearance`: open the `Home` screen, a `New Canvas`, or an empty `Workspace` when Ink Studio launches
- Added `File` -> `Save Incremental` (`Ctrl+Alt+S`, or the `Save +` button) that saves a new numbered copy next to the current file
- Double-click the `Background` layer (or use `Change Background Color...`) to quickly change the paper color with presets (`Pure White`, `Soft Cream`, `Light Gray`, `Dark Charcoal`, `Soft Sky`, `Soft Sage`, and more), a hex field, or `Use Current Color`
- The Quick Palette is now editable: pick its colors, sliders, and pinned quick action buttons right in the popover or in `Preferences` -> `Modifier Keys` -> `Quick Palette`
- Added `Confirm before closing Ink Studio` in `Preferences` -> `Appearance` -> `Application`, so you can turn off the quit prompt when nothing is unsaved (or tick `Don't show this message again` right in the prompt)
- The visual `Keyboard` view in `Preferences` -> `Shortcuts` now has a full numeric keypad, and numpad keys (`Num/`, `Num*`, `Num-`, `Num+`, `NumEnter`, `Num0`–`Num9`) can be assigned as their own shortcuts

### Improvements
- Much smoother drawing at 100% zoom on big canvases: in our tests on laptop graphics, stuttery frames dropped from about 1 in 7 to 1 in 200
- Committed layer tiles now use half the video memory, so the same graphics card holds twice as much of your artwork before swapping
- Zooming far out on huge canvases is faster thanks to two more detail levels, and layer thumbnails no longer use gigabytes of temporary memory on very large layers
- Very large strokes no longer hitch as they grow, and there is no longer a limit on how much canvas one stroke can cover
- Lower memory use across the app: the interface's memory is capped, imported brushes only load their tips and textures when you select them (the last 4 used stay ready), and Timelapse and Sub View free their memory when not in use
- Natural Paint, Color Mixing, and impasto brushes use much less memory on long strokes
- Clip Studio brush tips now take 4× less memory, and very large tips are prepared in the background instead of slowing the canvas
- More Clip Studio `.sut` settings now carry over: spray particle size, direction, and spread, per-tip and per-stroke color jitter (hue, saturation, value, and sub color), the brush angle sensor, and ribbon repeat mode
- Collaborators' cursors now move smoothly along the exact path of their brush, show while their pen hovers, hide when the pen leaves the canvas, and stay the same size at any zoom or rotation
- Strokes from collaborators now appear exactly as drawn with their real brush instead of a rough preview first
- `Performance` settings are now honest: `Auto` sizes memory from your real graphics card and RAM, undo and freed-memory numbers are real, and `Free Memory` is faster. Toggles that did nothing were removed (`GPU Brush Acceleration`, `Zoom Texture Filtering`, `In-RAM Undo Steps`, `Undo purge`, `Native Rust Acceleration`, `QuickShape`)
- Software mode now only moves the canvas engine to the CPU, so the interface stays fast
- No more restart prompt for the graphics card preference on PCs with only one graphics card
- Closing an unsaved tab now asks `Save` / `Don't Save` / `Cancel` for just that tab
- Spanish and Japanese translations for all new features

### Bug Fixes
- Fixed crashes and a black canvas on weak or older graphics cards, and improved recovery when the graphics driver resets
- Fixed Ink Studio crashing or freezing on launch on PCs with leftover or broken tablet drivers (old Huion, XP-Pen, Gaomon, or Wacom installs). The broken driver is now detected and skipped on the next launch, and pen pressure keeps working through Windows Ink
- Fixed the Animation Timeline sometimes losing cels after `Ctrl+S` or crash recovery, and a turned-off timeline coming back after reopening a file
- Fixed files that lost their timeline data not reopening with their cels: the timeline is now rebuilt from your cel layers
- Fixed cels created by drawing on an empty frame sometimes not showing up on the timeline
- Fixed imported brushes losing their tip or texture after restarting the app while they were selected, and missing previews in the brush list
- Fixed Color Mixing strokes on Monochrome layers turning grey or showing square blocks while zoomed out until you lifted the pen
- Fixed parts of very large Color Mixing strokes disappearing until you lifted the pen
- Fixed some Clip Studio `.sut` brushes drawing in `Darken` mode instead of normal
- Fixed Clip Studio spray brushes with a fixed direction rotating randomly
- Fixed one-finger pan, rotate, and zoom being ignored for a few seconds after lifting the stylus
- Fixed a stray palm touch sometimes blocking one-finger gestures until the app was restarted
- Fixed palm rejection working differently for brushes and other tools
- Fixed numpad keys getting mixed up with the same keys on the main keyboard in shortcuts
- Fixed `Expand`, `Contract`, and `Feather` selection on huge canvases needing several gigabytes of memory
- Fixed transform and floating selection previews failing on images wider than 16384 px
- Fixed a rough preview of a collaborator's stroke sometimes getting stuck on screen

## v2.0.2

### New
- Added `Import Brush…` and `Export Brush (.inkb)` to the Sub Tool group menu (... or right-click on a group), with support for importing one or more `.inkb` / `.sut` brushes straight into that group
- `+ Add Cel` (`Alt+C`) now adds new drawings right at the playhead instead of placing them at the end of the timeline, if the playhead is inside a multi-frame drawing, it splits it in place; if it is at the start of a drawing, it inserts right there and shifts later drawings over automatically
- Added a Split & Duplicate menu on the Animation Timeline (from the arrow next to `+ Add Cel`, by right-clicking any cel on the track, or under `Animation` -> `Split / Duplicate Cel`) with 6 quick options: `Add after`, `Add split halfway`, `Add split at current frame`, `Duplicate after`, `Duplicate split halfway`, and `Duplicate split at current frame`
- You can now select multiple cels at once on the Animation Timeline by dragging across the track (using empty space, `Shift+Drag`, or the new `Select` button for pen/tablet use), as well as `Shift+Click` and `Ctrl+Click`
- With multiple cels selected, you can add or remove frames for all of them at the same time using the batch `Frames` (`-` / `+` / `number`) control or by dragging the right edge of any selected cel
- Added a canvas `Grid` (`View` -> `Grid`, `Ctrl+'`) with adjustable size and subdivisions. It's only a guide and never shows up in your artwork or exports
- You can now Ctrl+Click a layer thumbnail to select its pixels (add `Shift` to add to the selection, `Alt` to subtract). Also available as `Select` -> `Select Layer Pixels` and in the layer right-click menu
- Added `Edit` -> `Rotate / Flip Layer`: flip horizontally or vertically and rotate 90°, 90° counter-clockwise, or 180° in one click. Works on the selection if you have one
- Added `Layer` -> `Merge Visible to New Layer` (`Ctrl+Shift+Alt+E`) to combine everything you see into one new layer without touching the originals
- Added `Crop Canvas to Selection` (in `Edit` and `Select`)
- Added layer shortcuts: `Ctrl+E` Merge with Layer Below, `Alt+]` / `Alt+[` Select Upper/Lower Layer, `Ctrl+]` / `Ctrl+[` Move Layer Up/Down, `Ctrl+Alt+G` Clip to Layer Below, `/` Lock Transparent Pixels, `Ctrl+/` Lock Layer
- Added `Rotate View Left / Right` by 15° (`-` / `=`)
- Added `Alt+Backspace` to fill with the main color
- New `Layer` menu items: `Arrange & Select Layers`, `Clip to Layer Below`, `Lock Transparent Pixels`, `Lock Layer`, and `Show / Hide Layer`
- The layer right-click menu now has `Select Layer Pixels`, `Clip to Layer Below`, `Lock Transparent Pixels`, and `Merge with Layer Below`
- Added a new `Tip` tab in Brush Studio with a gallery of ready-made brush tips: `Round`, `Chalk`, `Splatter`, `Bristle`, `Grain`, and `Dots`. Click a tile to use it right away
- You can now import your own picture as a brush tip with the folder button in the `Tip` tab. Dark ink becomes the tip and white paper becomes empty, and PNGs with transparency use their transparency. The tip is automatically cropped and centered
- Your imported and captured tips are saved in the `Tip` gallery (up to 32), so you can reuse them on any brush. Hover a tip to delete it
- Added `Capture from Canvas` in the `Tip` tab: drag a box over your artwork and that area becomes a brush tip. Press `Esc` to cancel
- Added an `Invert` button in the `Tip` tab that swaps the ink and empty parts of the current tip
- Added a `Show in Focus Mode` toggle to the ☰ menu of floating panels, so a panel can stay on screen while Focus Mode (`Tab`) hides the other palettes
- You can now assign a keyboard shortcut to show or hide any panel (for example, hide and show `Layer` with one key). Use `Assign Shortcut...` in the panel's menu, or `Preferences` -> `Shortcuts` -> `Panels`
- Pressing a panel's shortcut again brings it back to the same spot it was in, including its floating window position
- Added a visual `Keyboard` view in `Preferences` -> `Shortcuts` alongside the usual `List` view so you can see all of your hotkeys laid out directly on a keyboard
- Searching in `Shortcuts` now highlights matching keys right on the visual keyboard, and you can now `Undo` your last shortcut change or import and export your shortcuts as a `.json` file
- Added full touchscreen support and a new `Touch Gestures` tab in `Preferences` (also available in `Edit` -> `Touch Gesture Settings...`)

### Improvements
- `File` -> `Open` on Windows now uses the native system file dialog, so opened files remember their folder, can be saved directly with `Ctrl+S` without asking where to save again, and reopen directly from `Recent Projects`
- If an older or moved file from `Recent Projects` still needs to be selected once, the file picker now opens right in its last known folder and remembers it for next time (keeping its pinned status)
- Smoother startup on Windows: background brush setup now waits until the main window has opened so your PC stays responsive while launching
- Expanded the automatic `engine.log` file with clearer startup steps and crash details to make troubleshooting much easier if anything goes wrong
- `Expand`, `Contract`, and `Feather` selection now ask how many pixels to use (and remember your last value) instead of always using 5px
- Menus now show your own custom shortcuts instead of the default ones
- `Edit` -> `Fill` now also works without a selection and fills the whole layer
- `Edit` -> `Delete` now does the same thing as the `Delete` key: it erases the selected pixels if you have a selection, and deletes the layer if you don't
- Moving layers up or down now steps over whole folders and keeps folder contents together
- `Merge with Layer Below` now finishes any pending transform or floating selection first, the same way `Merge Folder` does
- Spanish and Japanese translations for all new commands
- Liquify now has a `Current Layer` / `Selected Layers` / `All Visible Layers` choice instead of the `Multi-layer` checkbox, in both the tool options bar and `Tool Property`
- `Selected Layers` in Liquify also includes layers inside selected folders and skips locked or hidden layers
- If you had `Multi-layer` turned on before, Liquify switches to `All Visible Layers` automatically
- The visibility eye in the `Layer` panel is now bigger and fills the full height of the row, so it is much easier to click. Dragging across eyes and `Alt+Click` to solo still work
- Panel shortcuts now show next to each panel in the `Window` menu

### Bug Fixes
- Fixed fast pen strokes sometimes redirecting in straight lines back to a fixed point on the canvas or spiking unexpectedly during rapid drawing
- Fixed projects saved outside the default `Documents\InkStudio` folder failing to reopen from Recent Projects after restarting the app (with the `"Cannot reopen ... directly — select the file to open"` message)
- Fixed file save and open dialogs sometimes not starting in the right folder on Windows
- Fixed opening a `.clip`, `.psd`, or other file sometimes overwriting the layer list of the default tab (or another open tab) and leaving those layers stuck in the Layers panel after switching tabs or closing the file
- Fixed the blank default `Untitled` tab being mistakenly marked as unsaved (`*`) and left open instead of cleanly closing when you open a file right after launch
- Fixed creating a new canvas or opening a file occasionally clearing Perspective and Straight Rulers on your other open tabs
- Fixed a crash where Ink Studio could close on the loading screen (`Restoring workspace…`) right after installation or on launch
- Fixed a brief PC or mouse cursor freeze during startup on some Windows systems
- Fixed startup crashes and freezes caused by certain drawing tablet drivers
- Fixed graphics driver crashes right after the app opens on some Windows PCs (including certain AMD setups), and added automatic fallback to Software Compatibility Mode if the canvas fails to appear
- Fixed an issue on Windows where drawing tablets could freeze mid-stroke or stop moving the brush until switching away from the app and back
- Fixed not being able to drag and reorder layers with a drawing pen/stylus (dragging layers now works smoothly with both pen and mouse)
- Fixed an issue where the drawing pen could get stuck or draw stray lines after reopening or switching back to Ink Studio until you clicked the canvas with a mouse
- Fixed `Resize Canvas` ignoring the crop frame position and the `Fit to Selection` button, which always cropped from the center instead
- Fixed `Ctrl+J` and `Ctrl+Shift+N` working for viewers in a collab session and not being recorded in Auto Actions
- Fixed the Background layer thumbnail sometimes showing a checkerboard instead of white
- Fixed touchscreens only being able to move the canvas with two fingers instead of drawing or using single-finger tools and gestures
- Fixed stray brush dots appearing right as a two-finger pinch or pan starts while `Use tools with finger` is enabled
- Fixed the brush cursor circle staying stuck on screen after lifting your finger off the touchscreen

## v2.0.1

### New
- Added a helpful on-screen recovery message if the graphics engine ever fails to start, with a 1-click button to switch to Software Compatibility Mode and restart, plus a `Copy Diagnostics` button and an automatic `engine.log` file for easier troubleshooting
- You can now rearrange drawings on the Animation Timeline by dragging them to another frame or using the new Reorder (`←` / `→`) buttons and `Shift+Left` / `Shift+Right` shortcuts
- Added frame counts (`1f`, `2f`, `3f`, etc.) right on every drawing/cel in the Animation Timeline
- You can now change how many frames each drawing stays on screen by dragging its right edge on the timeline or using the `Frames` (`-` / `+` / `number`) control below the track

### Improvements
- The drawing engine now loads several times faster so slower laptops and PCs no longer time out while opening
- Lower video memory usage on startup for better stability on laptops and integrated graphics
- Automatic fallback to integrated graphics or software mode if your main graphics card fails to start, instead of leaving you with an empty screen
- Graphics card preference in Performance settings (`High-Performance`, `Power-Saving`, `System Default`) now applies directly to the drawing engine
- Dragging a drawing onto other drawings or extending its length automatically shifts neighboring cels out of the way instead of overwriting them, and expands the timeline if needed
- Deleting a multi-frame drawing from the timeline now removes its whole held span cleanly instead of leaving a gap in the middle
- Long timelines now scroll horizontally so every frame and cel stays easy to read and drag
- Improved how monochrome canvases look when zoomed out: thin lines now stay smooth and clear instead of looking jagged, pixelated, or disappearing (including when black and white ink are on the same layer), while keeping sharp 1-bit pixels at 100% zoom and in exports
- Rebuilt brush stabilization so strokes feel firm, direct, and predictable instead of floaty or "jelly-like"
- Lines now turn and reverse right with your hand instead of sliding past corners or drifting after you stop
- Low stabilization levels now scale smoothly from `0` without a sudden heavy jump at level `1`
- Slow, careful strokes now stay steady and even without pulsing or jittering, and feel consistent across tablets and mice
- Background startup work now stays out of the way so opening `.ink`, `.clip`, and `.psd` files stays fast and smooth
- Smoother and more responsive interface when scrolling the brush list, switching themes, or loading custom brush tips and 3D models
- Smaller desktop app install size

### Bug Fixes
- Fixed an issue on Windows 11 where the canvas could appear completely blank or frozen after opening or creating a new document, with empty layer thumbnails and strokes not showing up
- Fixed the canvas failing to appear on PCs with certain third-party screen overlays or window tools (such as Discord Overlay, RivaTuner, or desktop visual tweaks)
- Fixed startup failures caused by graphics drivers, low video memory, or conflicting system files on some Windows laptops and PCs
- Fixed switching to `Canvas 2D (CPU)` / `Compatibility Mode` in Performance settings not actually switching the drawing engine to software mode after a restart
- Fixed not being able to assign custom keyboard shortcuts in `Preferences` -> `Shortcuts` and in the Sub Tool shortcut popup (for example, assigning `Flip View Horizontally` to `Q`)
- Fixed brush tips shooting ahead of the cursor while drawing and snapping back when slowing down or stopping
- Fixed normal-speed strokes sliding past the spot where you lifted the pen on brushes with ending taper
- Fixed tiny pen jitter at 0 stabilization creating shaky lines, and fixed very slow strokes occasionally dropping points
- Fixed fast back-and-forth sketching and hatching briefly hitching on direction changes
- Fixed tight curved lines sometimes snapping into unintended sharp corners or bulging slightly on bends
- Fixed new canvases sometimes opening blank with `Ctrl+Z` not working if created right as the app finished starting up
- Fixed reopening recent files sometimes failing instead of loading the file normally
- Fixed opening one popup or dialog sometimes closing or hiding another open dialog

## v2.0.0

### New
- Ink Studio now runs on a brand-new native drawing engine built in Rust. The canvas, brushes, layers, selections, fill, transform, liquify, filters, and collaboration all run directly on your graphics card instead of inside the app window
- Added a new `3D Studio` panel for lighting and figure study with 4 built-in Asaro reference models (Male and Female heads and full bodies), plus support for uploading your own `.glb`, `.gltf`, and `.obj` models
- Added multi-light studio setups (up to 8 Directional, Spot, or Point lights with an interactive light sphere and presets), `PBR` / `Ink` / `B&W` shading modes, saved scenes (with JSON import/export), Theater mode, and 1-click export to a new canvas layer, `References`, or PNG in `3D Studio`
- Added non-destructive `Canvas Texture` overlays (`Edit` -> `Canvas Texture...`, `New Canvas`, Status Bar, and `Info` panel) so you can add a live paper or canvas grain over your whole artwork with adjustable Strength and Scale, saved in `.ink` files and included in exports
- Added `Search Commands` (`Ctrl+F`, or from the top bar and `Edit` -> `Search Commands...`) to quickly find and run tools, menu commands, brushes, panels, and settings
- Added an interactive on-canvas Symmetry Ruler overlay (under `Ruler` -> `Symmetry Ruler`) with draggable center and rotate handles, a floating control bar, and Center X/Y and Angle sliders
- Added the new `Ink Noir` theme and `Jade Mist` accent as the default Ink Studio 2.0 look
- Added `My Looks` in Appearance Studio so you can save, switch between, and delete your own custom themes
- Expanded `Individual Colors` in Appearance Studio so you can customize backgrounds, text, icons, borders, accents, and status colors separately
- Added a compact `Tips` view mode in the Sub Tool list that displays brushes as icon-only tip tiles grouped by category
- Added the ability to delete built-in brushes from the Sub Tool list and restore deleted default brushes anytime in one click
- Added a `Canvas is off-screen` recovery bar with a 1-click `Fit to Screen` button if the canvas ever moves out of view
- Added Japanese language support. Switch between `English`, `日本語`, or `Auto` in `Preferences` -> `Appearance`
- Added a new `Pressure` tab in Brush Studio so every brush can have its own pressure curve, sensitivity, start threshold, max pressure, and pressure smoothing
- Added Size, Opacity, and Flow by Pressure controls with their own minimum values for each brush
- Added Copy, Paste, and Reset for brush pressure settings so you can quickly move your pressure setup from one brush to another
- Added a `Bypass Global Curve` option so a brush can use only its own pressure curve and ignore the global tablet curve
- Added 4 new paper textures: `Sketch Tooth`, `Sanded Pastel`, `Portrait Linen`, and `Primed Panel`
- Added a new loading screen
- Added protection against accidental reloads (`Ctrl+R`, `F5`, `Alt+Left` / `Alt+Right`) so you no longer lose unsaved artwork by pressing the wrong key

### Improvements
- Lines now follow your pen much faster with a lot less delay
- Panning, zooming, and rotating the canvas is much smoother, even on big canvases with many layers
- Panning and zooming now keep at least part of the canvas in view so you can no longer accidentally lose your artwork off-screen
- Large 4K and 8K canvases now use far less memory
- Undo and Redo are now instant, even on big canvases
- The Eyedropper now picks colors instantly
- Liquify is much smoother on large canvases
- Faster PNG and JPEG export
- Natural Paint and color mixing now run in the new engine
- Cleaned up the built-in brush set to 50 brushes. Old brushes in your Quick Brush panel and saved settings automatically switch to the closest new brush
- `Ctrl+Z` / `Ctrl+Y` now also work for selections, Layer Solo, rulers, animation cels, and crop changes in Resize Canvas
- Improved Animation Onion Skinning: clicking the button now toggles onion skin directly (with a separate arrow for settings), ghosts now show nearby cels across empty frames (when animating on 2s or 3s), hide cleanly during playback, and stay clearly visible over white paper
- Drawing on an empty animation frame now automatically creates a new cel layer instead of painting on the background
- Brush Studio's scratchpad now starts blank until you draw and updates your stroke live as you change brush settings, including tilt, twist, tip flip, dual brush tips, and Natural Paint bristle controls
- Docked and floating multi-tab panel headers now switch inactive tabs to clean icons when space is tight instead of cutting off tab names mid-word
- Smoother window resizing, tab switching, and waking from minimize with no blank flashes or desktop bleed-through behind the canvas

### Bug Fixes
- Fixed the app sometimes opening with a blank or transparent canvas on startup
- Fixed large canvases sometimes jumping off-screen when opening or resizing the workspace
- Fixed drawing sometimes getting stuck until you pressed `Ctrl+Z`
- Fixed pen strokes sometimes not starting after the tablet missed a pen lift
- Fixed the `Alt` eyedropper sometimes staying on after letting go of `Alt`
- Fixed strokes disappearing when an empty selection was active
- Fixed resizing the canvas leaving transparent borders in the saved `.ink` file
- Fixed undoing a canvas resize also wiping earlier strokes
- Fixed dark edges around artwork after scaling the canvas
- Fixed parts of very large canvases going missing after a resize
- Fixed cursor coordinates in the Status Bar sometimes showing long decimals instead of clean rounded pixels
- Fixed unsaved document tabs sometimes showing duplicate `*` markers when renaming a file
- Fixed the `Background` layer accidentally being linked as Frame 1 when starting an animation
- Fixed Brush Studio previews not updating right away after custom tips or paper textures finish loading

### Other
- Moved Symmetry Ruler controls out of the top header bar into `Ruler` -> `Symmetry Ruler` and the new on-canvas overlay
- Removed the study filters (grayscale, value steps, squint blur, split B/W, and proportional grids) from the `References` panel
- Replaced the `Sumi Sepia` preset card in Appearance Studio with `Ink Noir` (saved themes and `.inktheme` files using `Sumi Sepia` still work)
- Removed the Manga Effect Lines Generator
- Removed Webtoon chapter slice export (`.zip`). Webtoon canvas presets are still available in New Canvas
- Removed the Speech Balloon tool and balloon layers
- Removed the Correct Line tool for vector layers
- Removed the Smartphone preview
- Removed the `Texture & FX` brush category and the built-in decoration brushes (lace, background, and effect stamps)

## v1.2.2

### Improvements
- Rebuilt the pigment color mixing engine from scratch with Ink Studio's own spectral paint model across brushes, Natural Paint bristles, Smudge, Blur, Gradients, and the GPU compositor
- Removed the old pigment lookup texture for faster startup, lower GPU memory usage, and consistent color mixing between CPU and GPU
- Kept natural real-paint color mixing — blue and yellow blend into rich green, red and yellow make vibrant orange, red and blue mix into deep violet, and dark pigments lighten cleanly over white instead of turning dull gray
- Improved blending and blurring across dark and high-contrast edges for smoother, more balanced transitions

## v1.2.1

### New
- Added 36 new built-in artist brushes across every category
- Added a new `Texture & FX` (`FX`) brush category with 10 illustration and environment brushes
- Added an upgraded Time-lapse Studio with a live in-app preview player so you can watch your time-lapse at `15s`, `30s`, `60s`, `2m`, `Full`, or a custom length right inside the app before exporting
- Added full playback controls to the time-lapse preview, including timeline scrubbing, frame-by-frame stepping, loop toggle, and `0.5×` / `1×` / `2×` playback speed
- Added Full-Screen preview mode (`F` or double-click the preview) with auto-hiding controls and quick clip-length switching (`15s`, `30s`, `60s`, `2m`, `Full`)
- Added a Capture Area selector so you can record `Artwork only` (clean upright canvas), `Canvas view` (your live pan, zoom, rotation, and flip), or `App window` (the entire Ink Studio window and panels), along with a Maximum capture size option (`720p`, `1080p`, `2K`, `4K`)
- Added Watermark support for time-lapses
- Added a local Library tab in Time-lapse Studio to browse, load/continue, or delete saved time-lapse recordings to free up disk space
- Added support for importing Clip Studio Paint color sets (`.cls`) and PNG color palettes (`.png`) in the Color Sets panel (via the menu or drag-and-drop)
- Renamed the `Sub View` panel to `References` and upgraded it with a PureRef-style Board mode so you can place, view, zoom, pan, rotate, and flip multiple reference images in one space
- Added full individual card controls on the References board
- Added 1-click Auto-Arrange layouts (`Pack Grid`, `Horizontal Strip`, and `Vertical Stack`) and direct clipboard pasting (`Ctrl+V` or the Paste button) in the References panel
- Added an automatic Color Palette Extractor (`Key`) in the References panel that pulls the main colors from your active reference into clickable swatches, plus a live value percentage readout (`V%`) when sampling colors
- Added Search & Filter in the Layers panel so you can quickly find layers
- Added Layer Color Labels (8 colors plus None) assignable from the layer header or right-click menu
- Added Solo / Isolate Layer: `Alt+Click` any layer's eye icon (or pick `Solo / Isolate Layer` from the right-click menu) to temporarily hide everything except that layer
- Added a `Discard All Sessions` button to the crash recovery modal
- Added interactive on-canvas cropping and resizing directly inside Resize Canvas (`Edit` -> `Resize Canvas...`) so you can drag corner and edge handles right on your artwork to crop in or expand outward
- Added crop-tool controls on the canvas
- Added a 1-click `Selection` button in Resize Canvas to snap the crop frame to your current selection

### Improvements
- Added full folder mask support so masked folders (including Pass-Through folders and Clip Studio Paint Frame Border Folders) properly clip all layers inside them across the canvas, Navigator preview, and exports
- Imported `.clip` files now keep each layer's Monochrome / Grayscale expression settings, Black & White ink toggles, Layer Color tint, and Frame Border panel outlines
- Built-in brush tips now load in small steps in the background so startup stays fast and smooth even with a much larger brush library
- Time-lapse recordings are no longer stored inside `.ink` project files
- Older `.ink` files that already contain embedded time-lapse frames are automatically moved to local storage when opened
- Optimized time-lapse capture so recording stays out of the way while you draw, skips unchanged frames automatically, and runs smoothly even on large canvases
- Improved time-lapse preview scrubbing and video export smoothness
- Opening a `.ink` file now loads it directly in Ink Studio instead of opening a blank canvas
- Opening a `.ink` file while Ink Studio is already running now opens it in the existing app window instead of launching a second window
- Pressing `Ctrl+S` on a `.ink` file opened from your computer now saves directly back to that file without any problems
- Made saving and resaving (`Ctrl+S`) `.ink` projects faster and safer, using atomic writes to prevent corrupted files
- Save As and Export Image now pick the file location and format before processing, so canceling is instant and switching formats always exports in the selected type
- Resaving the same project after restarting now updates its existing Recent Documents entry instead of creating duplicates
- Reworked text rendering so letters use natural spacing and look crisp and authentic on the canvas, matching what you see while typing
- Your latest text settings (font, size, color, spacing, alignment, style, and outline options) now save automatically and stay remembered across sessions
- Clicking outside the text box or switching to another tool now automatically applies your text instead of losing it
- Turned the Resize Canvas window into a non-blocking, draggable, collapsible floating panel
- Manual crops and canvas expansions now also keep vector layers, text, speech balloons, and manga frames properly aligned

### Bug Fixes
- Fixed Clip Studio Paint (`.clip`) manga files created in real-world units (mm, cm, inches, pt, or Q) opening cropped to a tiny corner instead of their full page
- Fixed black-only Monochrome and Grayscale ink layers in `.clip` files sometimes appearing invisible or pure white when opened
- Fixed Paper and Solid Fill layers (including non-English Paper layers) in `.clip` files sometimes opening with missing or wrong colors
- Fixed layer masks and manga frame masks in `.clip` files sometimes showing the whole page instead of hiding masked areas
- Fixed 1-bit black-and-white manga `.psd` files opening tinted red instead of black and white
- Fixed the page drop shadow appearing as four dark dots at the corners instead of a smooth shadow around the canvas
- Fixed a ghosted duplicate of the canvas (with curved corner cutouts) appearing when opening files, resizing the viewport, or exporting large transparent images
- Fixed the canvas border and drop shadow disappearing while panning, zooming, rotating, or with Layer Stack Caching turned off
- Fixed artwork along the edges of large canvases slightly bleeding past the page border when zoomed out
- Fixed some built-in brush stroke previews occasionally showing up blank in the Sub Tool list until you clicked or scrolled past them
- Fixed filenames accumulating repeated extensions after multiple saves, exports, and restarts (e.g. `file_name.ink.ink.png.ink`)
- Fixed `Ctrl+S` overwriting/renaming issues on reopened files and prevented overlapping saves when pressing `Ctrl+S` rapidly
- Fixed new text accidentally switching to your current brush color (such as black) instead of keeping your saved text color
- Fixed outlines overlapping neighboring letters when Text Outline is turned on
- Fixed text shifting slightly in position or width when applying it to the canvas
- Fixed double-vision ghosting behind the live preview when re-editing an existing text layer

## v1.2.0

### New
- Added a floating Collaborative Room Overlay directly on the canvas with quick Participants and Chat tabs, plus a compact minimized bar with live unread message counts
- Added built-in Room Text Chat so desktop users and browser guests can talk right inside the drawing room without switching to another app
- Added Follow Camera in collaborative sessions
- Added 1-click "Try Brush" buttons next to every participant so you can immediately grab and paint with another artist's brush (including its custom tips and paper textures) without changing your own saved brush presets
- Added a 1-click "Share Brush" button to share your current brush into the room chat for everyone to try, plus a Save button to permanently add any grabbed brush to your Custom Brushes
- Added a live, non-blocking Appearance Studio drawer (accessible from the top bar, `Window` -> `Appearance Studio`, or `Preferences` -> `Appearance`)
- Added 6 curated studio themes with automatic readability/contrast protection: `Graphite Atelier`, `Obsidian OLED`, `Studio Neutral 18%` (mid-grey for unbiased color and value judgment), `Warm Paper Light`, `Daylight Crisp`, and `Sumi Sepia`
- Added live surface controls for Brightness, Contrast & Seams, Surface Warmth (cool slate to neutral to warm paper), artist accent pigments (Neutral, Vermilion, Prussian, Matcha, Ochre, Plum, or custom hex), and an independent Canvas Surround (`Matte`) color (`Linked`, `Dark`, `Mid 18%`, `Light`, or custom)
- Added deep UI geometry and style customization
- Added Mix / Surprise, Undo, Reset, and hold-to-preview Compare Original controls inside Appearance Studio
- Added `.inktheme` file import/export and 1-click Copy / Paste Theme Code for sharing custom themes
- Added `Photoshop Studio` and `Clip Studio` workspace presets
- Added unlimited Named Custom Workspaces (save, rename, delete) with `.inkworkspace` import/export
- Added a 1-click Left-Handed Workspace Mirror
- Added an optional single-row Contextual Tool Options Bar
- Added customizable Status Bar modules so you can toggle everything
- Added a customizable Focus Mode (`Tab`) with floating, draggable HUD widgets
- Added Atelier HUD and Pure Canvas Focus Mode presets
- Added 1-click Quick-Start Canvas presets on the Welcome Screen
- Added a dedicated Color Sets panel with 4 starter artist palettes (you can enable it in `Window` -> `Color Sets`)
- Added full Color Set management: create, rename, duplicate, and delete sets, add your current color
- Added a dedicated Color History panel that automatically saves up to 96 recently picked, sampled, and painted colors across sessions
- Added a standalone Color Sliders panel that can be docked, tabbed, or floated anywhere
- Added a "Show Sliders Below Wheel" toggle in the Color panel
- Added a compact recent-color strip and dropdown history button
- Added side-by-side split palettes so you can place 2, 3, or more panels next to each other at equal height inside any dock column, with draggable dividers to adjust each panel's width
- Added drag-and-drop split previews (left, right, top, bottom, or center to group as tabs) along with right-click and `...` menu options to split panels side-by-side or send them to the bottom dock
- Added a Bottom Dock beneath the canvas so you can dock one or more panels side-by-side under your artwork
- Added separate Palette Locks (`Lock Width`, `Lock Height`, `Lock Position` / `Move`, and one-click `Lock All`)
- Added a Scrollbar Size option (`Slim`, `Standard`, `Pen Display`, and `Large`) in Appearance Studio
- Added a live connection quality indicator in the Collaborative Room panel showing your current ping and connection details on hover
- Added automatic background sync checks in collaborative sessions to quietly detect and fix any canvas mismatches between participants

### Improvements
- Bleed manga frames that extend past the edge of the page now clip cleanly at the paper border without leaking white fills or black frame lines into the background area
- Tool cursors and brush outlines now stay visible and move smoothly when crossing outside the edges of the canvas
- Added `Esc` support to cancel creating or dividing a manga frame mid-drag
- Greatly improved drawing, panning, zooming, and rotating speed on large and high-resolution (600 DPI) manga canvases
- Significantly reduced lag when drawing inside Frame Border Folders, multi-layer projects, screentone layers, and vector layers on big pages
- Made pen and brush strokes feel smoother and more responsive (closer to Clip Studio Paint), with lower delay
- Reduced brief stutters and end-of-stroke pauses when sketching quickly, undoing, or recording time-lapses on large canvases
- Improved Windows drawing tablet responsiveness for steadier, lower-lag pen input
- Navigator previews, Info panel updates, and background autosave checks no longer slow down your brush while you are actively drawing
- Removed the pre-added brushes from the Quick Brush panel so it now starts empty for new users
- Reworked the entire UI (panels, docks, floating windows, menus, overlays, and modals)
- Replaced standard browser sliders and inputs with tactile Bar Scrubber controls (with a Classic Track option in Appearance Studio)
- Improved the Sub Tool / Brush List with switchable Stroke Preview, Compact, and Grid view modes and cleaner category headers
- Improved the Layers Panel with configurable thumbnail sizes (`Compact`, `Standard`, `Large`)
- Refined the Welcome Screen
- Refined Brush Studio
- Added a compact `Home|Workspace` switcher and a Workspace Presets menu
- Made all Natural Paint brushes much faster and smoother to draw with (and in the Brush Studio scratchpad)
- Improved eyedropper color sampling so dragging across the canvas previews smoothly without flooding Color History
- Separated panel scrollbars from dock and floating window resize edges so grabbing a scrollbar with a stylus no longer accidentally resizes the panel
- Saved palette locks, side-by-side splits, and Bottom Dock layouts automatically in custom workspaces, Left-Handed Mode mirroring, and `.inkworkspace` exports
- Greatly improved Collaborative Drawing performance when multiple artists draw at the same time
- Dramatically reduced memory usage during collaborative sessions on large high-DPI canvases
- Removed stutters and frame drops when joining large canvases or receiving big edits like fills, filters, and transforms
- Made joining an active collaborative room feel much faster by loading visible layers and the center of the artwork first while hidden layers finish loading in the background
- Significantly reduced network data usage while drawing together
- Improved Worldwide Room Code (peer-to-peer) rooms so cursors and live camera following stay smooth even while large canvas edits or custom brushes are transferring
- Brief connection drops in peer-to-peer and hosted rooms now catch up on missed changes
- Improved stability on slower or mobile connections so temporary network hiccups no longer disconnect participants from the room
- Made dragging layer opacity and property sliders smoother during collaborative sessions without flooding the connection
- Joining a new artist to a room no longer forces everyone else to re-send their custom brushes, and newly joined artists receive shared brushes faster directly from the host

### Bug Fixes
- Fixed manga frame previews, selections, and other drag tools getting cut off or freezing flat at the canvas edge when dragging outside the page
- Fixed strokes started outside the edge of the canvas failing to draw cleanly onto the page
- Fixed accidental drags completely outside the canvas creating hidden empty frames or selections
- Fixed 3D models slightly shifting or resizing when baking to a 2D layer (Bake, Stamp, or Line & Tone extraction), especially on large high-resolution canvases
- Fixed the 3D stage appearing misaligned or offset from the canvas when using a custom Interface Size (anything other than 100%)
- Fixed Line & Tone extraction producing slightly enlarged or shifted outlines when Manga Outline Preview is turned on
- Fixed lag and stuttering while drawing with Heavy Body Acrylic and other Natural Paint brushes
- Fixed accidental strokes painting on the canvas when dragging palette tabs, floating windows, resize borders, sliders, or scrollbars across the canvas with a pen tablet or pen display
- Fixed large strokes briefly flickering or disappearing right when another artist finishes drawing them
- Fixed Undo (`Ctrl+Z`) in collaborative rooms accidentally erasing another artist's newer strokes drawn in the same area
- Fixed Redo (`Ctrl+Y`) not restoring undone strokes properly during collaborative sessions
- Fixed newly added layers occasionally disappearing when two artists add and reorder layers at the same time
- Fixed occasional missed or out-of-order brush strokes when multiple artists edit the same canvas simultaneously

## v1.1.0

### New
- Added an Interface Size setting (60%–200%) in Preferences -> Appearance to make menus and panels smaller or larger
- Added a Reset Zoom to 100% command (`Ctrl+1`) to quickly reset the canvas zoom back to 100%
- Added basic 3D shapes in 3D mode: Cube, Sphere, Capsule, Cylinder, and Pyramid
- Added drag-and-drop import for 3D models (`.glb`, `.gltf`, `.obj`) directly onto the canvas
- Added a floating Quick-Access Brush Panel (`Shift+B`) that stays visible even when you hide all other panels (`Tab`), keeping your favorite brushes always within reach
- Added one-click star buttons and drag-and-drop in the Brush list to add or remove any built-in or custom brush from the panel
- Added built-in panel settings to switch between vertical and horizontal layouts, resize tiles, change opacity, reorder brushes, and lock the panel in place
- Brush outlines now rotate smoothly as you move and draw with rake brushes and other rotating brushes (including Natural Paint, directional, pen tilt, and barrel twist brushes)
- Added a "This brush rotates" checkbox in Brush Tip settings and Brush Studio so you can easily turn cursor rotation on or off for any brush
- Added full rotation for Gradient Meshes. Rotate all mesh points at once using the on-canvas rotate handle (hold `Shift` to snap every 15°) or the Rotate slider and quick buttons (`-45°`, `+45°`, `+90°`, `0°`)
- Added multi-point selection for Gradient Meshes
- Added transparency support to Lasso Fill with an Opacity slider (`1%–100%`) and a Transparent (Erase) toggle
- Added a live shape preview while drawing with Lasso Fill so you can see the shape, color, and opacity in real time (press `Esc` to cancel)
- Added custom Sub Tool groups (like in Clip Studio Paint)
- Added full drag-and-drop organizing across all Sub Tool groups
- Added keyboard shortcuts to step through your tools: `,` and `.` for Previous / Next Sub Tool, `Shift+,` and `Shift+.` for Previous / Next Tool, and `Alt+,` and `Alt+.` for Previous / Next Sub Tool Group
- Added direct keyboard shortcuts for individual brushes, custom sub tools, and custom Sub Tool groups
- Added `Win` (Windows / OS) key support for custom hotkeys across the entire app
- Added a dedicated Decoration tool group in the toolbar with 26 built-in Clip Studio Paint–style brushes
- Added separate preset memory for Brush and Decoration, so switching between them always brings back your last-used brush in each group
- Added full support for Decoration brushes in Quick Brushes, Quick Access, Brush Studio and `.inkb` export
- Added QuickShape (off by default in Preferences -> Brush & Stylus)
- Added Enclose and Fill under the Fill tool
- Added Paint Unfilled Area under the Fill tool
- Added Smart Line Fill controls (`Refer Source`, `Target Area`, `Brush Size`, `Close Gap` up to `40px`, `Area Scaling`, `Opacity`, `Tolerance`, and `Anti-Alias`) with live on-canvas previews, brush cursor sizing (`[` / `]` and `Ctrl+Alt+Drag`), Reference Folder support, and Transparent Ink erasing (`C`)
- Added Puppet Warp (`Ctrl+Shift+T` or `Edit` -> `Puppet Warp`)
- Added Cage Transform (`Edit` -> `Cage Transform` or via the transform bar)
- Both Puppet Warp and Cage Transform work on single layers, active selections, and entire multi-layer folders in a single undoable step, and switch seamlessly with Free, Perspective, and Mesh modes
- Added 1-Click Value Check (`Shift+Y`) to instantly switch the main canvas to live black-and-white tones so you can check light and dark contrast while painting
- Added quick Value Check toggle buttons in the top bar, Navigator, Command Bar, Quick Access, and View menu, along with a clear `Value B/W` indicator badge when active
- Added a live B/W preview mode right inside the Navigator panel
- Added an interactive Color | B/W Split View in the Navigator (`Alt+Shift+Y`)

### Improvements
- Switching between Free, Perspective, and Mesh transform modes now keeps your current changes (moving, resizing, rotating, flipping, or warping), so you can continue editing seamlessly without starting over
- Flip Horizontal and Flip Vertical buttons now also work in Perspective and Mesh transform modes
- Time-lapse recordings are now saved directly inside `.ink` files and automatically resume right where you left off when you reopen your artwork
- Paused time-lapses also keep all their saved frames inside `.ink` files so you can preview, export, or resume recording anytime
- Turning time-lapse recording on, off, or clearing frames now marks the file as having unsaved changes so you won't accidentally lose them on exit
- Time-lapse recordings are now preserved if the app crashes and you restore your session
- Made the inside of regular Lasso selections completely transparent instead of tinted blue so your colors stay clear while drawing

### Bug Fixes
- Fixed Natural Paint brushes not drawing properly inside regular Lasso and other active selections

## v1.0.4

### New
- Added custom in-app confirmation and alert dialogs (including a delete confirmation with brush preview for custom brushes), replacing all browser popups
- Added a dedicated Filter settings dialog (`Gaussian Blur`, `Motion Blur`, `Unsharp Mask`, and `Film Grain`) with sliders and reset controls
- Added detachable, free-floating windows for all studio panels with drag-and-drop docking, resizing, one-click Pin/Unpin, a panel menu, and automatic layout saving
- Added Worldwide peer-to-peer collaborative rooms using short `INK-XXXX-XXXXXX` room codes (up to 8 guests) with auto-reconnect and optional custom server settings
- Added Ribbon brush support for smooth, continuous decorative strokes
- Added full Dual Brush support
- Added two-color brush tip support using both primary and secondary colors
- Added real-life pigment color mixing for brushes, Smudge, Blur, and Gradients — colors now blend naturally like real paint (blue + yellow makes vibrant green, red + yellow makes bright orange, and dark colors fade cleanly into light tones instead of turning gray)
- Added a simple Regular / Pigment toggle and Pigment Strength slider for every brush so you can switch back to standard blending anytime
- Added a new Blend section with 6 dedicated blending brushes
- Added Rough Pen to the Pen section for organic, textured ink linework
- Added Optical Blur and Blur Strength sliders in the Brush Inspector and Brush Studio for smoother blending

### Improvements
- Redesigned older dialogs and panels to match Ink Studio's dark theme with consistent buttons, layout, and `Esc` closing behavior
- Made panel tab dragging smoother with clear drop previews and synced visibility when hiding/showing palettes (`Tab`)
- Made Worldwide Room Code the default connection mode in Collaborative Drawing and improved reliability when syncing large canvases
- Reworked `Chalk Painting` and `Blend Chalk Brush` from scratch with sharper tips, richer paper grain, and smoother blending
- Greatly improved Clip Studio Paint (`.sut`) brush import with full-resolution tips and paper textures, better color jitter, blending, and accurate brush previews
- Improved paper texture effects and brush color mixing to feel closer to Clip Studio Paint
- Improved pen tablet responsiveness and stroke stabilization for lower lag, faster stroke response, and smoother line endings
- Reworked G-Pen, Real G-Pen, and Textured Pen to better match the feel, tilt response, and edge texture of classic inking pens
- Upgraded built-in brush tips to higher resolution so bristles and textures stay crisp at large sizes
- Improved Brush Studio scratchpad and brush preview swatches so blending brushes and textured pens preview more accurately
- Old built-in brush presets and Quick Access shortcuts now automatically update to the new brushes while keeping your Sketch and Natural Paint settings intact
- Improved brush responsiveness and reduced lag across Blend, Natural Paint, and heavy oil brushes (especially Loaded Impasto Oil and Dry Bristle Rake), making blending much smoother on large canvases

### Bug Fixes
- Fixed strokes cutting off, ending short, or fading out early on Windows Ink tablets and tight curves
- Fixed light stylus pressure turning into nearly invisible hairlines mid-stroke on `G-Pen` and `Real G-Pen`
- Fixed heavy lag and end-of-stroke freezes when painting or blending with color-mixing brushes
- Fixed brush strokes losing quality or blurring after using the Transform tool (`Ctrl+T`)
- Fixed watercolor edges appearing too dark or disappearing on color-mixing brushes
- Fixed some large imported `.sut` brushes getting the wrong size
- Fixed semi-transparent strokes becoming overly dark when overlapping
- Fixed Textured Pen not showing up when drawing over filled or opaque layers
- Fixed subtle angle jitter looking inaccurate in brush list previews
- Fixed pure blending brushes leaving foreground color on blank areas of the canvas
- Fixed settings carrying over between brushes when switching presets
- Fixed ghost strokes briefly reappearing on the canvas when drawing right after pressing `Ctrl+Z`

## v1.0.3

### New
- Added a Performance tab in Preferences with Automatic Settings that detect system RAM, CPU cores, and GPU capabilities to auto-calibrate memory limits, VRAM cache size, and rendering backend on startup
- Added Adobe-style Memory Usage (Max RAM) controls with percentage/MB allocation, ideal range indicator, live memory usage readout (Tile RAM, Undo cache, estimated VRAM), and one-click Free Memory cache purging
- Added live Graphics & Rendering selection to switch between Auto (GPU), WebGL2 GPU, and Canvas 2D (CPU), choose High-Performance (Dedicated) vs. Power-Saving (Integrated) graphics cards, and view detected GPU adapters
- Added quick optimization presets (Auto, Performance, Battery, CPU Safe) and a collapsible Advanced Settings drawer for GPU Tile Cache (VRAM), Viewport HiDPI scaling, zoom texture filtering, GPU Brush Acceleration, Baked Layer Stack Cache, 3D preview resolution/AA, CPU worker thread limits, Desktop Graphics API (ANGLE), and custom Scratch Disk directory & compression (`LZ4` / `Uncompressed`)
- Added live render engine indicator and one-click memory purge button to the Info Panel
- Added a Clip Studio-style Info palette tab with live cursor coordinates, color RGB/HSV readouts, canvas/memory stats, and a fully automatic artwork work-time counter
- Added smart adaptive inactivity detection (action-gated start, dynamic 15s–60s cadence timeout, window blur/sleep guards) and persistent work-time saving across `.ink`, `.psd`/`.psb`, legacy `.sora`, and crash recovery sessions
- Added a dedicated 3D Object & Camera Tool (`K`) with deterministic on-canvas behavior rules (Smart mode: drag model to transform, drag background to orbit, `Right-Drag`/`Wheel` to zoom, `Middle-Drag` to pan, `Alt+Drag` to orbit, `Shift` to snap 15° / 10%, `Space` to pan/zoom 2D canvas)
- Added full on-canvas 3D Transform Gizmo support for Rotate, Move, and Scale (with Local/World axis space, uniform/non-uniform scale lock, and live numeric X/Y/Z Position, Rotation, and Scale editing)
- Added Clip Studio Advanced 3D lighting controls inside the Tool Property Inspector: interactive 3D Key Light sphere with custom tint, independent Rim/Fill Light 2, Ambient color/fill, soft ground shadow catcher with adjustable strength
- Added Undo (`Ctrl+Z`) and Redo (`Ctrl+Y` / `Ctrl+Shift+Z`) history for all 3D manipulations (model transforms, camera, lighting, shading, pose presets, and IK limb posing)
- Added New Screentone Layer... to the Layer menu and Layers right-click context menu, along with Enable / Disable Screentone in the Layer menu
- Added clear toast notifications when attempting to fill a locked, hidden, non-raster, or alpha-locked empty layer, or when clicking outside an active selection
- Added Merge Folder to merge a folder and all of its nested layers into a single raster layer
- Added Transform support (`Ctrl+T`) for selected folders, applying Free Transform, Perspective, and Mesh Warp to all unlocked layers within the folder in a single undoable step
- Added Pigment Blending (Regular / Pigment) with adjustable Pigment Strength and a live interactive color-blend preview swatch across Brush Blending & Mixing, Retouch (Smudge & Blur), Gradient, and Brush Studio
- Added physical spectral Kubelka-Munk pigment blending to the Retouch Smudge and Blur tools (including separable 7-band `K/S` spectral blur) and Gradient stop interpolation

### Improvements
- Extra fix for importing brushes in the `.sut` extension
- Eliminated per-frame map allocations in the WebGL2 compositor hot render loop and immediately reclaim layer stack cache FBO VRAM when stack caching is disabled
- Added configurable Rayon CPU worker thread limiting and custom scratch disk routing (including disk-backed undo cache) in the native Rust backend
- Optimized the 3D Reference viewport by caching default shaded materials and pausing 3D rendering while the window/tab is hidden
- Replaced the overlapping floating 3D inspector with a docked Tool Property Inspector (Edit, Light, View, and Pose / Add tabs) and a compact floating on-canvas 3D bar that collapses into a minimal Edit 3D (`K`) pill while drawing with 2D tools
- Reworked Screentone behavior to match Clip Studio Paint: dedicated Screen Tone layers keep a flat editable Density (1%–100%), while enabling Screentone on existing layers now adapts halftone dot density dynamically to the layer's own brightness and alpha tones
- Expanded Screentone dot shape options in the Layers sidebar and Simple Tone dialog to include `Circle`, `Euclidean`, `Line`, and `Diamond`, and synced dedicated tone layer state in collaborative mode
- Upgraded 3D LT conversion to generate clean, non-destructive tone mask layers with mutually exclusive shadow bands aligned to a uniform 45° angle, accurate document DPI scaling, and crisp monochrome outlines by default
- Upgraded the color mixing engine across CPU, WebGL (`WebGlBrushEngine`), and Natural Paint (`BristleRibbonEngine`) to a 7-band Spectral Kubelka-Munk + OKLab model (Blue + Yellow → vibrant Green, Green + Magenta → warm amber/coral, pure neutral Black + White, and exact self-mix invariance)
- Synchronized `perceptualMixing` and `pigmentMixingStrength` consistently across Brush Inspector, Brush Studio, GPU brushes, and custom brush persistence

### Bug Fixes
- Fixed Undo History Limit setting (`maxHistorySteps`) not being applied in the drawing history manager (previously capped at 50 steps)
- Fixed a three.js material allocation leak when switching back to Shaded mode in the 3D viewport
- Fixed 3D gizmo hit-testing, raycasting, and drag directions breaking when the 2D canvas is zoomed, panned, rotated, or flipped horizontally/vertically
- Fixed pointer and wheel conflicts between `OrbitControls`, `TransformControls`, and 2D canvas navigation
- Fixed Reset Model overwriting imported model normalization scale and distorting model size
- Fixed Smooth shading breaking `SkinnedMesh` mannequins and `LightSourceWidget` sphere direction mismatch / erased drop shadow
- Fixed helper objects (grid, gizmo, shadow plane, IK spheres) interfering with Line & Tone extraction and ensured materials are always restored cleanly
- Fixed Screentone angle resetting to 45° when set to 0° on the GPU compositor
- Fixed layer diffing missing Screentone dot shape and density mode changes
- Fixed double-screentoning, blurring, and overlapping 45°/60° moiré artifacts when extracting Line & Tone (LT) from 3D layers
- Fixed gray anti-aliasing smudges, double edges, and white cutout halos around outlines in 3D LT conversion
- Fixed applying Screentone or using the Fill tool inside Lasso and other selection tools failing to fill the selected area
- Fixed `fillLayerSolidColor` failing
- Fixed Screentone layers created while a Frame Border Folder is selected being placed outside the frame folder
- Fixed `Ctrl+Z` after Screentone, Paste, or Move/Copy Selection to New Layer leaving empty ghost layers behind
- Fixed `Ctrl+Z` / `Ctrl+Y` shortcuts being ignored whenever a `<select>` dropdown (such as Blend Mode or Tone Dot Shape) retained focus
- Fixed Layer thumbnails and Navigator preview staying stale after undoing back to an empty layer due to leftover cached LOD mipmap tiles

## v1.0.2

### New
- Added Auto-Reconnect, Roles, and Access Rights in the Collaborative Room
- Implemented all 28 blend modes (17 existing + 11 missing: vivid-light, linear-light, pin-light, hard-mix, subtract, darker-color, lighter-color, hue, saturation, color, luminosity) with lossless PSD/PSB round-trip and deduplicated GLSL shaders
- Added a Natural Paint Engine with a dedicated Natural Paint brush category
- Added Cut (`Ctrl+X`), Copy (`Ctrl+C`), Paste (`Ctrl+V`), and Move to New Layer (`Ctrl+Shift+J`) for Lasso and all selection tools to extract selected regions from a single layer into a new layer
- Added Delete Section and Delete Outside Section functions to the Lasso tool and all selection tools
- Added an interactive 3D Sphere Color Picker inside the Color Panel (alongside Color Wheel and Color Sliders) with painterly shadow, base, and highlight lighting slots
- Added Pin / Unpin support to detach the 3D Sphere Color Picker into a non-blocking, draggable, and resizable floating palette anywhere over the workspace
- Added exit confirmation dialog when closing Ink Studio, with per-canvas save prompts for one or multiple unsaved documents
- Added Gradient Tool (`Shift+G`) supporting Linear, Radial, and interactive bicubic Mesh Gradients with multi-stop RGBA editing, presets, repeat/reflect modes, blend modes, and 4x4 Bayer dithering
- Added Retouch Tool (`S`) with Smudge (premultiplied pickup + Finger Painting), Blur, Dodge, Burn (Shadows/Midtones/Highlights + Protect Tones), and Clone Stamp (`Alt+Click` origin, aligned mode, active/all-visible sampling)
- Added Bezier Pen Tool (`P`) with true cubic Bezier curves, interactive anchor/tangent handles, symmetry breaking (`Alt+Drag`), de Casteljau curve splitting, closed fills, and direct editing of `VectorStroke` Bezier paths

### Improvements
- Reworked a new canvas menu and made it more user-friendly
- Third-Party optimization of engines
- Removed duplicate formats and old branding (`.sora`)
- Improved optimization and synchronization within collaborative drawing
- Implemented full operation and layer-tree synchronization in collaborative mode
- Refactored `server.rs` from a dumb relay into a single-lock linearized stateful room authority, with matching client wiring
- Heavy parsing, pixel math, compression, and pen input now run in Rust over raw binary IPC
- Fixed a quality issue that occurred when using Mesh Warp or Liquify
- Merged duplicate floating selection toolbars into a single unified selection bar
- Upgraded `VectorStroke` and `VectorKnot` to natively store, bound (analytical cubic extrema), render (`bezierCurveTo`), pinch, and serialize cubic Bezier handles alongside Catmull-Rom strokes

### Bug Fixes
- Fixed bug with hand cursor stays on while drawing

## v1.0.1

### New
- Added Multi-layer Liquify
- Added a geometric shapes tool
- Added import/export brushes in the `.inkb` extension
- Added straight ruler (with rotate + lock functions)
- Added the drag and drop files function from File Explorer directly into the "Layers" section

### Improvements
- Adapted the entire 3D interface

### Bug Fixes
- Fixed a rendering bug that occurred when attempting to change a layer's name
- Fixed 3D layer import crash
- Fixed Sub Tool three-dot menu clipping
- Fixed Eraser stylus tap tile shift / corruption
- Fixed a rendering issue that occurred when attempting to use Transform tool
- Fixed the issue with opening `.csp` files and splitting layers
- Fixed an issue with artifacts when attempting to use Mesh Warp
- Fixed most micro-freezes

### Other
- Removed the "Old Vintage" theme
