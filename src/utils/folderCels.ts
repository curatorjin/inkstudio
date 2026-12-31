/**
 * Cels that are folders: a character with the body, hair and face on layers of their own is one cel
 * of the timeline. Only the folder is in `timeline.cels`, it hides everything in it on other frames.
 */
import {
  cloneLayerItemForHistory,
  computeGroupLayers,
  getFolderDescendantIds,
  isBackgroundLayerId,
  isLayerEffectivelyLocked,
  resolveUnlockedAncestorEscape,
} from '../hooks/layerManager/layerTreeOps';
import { isFolderLikeLayer, type AnimationTimeline, type LayerItem } from '../types/editor';
import { insertCelAtPlayhead, type OnionSkinFrameInfo } from './animationEngine';
import { getAllCelTracks } from './animationTracks';
import { copiedRulers } from './layerRulers';
import { getPath, isInSymbol } from './layerSymbols';

export interface FolderCelChange {
  layers: LayerItem[];
  timeline: AnimationTimeline;
  activeLayerId: string;
}

/** The selected layers that can go into one cel, without those inside of another selected folder. */
export function getLayersForCel(
  layers: LayerItem[],
  timeline: AnimationTimeline | null | undefined,
  selectedIds: readonly string[]
): string[] {
  const selected = new Set(selectedIds.filter((id) => !isBackgroundLayerId(id)));
  const targets = layers.filter(
    (l) => selected.has(l.id) && !getPath(layers, l.id).slice(1).some((id) => selected.has(id))
  );
  if (!timeline) return targets.map((l) => l.id);
  // A track is a folder with cels in it, and the drawings of a symbol have frames of their own
  const tracks = new Set(getAllCelTracks(timeline).map((track) => track.id));
  const isTaken = (id: string) =>
    isInSymbol(timeline, layers, id) ||
    [id, ...getFolderDescendantIds(layers, id)].some((inside) => tracks.has(inside));
  return targets.some((l) => isTaken(l.id)) ? [] : targets.map((l) => l.id);
}

/**
 * Makes one cel of the selected layers on the current frame. Several layers go into a new folder,
 * a single layer or folder is used as it is. `null` when that isn't possible.
 */
export function createCelFromLayers(
  layers: LayerItem[],
  timeline: AnimationTimeline,
  selectedIds: readonly string[],
  activeLayerId: string,
  name: string
): FolderCelChange | null {
  const targets = getLayersForCel(layers, timeline, selectedIds);
  if (targets.length === 0) return null;
  if (targets.some((id) => isLayerEffectivelyLocked(layers, id))) return null;

  let celId = targets[0];
  let nextLayers = layers;
  if (targets.length > 1) {
    const grouped = computeGroupLayers(layers, targets, activeLayerId);
    if (!grouped) return null;
    celId = grouped.newFolder.id;
    nextLayers = grouped.nextLayers.map((l) => (l.id === celId ? { ...l, name } : l));
  }
  nextLayers = moveIntoTrack(nextLayers, celId, timeline.trackId);

  // Layers that were cels themselves would stay hidden on other frames
  const parts = new Set([...targets, ...targets.flatMap((id) => getFolderDescendantIds(layers, id))]);
  const takeOver = (cels: Record<number, string>) =>
    Object.fromEntries(
      Object.entries(cels).map(([frame, id]) => [frame, parts.has(id) ? celId : id])
    );
  let next: AnimationTimeline = {
    ...timeline,
    cels: takeOver(timeline.cels),
    ...(timeline.otherTracks
      ? {
          otherTracks: timeline.otherTracks.map((track) => ({
            ...track,
            cels: Object.fromEntries(
              Object.entries(track.cels).filter(([, id]) => !parts.has(id))
            ),
          })),
        }
      : {}),
  };
  if (next.cels[next.currentFrame] !== celId) {
    const ids = new Set(nextLayers.map((l) => l.id));
    const inserted = insertCelAtPlayhead(next, next.currentFrame, celId, ids);
    if (!inserted) return null;
    next = inserted.timeline;
  }
  return {
    layers: nextLayers,
    timeline: next,
    activeLayerId: getLayerToDrawOnCel(nextLayers, celId, activeLayerId),
  };
}

/** With several tracks, the cels of a track are in its folder. */
function moveIntoTrack(
  layers: LayerItem[],
  celId: string,
  trackId: string | undefined
): LayerItem[] {
  const isTrackThere = trackId && layers.some((l) => l.id === trackId);
  if (!isTrackThere || getPath(layers, celId).includes(trackId)) return layers;
  const moving = new Set([celId, ...getFolderDescendantIds(layers, celId)]);
  const moved = layers
    .filter((l) => moving.has(l.id))
    .map((l) => (l.id === celId ? { ...l, parentId: trackId } : l));
  const rest = layers.filter((l) => !moving.has(l.id));
  const index = rest.findIndex((l) => l.id === trackId) + 1;
  return [...rest.slice(0, index), ...moved, ...rest.slice(index)];
}

