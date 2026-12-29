import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type RAPIER from '@dimforge/rapier3d-compat';
import {
  findBoneExact,
  validateRig,
  type RigProfile,
  type RigValidationReport,
} from '../systems/RigProfile';
import { ProceduralAnimator, type LocomotionState } from '../systems/ProceduralAnimator';
import { GRAVITY, type CharacterPhysicsBody, type PhysicsWorld } from '../systems/PhysicsWorld';
import { damp, dampAngle, lerp, wrapAngle } from '../utils/MathUtils';
import { disposeObjectTree } from '../utils/Dispose';

export type CharacterControlRole = 'player' | 'companion';

interface CapeGlowMaterial {
  material: THREE.MeshStandardMaterial;
  baseEmissive: THREE.Color;
  glowEmissive: THREE.Color;
  phase: number;
}

interface MaterialBackup {
  mat: THREE.MeshStandardMaterial;
  paletteKey: string;
  origColor: THREE.Color;
  origMetalness: number;
  origRoughness: number;
  hasTexture: boolean;
}

export interface CharacterOptions {
  fallbackMaterials: boolean;
}

const _moveDir = new THREE.Vector3();
const _desiredDelta = { x: 0, y: 0, z: 0 };
const _nextBodyPos = { x: 0, y: 0, z: 0 };

/** Collider handles of both characters — excluded from character movement & camera queries. */
export const characterColliderHandles = new Set<number>();

/**
 * Reusable third-person character built from a real rigged Sky Kid GLB.
 * Preserves original rigs, skin weights and bind matrices; procedural animation
 * only writes bone local quaternions/positions. Both characters share this class
 * and ProceduralAnimator, differing only by validated RigProfile.
 */
export class Character {
  readonly profile: RigProfile;
  readonly id: string;
  readonly root = new THREE.Group(); // world-space visual root (interpolated feet position + yaw)
  readonly modelRoot = new THREE.Group(); // holds GLTF scene with sole-offset alignment
  readonly phys: CharacterPhysicsBody;
  readonly animator: ProceduralAnimator;
  readonly validation: RigValidationReport;

  role: CharacterControlRole = 'player';
  grounded = true;
  speed = 0; // actual horizontal speed (m/s), smoothed from physics displacement
  yaw = 0; // facing angle: forward = (sin(yaw), 0, cos(yaw))
  turnRate = 0;

  // Authoritative physics positions of feet between fixed steps (for render interpolation).
  readonly prevFeet = new THREE.Vector3();
  readonly feet = new THREE.Vector3();
  readonly velocity = new THREE.Vector3(); // (vx, vy, vz) intent physics velocity

  private velX = 0;
  private velY = 0;
  private velZ = 0;
  private prevYaw = 0;
  private yawRateAccum = 0;
  private coyoteTimer = 0;
  private airTime = 0;
  private readonly spawnFeet = new THREE.Vector3();
  private readonly materialBackups: MaterialBackup[] = [];
  private readonly capeGlowMaterials: CapeGlowMaterial[] = [];
  private readonly capeGlowLights: THREE.PointLight[] = [];
  private capeGlowTime = 0;
  private _paletteApplied = false;
  private readonly physics: PhysicsWorld;

  get state(): LocomotionState {
    return this.animator.state;
  }

  get canJump(): boolean {
    return this.grounded || this.coyoteTimer > 0;
  }

  private constructor(
    gltfScene: THREE.Group,
    clipCount: number,
    profile: RigProfile,
    physics: PhysicsWorld,
    spawn: THREE.Vector3,
    spawnYaw: number,
    opts: CharacterOptions,
  ) {
    this.profile = profile;
    this.id = profile.id;
    this.physics = physics;
    this.root.name = `Character_${profile.id}`;
    this.modelRoot.name = `${profile.id}_model`;
    this.root.add(this.modelRoot);
    this.modelRoot.add(gltfScene);

    this.modelRoot.updateMatrixWorld(true);
    this.validation = validateRig(this.modelRoot, profile, clipCount);

    // Enable shadows & disable frustum culling on skinned meshes (bind-pose bounding
    // spheres do not track procedural bone poses, so culling would cause pop-out).
    gltfScene.traverse((obj) => {
      const sm = obj as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh) {
        sm.castShadow = true;
        sm.receiveShadow = true;
        sm.frustumCulled = false;
      }
    });

