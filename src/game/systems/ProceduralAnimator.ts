import * as THREE from 'three';
import {
  CORE_SLOTS,
  CORE_SLOT_INDEX,
  findBoneExact,
  type CapeChainKind,
  type CoreSlot,
  type HairKind,
  type RigProfile,
} from './RigProfile';
import { clamp, damp, lerp, smoothstep, springStep, TAU, wrapAngle } from '../utils/MathUtils';

/**
 * Procedural skeletal animation without AnimationMixer clips.
 *
 * Both GLBs contain 0 embedded animation clips. All motion is computed from
 * validated real bones using rig-axis-independent model-space delta rotations:
 *
 *   qLocal(b)      = qParentModel^-1 * Q_delta(model) * qParentModel * qBindLocal(b)
 *   qCurrModel(b)  = Q_delta(model) * qParentModel * qBindLocal(b)
 *
 * where qParentModel is the current model-space orientation of b's parent chain
 * (precomputed constant products for non-animated intermediate nodes, topological
 * pass for animated ancestors). Because every bone in both rigs has uniform world
 * scale (verified), quaternion-only composition is exact and never shears skin.
 *
 * Sign conventions in model space (+X = character's left, +Y = up, +Z = forward),
 * verified empirically on both rigs with CPU-skinned vertex positions:
 *   - thigh forward swing (+Z): negative rotation around model X
 *   - knee flexion (shin -Z): positive rotation around model X
 *   - elbow flexion (forearm forward): negative rotation around model X
 *   - back cape / back hair billow (-Z): positive rotation around model X
 */

export type LocomotionState = 'Idle' | 'Walk' | 'Run' | 'Jump';

export interface AnimatorInput {
  speed: number;
  grounded: boolean;
  verticalVelocity: number;
  turnRate: number;
  dt: number;
}

interface AnimBoneEntry {
  bone: THREE.Bone;
  bindQuat: THREE.Quaternion;
  bindPos: THREE.Vector3;
  parentAnimIdx: number;
  /** Constant local-quaternion chain product between parentAnimBone and this bone's parent. */
  qBetween: THREE.Quaternion;
  role: 'core' | 'secondary';
  coreIndex: number;
  zOffset: number;
  secIndex: number; // index into secondary angle table when role === 'secondary'
  isHips: boolean;
}

type SecondaryRole =
  | { kind: 'girlScarf' }
  | { kind: 'girlCapeAccent'; index: number; sideSign: number }
  | { kind: 'hair'; chain: number; seg: number; hairKind: HairKind; sideSign: number }
  | { kind: 'boyCape'; chain: number; seg: number; capeKind: CapeChainKind; sideSign: number };

interface SecondaryItem {
  meta: SecondaryRole;
  roleIndex: number; // index into secAngles
}

const CAPE_SEG_WEIGHTS = [0.26, 0.3, 0.25, 0.19];
const CAPE_SEG_STIFFNESS = [52, 34, 23, 15];
const CAPE_SEG_DAMPING = [8.5, 6.8, 5.4, 4.2];

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

function setSlot(arr: Float32Array, slot: CoreSlot, rx: number, ry: number, rz: number): void {
  const i = CORE_SLOT_INDEX[slot] * 3;
  arr[i] = rx;
  arr[i + 1] = ry;
  arr[i + 2] = rz;
}

function setArm(
  arr: Float32Array,
  side: 'L' | 'R',
  swingX: number,
  spreadOut: number,
): void {
  // Positive spreadOut always moves the arm outward from the torso.
  const rzSign = side === 'L' ? 1 : -1;
  setSlot(arr, side === 'L' ? 'armL' : 'armR', swingX, 0, rzSign * spreadOut);
}

function setLeg(
  arr: Float32Array,
  side: 'L' | 'R',
  hipX: number,
  kneeX: number,
  ankleX: number,
  ballX: number,
  spreadZ = 0.035,
): void {
  const rzSign = side === 'L' ? 1 : -1;
  setSlot(arr, side === 'L' ? 'legL' : 'legR', hipX, 0, rzSign * spreadZ);
  setSlot(arr, side === 'L' ? 'kneeL' : 'kneeR', kneeX, 0, 0);
  setSlot(arr, side === 'L' ? 'ankleL' : 'ankleR', ankleX, 0, 0);
  setSlot(arr, side === 'L' ? 'ballL' : 'ballR', ballX, 0, 0);
}

export class ProceduralAnimator {
  readonly weights = { idle: 1, walk: 0, run: 0, jump: 0 };
  state: LocomotionState = 'Idle';

  private readonly profile: RigProfile;
  private readonly rigRoot: THREE.Object3D;
  private readonly entries: AnimBoneEntry[] = [];
  private readonly qCurrModel: THREE.Quaternion[] = [];
  private readonly secItems: SecondaryItem[] = [];

