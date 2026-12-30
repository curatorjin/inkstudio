/** Joints of the test figure: name, parent, position in centimeters. The left side is at +X. */
export const FBX_JOINTS: Array<[string, string | null, [number, number, number]]> = [
  ['mixamorig:Hips', null, [0, 95, 0]],
  ['mixamorig:Spine', 'mixamorig:Hips', [0, 110, 0]],
  ['mixamorig:Spine1', 'mixamorig:Spine', [0, 130, 0]],
  ['mixamorig:Neck', 'mixamorig:Spine1', [0, 150, 0]],
  ['mixamorig:Head', 'mixamorig:Neck', [0, 160, 0]],
  ...(['Left', 'Right'] as const).flatMap((side): Array<[string, string, [number, number, number]]> => {
    const x = side === 'Left' ? 1 : -1;
    const n = (part: string) => `mixamorig:${side}${part}`;
    return [
      [n('Shoulder'), 'mixamorig:Spine1', [5 * x, 145, 0]],
      [n('Arm'), n('Shoulder'), [18 * x, 145, 0]],
      [n('ForeArm'), n('Arm'), [45 * x, 145, 0]],
      [n('Hand'), n('ForeArm'), [70 * x, 145, 0]],
      [n('HandRing1'), n('Hand'), [80 * x, 145, 0]],
      [n('UpLeg'), 'mixamorig:Hips', [10 * x, 90, 0]],
      [n('Leg'), n('UpLeg'), [10 * x, 50, 0]],
      [n('Foot'), n('Leg'), [10 * x, 8, 0]],
    ];
  }),
  ['Tail', 'mixamorig:Hips', [0, 90, -20]],
];

/** An ASCII FBX file: a box around every joint, bound to it, and a texture that isn't there. */
export function buildFbx({ zUp = false, mesh = true }: { zUp?: boolean; mesh?: boolean } = {}): string {
  type Vec = [number, number, number];
  const turn = ([x, y, z]: Vec): Vec => (zUp ? [x, -z, y] : [x, y, z]);
  const joints = FBX_JOINTS.map(([name, parent, p]) => ({ name, parent, p: turn(p) }));
  const vertices: number[] = [];
  const polygons: number[] = [];
  const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
  joints.forEach(({ p }, j) => {
    for (let i = 0; i < 8; i++) {
      vertices.push(p[0] + (i & 1 ? 5 : -5), p[1] + (i & 2 ? 5 : -5), p[2] + (i & 4 ? 5 : -5));
    }
    for (const f of faces) f.forEach((v, i) => polygons.push(i === 3 ? -(j * 8 + v) - 1 : j * 8 + v));
  });

  const node = (head: string, body: string[]): string[] => [`${head} {`, ...body.map((l) => `\t${l}`), '}'];
  const array = (name: string, values: number[]) => node(`${name}: *${values.length}`, [`a: ${values.join(',')}`]);
  const moved = (p: Vec) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...p, 1];
  const property = (name: string, type: string, values: Array<number | string>) =>
    `P: "${name}", "${type}", "", "A",${values.join(',')}`;

  const objects: string[] = [];
  const links: string[] = [];
  const link = (from: number, to: number, prop?: string) =>
    links.push(prop ? `C: "OP",${from},${to}, "${prop}"` : `C: "OO",${from},${to}`);

  joints.forEach(({ name, parent, p }, j) => {
    const up = joints.findIndex((o) => o.name === parent);
    const local = up < 0 ? p : p.map((v, i) => v - joints[up].p[i]);
    objects.push(
      ...node(`Model: ${1000 + j}, "Model::${name}", "LimbNode"`, [
        'Version: 232',
        ...node('Properties70: ', [property('Lcl Translation', 'Lcl Translation', local)]),
      ])
    );
    link(1000 + j, up < 0 ? 0 : 1000 + up);
  });

  if (mesh) {
    objects.push(
      ...node('Geometry: 10, "Geometry::Body", "Mesh"', [
        ...array('Vertices', vertices),
        ...array('PolygonVertexIndex', polygons),
      ]),
      ...node('Model: 11, "Model::Body", "Mesh"', ['Version: 232']),
      ...node('Material: 12, "Material::Skin", ""', [
        'ShadingModel: "phong"',
        ...node('Properties70: ', [property('DiffuseColor', 'Color', [0.8, 0.5, 0.4])]),
      ]),
      ...node('Texture: 13, "Texture::Skin", ""', [
        'FileName: "C:\\work\\skin.png"',
        'RelativeFilename: "textures\\skin.png"',
      ]),
      ...node('Deformer: 14, "Deformer::Skin", "Skin"', ['Version: 101'])
    );
    link(11, 0);
    link(10, 11);
    link(12, 11);
    link(13, 12, 'DiffuseColor');
    link(14, 10);
    joints.forEach(({ p }, j) => {
      objects.push(
        ...node(`Deformer: ${2000 + j}, "SubDeformer::${j}", "Cluster"`, [
          ...array('Indexes', Array.from({ length: 8 }, (_, i) => j * 8 + i)),
          ...array('Weights', Array(8).fill(1)),
          ...array('Transform', moved(p.map((v) => -v) as Vec)),
          ...array('TransformLink', moved(p)),
        ])
      );
      link(2000 + j, 14);
      link(1000 + j, 2000 + j);
    });
  }

  return [
    '; FBX 7.4.0 project file',
    '; ----------------------------------------------------',
    '',
    ...node('FBXHeaderExtension: ', ['FBXHeaderVersion: 1003', 'FBXVersion: 7400']),
    ...node('GlobalSettings: ', [
      'Version: 1000',
      ...node('Properties70: ', [property('UpAxis', 'int', [zUp ? 2 : 1])]),
    ]),
    ...node('Objects: ', objects),
    ...node('Connections: ', links),
    '',
  ].join('\n');
}
