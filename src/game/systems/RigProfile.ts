import * as THREE from 'three';

export type CoreSlot =
  | 'hips'
  | 'spine'
  | 'chest'
  | 'neck'
  | 'head'
  | 'shoulderL'
  | 'armL'
  | 'elbowL'
  | 'wristL'
  | 'shoulderR'
  | 'armR'
  | 'elbowR'
  | 'wristR'
  | 'legL'
  | 'kneeL'
  | 'ankleL'
  | 'legR'
  | 'kneeR'
  | 'ankleR'
  | 'ballL'
  | 'ballR';

export const CORE_SLOTS: readonly CoreSlot[] = [
  'hips',
  'spine',
  'chest',
  'neck',
  'head',
  'shoulderL',
  'armL',
  'elbowL',
  'wristL',
  'shoulderR',
  'armR',
  'elbowR',
  'wristR',
  'legL',
  'kneeL',
  'ankleL',
  'legR',
  'kneeR',
  'ankleR',
  'ballL',
  'ballR',
];

export const CORE_SLOT_INDEX: Readonly<Record<CoreSlot, number>> = CORE_SLOTS.reduce(
  (acc, slot, i) => {
    acc[slot] = i;
    return acc;
  },
  {} as Record<CoreSlot, number>,
);

export type HairKind = 'front' | 'side' | 'back';
export type CapeChainKind = 'middle' | 'front' | 'side';

export interface CapeGlowProfile {
  /** Exact GLTF material names used by the cape meshes. */
  readonly materials: readonly string[];
  readonly color: number;
  readonly intensity: number;
  readonly pulse: number;
  readonly lightIntensity: number;
}

export interface RigProfile {
  readonly id: 'girl' | 'boy';
  /** Optional subtle emissive tint and a small unshadowed light attached to the cape rig. */
  readonly capeGlow?: CapeGlowProfile;
  readonly displayName: string;
  readonly url: string;
  /** Exact runtime bone names after THREE.GLTFLoader name sanitization. */
  readonly coreBones: Partial<Record<CoreSlot, string>>;
  readonly hairChains: readonly { names: readonly string[]; kind: HairKind; sideSign: number }[];
  /** Girl: back cape controlled by a single scarf bone. */
  readonly scarfCapeBone?: string;
  /** Girl: flat collar/cape leaf bones for subtle secondary sway. */
  readonly capeAccentBones?: readonly string[];
  /** Boy: dedicated cape skeleton root bone whose parent is reparented to chest. */
  readonly capeRootBone?: string;
  readonly capeChains?: readonly { names: readonly string[]; kind: CapeChainKind; sideSign: number }[];
  readonly capsuleRadius: number;
  readonly capsuleHeight: number;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  readonly jumpSpeed: number;
  readonly phaseOffset: number;
  /** Optional fallback colors ONLY for untextured materials (never alters GLB file or rigs). */
  readonly fallbackPalette?: Readonly<Record<string, { color: number; metalness?: number; roughness?: number }>>;
}

/**
 * Girl rig: 1 skeleton, 45 joints, 11 skinned meshes.
 * Joint names verified via THREE.GLTFLoader (spaces sanitized to underscores).
 * Forward = +Z, up = +Y, anatomical left = +X.
 */
export const GIRL_RIG: RigProfile = {
  id: 'girl',
  displayName: 'Girl',
  capeGlow: {
    materials: ['cape1', 'cape2'],
    color: 0xff9bd4,
    intensity: 1.15,
    pulse: 0.15,
    lightIntensity: 0.92,
  },
  url: '/models/characters/girl.glb',
  coreBones: {
    hips: 'Hips_43',
    spine: 'Spine_36',
    chest: 'Chest_35',
    neck: 'Neck_6',
    head: 'Head_5',
    shoulderL: 'Left_shoulder_15',
    armL: 'Left_arm_14',
    elbowL: 'Left_elbow_13',
    wristL: 'Left_wrist_12',
    shoulderR: 'Right_shoulder_24',
    armR: 'Right_arm_23',
    elbowR: 'Right_elbow_22',
    wristR: 'Right_wrist_21',
    legL: 'Left_leg_39',
    kneeL: 'Left_knee_38',
    ankleL: 'Left_ankle_37',
    legR: 'Right_leg_42',
    kneeR: 'Right_knee_41',
    ankleR: 'Right_ankle_40',
  },
  hairChains: [
    { names: ['Hair12_0'], kind: 'front', sideSign: 0 },
    { names: ['Hair22_1'], kind: 'front', sideSign: 0.3 },
    { names: ['Hair32_2'], kind: 'front', sideSign: 0 },
    { names: ['Hair42_3'], kind: 'back', sideSign: 0.2 },
    { names: ['Hair52_4'], kind: 'back', sideSign: 0 },
  ],
  scarfCapeBone: 'Scarf1_25',
  capeAccentBones: [
    'Cape11R_26',
    'Cape21R_29',
    'Cape31R_27',
    'Cape41R_28',
    'Cape11L_31',
    'Cape21L_32',
    'Cape31L_33',
    'Cape41L_34',
    'Cape51_30',
  ],
  capsuleRadius: 0.25,
  capsuleHeight: 1.52,
  walkSpeed: 2.6,
  runSpeed: 6.3,
  jumpSpeed: 7.6,
  phaseOffset: 0.0,
  // Authored untextured materials in girl.glb lost their external PNG links (never packed
  // in 2021.blend or shipped in the zip). Original rigs/geometry/skin weights/textures
  // remain untouched; palette is applied to material.color on load and toggleable with F.
  fallbackPalette: {
    Body: { color: 0xeadcc3, roughness: 0.78 },
    head: { color: 0x43322b, roughness: 0.85 },
    mask: { color: 0xc94136, roughness: 0.82 }, // from authored .blend Base Color [0.8, 0.168, 0.159]
    eyes: { color: 0x19161d, roughness: 0.3 },
    neckpiece: { color: 0xd98b3c, roughness: 0.75 },
    cape1: { color: 0xc9432b, roughness: 0.86 },
    cape2: { color: 0xc9432b, roughness: 0.84 },
    chestpiece: { color: 0xd8b05a, metalness: 0.35, roughness: 0.45 },
    Belts: { color: 0x5c3d28, roughness: 0.85 },
    hair: { color: 0x3a2923, roughness: 0.8 },
  },
};

