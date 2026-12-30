// Paints the built-in brushes with the real engine, without a window, and saves one picture per brush.
//
//   node tools/brush-sheet/builtin.mjs --out <folder> [--only id,id] [--category natural-paint,blend]
//     [--sub 255,244,214] for the sub color of two-color tips
//     [--colors colors.json] {"deco-grass":{"main":"20,70,40","sub":"190,220,90","back":"255,255,255"}}
//     [--set '{"size":80,"bristle":{"hairDetail":0.5}}'] to try settings on top of the presets
//
// Every picture has the same strokes: a wave that gets lighter, hatching, loops and, for the brushes
// that blend, two wet colors to work into each other. Decoration brushes get three long strokes.
// sheet.png shows all of them side by side.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { installBrowserShim } from './browser-shim.mjs';
import { encodePng } from './png.mjs';
import { toStrokeInput } from './strokes.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { values: opt } = parseArgs({
  options: {
    out: { type: 'string' },
    only: { type: 'string' },
    category: { type: 'string', default: 'natural-paint' },
    base: { type: 'string', default: 'wet-mixing-filbert' },
    columns: { type: 'string', default: '3' },
    set: { type: 'string' },
    sub: { type: 'string', default: '255,244,214' },
    colors: { type: 'string' },
  },
});
if (!opt.out) {
  console.error('Usage: node tools/brush-sheet/builtin.mjs --out <folder> [--only id,id] [--category a,b]');
  process.exit(1);
}
const out = resolve(opt.out);
mkdirSync(out, { recursive: true });

const colors = opt.colors ? JSON.parse(readFileSync(resolve(opt.colors), 'utf8')) : {};
const rgb = (text) => text.split(',').map(Number);

const textures = [];
installBrowserShim(async (command, payload, options) => {
  if (command === 'native_engine_is_active') return true;
  if (command === 'native_engine_upload_brush_texture') {
    const head = options.headers;
    const file = `texture-${textures.length}.${head['x-format'] === 'png' ? 'png' : 'rgba'}`;
    writeFileSync(join(out, file), payload);
    textures.push({
      hash: head['x-hash'],
      kind: head['x-kind'],
      format: head['x-format'],
      width: Number(head['x-width']),
      height: Number(head['x-height']),
      file,
    });
    return null;
  }
  if (command.startsWith('plugin:event|')) return 0;
  throw new Error(`brush-sheet does not answer ${command}`);
});

