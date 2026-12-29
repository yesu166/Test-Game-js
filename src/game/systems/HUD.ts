import type { Character } from '../entities/Character';
import type { LoopStats } from '../core/Loop';
import type { PhysicsWorld } from './PhysicsWorld';
import type * as THREE from 'three';

export interface HudRenderInfo {
  calls: number;
  triangles: number;
  geometries: number;
  textures: number;
  programs: number;
}

/**
 * Lightweight DOM HUD & performance monitor.
 * DOM writes are throttled to ~8 Hz to avoid layout thrashing during gameplay.
 */
export class HUD {
  private readonly root: HTMLDivElement;
  private readonly elActiveName: HTMLElement;
  private readonly elActiveState: HTMLElement;
  private readonly elSpeed: HTMLElement;
  private readonly elGrounded: HTMLElement;
  private readonly elPos: HTMLElement;
  private readonly elCompName: HTMLElement;
  private readonly elCompState: HTMLElement;
  private readonly elCamDist: HTMLElement;
  private readonly elPerf: HTMLElement;
  private readonly elMaterialNote: HTMLElement;
  private readonly elSwitchHint: HTMLElement;

  private timer = 0;
  private visible = true;

  get isVisible(): boolean {
    return this.visible;
  }

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'hud-root';
    this.root.innerHTML = `
      <div class="panel top-left">
        <div class="game-title">Project: Little Lights</div>
        <div class="active-row">
          <div class="active-name" data-el="activeName">Boy</div>
          <div class="pill">Active</div>
        </div>
        <div class="state-grid">
          <span>Anim</span><span data-el="activeState">Idle</span>
          <span>Speed</span><span data-el="speed">0.00 m/s</span>
          <span>Grounded</span><span data-el="grounded">yes</span>
          <span>Position</span><span data-el="pos">0.0, 0.0, 0.0</span>
          <span data-el="compName">Girl (follow)</span><span data-el="compState">Idle (0.0m)</span>
          <span>Camera</span><span data-el="camDist">5.3 m</span>
        </div>
      </div>

      <div class="panel top-right" data-el="perf"></div>

      <div class="panel bottom-left">
        <div><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> Move &nbsp; <kbd>Shift</kbd> Sprint &nbsp; <kbd>Space</kbd> Jump</div>
        <div><kbd>Tab</kbd> Switch character &nbsp; <kbd>Mouse</kbd> Camera orbit &nbsp; <kbd>Wheel</kbd> Zoom</div>
        <div><kbd>R</kbd> Camera reset &nbsp; <kbd>F</kbd> Girl materials &nbsp; <kbd>H</kbd> Hide HUD</div>
        <div class="note" data-el="matNote"></div>
      </div>

      <div class="panel bottom-center" data-el="switchHint"></div>
    `;
    document.body.appendChild(this.root);

    const q = <T extends HTMLElement>(sel: string): T => {
      const el = this.root.querySelector<T>(`[data-el="${sel}"]`);
      if (!el) throw new Error(`HUD element missing: ${sel}`);
      return el;
    };

    this.elActiveName = q('activeName');
    this.elActiveState = q('activeState');
    this.elSpeed = q('speed');
    this.elGrounded = q('grounded');
    this.elPos = q('pos');
    this.elCompName = q('compName');
    this.elCompState = q('compState');
    this.elCamDist = q('camDist');
    this.elPerf = q('perf');
    this.elMaterialNote = q('matNote');
    this.elSwitchHint = q('switchHint');
  }

  toggle(): void {
    this.visible = !this.visible;
    this.root.classList.toggle('hidden', !this.visible);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    this.root.classList.toggle('hidden', !v);
  }

  update(
    dt: number,
    active: Character,
    companion: Character,
    stats: LoopStats,
    renderer: THREE.WebGLRenderer,
    renderInfo: HudRenderInfo,
    physics: PhysicsWorld,
    camDist: number,
    camCollided: boolean,
  ): void {
    this.timer += dt;
    if (this.timer < 0.12) return;
    this.timer = 0;

    this.elActiveName.textContent = active.profile.displayName;
    this.elActiveState.textContent = active.state;
    this.elSpeed.textContent = `${active.speed.toFixed(2)} m/s`;
    this.elGrounded.textContent = active.grounded ? 'yes' : `no (vy ${active.velocity.y.toFixed(1)})`;
    const p = active.feet;
    this.elPos.textContent = `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`;

    this.elCompName.textContent = `${companion.profile.displayName} (follow)`;
    const cdist = Math.hypot(companion.feet.x - p.x, companion.feet.z - p.z);
    this.elCompState.textContent = `${companion.state} (${cdist.toFixed(1)}m)`;
    this.elCamDist.textContent = `${camDist.toFixed(2)} m${camCollided ? ' (collision)' : ''}`;

    const info = renderer.info;
    const fpsClass = stats.fps < 30 ? 'warn' : '';
    this.elPerf.innerHTML =
      `<div class="${fpsClass}">FPS: ${stats.fps.toFixed(0)} (${stats.frameMs.toFixed(1)} ms)</div>` +
      `<div>Draw calls: ${renderInfo.calls}</div>` +
      `<div>Triangles: ${renderInfo.triangles.toLocaleString()}</div>` +
      `<div>Geometries: ${info.memory.geometries} | Textures: ${info.memory.textures}</div>` +
      `<div>Programs: ${renderInfo.programs}</div>` +
      `<div>Bodies: ${physics.rigidBodyCount} | Steps: ${stats.physicsSteps}</div>`;

    this.elMaterialNote.textContent = active.profile.id === 'girl' || companion.profile.id === 'girl'
      ? `Girl fallback palette: ${(active.profile.id === 'girl' ? active : companion).paletteApplied ? 'ON (missing source PNGs)' : 'OFF (raw GLB materials)'} — press F to toggle`
      : '';
    this.elSwitchHint.textContent = `Press TAB to play as ${companion.profile.displayName} • Click view for mouse-look (Esc releases)`;
  }

  dispose(): void {
    this.root.remove();
  }
}
