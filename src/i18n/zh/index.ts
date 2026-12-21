import { TranslationDictionary } from '../types';
import { ZH_COMMON } from './common';
import { ZH_MENU } from './menu';
import { ZH_WORKSPACE } from './workspace';
import { ZH_BRUSHES } from './brushes';
import { ZH_LAYERS } from './layers';
import { ZH_COLOR } from './color';
import { ZH_MANGA_AND_3D } from './mangaAnd3d';
import { ZH_SETTINGS } from './settings';

export const ZH_DICTIONARY_DOMAINS: Readonly<Record<string, TranslationDictionary>> = {
  common: ZH_COMMON,
  menu: ZH_MENU,
  workspace: ZH_WORKSPACE,
  brushes: ZH_BRUSHES,
  layers: ZH_LAYERS,
  color: ZH_COLOR,
  mangaAnd3d: ZH_MANGA_AND_3D,
  settings: ZH_SETTINGS,
};

export const ZH_DICTIONARY: TranslationDictionary = Object.assign(
  Object.create(null) as TranslationDictionary,
  ZH_COMMON,
  ZH_MENU,
  ZH_WORKSPACE,
  ZH_BRUSHES,
  ZH_LAYERS,
  ZH_COLOR,
  ZH_MANGA_AND_3D,
  ZH_SETTINGS
);

export { ZH_COMMON, ZH_MENU, ZH_WORKSPACE, ZH_BRUSHES, ZH_LAYERS, ZH_COLOR, ZH_MANGA_AND_3D, ZH_SETTINGS };
