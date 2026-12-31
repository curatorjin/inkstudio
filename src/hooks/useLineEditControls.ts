import { getPaintBrushSettings, interactiveToolBridge, useToolStore } from '../stores';
import { getSelectedLines, useLineSelectionStore } from '../stores/useLineSelectionStore';
import { simplifyLine, smoothLine, withThickness } from '../utils/lineEdit';
import { storeNativeVectorBrush } from '../utils/nativeEngineBridge';

/** Values and actions of the lines selected with the Edit Lines tool. */
export function useLineEditControls() {
  const state = useLineSelectionStore();
  const lines = getSelectedLines(state);
  const [first] = lines;
  const edit = () => interactiveToolBridge.lineEdit;

  return {
    count: lines.length,
    pointCount: Object.values(state.knots).reduce((sum, k) => sum + k.length, 0),
    thickness: first?.baseWidth ?? 0,
    opacity: Math.round((first?.opacity ?? 1) * 100),
    setThickness: (value: number) =>
      edit()?.apply((line) => withThickness(line, value), 'Line Thickness', true),
    setOpacity: (value: number) =>
      edit()?.apply((line) => ({ ...line, opacity: value / 100 }), 'Line Opacity', true),
    smooth: () =>
      edit()?.apply(
        (line) => smoothLine(line, useToolStore.getState().lineToolSettings.strength / 100),
        'Smooth Lines'
      ),
    simplify: () =>
      edit()?.apply((line) => simplifyLine(line, Math.max(0.5, line.baseWidth * 0.06)), 'Simplify Lines'),
    useColor: () => {
      const color = useToolStore.getState().primaryColor;
      edit()?.apply((line) => (line.color === color ? line : { ...line, color }), 'Line Color');
    },
    useBrush: async () => {
      const brushId = await storeNativeVectorBrush(getPaintBrushSettings()).catch((err) => {
        console.warn('[Vector] Storing the brush failed:', err);
        return null;
      });
      if (!brushId) return;
      edit()?.apply((line) => {
        const { reach: _, ...rest } = line;
        const seed = line.seed ?? Math.floor(Math.random() * 2 ** 32).toString(16);
        return { ...rest, brushId, seed };
      }, 'Line Brush');
    },
    toggleCorners: () => edit()?.toggleCorners(),
    remove: () => edit()?.removeSelected(),
  };
}
