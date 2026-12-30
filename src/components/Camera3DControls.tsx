import React, { useState } from 'react';
import { Compass, Focus, Maximize2, RotateCcw, Save, Trash2 } from '../icons';
import {
  savedCameras3DActions,
  scene3DBridge,
  store3DActions,
  use3DStore,
  useSavedCameras3DStore,
} from '../stores';
import {
  CAMERA_3D_ANGLES,
  DEFAULT_CAMERA_VIEW,
  DEFAULT_FOV,
  MAX_FOV,
  MIN_FOV,
  type Camera3DView,
} from '../utils/camera3D';
import type { Camera3DPreset } from '../utils/tool3DRules';
import { fovToFocalLengthMm } from '../utils/studio3DTypes';
import { useI18n } from '../i18n';
import { ScrubSlider, SegmentedControl } from './ui';

const ANGLES: ReadonlyArray<[Camera3DPreset, string]> = [
  ['front', 'Front'],
  ['threeQuarterLeft', '3/4 L'],
  ['threeQuarterRight', '3/4 R'],
  ['highAngle', 'High'],
  ['top', 'Top'],
  ['back', 'Back'],
  ['left', 'Left'],
  ['right', 'Right'],
  ['lowAngle', 'Low'],
  ['bottom', 'Bottom'],
];

/** From flat to strongly distorted, in millimetres of a full-frame lens */
const LENSES = [100, 50, 28, 16];
const lensFov = (mm: number) => Math.round((360 / Math.PI) * Math.atan(12 / mm));

const BUTTON =
  'py-1 px-0.5 min-w-0 truncate rounded-ui-xs border text-[10px] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-default';
const IDLE = 'bg-ui-input border-ui-subtle text-ui-secondary hover:text-ui-primary hover:bg-ui-control-hover';
const ACTIVE = 'bg-ui-accent text-ui-accent-contrast border-transparent font-medium';
const HEADING = 'text-[10px] uppercase tracking-wider text-ui-muted';