  // Spring state tables for secondary motion
  private readonly hairSpringX: Float32Array;
  private readonly hairSpringVX: Float32Array;
  private readonly hairSpringZ: Float32Array;
  private readonly hairSpringVZ: Float32Array;
  private hipsEntry: AnimBoneEntry | null = null;

  private readonly boyCapeSpringX: Float32Array;
  private readonly boyCapeSpringVX: Float32Array;
  private readonly boyCapeSpringZ: Float32Array;
  private readonly boyCapeSpringVZ: Float32Array;
  private readonly girlCapeSpringX: Float32Array;
  private readonly girlCapeSpringVX: Float32Array;
  private readonly girlCapeSpringZ: Float32Array;
  private readonly girlCapeSpringVZ: Float32Array;
  private readonly boyCapeMaster = { x: 0.06, vx: 0, z: 0, vz: 0 };

  private readonly girlScarf = { x: 0.05, vx: 0, z: 0, vz: 0 };
  private speedAcceleration = 0;

  private readonly secAngles: Float32Array;
  private secCount = 0;

  // Preallocated pose buffers (zero per-frame allocation)
  private readonly poseIdle = new Float32Array(CORE_SLOTS.length * 3);
  private readonly poseWalk = new Float32Array(CORE_SLOTS.length * 3);
  private readonly poseRun = new Float32Array(CORE_SLOTS.length * 3);
  private readonly poseJump = new Float32Array(CORE_SLOTS.length * 3);
  private readonly blendAngles = new Float32Array(CORE_SLOTS.length * 3);
  private readonly poseBobs = [0, 0, 0, 0];

  private readonly euler = new THREE.Euler(0, 0, 0, 'XYZ');
  private readonly qParentModel = new THREE.Quaternion();
  private readonly qParentInv = new THREE.Quaternion();
  private readonly qDelta = new THREE.Quaternion();
  private readonly qHipsParentInv = new THREE.Quaternion();
  private readonly hipsOffsetModel = new THREE.Vector3();
  private readonly hipsOffsetLocal = new THREE.Vector3();

  private lowerZL = 0;
  private lowerZR = 0;
  private hipsUnitsPerMeter = 1;

  private gaitPhase: number;
  private time: number;
  private smoothSpeed = 0;
  private smoothVy = 0;
  private smoothTurnRate = 0;
  private jumpAirBlend = 0;
  private hipSwayX = 0;
  private hipBob = 0;
  private accentSideSigns: number[] = [];