    // Collect material backups for optional non-destructive fallback palette.
    if (profile.fallbackPalette) {
      const seen = new Set<THREE.Material>();
      gltfScene.traverse((obj) => {
        const m = (obj as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (!m) return;
        const list = Array.isArray(m) ? m : [m];
        for (const mat of list) {
          if (seen.has(mat)) continue;
          seen.add(mat);
          const std = mat as THREE.MeshStandardMaterial;
          const pal = profile.fallbackPalette![std.name];
          if (pal) {
            this.materialBackups.push({
              mat: std,
              paletteKey: std.name,
              origColor: std.color.clone(),
              origMetalness: std.metalness,
              origRoughness: std.roughness,
              hasTexture: !!std.map,
            });
          }
        }
      });
      this.setFallbackPalette(opts.fallbackMaterials);
    }

    // Boy has a dedicated cape skeleton root not parented to chest: attach it to the
    // chest bone preserving world transform (0.000000 m drift verified at bind pose).
    if (profile.capeRootBone) {
      const capeRoot = findBoneExact(gltfScene, profile.capeRootBone);
      const capeJointRoot = capeRoot.parent;
      const chestBone = findBoneExact(gltfScene, profile.coreBones.chest!);
      if (capeJointRoot) {
        chestBone.attach(capeJointRoot);
      }
      this.modelRoot.updateMatrixWorld(true);
    }

    // Align soles with feet origin (bottom of capsule) using bind-pose skinned minY.
    const soleLocalY = -this.validation.bindMinY;
    this.modelRoot.position.y = soleLocalY;
    this.modelRoot.updateMatrixWorld(true);
    this.setupCapeGlow();

    this.spawnFeet.copy(spawn);
    this.feet.copy(spawn);
    this.prevFeet.copy(spawn);
    this.yaw = spawnYaw;
    this.prevYaw = spawnYaw;
    this.root.position.copy(spawn);
    this.root.rotation.y = spawnYaw;

    this.phys = physics.createCharacterBody(spawn, profile.capsuleRadius, profile.capsuleHeight, profile.id);
    characterColliderHandles.add(this.phys.collider.handle);
    this.animator = new ProceduralAnimator(this.modelRoot, profile);
    this.animator.update({ speed: 0, grounded: true, verticalVelocity: 0, turnRate: 0, dt: 1 / 60 });
  }

  static async load(
    profile: RigProfile,
    physics: PhysicsWorld,
    loader: GLTFLoader,
    spawn: THREE.Vector3,
    spawnYaw: number,
    opts: CharacterOptions,
  ): Promise<Character> {
    const gltf = await loader.loadAsync(profile.url);
    return new Character(gltf.scene, gltf.animations.length, profile, physics, spawn, spawnYaw, opts);
  }

  get paletteApplied(): boolean {
    return this._paletteApplied;
  }

  setFallbackPalette(enabled: boolean): void {
    this._paletteApplied = enabled && this.materialBackups.length > 0;
    for (const b of this.materialBackups) {
      if (b.hasTexture) continue; // never override real embedded textures (rose.png)
      const cfg = this.profile.fallbackPalette?.[b.paletteKey];
      if (enabled && cfg) {
        b.mat.color.setHex(cfg.color);
        b.mat.metalness = cfg.metalness ?? 0;
        b.mat.roughness = cfg.roughness ?? b.origRoughness;
      } else {
        b.mat.color.copy(b.origColor);
        b.mat.metalness = b.origMetalness;
        b.mat.roughness = b.origRoughness;
      }
    }
  }

