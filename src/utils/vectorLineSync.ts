import { multiplayerService } from '../services/multiplayerService';
import type { VectorStroke } from '../types/editor';
import {
  getNativeVectorBrushFile,
  nativeMissingVectorBrushFiles,
  nativeRedrawVectorLayer,
  nativeVectorBrushFiles,
  putNativeVectorBrushFile,
} from './nativeEngineBridge';
import type { StrokeListChange } from './vectorEngine';

/**
 * Lines of vector layers in a collab session. Peers paint them themselves, so they get what changed
 * in the list and the files of the brushes (settings and pictures) they do not have yet.
 */

const linesListeners = new Set<() => void>();

/** Calls back when lines changed outside the line tool: pen, undo, other people. */
export function subscribeLinesChanged(listener: () => void): () => void {
  linesListeners.add(listener);
  return () => linesListeners.delete(listener);
}

export function notifyLinesChanged(): void {
  for (const listener of [...linesListeners]) listener();
}

interface LineSyncHost {
  /** Peers have these lines now, or get them right away: the layer diff must not send them. */
  markSynced: (layerId: string, lines: VectorStroke[]) => void;
  getBrushIds: () => string[];
}

let host: LineSyncHost | null = null;

export function registerLineSyncHost(next: LineSyncHost): () => void {
  host = next;
  return () => {
    if (host === next) host = null;
  };
}

const brushIdsOf = (lines: VectorStroke[]) => [
  ...new Set(lines.flatMap((line) => (line.brushId ? [line.brushId] : []))),
];

let sending: Promise<unknown> = Promise.resolve();

/**
 * Tells peers what changed in the lines of a layer. `lines` is the list after the change and
 * `strokeId` the stroke of the pen that made it: its live draft becomes the new lines.
 */
export function publishLineChange(
  layerId: string,
  change: StrokeListChange,
  lines: VectorStroke[],
  strokeId?: string
): void {
  if (!multiplayerService.isConnected()) return;
  host?.markSynced(layerId, lines);
  const added = change.added.map(({ stroke }) => stroke);
  sending = sending
    .then(() => sendFiles(brushIdsOf(added)))
    .catch((err) => console.warn('[Collab] Sending the brush of a line failed:', err))
    .then(() => {
      if (!strokeId || change.removed.length > 0) {
        multiplayerService.sendLineChange(layerId, change, lines);
        return;
      }
      added.forEach((line, i) => {
        const end = line.knots[line.knots.length - 1];
        const id = i === 0 ? strokeId : line.id;
        multiplayerService.sendStrokeFinish(id, layerId, end, undefined, line);
      });
    });
}

// --- Brush files ---------------------------------------------------------------------------------
//
// They travel as brush assets. Relays only look at the 32 hex digits and the picture type of those,
// so also the settings go as a "picture"; older versions drop them because the digits do not match.

const PREFIX = 'vbrush:';
const MAGIC = [0x49, 0x4e, 0x4b, 0x56, 0x42, 0x31];
const HEADER_BYTES = MAGIC.length + 64 + 4;
const PART_BYTES = 1.9 * 1024 * 1024;
const RETRY_MS = 15_000;

const shortId = (id: string) => id.slice(PREFIX.length, PREFIX.length + 28);
const partHash = (id: string, index: number) => shortId(id) + index.toString(16).padStart(4, '0');

function packPart(id: string, bytes: Uint8Array, index: number): Uint8Array {
  const data = bytes.subarray(index * PART_BYTES, (index + 1) * PART_BYTES);
  const out = new Uint8Array(HEADER_BYTES + data.length);
  out.set(MAGIC);
  out.set(new TextEncoder().encode(id.slice(PREFIX.length)), MAGIC.length);
  const view = new DataView(out.buffer);
  view.setUint16(HEADER_BYTES - 4, index, true);
  view.setUint16(HEADER_BYTES - 2, partCount(bytes), true);
  out.set(data, HEADER_BYTES);
  return out;
}

const partCount = (bytes: Uint8Array) => Math.max(1, Math.ceil(bytes.length / PART_BYTES));

async function sendFiles(brushIds: string[]): Promise<void> {
  for (const brushId of brushIds) {
    if (multiplayerService.hasSentAssetToRoom(partHash(brushId, 0))) continue;
    // The settings last: whoever has them knows which pictures they need
    for (const id of (await nativeVectorBrushFiles(brushId)).reverse()) {
      if (multiplayerService.hasSentAssetToRoom(partHash(id, 0))) continue;
      const bytes = await getNativeVectorBrushFile(id);
      for (let i = 0; bytes.length > 0 && i < partCount(bytes); i++) {
        multiplayerService.sendBrushAssetData(partHash(id, i), 'image/png', packPart(id, bytes, i));
      }
    }
  }
}