  constructor(rigRoot: THREE.Object3D, profile: RigProfile) {
    this.rigRoot = rigRoot;
    this.profile = profile;
    this.gaitPhase = profile.phaseOffset;
    this.time = profile.phaseOffset * 0.7;

    rigRoot.updateMatrixWorld(true);

    // Precompute arm lowering angles from actual bind-pose upper-arm geometry.
    this.lowerZL = this.computeLowerAngle('armL', 'elbowL', 0.16);
    this.lowerZR = this.computeLowerAngle('armR', 'elbowR', 0.16);

    // Collect animated bones & their metadata.
    const boneToMeta = new Map<THREE.Bone, Omit<AnimBoneEntry, 'parentAnimIdx' | 'qBetween'>>();

    const addBone = (
      bone: THREE.Bone,
      role: 'core' | 'secondary',
      coreIndex: number,
      zOffset: number,
      secIndex: number,
      isHips = false,
    ) => {
      if (boneToMeta.has(bone)) return;
      boneToMeta.set(bone, {
        bone,
        bindQuat: bone.quaternion.clone(),
        bindPos: bone.position.clone(),
        role,
        coreIndex,
        zOffset,
        secIndex,
        isHips,
      });
    };

    for (const slot of CORE_SLOTS) {
      const boneName = profile.coreBones[slot];
      if (!boneName) continue;
      const bone = findBoneExact(rigRoot, boneName);
      const idx = CORE_SLOT_INDEX[slot];
      const zOffset = slot === 'armL' ? this.lowerZL : slot === 'armR' ? this.lowerZR : 0;
      addBone(bone, 'core', idx, zOffset, -1, slot === 'hips');
    }

    const addSecondary = (bone: THREE.Bone, meta: SecondaryRole) => {
      if (boneToMeta.has(bone)) {
        // Already added (e.g. as a core bone) - skip to avoid double-writing.
        return;
      }
      const roleIndex = this.secCount++;
      addBone(bone, 'secondary', -1, 0, roleIndex);
      this.secItems.push({ meta, roleIndex });
    };

    // Girl scarf cape + collar accents
    if (profile.scarfCapeBone) {
      addSecondary(findBoneExact(rigRoot, profile.scarfCapeBone), { kind: 'girlScarf' });
    }
    if (profile.capeAccentBones) {
      profile.capeAccentBones.forEach((n, i) => {
        const b = findBoneExact(rigRoot, n);
        const chestObj = findBoneExact(rigRoot, profile.coreBones.chest!);
        b.getWorldPosition(_v1);
        chestObj.getWorldPosition(_v2);
        _v1.applyMatrix4(this.invRigRootMatrix());
        _v2.applyMatrix4(this.invRigRootMatrix());
        const sideSign = _v1.x - _v2.x > 0.02 ? 1 : _v1.x - _v2.x < -0.02 ? -1 : 0;
        this.accentSideSigns.push(sideSign);
        addSecondary(b, { kind: 'girlCapeAccent', index: i, sideSign });
      });
    }

    // Hair chains
    let hairSegTotal = 0;
    for (let c = 0; c < profile.hairChains.length; c++) {
      const chain = profile.hairChains[c];
      for (let s = 0; s < chain.names.length; s++) {
        const bone = findBoneExact(rigRoot, chain.names[s]);
        addSecondary(bone, { kind: 'hair', chain: c, seg: s, hairKind: chain.kind, sideSign: chain.sideSign });
        hairSegTotal++;
      }
    }

    // Boy cape chains
    let capeSegTotal = 0;
    if (profile.capeChains) {
      for (let c = 0; c < profile.capeChains.length; c++) {
        const chain = profile.capeChains[c];
        for (let s = 0; s < chain.names.length; s++) {
          const bone = findBoneExact(rigRoot, chain.names[s]);
          addSecondary(bone, { kind: 'boyCape', chain: c, seg: s, capeKind: chain.kind, sideSign: chain.sideSign });
          capeSegTotal++;
        }
      }
    }

    this.secAngles = new Float32Array(this.secCount * 3);
    this.hairSpringX = new Float32Array(hairSegTotal);
    this.hairSpringVX = new Float32Array(hairSegTotal);
    this.hairSpringZ = new Float32Array(hairSegTotal);
    this.hairSpringVZ = new Float32Array(hairSegTotal);
    this.boyCapeSpringX = new Float32Array(capeSegTotal);
    this.boyCapeSpringVX = new Float32Array(capeSegTotal);
    this.boyCapeSpringZ = new Float32Array(capeSegTotal);
    this.boyCapeSpringVZ = new Float32Array(capeSegTotal);
    const girlCapeSegTotal = profile.capeAccentBones?.length ?? 0;
    this.girlCapeSpringX = new Float32Array(girlCapeSegTotal);
    this.girlCapeSpringVX = new Float32Array(girlCapeSegTotal);
    this.girlCapeSpringZ = new Float32Array(girlCapeSegTotal);
    this.girlCapeSpringVZ = new Float32Array(girlCapeSegTotal);

    // Topological sort by depth below rigRoot (parents always precede children).
    const unsorted = [...boneToMeta.values()];
    const depthOf = (obj: THREE.Object3D): number => {
      let d = 0;
      let p: THREE.Object3D | null = obj;
      while (p && p !== rigRoot) {
        d++;
        p = p.parent;
      }
      return d;
    };
    unsorted.sort((a, b) => depthOf(a.bone) - depthOf(b.bone));

    const boneToSortedIdx = new Map<THREE.Bone, number>();
    unsorted.forEach((u, i) => boneToSortedIdx.set(u.bone, i));

    const animatedBoneSet = new Set(unsorted.map((u) => u.bone));

    for (const u of unsorted) {
      // Find nearest animated ancestor (or rigRoot boundary).
      let p: THREE.Object3D | null = u.bone.parent;
      let parentAnimBone: THREE.Bone | null = null;
      const chainUp: THREE.Object3D[] = []; // nodes from bone.parent upward until stop
      while (p && p !== rigRoot) {
        if (animatedBoneSet.has(p as THREE.Bone)) {
          parentAnimBone = p as THREE.Bone;
          break;
        }
        chainUp.push(p);
        p = p.parent;
      }

      // qBetween = product of bind local quats from chainUp top-down.
      const qBetween = new THREE.Quaternion();
      for (let k = chainUp.length - 1; k >= 0; k--) {
        const node = chainUp[k];
        qBetween.multiply(node.quaternion);
      }

      const parentAnimIdx = parentAnimBone ? boneToSortedIdx.get(parentAnimBone)! : -1;
      this.entries.push({ ...u, parentAnimIdx, qBetween });
      this.qCurrModel.push(new THREE.Quaternion());

      if (u.isHips) {
        this.hipsEntry = this.entries[this.entries.length - 1];
        const hipsParent = u.bone.parent!;
        hipsParent.getWorldScale(_v1);
        this.hipsUnitsPerMeter = _v1.y > 1e-6 ? 1 / _v1.y : 1;
      }
    }
  }

  private readonly invRootMat = new THREE.Matrix4();

  private invRigRootMatrix(): THREE.Matrix4 {
    return this.invRootMat.copy(this.rigRoot.matrixWorld).invert();
  }

