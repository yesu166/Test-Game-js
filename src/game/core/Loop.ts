/**
 * requestAnimationFrame loop with fixed-timestep physics accumulator and
 * render interpolation factor, plus FPS / frame-time metrics.
 */
export const FIXED_DT = 1 / 60;
const MAX_FRAME_DT = 0.1;
const MAX_SUBSTEPS = 6;

export interface LoopStats {
  fps: number;
  frameMs: number;
  physicsSteps: number;
  renderFrames: number;
}

export class Loop {
  private rafId = 0;
  private running = false;
  private lastTime = 0;
  private accumulator = 0;

  private fps = 60;
  private frameMs = 16.67;
  private physicsSteps = 0;
  private renderFrames = 0;

  private readonly onFixedUpdate: (dt: number) => void;
  private readonly onRender: (alpha: number, frameDt: number) => void;

  constructor(
    onFixedUpdate: (dt: number) => void,
    onRender: (alpha: number, frameDt: number) => void,
  ) {
    this.onFixedUpdate = onFixedUpdate;
    this.onRender = onRender;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  /** Allows deterministic stepping from automated tests. */
  stepOnce(frameDt = FIXED_DT): void {
    this.advance(frameDt);
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    const rawDt = (now - this.lastTime) / 1000;
    this.lastTime = now;
    this.advance(Math.max(0, Math.min(MAX_FRAME_DT, rawDt)));
    this.rafId = requestAnimationFrame(this.tick);
  };

  private advance(frameDt: number): void {
    if (frameDt > 0.00001) {
      const instMs = frameDt * 1000;
      this.frameMs += (instMs - this.frameMs) * 0.08;
      this.fps = 1000 / Math.max(0.1, this.frameMs);
    }

    this.accumulator += frameDt;
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.onFixedUpdate(FIXED_DT);
      this.accumulator -= FIXED_DT;
      this.physicsSteps++;
      steps++;
    }
    if (steps === MAX_SUBSTEPS) this.accumulator = 0;

    const alpha = this.accumulator / FIXED_DT;
    this.onRender(alpha, frameDt);
    this.renderFrames++;
  }

  getStats(): LoopStats {
    return {
      fps: this.fps,
      frameMs: this.frameMs,
      physicsSteps: this.physicsSteps,
      renderFrames: this.renderFrames,
    };
  }
}