/**
 * Boy rig: 2 skeletons (body 83 joints under SKELETON, cape 27 joints under SKELETON_CAPE),
 * 15 skinned meshes, 3 embedded PNG textures. Textures & materials fully intact.
 */
export const BOY_RIG: RigProfile = {
  id: 'boy',
  displayName: 'Boy',
  capeGlow: {
    materials: ['M_Cape'],
    color: 0x81dcff,
    intensity: 1.38,
    pulse: 0.18,
    lightIntensity: 1.18,
  },
  url: '/models/characters/boy.glb',
  coreBones: {
    hips: 'Root_02',
    spine: 'Chest_01_JNT_03',
    chest: 'Chest_02_JNT_04',
    neck: 'Neck_JNT_05',
    head: 'Head_JNT_06',
    shoulderL: 'L_Clavicle_JNT_00',
    armL: 'L_Arm_JNT_050',
    elbowL: 'L_Elbow_JNT_052',
    wristL: 'L_Hand_JNT_051',
    shoulderR: 'R_Clavicle_JNT_042',
    armR: 'R_Arm_JNT_043',
    elbowR: 'R_Elbow_JNT_044',
    wristR: 'R_Hand_JNT_045',
    legL: 'L_Leg_062',
    kneeL: 'L_Knee_JNT_063',
    ankleL: 'L_Ankle_JNT_064',
    legR: 'R_Leg_057',
    kneeR: 'R_Knee_JNT_058',
    ankleR: 'R_Ankle_JNT_059',
    ballL: 'L_Ball_JNT_065',
    ballR: 'R_Ball_JNT_060',
  },
  hairChains: [
    { names: ['L_Frontlock_01_JNT_08', 'L_Frontlock_02_JNT_09', 'L_Frontlock_03_JNT_010'], kind: 'side', sideSign: 1 },
    { names: ['R_Frontlock_01_JNT_012', 'R_Frontlock_02_JNT_013', 'R_Frontlock_03_JNT_014'], kind: 'side', sideSign: -1 },
    { names: ['L_Hairlock1_01_JNT_016', 'L_Hairlock1_02_JNT_018'], kind: 'back', sideSign: 0.6 },
    { names: ['L_Hairlock2_01_JNT_019', 'L_Hairlock2_02_JNT_020'], kind: 'back', sideSign: 0.25 },
    { names: ['Middle_Hairlock_01_JNT_022', 'Middle_Hairlock_02_JNT_023'], kind: 'back', sideSign: 0 },
    { names: ['R_Hairlock2_01_JNT_025', 'R_Hairlock2_02_JNT_026'], kind: 'back', sideSign: -0.25 },
    { names: ['R_Hairlock1_01_JNT_028', 'R_Hairlock1_02_JNT_029'], kind: 'back', sideSign: -0.6 },
    { names: ['Front_Bang_01_JNT_031', 'Front_Bang_02_JNT_032'], kind: 'front', sideSign: 0.3 },
    { names: ['Front_Bang_Small_01_JNT_034', 'Front_Bang_Small_02_JNT_036'], kind: 'front', sideSign: 0.5 },
  ],
  capeRootBone: 'Root_Cape_067',
  capeChains: [
    {
      kind: 'middle',
      sideSign: 0,
      names: ['Middle_Cape_01_JNT_068', 'Middle_Cape_02_JNT_069', 'Middle_Cape_03_JNT_01', 'Middle_Cape_04_JNT_070'],
    },
    {
      kind: 'front',
      sideSign: -1,
      names: ['R_Cape_Front_01_JNT_072', 'R_Cape_Front_02_JNT_074', 'R_Cape_Front_03_JNT_073', 'R_Cape_Front_04_JNT_075'],
    },
    {
      kind: 'side',
      sideSign: -1,
      names: ['R_Cape_Side_01_JNT_077', 'R_Cape_Side_02_JNT_078', 'R_Cape_Side_03_JNT_079', 'R_Cape_Side_04_JNT_080'],
    },
    {
      kind: 'front',
      sideSign: 1,
      names: ['L_Cape_Front_01_JNT_082', 'L_Cape_Front_02_JNT_083', 'L_Cape_Front_03_JNT_084', 'L_Cape_Front_04_JNT_085'],
    },
    {
      kind: 'side',
      sideSign: 1,
      names: ['L_Cape_Side_01_JNT_087', 'L_Cape_Side_02_JNT_088', 'L_Cape_Side_03_JNT_089', 'L_Cape_Side_04_JNT_090'],
    },
  ],
  capsuleRadius: 0.28,
  capsuleHeight: 1.76,
  walkSpeed: 2.75,
  runSpeed: 6.6,
  jumpSpeed: 7.6,
  phaseOffset: 1.85,
};

