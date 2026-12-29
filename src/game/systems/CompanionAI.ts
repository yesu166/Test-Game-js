import type { Character } from '../entities/Character';
import { clamp } from '../utils/MathUtils';

/**
 * Companion follow behaviour for the inactive character.
 * Uses the exact same Character.fixedUpdate() physics path as the player:
 * velocity steering + Rapier capsule collision + gravity. Never teleports,
 * never writes transform directly, never clips through the ground.
 */
export class CompanionAI {
  private stuckTimer = 0;
  private jumpCooldown = 0;
  private moveTimer = 0;
  private braking = false;

  /** Returns steering intent for one fixed physics substep. */
  compute(
    dt: number,
    self: Character,
    leader: Character,
  ): { moveX: number; moveZ: number; sprint: boolean; jump: boolean; speedScale: number } {
    this.jumpCooldown = Math.max(0, this.jumpCooldown - dt);

    const dxSelf = self.feet.x;
    const dzSelf = self.feet.z;

    // Follow slot behind and slightly to the side of the leader, rotated by leader yaw.
    const slotLocalX = -1.25;
    const slotLocalZ = -1.45;
    const cosY = Math.cos(leader.yaw);
    const sinY = Math.sin(leader.yaw);
    const slotX = leader.feet.x + (slotLocalX * cosY + slotLocalZ * sinY);
    const slotZ = leader.feet.z + (-slotLocalX * sinY + slotLocalZ * cosY);

    const toSlotX = slotX - dxSelf;
    const toSlotZ = slotZ - dzSelf;
    const distSlot = Math.hypot(toSlotX, toSlotZ);

    const toLeaderX = leader.feet.x - dxSelf;
    const toLeaderZ = leader.feet.z - dzSelf;
    const distLeader = Math.hypot(toLeaderX, toLeaderZ);

    // Hysteresis: start moving beyond threshold, keep moving until settled, avoid jitter stop-start.
    const startDist = 1.05;
    const stopDist = 0.45;
    let moveX = 0;
    let moveZ = 0;
    let speedScale = 1;

    if (!this.braking && distSlot > startDist) this.braking = true;
    else if (this.braking && distSlot < stopDist) this.braking = false;

    if (this.braking && distSlot > 0.001) {
      moveX = toSlotX / distSlot;
      moveZ = toSlotZ / distSlot;
    }

    // Personal space: gently step aside if too close to the leader's capsule.
    if (distLeader < 1.25 && distLeader > 0.001) {
      const push = (1.25 - distLeader) / 1.25;
      moveX += (-toLeaderX / distLeader) * push * 1.4;
      moveZ += (-toLeaderZ / distLeader) * push * 1.4;
    }

    const mag = Math.hypot(moveX, moveZ);
    if (mag > 1) {
      moveX /= mag;
      moveZ /= mag;
    }

    // Catch-up speed policy: walk briskly for medium gaps, sprint when far behind.
    let sprint = false;
    if (distSlot > 6.5 || distLeader > 8.5) {
      sprint = true;
    } else if (distSlot > 2.4) {
      speedScale = clamp(0.85 + distSlot * 0.16, 1.0, 1.65);
    }

    // Unstick behaviour: if trying to move on ground but blocked by low geometry,
    // hop over it using the same jump physics as the player.
    let jump = false;
    const wantsMove = Math.hypot(moveX, moveZ) > 0.4;
    if (wantsMove && self.grounded) {
      if (this.moveTimer > 0.4 && self.speed < 0.9) {
        this.stuckTimer += dt;
      } else {
        this.stuckTimer = Math.max(0, this.stuckTimer - dt * 2);
      }
      // Also hop if leader is on a higher ledge and reasonably close horizontally.
      const leaderHigher = leader.feet.y > self.feet.y + 0.65 && distLeader < 4.5;
      if ((this.stuckTimer > 0.45 || leaderHigher) && this.jumpCooldown <= 0) {
        jump = true;
        this.stuckTimer = 0;
        this.jumpCooldown = 1.1;
      }
    } else {
      this.stuckTimer = 0;
    }

    // Track how long active movement intent has persisted without resetting spuriously.
    if (wantsMove) this.moveTimer += dt;
    else this.moveTimer = 0;

    return { moveX, moveZ, sprint, jump, speedScale };
  }

  reset(): void {
    this.stuckTimer = 0;
    this.jumpCooldown = 0;
    this.moveTimer = 0;
    this.braking = false;
  }
}