  private computeLowerAngle(armSlot: CoreSlot, elbowSlot: CoreSlot, restSpread: number): number {
    const armBone = findBoneExact(this.rigRoot, this.profile.coreBones[armSlot]!);
    const elbowBone = findBoneExact(this.rigRoot, this.profile.coreBones[elbowSlot]!);
    armBone.getWorldPosition(_v1).applyMatrix4(this.invRigRootMatrix());
    elbowBone.getWorldPosition(_v2).applyMatrix4(this.invRigRootMatrix());
    const dx = _v2.x - _v1.x;
    const dy = _v2.y - _v1.y;
    const bindTheta = Math.atan2(dy, dx);
    const isLeft = armSlot === 'armL';
    const targetTheta = -Math.PI / 2 + (isLeft ? restSpread : -restSpread);
    return wrapAngle(targetTheta - bindTheta);
  }

  update(input: AnimatorInput): void {
    const dt = clamp(input.dt, 0.0005, 0.05);
    this.time += dt;
    const previousSmoothSpeed = this.smoothSpeed;
    this.smoothSpeed = damp(this.smoothSpeed, input.speed, 13, dt);
    const speedAcceleration = clamp((this.smoothSpeed - previousSmoothSpeed) / dt, -14, 14);
    this.speedAcceleration = damp(this.speedAcceleration, speedAcceleration, 10, dt);
    this.smoothVy = damp(this.smoothVy, input.verticalVelocity, 10, dt);
    this.smoothTurnRate = damp(this.smoothTurnRate, input.turnRate, 8, dt);

    const walkSpeed = this.profile.walkSpeed;
    const runSpeed = this.profile.runSpeed;

    // 1. Smooth state weights (sum to exactly 1).
    const moveMix = smoothstep(0.12, walkSpeed * 0.68, this.smoothSpeed);
    const runMix = smoothstep(walkSpeed * 0.88, runSpeed * 0.86, this.smoothSpeed);
    const targetJump = input.grounded ? 0 : 1;
    this.weights.jump = damp(this.weights.jump, targetJump, input.grounded ? 11 : 9, dt);
    if (this.weights.jump < 0.001) this.weights.jump = 0;
    if (this.weights.jump > 0.999) this.weights.jump = 1;

    const groundShare = 1 - this.weights.jump;
    this.weights.idle = (1 - moveMix) * groundShare;
    this.weights.walk = moveMix * (1 - runMix) * groundShare;
    this.weights.run = moveMix * runMix * groundShare;

    if (this.weights.jump > 0.5) this.state = 'Jump';
    else if (this.weights.run >= this.weights.walk && this.weights.run > this.weights.idle) this.state = 'Run';
    else if (this.weights.walk > this.weights.idle) this.state = 'Walk';
    else this.state = 'Idle';

    // 2. Continuous gait phase integration (no phase pops during walk<->run blend).
    const strideLength = lerp(1.68, 2.58, runMix);
    if (this.smoothSpeed > 0.03) {
      this.gaitPhase = (this.gaitPhase + ((this.smoothSpeed / strideLength) * TAU) * dt) % TAU;
    }

    const airTarget = clamp((2.5 - this.smoothVy) / 7.0, 0, 1);
    this.jumpAirBlend = damp(this.jumpAirBlend, airTarget, 6.5, dt);

    // 3. Compute base pose layers & blend.
    this.buildIdlePose(this.poseIdle, this.poseBobs, 0);
    this.buildLocomotionPose(this.poseWalk, this.poseBobs, 1, false);
    this.buildLocomotionPose(this.poseRun, this.poseBobs, 2, true);
    this.buildJumpPose(this.poseJump, this.poseBobs, 3);

    const wI = this.weights.idle;
    const wW = this.weights.walk;
    const wR = this.weights.run;
    const wJ = this.weights.jump;
    for (let i = 0; i < this.blendAngles.length; i++) {
      this.blendAngles[i] =
        this.poseIdle[i] * wI + this.poseWalk[i] * wW + this.poseRun[i] * wR + this.poseJump[i] * wJ;
    }
    this.hipBob =
      this.poseBobs[0] * wI + this.poseBobs[1] * wW + this.poseBobs[2] * wR + this.poseBobs[3] * wJ;
    const swayTarget = Math.sin(this.gaitPhase) * 0.018 * (wW + wR * 0.6);
    this.hipSwayX = damp(this.hipSwayX, swayTarget, 10, dt);

    // 4. Secondary motion springs -> secAngles.
    this.computeSecondaryAngles(dt);

    // 5. Topological model-space rotation solver (single pass, zero allocations).
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e.parentAnimIdx >= 0) {
        this.qParentModel.copy(this.qCurrModel[e.parentAnimIdx]).multiply(e.qBetween);
      } else {
        this.qParentModel.copy(e.qBetween);
      }

      let rx: number;
      let ry: number;
      let rz: number;
      if (e.role === 'core') {
        const bi = e.coreIndex * 3;
        rx = this.blendAngles[bi];
        ry = this.blendAngles[bi + 1];
        rz = this.blendAngles[bi + 2] + e.zOffset;
      } else {
        const si = e.secIndex * 3;
        rx = this.secAngles[si];
        ry = this.secAngles[si + 1];
        rz = this.secAngles[si + 2];
      }

