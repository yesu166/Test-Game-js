/**
 * Keyboard + mouse input manager.
 * - WASD movement, Shift sprint, Space jump (with short input buffer)
 * - Tab character switch (default browser focus behaviour suppressed)
 * - Mouse look via pointer lock (click canvas) or left/right-button drag fallback
 * - Wheel zoom
 */
export class Input {
  private readonly keys = new Set<string>();
  private readonly canvas: HTMLCanvasElement;

  private jumpBuffer = 0;
  private switchQueued = false;
  private resetCameraQueued = false;
  private toggleMaterialsQueued = false;
  private toggleHudQueued = false;

  private yawDelta = 0;
  private pitchDelta = 0;
  private wheelDelta = 0;
  private dragging = false;

  private readonly sensitivity = 0.0028;
  private readonly onBlurBound: () => void;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onKeyUpBound: (e: KeyboardEvent) => void;
  private readonly onMouseDownBound: (e: MouseEvent) => void;
  private readonly onMouseUpBound: (e: MouseEvent) => void;
  private readonly onMouseMoveBound: (e: MouseEvent) => void;
  private readonly onWheelBound: (e: WheelEvent) => void;
  private readonly onContextMenuBound: (e: MouseEvent) => void;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;

    this.onBlurBound = () => {
      this.keys.clear();
      this.dragging = false;
    };
    this.onKeyDownBound = (e) => {
      if (e.code === 'Tab') {
        e.preventDefault();
        if (!e.repeat) this.switchQueued = true;
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat) this.jumpBuffer = 0.16;
      }
      if (!e.repeat) {
        if (e.code === 'KeyR') this.resetCameraQueued = true;
        if (e.code === 'KeyF') this.toggleMaterialsQueued = true;
        if (e.code === 'KeyH') this.toggleHudQueued = true;
      }
      this.keys.add(e.code);
    };
    this.onKeyUpBound = (e) => {
      this.keys.delete(e.code);
    };
    this.onMouseDownBound = (e) => {
      if (e.target !== this.canvas) return;
      this.dragging = true;
      if (document.pointerLockElement !== this.canvas) {
        try {
          const result = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
          if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch {
          // Pointer lock is optional; drag-orbit continues to work.
        }
      }
    };
    this.onMouseUpBound = () => {
      this.dragging = false;
    };
    this.onMouseMoveBound = (e) => {
      const locked = document.pointerLockElement === this.canvas;
      if (!locked && !this.dragging) return;
      this.yawDelta -= e.movementX * this.sensitivity;
      this.pitchDelta += e.movementY * this.sensitivity;
    };
    this.onWheelBound = (e) => {
      if (e.target !== this.canvas) return;
      e.preventDefault();
      this.wheelDelta += e.deltaY;
    };
    this.onContextMenuBound = (e) => e.preventDefault();

    window.addEventListener('blur', this.onBlurBound);
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('keyup', this.onKeyUpBound);
    window.addEventListener('mousedown', this.onMouseDownBound);
    window.addEventListener('mouseup', this.onMouseUpBound);
    window.addEventListener('mousemove', this.onMouseMoveBound);
    window.addEventListener('wheel', this.onWheelBound, { passive: false });
    this.canvas.addEventListener('contextmenu', this.onContextMenuBound);
  }

  /** Ground-plane input vector: x = right, y = forward. */
  getMoveAxes(): { x: number; y: number } {
    let x = 0;
    let y = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) y += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) y -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) x += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) x -= 1;
    if (x !== 0 && y !== 0) {
      const inv = 1 / Math.SQRT2;
      x *= inv;
      y *= inv;
    }
    return { x, y };
  }

  get sprint(): boolean {
    return this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
  }

  /** Ticks jump buffer by dt; consumes it only when a jump can actually fire (grounded / coyote). */
  consumeJump(dt: number, canJump = true): boolean {
    this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
    if (this.jumpBuffer > 0 && canJump) {
      this.jumpBuffer = 0;
      return true;
    }
    return false;
  }

  consumeSwitch(): boolean {
    const v = this.switchQueued;
    this.switchQueued = false;
    return v;
  }

  consumeResetCamera(): boolean {
    const v = this.resetCameraQueued;
    this.resetCameraQueued = false;
    return v;
  }

  consumeToggleMaterials(): boolean {
    const v = this.toggleMaterialsQueued;
    this.toggleMaterialsQueued = false;
    return v;
  }

  consumeToggleHud(): boolean {
    const v = this.toggleHudQueued;
    this.toggleHudQueued = false;
    return v;
  }

  consumeLook(): { yaw: number; pitch: number; wheel: number } {
    const out = { yaw: this.yawDelta, pitch: this.pitchDelta, wheel: this.wheelDelta };
    this.yawDelta = 0;
    this.pitchDelta = 0;
    this.wheelDelta = 0;
    return out;
  }

  dispose(): void {
    window.removeEventListener('blur', this.onBlurBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('keyup', this.onKeyUpBound);
    window.removeEventListener('mousedown', this.onMouseDownBound);
    window.removeEventListener('mouseup', this.onMouseUpBound);
    window.removeEventListener('mousemove', this.onMouseMoveBound);
    window.removeEventListener('wheel', this.onWheelBound);
    this.canvas.removeEventListener('contextmenu', this.onContextMenuBound);
    if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
    }
  }
}