/**
 * Finds a bone strictly by validated bone name within the loaded GLB scene.
 * Never invents names; fails loudly with a helpful diagnostic if missing.
 */
export function findBoneExact(root: THREE.Object3D, name: string): THREE.Bone {
  const found = root.getObjectByName(name);
  if (!found) {
    throw new Error(`Rig validation failed: bone "${name}" not found in model.`);
  }
  if (!(found as THREE.Bone).isBone) {
    throw new Error(`Rig validation failed: node "${name}" exists but is not a Bone (type ${found.type}).`);
  }
  return found as THREE.Bone;
}

export interface RigValidationReport {
  ok: boolean;
  coreBonesFound: number;
  coreBonesRequired: number;
  totalBonesInScene: number;
  skinnedMeshes: number;
  skins: number;
  animationClipsInGlb: number;
  bindMinY: number;
  bindMaxY: number;
  missingBones: string[];
}

export function validateRig(
  root: THREE.Object3D,
  profile: RigProfile,
  animationClipCount: number,
): RigValidationReport {
  const missing: string[] = [];
  let coreFound = 0;
  let coreRequired = 0;
  for (const slot of CORE_SLOTS) {
    const name = profile.coreBones[slot];
    if (!name) continue;
    coreRequired++;
    const obj = root.getObjectByName(name);
    if (obj && (obj as THREE.Bone).isBone) coreFound++;
    else missing.push(name);
  }

  const checkList = (names: readonly string[]) => {
    for (const n of names) {
      const obj = root.getObjectByName(n);
      if (!obj || !(obj as THREE.Bone).isBone) missing.push(n);
    }
  };
  for (const hc of profile.hairChains) checkList(hc.names);
  if (profile.capeChains) for (const cc of profile.capeChains) checkList(cc.names);
  if (profile.capeAccentBones) checkList(profile.capeAccentBones);
  if (profile.scarfCapeBone) checkList([profile.scarfCapeBone]);
  if (profile.capeRootBone) checkList([profile.capeRootBone]);

  if (missing.length > 0) {
    throw new Error(`Rig profile "${profile.id}" failed bone validation. Missing bones: ${missing.join(', ')}`);
  }

  root.updateMatrixWorld(true);
  const skeletons = new Set<THREE.Skeleton>();
  let skinnedMeshes = 0;
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  const v = new THREE.Vector3();

  root.traverse((obj) => {
    const sm = obj as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    skinnedMeshes++;
    skeletons.add(sm.skeleton);
    const pos = sm.geometry.getAttribute('position');
    if (!pos) return;
    const step = Math.max(1, Math.floor(pos.count / 1500));
    for (let i = 0; i < pos.count; i += step) {
      sm.getVertexPosition(i, v);
      v.applyMatrix4(sm.matrixWorld);
      min.min(v);
      max.max(v);
    }
  });

  let totalBones = 0;
  root.traverse((obj) => {
    if ((obj as THREE.Bone).isBone) totalBones++;
  });
  return {
    ok: coreFound === coreRequired && missing.length === 0,
    coreBonesFound: coreFound,
    coreBonesRequired: coreRequired,
    totalBonesInScene: totalBones,
    skinnedMeshes,
    skins: skeletons.size,
    animationClipsInGlb: animationClipCount,
    bindMinY: Number.isFinite(min.y) ? min.y : 0,
    bindMaxY: Number.isFinite(max.y) ? max.y : 1.7,
    missingBones: missing,
  };
}