      this.euler.set(rx, ry, rz, 'XYZ');
      this.qDelta.setFromEuler(this.euler);

      // Model-space delta applied on top of current parent frame:
      //   qCurrModel(b) = Q_delta * G(parent) * bindQuat
      //   bone.quaternion = G(parent)^-1 * qCurrModel(b)
      // (exact form verified against CPU-skinned vertices in test_anim_math.mjs)
      this.qCurrModel[i]
        .copy(this.qDelta)
        .multiply(this.qParentModel)
        .multiply(e.bindQuat);

      this.qParentInv.copy(this.qParentModel).invert();
      e.bone.quaternion.copy(this.qParentInv).multiply(this.qCurrModel[i]);

      if (e.isHips) {
        this.qHipsParentInv.copy(this.qParentModel).invert();
      }
    }

    // 6. Hip translation offsets (bob + lateral weight shift) in meters -> local bone units.
    const hipsEntry = this.hipsEntry;
    if (hipsEntry) {
      this.hipsOffsetModel.set(this.hipSwayX, this.hipBob, 0);
      this.hipsOffsetLocal
        .copy(this.hipsOffsetModel)
        .applyQuaternion(this.qHipsParentInv)
        .multiplyScalar(this.hipsUnitsPerMeter);
      hipsEntry.bone.position.copy(hipsEntry.bindPos).add(this.hipsOffsetLocal);
    }

    this.rigRoot.updateMatrixWorld(true);
  }

  private buildIdlePose(arr: Float32Array, bobs: number[], slot: number): void {
    const t = this.time;
    const breath = Math.sin(t * 2.0);
    bobs[slot] = 0.006 * breath;

    setSlot(arr, 'hips', 0.02, 0.03 * Math.sin(t * 0.55), 0.02 * Math.sin(t * 0.8));
    setSlot(arr, 'spine', 0.015 + 0.012 * breath, 0, 0);
    setSlot(arr, 'chest', 0.02 + 0.02 * breath, 0, 0);
    setSlot(arr, 'neck', -0.02, 0, 0);
    setSlot(arr, 'head', 0.025 * Math.sin(t * 0.7), 0.07 * Math.sin(t * 0.42), 0.015 * Math.sin(t * 0.5));

    setSlot(arr, 'shoulderL', 0, 0, 0.025 * breath);
    setSlot(arr, 'shoulderR', 0, 0, -0.025 * breath);

    setArm(arr, 'L', 0.035 * Math.sin(t * 1.3), 0.05);
    setArm(arr, 'R', 0.035 * Math.sin(t * 1.3 + 1.2), 0.05);
    setSlot(arr, 'elbowL', -0.25 - 0.03 * breath, 0, 0);
    setSlot(arr, 'elbowR', -0.23 - 0.03 * breath, 0, 0);
    setSlot(arr, 'wristL', -0.06, 0, 0);
    setSlot(arr, 'wristR', -0.06, 0, 0);

    setLeg(arr, 'L', -0.03, 0.065, -( -0.03 + 0.065 ) * 0.85, 0);
    setLeg(arr, 'R', -0.025, 0.06, -( -0.025 + 0.06 ) * 0.85, 0);
  }

  private buildLocomotionPose(
    arr: Float32Array,
    bobs: number[],
    slot: number,
    isRun: boolean,
  ): void {
    const p = this.gaitPhase;
    const hipAmp = isRun ? 0.78 : 0.43;
    const kneeBase = isRun ? 0.13 : 0.045;
    const kneeSwing = isRun ? 1.12 : 0.62;
    const kneeStance = isRun ? 0.11 : 0.055;
    const armAmp = isRun ? 0.66 : 0.34;
    const elbowBase = isRun ? 0.78 : 0.2;
    const elbowPump = isRun ? 0.43 : 0.16;
    const armSpread = isRun ? 0.035 : 0.065;
    const lean = isRun ? 0.17 : 0.045;
    const hipTwist = isRun ? 0.105 : 0.055;
    const chestTwist = isRun ? 0.15 : 0.075;
    const bobAmp = isRun ? 0.043 : 0.016;
    const time = this.time;

    const phaseL = p + 0.035;
    const phaseR = p + Math.PI - 0.055;

    // Each leg has a broad weight-bearing half-cycle and a shorter, eased swing.
    // This gives the feet a clearer plant / lift / toe-off rhythm than a raw sine.
    const writeLeg = (phase: number, side: 'L' | 'R', sideBias: number): void => {
      const c = Math.cos(phase);
      const s = Math.sin(phase);
      const swing = Math.pow(Math.max(0, -s), 0.78);
      const load = Math.pow(Math.max(0, s), 1.25);
      const toeOff = Math.pow(Math.max(0, s), 4.2);
      const heelStrike = Math.pow(Math.max(0, c), 7.0);

      // A small second harmonic softens the foot reversal at each end of the stride.
      const hip = -hipAmp * c + 0.055 * Math.sin(2 * phase + sideBias);
      const knee = kneeBase + kneeSwing * swing + kneeStance * load * (0.35 + 0.65 * Math.max(0, c));
      const ankle = -(hip * 0.74 + knee * 0.8) - 0.19 * toeOff + 0.1 * swing - 0.035 * heelStrike;
      const ball = -0.36 * toeOff + 0.1 * heelStrike;
      setLeg(arr, side, hip, knee, ankle, ball, isRun ? 0.025 : 0.035);
    };

    writeLeg(phaseL, 'L', 0.12);
    writeLeg(phaseR, 'R', -0.08);

    // Arms counter-swing with a small phase offset and a little shoulder follow-through.
    const armL = armAmp * Math.cos(phaseL + 0.12) + 0.035 * Math.sin(2 * p + 0.3);
    const armR = armAmp * Math.cos(phaseR - 0.09) + 0.028 * Math.sin(2 * p - 0.2);
    setArm(arr, 'L', armL, armSpread);
    setArm(arr, 'R', armR, armSpread * 0.94);
    setSlot(arr, 'elbowL', -(elbowBase + elbowPump * (0.5 - 0.5 * Math.cos(phaseL + 0.2))), 0, 0);
    setSlot(arr, 'elbowR', -(elbowBase + elbowPump * (0.5 - 0.5 * Math.cos(phaseR - 0.12))), 0, 0);
    setSlot(arr, 'wristL', isRun ? -0.15 : -0.055, 0, 0.025 * Math.sin(p + 0.4));
    setSlot(arr, 'wristR', isRun ? -0.17 : -0.065, 0, -0.02 * Math.sin(p - 0.3));

    // Pelvis leads the stride while the ribcage and head lag slightly behind.
    const pelvisTwist = -hipTwist * Math.cos(p - 0.08);
    const ribTwist = chestTwist * Math.cos(p + 0.19);
    const turnLean = clamp(this.smoothTurnRate * 0.022, -0.12, 0.12);
    const sideSway = Math.sin(p * 2 + 0.35) * (isRun ? 0.018 : 0.011);
    setSlot(arr, 'hips', lean * 0.16 + 0.012 * Math.sin(2 * p + 0.2), pelvisTwist, sideSway + turnLean);
    setSlot(arr, 'spine', lean * 0.3 + 0.012 * Math.sin(p + 0.3), ribTwist * 0.36, -turnLean * 0.18);
    setSlot(arr, 'chest', lean * 0.5 + 0.008 * Math.sin(p - 0.25), ribTwist * 0.64, -turnLean * 0.42);
    setSlot(arr, 'neck', -lean * 0.16, -ribTwist * 0.42, turnLean * 0.2);
    setSlot(arr, 'head',
      -lean * 0.24 + 0.012 * Math.sin(time * 1.1),
      -ribTwist * 0.5 + 0.018 * Math.sin(time * 0.8),
      turnLean * 0.32 + 0.012 * Math.sin(p + 0.65));

    setSlot(arr, 'shoulderL', 0.018 * Math.sin(p + 0.5), 0, isRun ? -0.035 : 0.012);
    setSlot(arr, 'shoulderR', 0.015 * Math.sin(p - 0.35), 0, isRun ? 0.03 : -0.009);

    // Two gentle weight transfers per stride; no harsh vertical pogo.
    bobs[slot] = -bobAmp * Math.cos(2 * p + 0.08) + 0.004 * Math.sin(p + 0.2);
  }

  private buildJumpPose(arr: Float32Array, bobs: number[], slot: number): void {
    const a = this.jumpAirBlend; // 0 = launch/ascent tuck, 1 = falling / landing prep
    bobs[slot] = -0.03 * a;

    setSlot(arr, 'hips', 0.06 + 0.08 * a, 0, 0);
    setSlot(arr, 'spine', 0.08 + 0.05 * a, 0.06, 0);
    setSlot(arr, 'chest', 0.1 - 0.04 * a, 0.06, 0);
    setSlot(arr, 'neck', -0.06, -0.03, 0);
    setSlot(arr, 'head', -0.08 + 0.1 * a, -0.04, 0);

    const hipL = lerp(-0.92, -0.5, a);
    const kneeL = lerp(1.32, 0.85, a);
    const ankleL = lerp(0.32, -0.05, a);
    setLeg(arr, 'L', hipL, kneeL, ankleL, -0.1, 0.05);

    const hipR = lerp(-0.32, -0.24, a);
    const kneeR = lerp(0.78, 0.62, a);
    const ankleR = lerp(0.25, 0.05, a);
    setLeg(arr, 'R', hipR, kneeR, ankleR, -0.08, 0.05);

    setArm(arr, 'L', lerp(-0.36, -0.26, a), lerp(0.86, 0.76, a));
    setArm(arr, 'R', lerp(-0.22, -0.3, a), lerp(0.76, 0.88, a));
    setSlot(arr, 'elbowL', lerp(-0.48, -0.36, a), 0, 0);
    setSlot(arr, 'elbowR', lerp(-0.42, -0.36, a), 0, 0);
    setSlot(arr, 'wristL', 0.05, 0, 0);
    setSlot(arr, 'wristR', 0.05, 0, 0);
  }

  private computeSecondaryAngles(dt: number): void {
    const t = this.time;
    const runSpeed = this.profile.runSpeed;
    const speedNorm = clamp(this.smoothSpeed / runSpeed, 0, 1.2);
    const wind = 0.5 + 0.5 * Math.sin(t * 0.92 + this.profile.phaseOffset);
    const gust = Math.sin(t * 0.63 + this.profile.phaseOffset) * 0.5 + Math.sin(t * 1.37 + this.profile.phaseOffset * 0.7) * 0.18;
    const rise = Math.max(0, this.smoothVy);
    const fall = Math.max(0, -this.smoothVy);
    const acceleration = clamp(this.speedAcceleration, -10, 10);

    // The cape is a rig-driven cloth approximation: each authored cape bone has
    // its own damped spring state. Speed changes create inertia, turns add lateral
    // drag, and a low-amplitude wind gust keeps the fabric from looking mechanical.
    // The girl rig has a scarf root plus nine cape leaf bones.
    if (this.profile.scarfCapeBone) {
      const targetX = clamp(
        0.07 + speedNorm * 0.4 + acceleration * 0.005 + fall * 0.025 + rise * 0.012 + gust * 0.035,
        0.02,
        0.68,
      );
      [this.girlScarf.x, this.girlScarf.vx] = springStep(
        this.girlScarf.x, this.girlScarf.vx, targetX, 27, 8.2, dt,
      );
      const targetZ = clamp(-this.smoothTurnRate * 0.045, -0.16, 0.16) + gust * 0.026;
      [this.girlScarf.z, this.girlScarf.vz] = springStep(
        this.girlScarf.z, this.girlScarf.vz, targetZ, 23, 7.1, dt,
      );
    }

    // The boy has five four-segment cape chains. A master spring drives the
    // silhouette; per-bone springs add progressive lag and a small gravity sag.
    if (this.profile.capeChains) {
      const flareTarget = clamp(
        0.1 + speedNorm * 0.78 + acceleration * 0.005 + fall * 0.03 + rise * 0.016 + gust * 0.05,
        0.025,
        1.08,
      );
      [this.boyCapeMaster.x, this.boyCapeMaster.vx] = springStep(
        this.boyCapeMaster.x,
        this.boyCapeMaster.vx,
        flareTarget,
        30,
        8.4,
        dt,
      );
      const sideTarget = clamp(-this.smoothTurnRate * 0.05, -0.18, 0.18) + gust * 0.025;
      [this.boyCapeMaster.z, this.boyCapeMaster.vz] = springStep(
        this.boyCapeMaster.z,
        this.boyCapeMaster.vz,
        sideTarget,
        32,
        10.5,
        dt,
      );
    }

    for (let i = 0; i < this.secItems.length; i++) {
      const item = this.secItems[i];
      const out = item.roleIndex * 3;
      const m = item.meta;

      if (m.kind === 'girlScarf') {
        this.secAngles[out] = this.girlScarf.x;
        this.secAngles[out + 1] = gust * 0.012;
        this.secAngles[out + 2] = this.girlScarf.z;
      } else if (m.kind === 'girlCapeAccent') {
        const leafWeight = 0.65 + (m.index % 4) * 0.12;
        const leafPhase = t * 1.15 + m.index * 0.72;
        const targetX = clamp(
          (0.018 + speedNorm * 0.09 + acceleration * 0.002 + gust * 0.012) * leafWeight,
          -0.025,
          0.18,
        );
        const targetZ = clamp(
          m.sideSign * (0.015 + speedNorm * 0.04 * leafWeight)
            - this.smoothTurnRate * 0.006
            + Math.sin(leafPhase) * 0.012,
          -0.12,
          0.12,
        );
        [this.girlCapeSpringX[m.index], this.girlCapeSpringVX[m.index]] = springStep(
          this.girlCapeSpringX[m.index], this.girlCapeSpringVX[m.index], targetX, 42, 9.8, dt,
        );
        [this.girlCapeSpringZ[m.index], this.girlCapeSpringVZ[m.index]] = springStep(
          this.girlCapeSpringZ[m.index], this.girlCapeSpringVZ[m.index], targetZ, 38, 9.2, dt,
        );
        this.secAngles[out] = this.girlCapeSpringX[m.index];
        this.secAngles[out + 1] = 0;
        this.secAngles[out + 2] = this.girlCapeSpringZ[m.index];
      } else if (m.kind === 'hair') {
        // Compute chain-local spring slot index by summing prior chain lengths.
        let slotIdx = 0;
        for (let c = 0; c < m.chain; c++) slotIdx += this.profile.hairChains[c].names.length;
        slotIdx += m.seg;

        let targetX: number;
        let targetZ: number;
        if (m.hairKind === 'back') {
          if (m.seg === 0) {
            targetX = 0.035 + speedNorm * 0.2 + wind * 0.03 - clamp(this.smoothVy * 0.011, -0.07, 0.07);
            targetZ = m.sideSign * (0.03 + speedNorm * 0.04) + 0.025 * Math.sin(t * 2.3 + m.chain);
          } else {
            targetX = this.hairSpringX[slotIdx - 1] * 0.78 + 0.015 * Math.sin(t * 3.1 + m.chain + m.seg);
            targetZ = this.hairSpringZ[slotIdx - 1] * 0.78;
          }
        } else if (m.hairKind === 'side') {
          if (m.seg === 0) {
            targetX = 0.03 + speedNorm * 0.1;
            targetZ = m.sideSign * (0.05 + speedNorm * 0.07 + 0.03 * Math.sin(t * 2.1 + m.chain));
          } else {
            targetX = this.hairSpringX[slotIdx - 1] * 0.8;
            targetZ = this.hairSpringZ[slotIdx - 1] * 0.8 + m.sideSign * 0.015;
          }
        } else {
          // Front bangs: tiny motion away from forehead so eyes/face never get obscured.
          targetX = clamp(-0.02 - speedNorm * 0.025 + 0.02 * Math.sin(t * 2.7 + m.chain), -0.08, 0.06);
          targetZ = clamp(m.sideSign * 0.02 * Math.sin(t * 2.1 + m.chain), -0.04, 0.04);
        }

        const stiff = m.hairKind === 'front' ? 90 : m.seg === 0 ? 68 : 82;
        [this.hairSpringX[slotIdx], this.hairSpringVX[slotIdx]] = springStep(
          this.hairSpringX[slotIdx],
          this.hairSpringVX[slotIdx],
          targetX,
          stiff,
          12,
          dt,
        );
        [this.hairSpringZ[slotIdx], this.hairSpringVZ[slotIdx]] = springStep(
          this.hairSpringZ[slotIdx],
          this.hairSpringVZ[slotIdx],
          targetZ,
          stiff,
          12,
          dt,
        );
        this.secAngles[out] = this.hairSpringX[slotIdx];
        this.secAngles[out + 1] = 0;
        this.secAngles[out + 2] = this.hairSpringZ[slotIdx];
      } else if (m.kind === 'boyCape') {
        // Chain-local flat spring index:
        let slotIdx = 0;
        for (let c = 0; c < m.chain; c++) slotIdx += this.profile.capeChains![c].names.length;
        slotIdx += m.seg;

        const w = CAPE_SEG_WEIGHTS[m.seg] ?? 0.2;
        const gravitySag = 0.022 * (m.seg + 1) * w;
        const clothWave = Math.sin(t * 1.03 + m.chain * 0.83 + m.seg * 0.62);
        let targetX = this.boyCapeMaster.x * w + gravitySag + gust * 0.018 * (m.seg + 1);
        let targetZ = this.boyCapeMaster.z * w + clothWave * 0.016 * (m.seg + 1);
        if (m.capeKind === 'front') {
          // Front shoulder drapes swing less backward and drape gently outward.
          targetX = this.boyCapeMaster.x * w * 0.55 + gravitySag * 0.55 + gust * 0.004;
          targetZ = m.sideSign * (0.03 + speedNorm * 0.07 + this.boyCapeMaster.x * 0.1) * w
            + clothWave * 0.012 * (m.seg + 1);
        } else if (m.capeKind === 'side') {
          targetX = this.boyCapeMaster.x * w * 0.82 + gravitySag * 0.82;
          targetZ = (this.boyCapeMaster.z + m.sideSign * 0.04) * w
            + clothWave * 0.014 * (m.seg + 1);
        }

        [this.boyCapeSpringX[slotIdx], this.boyCapeSpringVX[slotIdx]] = springStep(
          this.boyCapeSpringX[slotIdx],
          this.boyCapeSpringVX[slotIdx],
          targetX,
          CAPE_SEG_STIFFNESS[m.seg] ?? 45,
          CAPE_SEG_DAMPING[m.seg] ?? 9.5,
          dt,
        );
        [this.boyCapeSpringZ[slotIdx], this.boyCapeSpringVZ[slotIdx]] = springStep(
          this.boyCapeSpringZ[slotIdx],
          this.boyCapeSpringVZ[slotIdx],
          targetZ,
          CAPE_SEG_STIFFNESS[m.seg] ?? 45,
          CAPE_SEG_DAMPING[m.seg] ?? 9.5,
          dt,
        );
        this.secAngles[out] = this.boyCapeSpringX[slotIdx];
        this.secAngles[out + 1] = 0;
        this.secAngles[out + 2] = this.boyCapeSpringZ[slotIdx];
      }
    }
  }
}
