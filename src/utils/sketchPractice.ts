import {
  exportNativeDocumentImageToPath,
  isTauriDesktopRuntime,
} from './nativeEngineBridge';

export interface SketchPracticeSettings {
  /** Number of drawings in one practice session (1–100). */
  count: number;
  /** Time limit for each drawing, in seconds (5–7200). */
  secondsPerSheet: number;
  /** Canvas width in document pixels (16–8192). */
  width: number;
  /** Canvas height in document pixels (16–8192). */
  height: number;
  /** Absolute directory where each timed sketch is saved as PNG. */
  saveDir: string;
}

export const SKETCH_PRACTICE_STORAGE_KEY = 'ink_studio_sketch_practice_settings_v1';

export const MIN_SKETCH_SECONDS = 5;
export const MAX_SKETCH_SECONDS = 7200;
export const MIN_SKETCH_COUNT = 1;
export const MAX_SKETCH_COUNT = 100;
export const MIN_SKETCH_CANVAS = 16;
export const MAX_SKETCH_CANVAS = 8192;

export const DEFAULT_SKETCH_PRACTICE_SETTINGS: SketchPracticeSettings = {
  count: 10,
  secondsPerSheet: 300,
  width: 1600,
  height: 1200,
  saveDir: '',
};

export const SKETCH_SIZE_PRESETS: ReadonlyArray<{
  label: string;
  width: number;
  height: number;
}> = [
  { label: '1280 × 720', width: 1280, height: 720 },
  { label: '1600 × 1200', width: 1600, height: 1200 },
  { label: '1920 × 1080', width: 1920, height: 1080 },
  { label: '2048 × 2048', width: 2048, height: 2048 },
];

export const SKETCH_TIME_PRESETS: ReadonlyArray<{
  label: string;
  seconds: number;
}> = [
  { label: '30 秒', seconds: 30 },
  { label: '1 分钟', seconds: 60 },
  { label: '2 分钟', seconds: 120 },
  { label: '5 分钟', seconds: 300 },
  { label: '10 分钟', seconds: 600 },
];

export function sanitizeSketchSettings(raw: unknown): SketchPracticeSettings {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<SketchPracticeSettings>;
  const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  return {
    count: clampInt(src.count, MIN_SKETCH_COUNT, MAX_SKETCH_COUNT, DEFAULT_SKETCH_PRACTICE_SETTINGS.count),
    secondsPerSheet: clampInt(
      src.secondsPerSheet,
      MIN_SKETCH_SECONDS,
      MAX_SKETCH_SECONDS,
      DEFAULT_SKETCH_PRACTICE_SETTINGS.secondsPerSheet
    ),
    width: clampInt(src.width, MIN_SKETCH_CANVAS, MAX_SKETCH_CANVAS, DEFAULT_SKETCH_PRACTICE_SETTINGS.width),
    height: clampInt(src.height, MIN_SKETCH_CANVAS, MAX_SKETCH_CANVAS, DEFAULT_SKETCH_PRACTICE_SETTINGS.height),
    saveDir: typeof src.saveDir === 'string' ? src.saveDir.trim() : '',
  };
}

export function loadSketchPracticeSettings(): SketchPracticeSettings {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.getItem !== 'function') {
      return { ...DEFAULT_SKETCH_PRACTICE_SETTINGS };
    }
    const raw = localStorage.getItem(SKETCH_PRACTICE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SKETCH_PRACTICE_SETTINGS };
    return sanitizeSketchSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SKETCH_PRACTICE_SETTINGS };
  }
}

export function saveSketchPracticeSettings(settings: SketchPracticeSettings): void {
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.setItem !== 'function') return;
    localStorage.setItem(SKETCH_PRACTICE_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage failures
  }
}

type TauriInvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

async function invokeNative<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return (invoke as unknown as TauriInvokeFn)<T>(cmd, args);
}

/** Opens a native folder picker and returns the chosen directory, or null if canceled. */
export async function pickSketchDirectory(initialDir?: string): Promise<string | null> {
  if (!isTauriDesktopRuntime()) return null;
  const res = await invokeNative<string | null>('native_pick_folder', {
    initialDir: initialDir && initialDir.trim() ? initialDir.trim() : null,
    title: '选择速写存档目录',
  });
  return res && res.trim() ? res.trim() : null;
}

/** Authorizes a directory for sketch-practice PNG exports and creates it if missing. */
export async function authorizeSketchDirectory(path: string): Promise<string> {
  if (!isTauriDesktopRuntime()) {
    throw new Error('Sketch practice requires the desktop app');
  }
  return invokeNative<string>('authorize_export_directory', { path });
}

export function joinSketchPath(dir: string, fileName: string): string {
  const trimmed = dir.replace(/[\\/]+$/, '');
  const sep = trimmed.includes('\\') && !trimmed.includes('/') ? '\\' : '/';
  return `${trimmed}${sep}${fileName}`;
}

export function formatSketchStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

export function buildSketchFileName(stamp: string, index: number, total: number): string {
  const width = Math.max(2, String(total).length);
  return `速写_${stamp}_${String(index).padStart(width, '0')}.png`;
}

/** Flattens the given document and writes it as an opaque PNG into the archive directory. */
export async function saveSketchPng(docId: string, path: string): Promise<void> {
  const written = await exportNativeDocumentImageToPath({
    docId,
    path,
    format: 'png',
    quality: 1,
    options: { fillWhiteBackground: true },
  });
  if (written === null) {
    throw new Error('Native image export is unavailable');
  }
}

export function formatSketchCountdown(remainingMs: number): string {
  const total = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

export type SketchPracticeStatus = 'running' | 'saving' | 'finished' | 'error';

export interface SketchPracticeSession {
  config: SketchPracticeSettings;
  stamp: string;
  /** 1-based index of the sheet currently on the canvas. */
  currentIndex: number;
  /** Epoch ms when the current sheet's timer expires. */
  deadline: number;
  docId: string | null;
  status: SketchPracticeStatus;
  savedFiles: string[];
  error?: string;
}