  /**
   * Adds a restrained emissive finish to authored cape materials without replacing
   * their textures, base colours, skinning, or bind matrices. A tiny unshadowed
   * point light follows the cape root so the glow softly touches nearby surfaces.
   */
  private setupCapeGlow(): void {
    const config = this.profile.capeGlow;
    if (!config) return;

    const materialNames = new Set(config.materials);
    const seen = new Set<THREE.Material>();
    this.modelRoot.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;

      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const source of materials) {
        if (!materialNames.has(source.name) || seen.has(source)) continue;
        const standard = source as THREE.MeshStandardMaterial;
        if (!standard.isMeshStandardMaterial) continue;

        seen.add(source);
        const glowEmissive = new THREE.Color(config.color).multiplyScalar(config.intensity);
        this.capeGlowMaterials.push({
          material: standard,
          baseEmissive: standard.emissive.clone(),
          glowEmissive,
          phase: this.profile.phaseOffset + this.capeGlowMaterials.length * 0.37,
        });
      }
    });

    const anchorName = this.profile.scarfCapeBone
      ?? this.profile.capeRootBone
      ?? this.profile.coreBones.chest;
    if (anchorName && config.lightIntensity > 0) {
      const anchor = findBoneExact(this.modelRoot, anchorName);
      const light = new THREE.PointLight(config.color, config.lightIntensity, 2.8, 2);
      light.name = `${this.id}_CapeGlow`;
      light.castShadow = false;
      light.position.set(0, 0.035, -0.12);
      anchor.add(light);
      this.capeGlowLights.push(light);
    }
  }

  private updateCapeGlow(dt: number): void {
    const config = this.profile.capeGlow;
    if (!config) return;

    this.capeGlowTime += dt;
    for (const entry of this.capeGlowMaterials) {
      const pulse = 0.82 + 0.18 * (0.5 + 0.5 * Math.sin(this.capeGlowTime * 1.15 + entry.phase));
      // Add the cape tint on top of the source GLB emissive value; preserve its
      // original emissive intensity and any emissive map.
      entry.material.emissive.copy(entry.glowEmissive).multiplyScalar(pulse).add(entry.baseEmissive);
    }

    const lightPulse = 0.92 + 0.08 * (0.5 + 0.5 * Math.sin(this.capeGlowTime * 1.15));
    for (const light of this.capeGlowLights) {
      light.intensity = config.lightIntensity * lightPulse;
    }
  }

  /**
   * Fixed-timestep kinematic character step. Computes collision-resolved movement
   * and queues next kinematic translation (PhysicsWorld.step applies both characters).
   */
  fixedUpdate(
    dt: number,
    worldMoveX: number,
    worldMoveZ: number,
    sprint: boolean,
    wantJump: boolean,
    speedScale = 1,
  ): void {
    _moveDir.set(worldMoveX, 0, worldMoveZ);
    const rawLen = _moveDir.length();
    if (rawLen > 1) _moveDir.multiplyScalar(1 / rawLen);
    const moveLen = Math.min(1, rawLen);

    const baseSpeed = sprint ? this.profile.runSpeed : this.profile.walkSpeed * speedScale;
    const targetSpeed = moveLen > 0.05 ? baseSpeed * moveLen : 0;
    const targetVX = moveLen > 0.0001 ? _moveDir.x * (targetSpeed / moveLen) : 0;
    const targetVZ = moveLen > 0.0001 ? _moveDir.z * (targetSpeed / moveLen) : 0;

    const accelLambda = this.grounded ? 14 : 5;
    this.velX = damp(this.velX, targetVX, accelLambda, dt);
    this.velZ = damp(this.velZ, targetVZ, accelLambda, dt);

    if (this.grounded) this.coyoteTimer = 0.11;
    else this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);

    if (wantJump && (this.grounded || this.coyoteTimer > 0)) {
      this.velY = this.profile.jumpSpeed;
      this.grounded = false;
      this.coyoteTimer = 0;
    } else if (this.grounded && this.velY <= 0) {
      // Gentle stick force keeps computedGrounded() reliable with snap-to-ground.
      this.velY = -2.2;
    } else {
      this.velY = Math.max(GRAVITY * dt + this.velY, -28);
    }

    _desiredDelta.x = this.velX * dt;
    _desiredDelta.y = this.velY * dt;
    _desiredDelta.z = this.velZ * dt;

    // Never snap to ground while ascending from a jump; snap on ground/descent for slope & step stability.
    if (this.velY > 0.05) this.phys.controller.disableSnapToGround();
    else this.phys.controller.enableSnapToGround(0.35);

    this.phys.controller.computeColliderMovement(
      this.phys.collider,
      _desiredDelta,
      undefined,
      undefined,
      (col) => !characterColliderHandles.has(col.handle),
    );

    const computed = this.phys.controller.computedMovement();
    const groundedNow = this.phys.controller.computedGrounded();

    // Ceiling hit detection: vertical motion stopped while ascending.
    if (this.velY > 0 && computed.y < _desiredDelta.y * 0.35) {
      this.velY = 0;
    }
    if (groundedNow && this.velY < 0) {
      this.velY = 0; // landing! restore downward stick on next step
    }

    const t = this.phys.body.translation();
    _nextBodyPos.x = t.x + computed.x;
    _nextBodyPos.y = t.y + computed.y;
    _nextBodyPos.z = t.z + computed.z;
    this.phys.body.setNextKinematicTranslation(_nextBodyPos);

    const wasGrounded = this.grounded;
    this.grounded = groundedNow && this.velY <= 0.01;
    if (this.grounded) {
      this.airTime = 0;
    } else {
      this.airTime += dt;
      // Small downward velocity accumulated for a true grounded flag when stepping off ledges
      if (wasGrounded && this.airTime < 0.08 && computed.y > -0.005) {
        // Tiny step-descent handled by snap-to-ground; grounded flag already false only if truly airborne.
      }
    }
  }

  /** Called immediately after PhysicsWorld.step() so transforms match solved kinematics. */
  postPhysicsStep(dt: number): void {
    this.prevFeet.copy(this.feet);
    this.prevYaw = this.yaw;

    const t = this.phys.body.translation();
    const bottomOffset = this.phys.halfHeight + this.phys.radius;
    const fx = t.x;
    let fy = t.y - bottomOffset;
    const fz = t.z;

    // Ground contact polish: on stop/step transitions the kinematic controller can leave a
    // few mm of residual below its 0.02 m offset. Snap only tiny grounded residuals back to
    // exact ground + controller offset (never touches airborne or jump trajectories).
    if (this.grounded && this.velY <= 0.05) {
      const groundY = this.physics.groundHeightAt(fx, t.y, fz, bottomOffset + 0.12);
      if (groundY !== null) {
        const targetY = groundY + 0.02;
        if (Math.abs(targetY - fy) < 0.06) {
          fy = targetY;
          _nextBodyPos.x = fx;
          _nextBodyPos.y = fy + bottomOffset;
          _nextBodyPos.z = fz;
          this.phys.body.setTranslation(_nextBodyPos, false);
          this.phys.body.setNextKinematicTranslation(_nextBodyPos);
        }
      }
    }

    // Safety respawn only if the character has fallen far off the base platform into void.
    if (fy < -15) {
      this.teleportTo(this.spawnFeet.x, this.spawnFeet.y + 0.05, this.spawnFeet.z);
    }

    this.feet.set(fx, fy, fz);
    const dx = this.feet.x - this.prevFeet.x;
    const dz = this.feet.z - this.prevFeet.z;
    const actualSpeed = Math.hypot(dx, dz) / dt;
    this.speed = damp(this.speed, actualSpeed, 16, dt);

    this.velocity.set(this.velX, this.velY, this.velZ);

    // Face desired movement direction (player & companion supply desired dir via last input).
    const desiredSpeedSq = this.velX * this.velX + this.velZ * this.velZ;
    let targetYaw = this.yaw;
    if (desiredSpeedSq > 0.08) {
      targetYaw = Math.atan2(this.velX, this.velZ);
    }
    this.yaw = dampAngle(this.yaw, targetYaw, this.grounded ? 12 : 7, dt);
    this.turnRate = wrapAngle(this.yaw - this.prevYaw) / dt;
    this.yawRateAccum = damp(this.yawRateAccum, this.turnRate, 8, dt);
  }

  /** Smooth render interpolation + procedural skeletal animation update. */
  updateVisual(alpha: number, frameDt: number): void {
    this.root.position.set(
      lerp(this.prevFeet.x, this.feet.x, alpha),
      lerp(this.prevFeet.y, this.feet.y, alpha),
      lerp(this.prevFeet.z, this.feet.z, alpha),
    );
    this.root.rotation.y = this.prevYaw + wrapAngle(this.yaw - this.prevYaw) * alpha;

    this.animator.update({
      speed: this.speed,
      grounded: this.grounded,
      verticalVelocity: this.velY,
      turnRate: this.yawRateAccum,
      dt: frameDt,
    });
    this.updateCapeGlow(frameDt);
  }

  /** Test/respawn-only helper: places physics body & visual state at an explicit world point. */
  teleportTo(x: number, y: number, z: number): void {
    const bottomOffset = this.phys.halfHeight + this.phys.radius;
    const center = { x, y: y + bottomOffset + 0.03, z };
    this.phys.body.setTranslation(center, true);
    this.phys.body.setNextKinematicTranslation(center);
    this.velX = 0;
    this.velY = 0;
    this.velZ = 0;
    this.grounded = true;
    this.feet.set(x, y, z);
    this.prevFeet.set(x, y, z);
    this.physics.world.updateSceneQueries();
    this.root.position.set(x, y, z);
  }

  /** World-space point used as camera look-at pivot (chest/head level). */
  getCameraPivotHeight(): number {
    return this.profile.capsuleHeight * 0.8;
  }

  dispose(physics: PhysicsWorld): void {
    const world = physics.world;
    characterColliderHandles.delete(this.phys.collider.handle);
    world.removeCharacterController(this.phys.controller as RAPIER.KinematicCharacterController);
    world.removeRigidBody(this.phys.body);
    this.root.removeFromParent();
    disposeObjectTree(this.root);
  }

  getDebugSnapshot() {
    return {
      id: this.id,
      role: this.role,
      position: [+this.root.position.x.toFixed(4), +this.root.position.y.toFixed(4), +this.root.position.z.toFixed(4)],
      feet: [+this.feet.x.toFixed(4), +this.feet.y.toFixed(4), +this.feet.z.toFixed(4)],
      velocity: [+this.velX.toFixed(3), +this.velY.toFixed(3), +this.velZ.toFixed(3)],
      speed: +this.speed.toFixed(3),
      yaw: +this.yaw.toFixed(4),
      grounded: this.grounded,
      state: this.state,
      weights: {
        idle: +this.animator.weights.idle.toFixed(3),
        walk: +this.animator.weights.walk.toFixed(3),
        run: +this.animator.weights.run.toFixed(3),
        jump: +this.animator.weights.jump.toFixed(3),
      },
      paletteApplied: this._paletteApplied,
      capeGlow: {
        materials: this.capeGlowMaterials.length,
        lights: this.capeGlowLights.length,
        enabled: this.capeGlowMaterials.length > 0,
      },
      validation: this.validation,
    };
  }
}
