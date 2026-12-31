import { TranslationDictionary } from '../types';

/** Files of other programs: what was lost on the way in, and why some do not open */
export const ES_IMPORTS: TranslationDictionary = {
  'Import colors from Ink Studio, Clip Studio, Procreate, Photoshop, GIMP, Krita or a .png palette':
    'Importar colores de Ink Studio, Clip Studio, Procreate, Photoshop, GIMP, Krita o una paleta .png',
  'Import Set...': 'Importar conjunto...',
  'Unsupported color set format. Use .json, .cls, .png, .swatches, .aco, .ase, .gpl, .kpl or .act files.':
    'Formato de conjunto de colores no compatible. Usa archivos .json, .cls, .png, .swatches, .aco, .ase, .gpl, .kpl o .act.',
  'The palette file is damaged or incomplete.': 'El archivo de paleta está dañado o incompleto.',
  'The palette file is too large.': 'El archivo de paleta es demasiado grande.',
  'This .act file is not a Photoshop color table.':
    'Este archivo .act no es una tabla de colores de Photoshop.',
  'This .ase file is an Aseprite picture, not a palette. Ink Studio does not open Aseprite pictures.':
    'Este archivo .ase es una imagen de Aseprite, no una paleta. Ink Studio no abre imágenes de Aseprite.',
  'And {count} more': 'Y {count} más',
  'Some Things Look Different': 'Algunas cosas se ven distintas',
  '"{name}" is open, but Ink Studio could not bring over everything in it:':
    '"{name}" está abierto, pero Ink Studio no pudo traer todo lo que contiene:',
  'Unsupported file type. Drop a .glb, .gltf, .obj, or .fbx model, or a .bvh or .jsmp pose.':
    'Tipo de archivo no compatible. Suelta un modelo .glb, .gltf, .obj o .fbx, o una pose .bvh o .jsmp.',
  'Ink Studio does not support this type of file. Drop a 3D model, a pose, or a picture.':
    'Ink Studio no admite este tipo de archivo. Suelta un modelo 3D, una pose o una imagen.',
  'Ink Studio does not support this type of file. Drop a picture, or a file of Krita, Procreate, SAI or GIMP.':
    'Ink Studio no admite este tipo de archivo. Suelta una imagen o un archivo de Krita, Procreate, SAI o GIMP.',
  'Could not import "{name}": {reason}': 'No se pudo importar "{name}": {reason}',
  'This .tpl file does not hold Photoshop tool presets.':
    'Este archivo .tpl no contiene ajustes preestablecidos de herramientas de Photoshop.',
  'Only brushes can be imported from tool presets, these are other tools: {names}.':
    'De los ajustes de herramientas solo se pueden importar pinceles; estas son otras herramientas: {names}.',
  '"{name}" is damaged or is not a MyPaint brush.':
    '"{name}" está dañado o no es un pincel de MyPaint.',
  'Ink Studio has no “{name}” blending mode, the closest one is used':
    'Ink Studio no tiene el modo de fusión “{name}”, se usa el más parecido',
  'Parts outside the canvas were cut off': 'Se recortó lo que quedaba fuera del lienzo',
  'Could not be read and is empty': 'No se pudo leer y está vacía',
  'A mask could not be read and was left out': 'No se pudo leer una máscara y se omitió',
  'Turned-off color channels are shown again':
    'Los canales de color desactivados vuelven a mostrarse',
  'Layer effects were left out': 'Se omitieron los efectos de capa',
  'Vector shapes became pixels': 'Las formas vectoriales se convirtieron en píxeles',
  'Text became pixels and can no longer be edited as text':
    'El texto se convirtió en píxeles y ya no se puede editar como texto',
  'The clone layer became an ordinary copy': 'La capa clonada se convirtió en una copia normal',
  'The layer it copies was not found': 'No se encontró la capa que copia',
  'Ink Studio has no “{name}” filter, it was left out':
    'Ink Studio no tiene el filtro “{name}”, se omitió',
  'The “{name}” filter can look a little different':
    'El filtro “{name}” puede verse un poco distinto',
  'Ink Studio has no “{name}” fill, the layer is empty':
    'Ink Studio no tiene el relleno “{name}”, la capa está vacía',
  'The picture is a separate file and was not loaded':
    'La imagen es un archivo aparte y no se cargó',
  'Reference images were left out': 'Se omitieron las imágenes de referencia',
  'A transform mask was left out, the layer is shown as it was before it':
    'Se omitió una máscara de transformación, la capa se muestra como estaba antes',
  'A colorize mask was left out': 'Se omitió una máscara de coloreado',
  'Animated opacity or position keeps only its first value':
    'La opacidad o posición animada conserva solo su primer valor',
  'The file has more frames than Ink Studio can open, the last ones were left out':
    'El archivo tiene más fotogramas de los que Ink Studio puede abrir, se omitieron los últimos',
  'The file holds more pictures, only the main one was opened':
    'El archivo contiene más imágenes, solo se abrió la principal',
  'Only the first page was opened': 'Solo se abrió la primera página',
  'Part of the file is damaged and was left out': 'Una parte del archivo está dañada y se omitió',
  'Pages were opened as layers': 'Las páginas se abrieron como capas',
  'The 3D model was left out, only its painted layers were opened':
    'Se omitió el modelo 3D, solo se abrieron sus capas pintadas',
  'An animation with groups cannot be put on the timeline, the frames were opened as layers':
    'Una animación con grupos no se puede poner en la línea de tiempo, los fotogramas se abrieron como capas',
  'Extra channels and saved selections were left out':
    'Se omitieron los canales adicionales y las selecciones guardadas',
  'A floating selection became a layer': 'Una selección flotante se convirtió en una capa',
  'An unusual way of mixing layers was replaced with the ordinary one':
    'Una forma poco común de mezclar capas se sustituyó por la normal',
  'Linework of SAI 1 cannot be read, the layer is empty':
    'La capa de líneas de SAI 1 no se puede leer, la capa está vacía',
  'Rulers were left out': 'Se omitieron las reglas',
  '{names} and {count} more': '{names} y {count} más',
  'Import Pose': 'Importar pose',
  '"{name}" is a recorded movement of {count} frames. Which one should the figure take?':
    '"{name}" es un movimiento grabado de {count} fotogramas. ¿Cuál debe tomar la figura?',
  'Imported pose "{name}"': 'Pose "{name}" importada',
  'This file is damaged or is not a pose.': 'Este archivo está dañado o no es una pose.',
  'This is a whole JustSketchMe scene. Export the pose of one character instead, as a .jsmp file.':
    'Esta es una escena completa de JustSketchMe. Exporta la pose de un solo personaje como archivo .jsmp.',
  'No human skeleton was found in this file.':
    'No se encontró un esqueleto humano en este archivo.',
  'This file is too large.': 'Este archivo es demasiado grande.',
  'The canvas is too large: {w}×{h} px. Ink Studio opens up to {max} px on a side.':
    'El lienzo es demasiado grande: {w}×{h} px. Ink Studio abre hasta {max} px por lado.',
  'This is not a real .{ext} file, or it is damaged. Its contents don\'t match the format.':
    'Este no es un archivo .{ext} auténtico o está dañado. Su contenido no corresponde al formato.',
  'This version of the GIMP format is not supported: {version}':
    'Esta versión del formato de GIMP no es compatible: {version}',
  'This kind of TIFF is not supported: {kind}': 'Este tipo de TIFF no es compatible: {kind}',
  'This kind of TIFF is not supported.': 'Este tipo de TIFF no es compatible.',
  'This kind of photo is not supported: {kind}': 'Este tipo de foto no es compatible: {kind}',
  'Ink Studio does not support this type of file.': 'Ink Studio no admite este tipo de archivo.',
  'The file is damaged or incomplete.': 'El archivo está dañado o incompleto.',
  'The file is empty.': 'El archivo está vacío.',
  'This is only a Git LFS link, not the picture itself. Download the file again.':
    'Esto es solo un enlace de Git LFS, no la imagen. Vuelve a descargar el archivo.',
  'Krita, Procreate, SAI, GIMP, OpenRaster': 'Krita, Procreate, SAI, GIMP, OpenRaster',
  '3D Models & Poses': 'Modelos 3D y poses',
};