/** Answers a peer who asks for a brush asset, if it is a file of a line's brush. */
export async function answerLineBrushRequest(hash: string, peerId?: string | number): Promise<void> {
  for (const brushId of host?.getBrushIds() ?? []) {
    for (const id of await nativeVectorBrushFiles(brushId)) {
      if (!hash.startsWith(shortId(id))) continue;
      const index = parseInt(hash.slice(28), 16);
      const bytes = await getNativeVectorBrushFile(id);
      if (bytes.length > 0 && index < partCount(bytes)) {
        multiplayerService.sendBrushAssetData(hash, 'image/png', packPart(id, bytes, index), peerId);
      }
      return;
    }
  }
}

/** Parts of files that are not complete yet. */
const arriving = new Map<string, Uint8Array[]>();
const requestedAt = new Map<string, number>();
/** Layers with lines that were painted without their brush. */
const waiting = new Map<string, { docId: string; layerId: string; brushIds: string[] }>();
const complete = new Set<string>();

function request(hash: string): void {
  const now = Date.now();
  if (now - (requestedAt.get(hash) ?? -Infinity) < RETRY_MS) return;
  requestedAt.set(hash, now);
  multiplayerService.sendBrushAssetRequest(hash);
}

/** Takes a brush asset if it is a file of a line's brush. */
export function receiveLineBrushFile(packet: Uint8Array): boolean {
  if (packet.length < HEADER_BYTES || MAGIC.some((byte, i) => packet[i] !== byte)) return false;
  const id = PREFIX + new TextDecoder().decode(packet.subarray(MAGIC.length, MAGIC.length + 64));
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const index = view.getUint16(HEADER_BYTES - 4, true);
  const count = view.getUint16(HEADER_BYTES - 2, true);
  if (!/^vbrush:[0-9a-f]{64}$/.test(id) || count === 0 || count > 32 || index >= count) return true;
  const parts = arriving.get(id) ?? [];
  parts[index] = packet.slice(HEADER_BYTES);
  arriving.set(id, parts);
  const missing = Array.from({ length: count }, (_, i) => i).filter((i) => !parts[i]);
  if (missing.length > 0) {
    // Parts sent one after the other arrive by themselves; asked for ones have to be asked for
    if (requestedAt.has(partHash(id, 0))) missing.forEach((i) => request(partHash(id, i)));
    return true;
  }
  arriving.delete(id);
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  void putNativeVectorBrushFile(id, bytes)
    .then(repaintWaiting)
    .catch((err) => console.warn('[Collab] A brush file could not be stored:', err));
  return true;
}

/** Asks for what the brushes still need. `true` once nothing is missing. */
async function haveBrushes(brushIds: string[]): Promise<boolean> {
  const missing = await nativeMissingVectorBrushFiles(brushIds.filter((id) => !complete.has(id)));
  if (missing.length === 0) {
    brushIds.forEach((id) => complete.add(id));
    return true;
  }
  missing.forEach((id) => request(partHash(id, 0)));
  return false;
}

async function repaintWaiting(): Promise<void> {
  for (const [key, { docId, layerId, brushIds }] of [...waiting]) {
    if (!(await haveBrushes(brushIds)) || !waiting.delete(key)) continue;
    await nativeRedrawVectorLayer(docId, layerId).catch(() => {});
  }
}

/**
 * Gets the brushes of lines that came from others. Call it before painting the lines: the layer is
 * painted again when a brush arrives after that.
 */
export function fetchMissingLineBrushes(docId: string, layerId: string, lines: VectorStroke[]): void {
  const brushIds = brushIdsOf(lines).filter((id) => !complete.has(id));
  if (brushIds.length === 0 || !multiplayerService.isConnected()) return;
  const key = `${docId}/${layerId}`;
  const others = waiting.get(key)?.brushIds ?? [];
  waiting.set(key, { docId, layerId, brushIds: [...new Set([...others, ...brushIds])] });
  void haveBrushes(brushIds)
    .then((done) => {
      const now = waiting.get(key);
      if (!done || !now) return;
      now.brushIds = now.brushIds.filter((id) => !brushIds.includes(id));
      if (now.brushIds.length === 0) waiting.delete(key);
    })
    .catch(() => {});
}
