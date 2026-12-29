import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

export const GRAVITY = -20;
export const PHYSICS_DT = 1 / 60;

let rapierInitPromise: Promise<void> | null = null;

export function initRapier(): Promise<void> {
  if (!rapierInitPromise) {
    rapierInitPromise = RAPIER.init();
  }
  return rapierInitPromise;
}

export interface CharacterPhysicsBody {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  controller: RAPIER.KinematicCharacterController;
  halfHeight: number;
  radius: number;
}

/**
 * Thin, explicit wrapper over Rapier world & queries.
 * All scratch query objects are preallocated to avoid per-frame GC.
 */
export class PhysicsWorld {
  readonly RAPIER = RAPIER;
  readonly world: RAPIER.World;

  private readonly scratchBall: RAPIER.Ball;
  private readonly scratchRay: RAPIER.Ray;
  private readonly identityRot = { x: 0, y: 0, z: 0, w: 1 };
  private readonly queryPos = { x: 0, y: 0, z: 0 };
  private readonly queryVel = { x: 0, y: 0, z: 0 };

  private disposed = false;

  constructor() {
    this.world = new RAPIER.World({ x: 0, y: GRAVITY, z: 0 });
    this.world.timestep = PHYSICS_DT;
    this.scratchBall = new RAPIER.Ball(0.22);
    this.scratchRay = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  }

  /** Adds a static box collider (optionally rotated). Top surface for axis-aligned is cy + hy. */
  addStaticBox(
    cx: number,
    cy: number,
    cz: number,
    hx: number,
    hy: number,
    hz: number,
    quaternion?: THREE.Quaternion,
    friction = 0.95,
  ): RAPIER.Collider {
    const bodyDesc = RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz);
    if (quaternion) bodyDesc.setRotation({ x: quaternion.x, y: quaternion.y, z: quaternion.z, w: quaternion.w });
    const body = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz).setFriction(friction);
    return this.world.createCollider(colDesc, body);
  }

  addStaticCylinder(cx: number, cy: number, cz: number, halfHeight: number, radius: number): RAPIER.Collider {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(cx, cy, cz));
    const colDesc = RAPIER.ColliderDesc.cylinder(halfHeight, radius).setFriction(0.95);
    return this.world.createCollider(colDesc, body);
  }

  createCharacterBody(
    feetPosition: THREE.Vector3,
    radius: number,
    totalCapsuleHeight: number,
    characterId: string,
  ): CharacterPhysicsBody {
    const halfHeight = Math.max(0.1, totalCapsuleHeight * 0.5 - radius);
    // Start capsule bottom 3 cm above requested ground point so it settles cleanly onto
    // the controller's 2 cm skin offset instead of starting in surface penetration.
    const centerY = feetPosition.y + halfHeight + radius + 0.03;

    const bodyDesc = RAPIER.RigidBodyDesc.kinematicPositionBased()
      .setTranslation(feetPosition.x, centerY, feetPosition.z)
      .setLinearDamping(0);
    const body = this.world.createRigidBody(bodyDesc);
    body.userData = { kind: 'character', id: characterId };

    const colDesc = RAPIER.ColliderDesc.capsule(halfHeight, radius)
      .setFriction(0)
      .setRestitution(0);
    const collider = this.world.createCollider(colDesc, body);

    const controller = this.world.createCharacterController(0.02);
    controller.setUp({ x: 0, y: 1, z: 0 });
    controller.enableAutostep(0.38, 0.1, false);
    controller.enableSnapToGround(0.35);
    controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    controller.setMinSlopeSlideAngle((60 * Math.PI) / 180);
    controller.setApplyImpulsesToDynamicBodies(false);
    controller.setSlideEnabled(true);

    return { body, collider, controller, halfHeight, radius };
  }

  /** Advances kinematic bodies to their queued positions and refreshes scene queries. */
  step(): void {
    this.world.step();
  }

  /**
   * Sphere-cast from origin along unit direction up to maxDist, ignoring colliders
   * in excludeHandles. Returns safe travel distance (in meters).
   */
  sweepSphere(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    excludeHandles: ReadonlySet<number>,
  ): number {
    if (this.disposed || maxDist <= 0.001) return 0;
    this.queryPos.x = origin.x;
    this.queryPos.y = origin.y;
    this.queryPos.z = origin.z;
    this.queryVel.x = dir.x;
    this.queryVel.y = dir.y;
    this.queryVel.z = dir.z;

    const hit = this.world.castShape(
      this.queryPos,
      this.identityRot,
      this.queryVel,
      this.scratchBall,
      0,
      maxDist,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      (col) => !excludeHandles.has(col.handle),
    );

    // Also raycast from pivot center so thin geometry cannot be missed at sphere shoulders.
    this.scratchRay.origin.x = origin.x;
    this.scratchRay.origin.y = origin.y;
    this.scratchRay.origin.z = origin.z;
    this.scratchRay.dir.x = dir.x;
    this.scratchRay.dir.y = dir.y;
    this.scratchRay.dir.z = dir.z;
    const rayHit = this.world.castRay(
      this.scratchRay,
      maxDist,
      true,
      undefined,
      undefined,
      undefined,
      undefined,
      (col) => !excludeHandles.has(col.handle),
    );

    let safe = maxDist;
    if (hit) safe = Math.min(safe, hit.time_of_impact);
    if (rayHit) safe = Math.min(safe, rayHit.timeOfImpact);
    return Math.max(0.15, Math.min(maxDist, safe));
  }

  /** Simple downward ground probe used for diagnostics. */
  groundHeightAt(x: number, y: number, z: number, maxDist = 30): number | null {
    this.scratchRay.origin.x = x;
    this.scratchRay.origin.y = y;
    this.scratchRay.origin.z = z;
    this.scratchRay.dir.x = 0;
    this.scratchRay.dir.y = -1;
    this.scratchRay.dir.z = 0;
    const hit = this.world.castRay(this.scratchRay, maxDist, true, undefined, undefined, undefined, undefined, (col) => {
      return col.parent()?.userData == null || (col.parent()!.userData as { kind?: string })?.kind !== 'character';
    });
    return hit ? y - hit.timeOfImpact : null;
  }

  get rigidBodyCount(): number {
    return this.world.bodies.len();
  }

  get colliderCount(): number {
    return this.world.colliders.len();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.world.free();
  }
}
