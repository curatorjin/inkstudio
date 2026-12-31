import { TranslationDictionary } from '../types';

/** Files of other programs: what was lost on the way in, and why some do not open */
export const JA_IMPORTS: TranslationDictionary = {
  'Import colors from Ink Studio, Clip Studio, Procreate, Photoshop, GIMP, Krita or a .png palette':
    'Ink Studio、CLIP STUDIO、Procreate、Photoshop、GIMP、Krita、または .png パレットから色を読み込む',
  'Import Set...': 'セットを読み込み...',
  'Unsupported color set format. Use .json, .cls, .png, .swatches, .aco, .ase, .gpl, .kpl or .act files.':
    '非対応の形式です。.json、.cls、.png、.swatches、.aco、.ase、.gpl、.kpl、.act のファイルを使用してください。',
  'The palette file is damaged or incomplete.': 'パレットファイルが破損しているか、不完全です。',
  'The palette file is too large.': 'パレットファイルが大きすぎます。',
  'This .act file is not a Photoshop color table.': 'この .act ファイルは Photoshop のカラーテーブルではありません。',
  'This .ase file is an Aseprite picture, not a palette. Ink Studio does not open Aseprite pictures.':
    'この .ase ファイルはパレットではなく Aseprite の画像です。Ink Studio は Aseprite の画像を開けません。',
  'And {count} more': 'ほか {count} 件',
  'Some Things Look Different': '一部の見た目が変わります',
  '"{name}" is open, but Ink Studio could not bring over everything in it:':
    '「{name}」を開きましたが、Ink Studio に取り込めなかった内容があります:',
  'Unsupported file type. Drop a .glb, .gltf, .obj, or .fbx model, or a .bvh or .jsmp pose.':
    '非対応のファイルです。.glb、.gltf、.obj、.fbx のモデル、または .bvh、.jsmp のポーズをドロップしてください。',
  'Ink Studio does not support this type of file. Drop a 3D model, a pose, or a picture.':
    'Ink Studio はこの種類のファイルに対応していません。3D モデル、ポーズ、または画像をドロップしてください。',
  'Ink Studio does not support this type of file. Drop a picture, or a file of Krita, Procreate, SAI or GIMP.':
    'Ink Studio はこの種類のファイルに対応していません。画像、または Krita、Procreate、SAI、GIMP のファイルをドロップしてください。',
  'Could not import "{name}": {reason}': '「{name}」を読み込めませんでした: {reason}',
  'This .tpl file does not hold Photoshop tool presets.':
    'この .tpl ファイルに Photoshop のツールプリセットは含まれていません。',
  'Only brushes can be imported from tool presets, these are other tools: {names}.':
    'ツールプリセットから読み込めるのはブラシだけです。次は別のツールです: {names}。',
  '"{name}" is damaged or is not a MyPaint brush.': '「{name}」は破損しているか、MyPaint のブラシではありません。',
  'Ink Studio has no “{name}” blending mode, the closest one is used':
    'Ink Studio に「{name}」の合成モードがないため、最も近いものを使います',
  'Parts outside the canvas were cut off': 'キャンバスの外側は切り取られました',
  'Could not be read and is empty': '読み取れなかったため空になっています',
  'A mask could not be read and was left out': 'マスクを読み取れなかったため省かれました',
  'Turned-off color channels are shown again': 'オフにしたカラーチャンネルが再び表示されます',
  'Layer effects were left out': 'レイヤー効果は省かれました',
  'Vector shapes became pixels': 'ベクター図形はピクセルになりました',
  'Text became pixels and can no longer be edited as text': 'テキストはピクセルになり、テキストとして編集できません',
  'The clone layer became an ordinary copy': '複製レイヤーは通常のコピーになりました',
  'The layer it copies was not found': 'コピー元のレイヤーが見つかりませんでした',
  'Ink Studio has no “{name}” filter, it was left out': 'Ink Studio に「{name}」フィルターがないため省かれました',
  'The “{name}” filter can look a little different': '「{name}」フィルターの見た目が少し変わることがあります',
  'Ink Studio has no “{name}” fill, the layer is empty': 'Ink Studio に「{name}」の塗りつぶしがないため、レイヤーは空です',
  'The picture is a separate file and was not loaded': '画像は別ファイルのため読み込まれませんでした',
  'Reference images were left out': '参照画像は省かれました',
  'A transform mask was left out, the layer is shown as it was before it':
    '変形マスクは省かれ、レイヤーは変形前の状態で表示されます',
  'A colorize mask was left out': '着色マスクは省かれました',
  'Animated opacity or position keeps only its first value': 'アニメーションする不透明度や位置は最初の値だけが残ります',
  'The file has more frames than Ink Studio can open, the last ones were left out':
    'フレーム数が Ink Studio で開ける上限を超えているため、最後の部分は省かれました',
  'The file holds more pictures, only the main one was opened': 'ファイルに複数の画像がありますが、メインの画像だけを開きました',
  'Only the first page was opened': '最初のページだけを開きました',
  'Part of the file is damaged and was left out': 'ファイルの一部が破損しているため省かれました',
  'Pages were opened as layers': 'ページはレイヤーとして開かれました',
  'The 3D model was left out, only its painted layers were opened': '3D モデルは省かれ、描かれたレイヤーだけを開きました',
  'An animation with groups cannot be put on the timeline, the frames were opened as layers':
    'グループを含むアニメーションはタイムラインに置けないため、フレームはレイヤーとして開かれました',
  'Extra channels and saved selections were left out': '追加チャンネルと保存された選択範囲は省かれました',
  'A floating selection became a layer': 'フローティング選択範囲はレイヤーになりました',
  'An unusual way of mixing layers was replaced with the ordinary one':
    '特殊なレイヤー合成方法は通常のものに置き換えられました',
  'Linework of SAI 1 cannot be read, the layer is empty': 'SAI 1 のペン入れレイヤーは読み取れないため、レイヤーは空です',
  'Rulers were left out': '定規は省かれました',
  '{names} and {count} more': '{names} ほか {count} 件',
  'Import Pose': 'ポーズを読み込む',
  '"{name}" is a recorded movement of {count} frames. Which one should the figure take?':
    '「{name}」は {count} フレームの動きの記録です。どのフレームのポーズを使いますか？',
  'Imported pose "{name}"': 'ポーズ「{name}」を読み込みました',
  'This file is damaged or is not a pose.': 'このファイルは破損しているか、ポーズではありません。',
  'This is a whole JustSketchMe scene. Export the pose of one character instead, as a .jsmp file.':
    'これは JustSketchMe のシーン全体です。1 体のキャラクターのポーズを .jsmp ファイルとして書き出してください。',
  'No human skeleton was found in this file.': 'このファイルに人型の骨格が見つかりませんでした。',
  'This file is too large.': 'ファイルが大きすぎます。',
  'The canvas is too large: {w}×{h} px. Ink Studio opens up to {max} px on a side.':
    'キャンバスが大きすぎます: {w}×{h} px。Ink Studio で開けるのは一辺 {max} px までです。',
  'This is not a real .{ext} file, or it is damaged. Its contents don\'t match the format.':
    'これは本物の .{ext} ファイルではないか、破損しています。内容が形式と一致しません。',
  'This version of the GIMP format is not supported: {version}':
    'このバージョンの GIMP 形式には対応していません: {version}',
  'This kind of TIFF is not supported: {kind}': 'この種類の TIFF には対応していません: {kind}',
  'This kind of TIFF is not supported.': 'この種類の TIFF には対応していません。',
  'This kind of photo is not supported: {kind}': 'この種類の写真には対応していません: {kind}',
  'Ink Studio does not support this type of file.': 'Ink Studio はこの種類のファイルに対応していません。',
  'The file is damaged or incomplete.': 'ファイルが破損しているか、不完全です。',
  'The file is empty.': 'ファイルが空です。',
  'This is only a Git LFS link, not the picture itself. Download the file again.':
    'これは Git LFS のリンクだけで、画像そのものではありません。もう一度ダウンロードしてください。',
  'Krita, Procreate, SAI, GIMP, OpenRaster': 'Krita、Procreate、SAI、GIMP、OpenRaster',
  '3D Models & Poses': '3D モデルとポーズ',
};
