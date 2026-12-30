import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { JOINT_HANDLE_PREFIX, createJointHandles, rememberRestPose, resetJoint } from '../jointHandles3D';
import { model3DFormat, parseModel3D } from '../loadModel3D';
import { aimBoneAt, findHumanoidBones, findOtherBones, solveTwoBoneIK } from '../mannequin3D';
import { buildFbx, FBX_JOINTS } from './fbxFixture';

const load = (options?: Parameters<typeof buildFbx>[0]) =>
  parseModel3D(new TextEncoder().encode(buildFbx(options)).buffer as ArrayBuffer, 'fbx');
const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

/** Chains of bone names, each bone the child of the one before */
const rig = (...chains: string[][]) => {
  const root = new THREE.Group();
  for (const chain of chains) {
    let parent: THREE.Object3D = root;
    for (const name of chain) {
      const bone = new THREE.Bone();
      bone.name = THREE.PropertyBinding.sanitizeNodeName(name);
      parent.add(bone);
      parent = bone;
    }
  }
  return root;
};
const LIMBS = ['Shoulder', 'UpperArm', 'LowerArm', 'Hand', 'UpperLeg', 'LowerLeg', 'Foot'];

describe('FBX import', () => {
  it('knows the format by extension', () => {
    expect(model3DFormat('Dancer.FBX')).toBe('fbx');
    expect(model3DFormat('a.blend')).toBeNull();
  });

  it('loads a skinned figure, even if its texture is missing', async () => {
    const model = await load();
    let mesh: THREE.SkinnedMesh | undefined;
    model.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
    });
    expect(mesh!.skeleton.bones).toHaveLength(FBX_JOINTS.length);
    expect((mesh!.material as THREE.MeshPhongMaterial).map ?? null).toBeNull();
  });

  it('stands Z-up files upright after the stage resets the rotation', async () => {
    const model = await load({ zUp: true });
    model.rotation.set(0, 0, 0);
    model.updateMatrixWorld(true);
    const size = new THREE.Box3().setFromObject(model).getSize(new THREE.Vector3());
    expect(size.y).toBeGreaterThan(size.z * 2);
  });

  it('refuses a file with only an animation', async () => {
    await expect(load({ mesh: false })).rejects.toThrow(/no mesh/);
  });

  it('poses limbs and every other bone, and moves the mesh with them', async () => {
    const model = await load();
    model.updateMatrixWorld(true);
    const known = findHumanoidBones(model);
    const others = findOtherBones(model, known);
    expect(known.leftUpperLeg?.name).toBe('mixamorigLeftUpLeg');
    expect(known.rightHand?.name).toBe('mixamorigRightHand');
    expect(Object.keys(others)).toContain('bone:mixamorigLeftHandRing1');
    expect(Object.keys(others)).toContain('bone:Tail');

    const bones = { ...others, ...known };
    rememberRestPose(bones);
    let mesh!: THREE.SkinnedMesh;
    model.traverse((o) => {
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh;
    });
    const bounds = () => {
      model.updateMatrixWorld(true);
      return new THREE.Box3().setFromObject(model, true);
    };
    const before = bounds();

    const hand = at(known.leftHand!);
    const target = hand.clone().add(new THREE.Vector3(-15, 20, 10));
    solveTwoBoneIK(known.leftUpperArm!, known.leftLowerArm!, known.leftHand!, target, new THREE.Vector3(60, 120, -50));
    expect(at(known.leftHand!).distanceTo(target)).toBeLessThan(0.5);
    expect(mesh.skeleton.bones).toContain(known.leftHand);
    expect(bounds().equals(before)).toBe(false);

    const head = at(known.neck!).add(new THREE.Vector3(10, 10, 0));
    aimBoneAt(known.neck!, known.head!, head);
    expect(at(known.head!).sub(at(known.neck!)).normalize().x).toBeCloseTo(Math.SQRT1_2);

    Object.values(bones).forEach((b) => b && resetJoint(b));
    expect(at(known.leftHand!).distanceTo(hand)).toBeLessThan(1e-3);
  });

  it('gives an animal joints to pose', () => {
    const root = rig(['Root', 'Tail1', 'Tail2']);
    const bones = root.getObjectsByProperty('isBone', true) as THREE.Bone[];
    bones.forEach((b) => b.position.set(0, 1, 0));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3));
    geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array([1, 0, 0, 0]), 4));
    geometry.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array([1, 0, 0, 0]), 4));
    const mesh = new THREE.SkinnedMesh(geometry);
    mesh.bind(new THREE.Skeleton(bones));
    root.add(mesh);
    root.updateMatrixWorld(true);
    // Tail2 moves nothing
    const others = findOtherBones(root, findHumanoidBones(root));
    expect(Object.keys(others)).toEqual(['bone:Root', 'bone:Tail1']);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, 1, 6);
    camera.lookAt(0, 1, 0);
    const handles = createJointHandles(others);
    handles.update(camera, 800, 800, 800, null);
    const p = at(others['bone:Tail1']!).project(camera);
    expect(handles.pick(p.x, p.y)).toBe('bone:Tail1');
    expect(JOINT_HANDLE_PREFIX + 'bone:Tail1').toBe('joint:bone:Tail1');
  });

  const side = (s: string, names: string[]) => names.map((n) => n.replace('*', s));
  it.each([
    ['Mixamo', 'mixamorig:Hips', ['Left', 'Right'], ['mixamorig:*Shoulder', 'mixamorig:*Arm', 'mixamorig:*ForeArm', 'mixamorig:*Hand', 'mixamorig:*HandRing1'], ['mixamorig:*UpLeg', 'mixamorig:*Leg', 'mixamorig:*Foot', 'mixamorig:*ToeBase']],
    ['Unreal', 'pelvis', ['l', 'r'], ['clavicle_*', 'upperarm_*', 'lowerarm_*', 'hand_*', 'ring_01_*'], ['thigh_*', 'calf_*', 'foot_*', 'ball_*']],
    ['Blender', 'hips', ['L', 'R'], ['shoulder.*', 'upper_arm.*', 'forearm.*', 'hand.*', 'f_ring.01.*'], ['thigh.*', 'shin.*', 'foot.*', 'toe.*']],
    ['3ds Max', 'Bip001 Pelvis', ['L', 'R'], ['Bip001 * Clavicle', 'Bip001 * UpperArm', 'Bip001 * Forearm', 'Bip001 * Hand', 'Bip001 * Finger0'], ['Bip001 * Thigh', 'Bip001 * Calf', 'Bip001 * Foot', 'Bip001 * Toe0']],
    ['VRM', 'J_Bip_C_Hips', ['L', 'R'], ['J_Bip_*_Shoulder', 'J_Bip_*_UpperArm', 'J_Bip_*_LowerArm', 'J_Bip_*_Hand', 'J_Bip_*_Ring1'], ['J_Bip_*_UpperLeg', 'J_Bip_*_LowerLeg', 'J_Bip_*_Foot', 'J_Bip_*_ToeBase']],
    ['Daz', 'hip', ['l', 'r'], ['*Collar', '*ShldrBend', '*ForearmBend', '*Hand', '*Ring1'], ['*ThighBend', '*Shin', '*Foot', '*Toe']],
  ])('finds the limbs of a %s rig', (_name, hips, sides, arm, leg) => {
    const root = rig([hips], ...sides.flatMap((s) => [side(s, arm), side(s, leg)]));
    const found = findHumanoidBones(root);
    const clean = THREE.PropertyBinding.sanitizeNodeName;
    expect(found.hips?.name).toBe(clean(hips));
    for (const [i, s] of sides.entries()) {
      const names = LIMBS.map((l) => found[(i ? 'right' : 'left') + l]?.name);
      expect(names).toEqual([...side(s, arm).slice(0, 4), ...side(s, leg).slice(0, 3)].map((n) => clean(n)));
    }
  });
});