const vite = await createServer({
  configFile: false,
  root: ROOT,
  appType: 'custom',
  logLevel: 'warn',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
let brushes;
let base;
try {
  const load = (path) => vite.ssrLoadModule(path);
  const { ALL_BUILTIN_BRUSHES, getBuiltinBrushConfig } = await load('/src/utils/presetBrushes.ts');
  const { NEUTRAL_BRUSH_DEFAULTS } = await load('/src/utils/brushPresetManager.ts');
  const bridge = await load('/src/utils/nativeEngineBridge.ts');
  if (!(await bridge.initNativeEngineBridge())) throw new Error('the engine bridge stayed off');
  const changes = opt.set ? JSON.parse(opt.set) : {};
  const config = (id, size) => {
    const settings = { ...NEUTRAL_BRUSH_DEFAULTS, ...getBuiltinBrushConfig(id), ...(size ? { size } : {}) };
    for (const [key, value] of Object.entries(changes)) {
      settings[key] = typeof value === 'object' ? { ...settings[key], ...value } : value;
    }
    return bridge.buildNativeBrushConfigPayload('brush', settings, 'rgb(30, 90, 230)', `rgb(${colors[id]?.sub ?? opt.sub})`);
  };
  const only = opt.only?.split(',');
  const categories = opt.category.split(',');
  brushes = [];
  for (const b of ALL_BUILTIN_BRUSHES) {
    if (only ? !only.includes(b.id) : !categories.includes(b.category)) continue;
    const blends = b.settings.colorMixing && (b.settings.amountOfPaint ?? 1) < 0.05;
    const decorates = b.category.startsWith('deco-');
    brushes.push({ id: b.id, name: b.name, blends, decorates, config: await config(b.id) });
  }
  base = await config(opt.base, 70);
} finally {
  await vite.close();
}

const SIZE = 680;
const wave = [[95, 45], [70, 160], [125, 250], [205, 160], [270, 60], [250, 220], [300, 270], [350, 150],
  [410, 90], [400, 220], [450, 270], [500, 170], [560, 110], [600, 230]];
const hatch = (x0, x1, y0, y1, n, lean) =>
  Array.from({ length: n }, (_, i) => {
    const x = x0 + ((x1 - x0) * i) / (n - 1);
    return i % 2 ? [[x + lean, y0], [x, y1]] : [[x, y1], [x + lean, y0]];
  }).flat();
const loops = (x0, x1, y, r, n) =>
  Array.from({ length: n * 12 + 1 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2 + Math.PI;
    return [x0 + ((x1 - x0) * i) / (n * 12) + Math.cos(a) * r, y - Math.sin(a) * r];
  });
const BLUE = [0.1, 0.32, 0.9];
const YELLOW = [0.98, 0.86, 0.06];
const TEAL = [0.1, 0.62, 0.55];
const RED = [0.84, 0.18, 0.12];
const smooth = true;
const PAINTING = [
  { path: wave, pressure: [1, 0.95, 0.8, 0.55, 0.35, 0.22], smooth, color: BLUE },
  { path: hatch(80, 330, 340, 470, 17, 25), pressure: [0.95, 0.85, 0.7, 0.5, 0.3], color: TEAL },
  { path: loops(110, 590, 575, 48, 6), pressure: [1, 0.9, 0.75, 0.5, 0.3], smooth, color: YELLOW },
  { path: [[400, 350], [400, 470]], pressure: [0.3, 0.9, 0.9, 0.4], color: RED },
  { path: [[460, 350], [460, 470]], pressure: [0.7, 0.7], color: RED },
  { path: [[380, 410], [620, 400]], pressure: [0.4, 0.8, 0.8, 0.2], color: YELLOW },
];
const block = (x0, x1, color) => ({
  path: hatch(x0, x1, 60, 440, 11, 6), pressure: [0.9, 0.9], color, base: true,
});
const BLENDING = [
  block(80, 210, YELLOW),
  block(250, 380, BLUE),
  block(420, 580, RED),
  { path: [[90, 560], [600, 560]], pressure: [0.9, 0.9], color: TEAL, base: true },
  // The top half with short strokes over the seams, the way one blends a painting; below long pulls.
  ...Array.from({ length: 44 }, (_, i) => {
    const x = [150, 200, 250, 330, 380, 430][i % 6] + ((i * 37) % 23);
    const y = 80 + Math.floor(i / 6) * 24 + ((i * 53) % 17);
    const back = i % 4 === 3 ? -1 : 1;
    return {
      path: [[x - 45 * back, y + 14], [x, y], [x + 50 * back, y - 12]],
      pressure: [0.4, 0.85, 0.7, 0.3], smooth, color: BLUE,
    };
  }),
  ...[310, 360, 410].map((y, i) => ({
    path: i % 2 ? [[630, y], [340, y + 18], [40, y]] : [[40, y], [340, y - 18], [630, y]],
    pressure: [0.6, 0.85, 0.85, 0.5], smooth, color: BLUE,
  })),
  { path: loops(130, 560, 570, 50, 5), pressure: [0.9, 0.8, 0.6, 0.4], smooth, color: BLUE },
];

// Stamps and bands: a long curve, a straight line and one stroke from light to firm pressure.
const DECORATING = [
  { path: [[60, 170], [200, 70], [340, 170], [480, 250], [620, 130]], pressure: [0.8, 0.8], smooth, color: TEAL },
  { path: [[70, 370], [610, 370]], pressure: [0.8, 0.8], color: RED },
  { path: [[70, 580], [340, 540], [610, 580]], pressure: [0.15, 0.5, 1], smooth, color: BLUE },
];

// Three jobs at once: the engine paints every job on its own thread.
const JOBS = Math.min(3, brushes.length);
const files = Array.from({ length: JOBS }, (_, j) => {
  const pictures = brushes.flatMap((b, i) => {
    if (i % JOBS !== j) return [];
    const main = colors[b.id]?.main && rgb(colors[b.id].main).map((v) => v / 255);
    const strokes = (b.blends ? BLENDING : b.decorates ? DECORATING : PAINTING)
      .map((s) => (main && !s.base ? { ...s, color: main } : s));
    const used = JSON.stringify([base, b.config]);
    return {
      out: `${b.id}.rgba`,
      textures: textures.flatMap((t, k) => (used.includes(t.hash) ? k : [])),
      config: b.config,
      strokes: strokes.map((s, k) => toStrokeInput(s, 1, s.color, 1009 * (i + 1) + k)),
      stroke_brushes: strokes.map((s) => (s.base ? 0 : i + 1)),
    };
  });
  const file = join(out, `job-${j}.json`);
  const configs = [base, ...brushes.map((b) => b.config)];
  writeFileSync(file, JSON.stringify({ width: SIZE, height: SIZE, textures, brushes: configs, pictures }));
  return file;
});
const dxc = join(ROOT, 'src-tauri/dxc/dxcompiler.dll');
execFileSync('cargo', ['run', '-q', '-p', 'ink-engine', '--example', 'brush_sheet', '--', ...files], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, ...(existsSync(dxc) ? { INK_ENGINE_DXC_PATH: dxc } : {}) },
});

const columns = Math.min(Number(opt.columns), brushes.length);
const rows = Math.ceil(brushes.length / columns);
const sheet = { width: SIZE * columns, height: SIZE * rows };
sheet.data = new Uint8ClampedArray(sheet.width * sheet.height * 4).fill(255);
brushes.forEach((b, i) => {
  const src = readFileSync(join(out, `${b.id}.rgba`));
  const back = colors[b.id]?.back ? rgb(colors[b.id].back) : [255, 255, 255];
  const one = new Uint8ClampedArray(SIZE * SIZE * 4).fill(255);
  for (let p = 0; p < SIZE * SIZE; p++) {
    const a = src[p * 4 + 3] / 255;
    const d = ((((i / columns) | 0) * SIZE + ((p / SIZE) | 0)) * sheet.width + (i % columns) * SIZE + (p % SIZE)) * 4;
    for (let c = 0; c < 3; c++) {
      one[p * 4 + c] = src[p * 4 + c] * a + back[c] * (1 - a);
      sheet.data[d + c] = one[p * 4 + c];
    }
  }
  writeFileSync(join(out, `${b.id}.png`), encodePng(SIZE, SIZE, one));
});
writeFileSync(join(out, 'sheet.png'), encodePng(sheet.width, sheet.height, sheet.data));
console.log(brushes.map((b, i) => `${i + 1}. ${b.id} (${b.name})`).join('\n'));
