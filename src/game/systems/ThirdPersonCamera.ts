import * as THREE from 'three';
import type { PhysicsWorld } from './PhysicsWorld';
import type { Character } from '../entities/Character';
import { clamp, damp } from '../utils/MathUtils';

/**
 * Third-person orbit camera with:
 * - mouse orbit (pointer lock or drag) + wheel zoom
 * - Rapier sphere-cast + ray collision against world (excluding character capsules)
 * - smooth target pivot transitions (TAB switch never snaps violently)
 */
export class ThirdPersonCamera {
  yaw = Math.PI; // camera position angle around target; PI puts camera at -Z looking +Z
  pitch = 0.26;
  private zoomTarget = 5.3;
  private smoothedZoom = 5.3;
  private currentDistance = 5.3;

  readonly minPitch = -0.32;
  readonly maxPitch = 1.2;
  readonly minZoom = 2.0;
  readonly maxZoom = 11.5;

  collided = false;

  private readonly smoothPivot = new THREE.Vector3();
  private readonly pivotGoal = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();
  private readonly camPos = new THREE.Vector3();
  private initialized = false;

  /** Camera-relative ground-plane basis for WASD input mapping. */
  readonly forwardGround = new THREE.Vector3(0, 0, 1);
  readonly rightGround = new THREE.Vector3(-1, 0, 0);

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly physics: PhysicsWorld,
  ) {}

  update(
    frameDt: number,
    target: Character,
    lookDeltaYaw: number,
    lookDeltaPitch: number,
    wheelDelta: number,
    excludeColliderHandles: ReadonlySet<number>,
  ): void {
    const dt = Math.min(frameDt, 0.1);
    this.yaw += lookDeltaYaw;
    this.pitch = clamp(this.pitch + lookDeltaPitch, this.minPitch, this.maxPitch);
    this.zoomTarget = clamp(this.zoomTarget + wheelDelta * 0.005, this.minZoom, this.maxZoom);
    this.smoothedZoom = damp(this.smoothedZoom, this.zoomTarget, 10, dt);

    this.pivotGoal.set(
      target.root.position.x,
      target.root.position.y + target.getCameraPivotHeight(),
      target.root.position.z,
    );
    if (!this.initialized) {
      this.smoothPivot.copy(this.pivotGoal);
      this.initialized = true;
    } else {
      this.smoothPivot.x = damp(this.smoothPivot.x, this.pivotGoal.x, 16, dt);
      this.smoothPivot.y = damp(this.smoothPivot.y, this.pivotGoal.y, 11, dt);
      this.smoothPivot.z = damp(this.smoothPivot.z, this.pivotGoal.z, 16, dt);
    }

    const cosP = Math.cos(this.pitch);
    this.dir.set(Math.sin(this.yaw) * cosP, Math.sin(this.pitch), Math.cos(this.yaw) * cosP).normalize();

    // Collision sweep from pivot toward desired camera position.
    const safeDist = this.physics.sweepSphere(this.smoothPivot, this.dir, this.smoothedZoom, excludeColliderHandles);
    // Snap inward immediately on obstruction; ease outward gently when clear.
    if (safeDist < this.currentDistance) this.currentDistance = safeDist;
    else this.currentDistance = damp(this.currentDistance, safeDist, 5, dt);
    this.currentDistance = Math.max(0.4, Math.min(this.currentDistance, this.smoothedZoom));
    this.collided = this.currentDistance < this.smoothedZoom - 0.08;

    this.camPos.copy(this.smoothPivot).addScaledVector(this.dir, this.currentDistance);
    if (this.camPos.y < 0.28) this.camPos.y = 0.28; // keep above base ground plane

    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.smoothPivot);
    this.camera.updateMatrixWorld();

    // Ground movement basis (forward = camera look direction projected onto XZ).
    this.forwardGround.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).normalize();
    this.rightGround.set(-this.forwardGround.z, 0, this.forwardGround.x); // f x up
  }

  resetBehind(target: Character): void {
    this.yaw = target.yaw + Math.PI;
    this.pitch = 0.26;
    this.zoomTarget = 5.3;
  }

  getDebugInfo() {
    return {
      position: [
        +this.camera.position.x.toFixed(4),
        +this.camera.position.y.toFixed(4),
        +this.camera.position.z.toFixed(4),
      ],
      yaw: +this.yaw.toFixed(4),
      pitch: +this.pitch.toFixed(4),
      desiredDistance: +this.smoothedZoom.toFixed(3),
      currentDistance: +this.currentDistance.toFixed(3),
      collided: this.collided,
      pivot: [+this.smoothPivot.x.toFixed(3), +this.smoothPivot.y.toFixed(3), +this.smoothPivot.z.toFixed(3)],
    };
  }
}