/**
 * Where the pen goes on a cel. In a folder that is the active layer if it is in there, or the layer
 * with the same name, so that one goes on with the hair on the next cel too, or the top one.
 */
export function getLayerToDrawOnCel(
  layers: LayerItem[],
  celId: string,
  activeLayerId: string
): string {
  const cel = layers.find((l) => l.id === celId);
  if (!cel || !isFolderLikeLayer(cel)) return celId;
  const inside = new Set(getFolderDescendantIds(layers, celId));
  if (inside.has(activeLayerId)) return activeLayerId;
  const drawable = layers.filter(
    (l) =>
      inside.has(l.id) &&
      (l.type === 'raster' || l.type === 'vector') &&
      !isLayerEffectivelyLocked(layers, l.id) &&
      getPath(layers, l.id).every((id) => layers.find((p) => p.id === id)?.visible !== false)
  );
  const name = layers.find((l) => l.id === activeLayerId)?.name;
  return (drawable.find((l) => l.name === name) ?? drawable[0] ?? cel).id;
}

export interface LayerCopies {
  /** The copies in the order of the originals */
  copies: LayerItem[];
  /** `[source, new id]` */
  duplicates: Array<[string, string]>;
}

/** Copies layers with everything in them for the folder `parentId`. Pixels are copied by the engine. */
export function copyLayerTrees(
  layers: LayerItem[],
  rootIds: readonly string[],
  parentId: string | null,
  getRootName: (name: string) => string
): LayerCopies {
  const roots = new Set(rootIds);
  const newIds = new Map<string, string>();
  const rootOf = new Map<string, string>();
  for (const root of rootIds) {
    for (const id of [root, ...getFolderDescendantIds(layers, root)]) rootOf.set(id, root);
  }
  const originals = layers.filter((l) => rootOf.has(l.id));
  for (const l of originals) {
    const random = Math.random().toString(36).substring(2, 8);
    newIds.set(l.id, `${l.type}-${Date.now()}-${random}`);
  }
  const copies = originals.map((l) => {
    const id = newIds.get(l.id)!;
    const copy = cloneLayerItemForHistory(l, true);
    const isRoot = roots.has(l.id);
    return {
      ...copy,
      id,
      parentId: isRoot ? parentId : newIds.get(l.parentId!)!,
      rulers: copiedRulers(layers, l, rootOf.get(l.id)!, parentId),
      ...(copy.comicFrames
        ? { comicFrames: copy.comicFrames.map((f) => ({ ...f, layerId: id })) }
        : {}),
      ...(isRoot ? { name: getRootName(l.name), locked: false } : {}),
    };
  });
  return { copies, duplicates: [...newIds] };
}

/** The copy of a cel, right above it. A copy from inside a locked group goes above that group. */
export function duplicateFolderCel(
  layers: LayerItem[],
  celId: string,
  getName: (name: string) => string
): (LayerCopies & { layers: LayerItem[]; celId: string }) | null {
  const index = layers.findIndex((l) => l.id === celId);
  if (index < 0) return null;
  const escape = resolveUnlockedAncestorEscape(layers, celId);
  const parentId = escape ? escape.parentId : (layers[index].parentId ?? null);
  const at = escape ? escape.insertIndex : index;
  const result = copyLayerTrees(layers, [celId], parentId, getName);
  return {
    ...result,
    layers: [...layers.slice(0, at), ...result.copies, ...layers.slice(at)],
    celId: result.duplicates.find(([source]) => source === celId)![1],
  };
}

/** The engine draws onion skins of single layers, so a folder gives one for each layer in it. */
export function expandOnionSkinFolders(
  frames: OnionSkinFrameInfo[],
  layers: LayerItem[]
): OnionSkinFrameInfo[] {
  const byId = new Map(layers.map((l) => [l.id, l]));
  return frames.flatMap((frame) => {
    const cel = byId.get(frame.layerId);
    if (!cel || !isFolderLikeLayer(cel)) return [frame];
    const inside = new Set(getFolderDescendantIds(layers, cel.id));
    return layers
      .filter((l) => inside.has(l.id) && !isFolderLikeLayer(l))
      .reverse()
      .map((l) => ({ ...frame, layerId: l.id }));
  });
}