/** Camera of the 3D stage: used by the bar over the canvas and by the tool settings. */
export const Camera3DControls: React.FC = () => {
  const { t, tc } = useI18n();
  const camera = use3DStore((s) => s.camera);
  const hasModels = use3DStore((s) => s.objects.length > 0);
  const hasSelection = use3DStore((s) => s.activeObjectId !== null);
  const syncRuler = use3DStore((s) => s.syncCameraPerspective);
  const saved = useSavedCameras3DStore((s) => s.cameras);
  const [name, setName] = useState('');

  const set = (patch: Partial<Camera3DView>) => scene3DBridge.setCamera?.(patch);
  const isAngle = (id: Camera3DPreset) =>
    Math.abs(CAMERA_3D_ANGLES[id].azimuth - camera.azimuth) < 0.1 &&
    Math.abs(CAMERA_3D_ANGLES[id].elevation - camera.elevation) < 0.1;

  const save = () => {
    let number = saved.length + 1;
    const numbered = () => t('Camera {number}', { number });
    while (saved.some((c) => c.name === numbered())) number++;
    savedCameras3DActions.add(name.trim() || numbered(), camera);
    setName('');
  };

  return (
    <>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className={HEADING}>{t('Perspective')}</span>
          <SegmentedControl
            size="xs"
            value={camera.parallel ? 'parallel' : 'perspective'}
            onChange={(v) => set({ parallel: v === 'parallel' })}
            options={[
              { value: 'perspective', label: t('Persp'), title: t('Near things look bigger, as in real life') },
              {
                value: 'parallel',
                label: t('Parallel'),
                title: t('No perspective: parallel lines stay parallel'),
                'data-testid': 'camera-3d-parallel',
              },
            ]}
            aria-label={t('Camera Projection')}
          />
        </div>
        <ScrubSlider
          size="xs"
          data-testid="camera-3d-fov"
          label={t('Lens ({mm}mm)', { mm: fovToFocalLengthMm(camera.fov) })}
          title={t('Higher values make the perspective stronger. The model keeps its size.')}
          unit="°"
          min={MIN_FOV}
          max={MAX_FOV}
          step={1}
          defaultValue={DEFAULT_FOV}
          disabled={camera.parallel}
          value={Math.round(camera.fov)}
          onChange={(fov) => set({ fov })}
        />
        <div className="grid grid-cols-4 gap-1">
          {LENSES.map((mm) => (
            <button
              key={mm}
              type="button"
              data-testid={`camera-3d-lens-${mm}`}
              onClick={() => set({ fov: lensFov(mm), parallel: false })}
              className={`${BUTTON} ${!camera.parallel && Math.round(camera.fov) === lensFov(mm) ? ACTIVE : IDLE}`}
            >
              {`${mm} mm`}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5 pt-1 border-t border-ui-subtle">
        <span className={HEADING}>{t('Camera Angle')}</span>
        <div className="grid grid-cols-5 gap-1">
          {ANGLES.map(([id, label]) => (
            <button
              key={id}
              type="button"
              data-testid={`camera-3d-angle-${id}`}
              title={tc('3dCam', label)}
              onClick={() => set(CAMERA_3D_ANGLES[id])}
              className={`${BUTTON} ${isAngle(id) ? ACTIVE : IDLE}`}
            >
              {tc('3dCam', label)}
            </button>
          ))}
        </div>
        <ScrubSlider
          size="xs"
          data-testid="camera-3d-azimuth"
          label={tc('3dCam', 'Around')}
          unit="°"
          min={-180}
          max={180}
          defaultValue={0}
          value={Math.round(camera.azimuth)}
          onChange={(azimuth) => set({ azimuth })}
        />
        <ScrubSlider
          size="xs"
          data-testid="camera-3d-elevation"
          label={tc('3dCam', 'Up / Down')}
          unit="°"
          min={-89}
          max={89}
          defaultValue={0}
          value={Math.round(camera.elevation)}
          onChange={(elevation) => set({ elevation })}
        />
        <ScrubSlider
          size="xs"
          data-testid="camera-3d-roll"
          label={tc('3dCam', 'Tilt')}
          title={t('Tilts the whole picture. Double-click to level it.')}
          unit="°"
          min={-180}
          max={180}
          defaultValue={0}
          value={Math.round(camera.roll)}
          onChange={(roll) => set({ roll })}
        />
        <ScrubSlider
          size="xs"
          data-testid="camera-3d-zoom"
          label={tc('3dCam', 'Zoom')}
          unit="%"
          min={10}
          max={800}
          logarithmic
          defaultValue={100}
          value={Math.round((DEFAULT_CAMERA_VIEW.size / camera.size) * 100)}
          onChange={(percent) => set({ size: (DEFAULT_CAMERA_VIEW.size * 100) / percent })}
        />
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              ['selected', t('To Model'), t('Bring the selected model into view'), hasSelection, Focus],
              ['all', t('Show All'), t('Bring all models into view'), hasModels, Maximize2],
              ['reset', t('Reset'), t('Reset Camera'), true, RotateCcw],
            ] as const
          ).map(([id, label, title, enabled, Icon]) => (
            <button
              key={id}
              type="button"
              data-testid={`camera-3d-${id}`}
              title={title}
              disabled={!enabled}
              onClick={() => (id === 'reset' ? scene3DBridge.resetCamera?.() : scene3DBridge.frameCamera?.(id))}
              className={`${BUTTON} ${IDLE} flex items-center justify-center gap-1`}
            >
              <Icon className="w-3 h-3 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1 pt-1 border-t border-ui-subtle">
        <span className={HEADING}>{t('Saved Cameras')}</span>
        {saved.map((c) => (
          <div key={c.id} className="flex gap-1">
            <button
              type="button"
              data-testid="camera-3d-saved"
              title={c.name}
              onClick={() => set(c.view)}
              className={`${BUTTON} ${IDLE} flex-1 text-left px-1.5`}
            >
              {c.name}
            </button>
            <button
              type="button"
              data-testid="camera-3d-saved-delete"
              title={t('Delete')}
              aria-label={t('Delete')}
              onClick={() => savedCameras3DActions.remove(c.id)}
              className={`${BUTTON} ${IDLE} px-1.5`}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        ))}
        <form
          className="flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input
            type="text"
            value={name}
            maxLength={60}
            placeholder={t('Name')}
            aria-label={t('Name')}
            data-testid="camera-3d-name"
            onChange={(e) => setName(e.target.value)}
            className="flex-1 min-w-0 px-1.5 py-1 rounded-ui-xs border border-ui-subtle bg-ui-input text-[10px] text-ui-primary"
          />
          <button
            type="submit"
            data-testid="camera-3d-save"
            title={t('Save the current angle and lens to use them again')}
            className={`${BUTTON} ${IDLE} px-1.5 flex items-center gap-1`}
          >
            <Save className="w-3 h-3 shrink-0" />
            {t('Save')}
          </button>
        </form>
      </div>

      <div className="space-y-1.5 pt-1 border-t border-ui-subtle">
        <label className="flex items-center justify-between text-[10px] text-ui-secondary cursor-pointer">
          <span>{t('Live Sync Perspective Ruler')}</span>
          <input
            type="checkbox"
            checked={syncRuler}
            onChange={(e) => store3DActions.setSyncCameraPerspective(e.target.checked)}
          />
        </label>
        <button
          type="button"
          onClick={() => scene3DBridge.syncPerspectiveRulerNow?.()}
          className={`${BUTTON} ${IDLE} w-full flex items-center justify-center gap-1`}
        >
          <Compass className="w-3 h-3 shrink-0 text-ui-accent" />
          <span className="truncate">{t('Sync Ruler to Camera Now')}</span>
        </button>
      </div>
    </>
  );
};
