import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Engine } from './core/Engine';
import { Input } from './core/Input';
import { FIXED_DT, Loop } from './core/Loop';
import { PhysicsWorld, initRapier } from './systems/PhysicsWorld';
import { WorldBuilder } from './systems/WorldBuilder';
import { BOY_RIG, GIRL_RIG } from './systems/RigProfile';
import { Character, characterColliderHandles } from './entities/Character';
import { CompanionAI } from './systems/CompanionAI';
import { ThirdPersonCamera } from './systems/ThirdPersonCamera';
import { HUD } from './systems/HUD';

export interface SkinMeshDiagnostic {
  meshName: string;
  materialName: string;
  vertexCount: number;
  nanVertices: number;
  minY: number;
  maxY: number;
  minFootDelta: number;
  hasTexture: boolean;
  colorHex: string;
  boneIndexOutOfRange: number;
  weightSumMin: number;
  weightSumMax: number;
}

export interface GameDiagnostics {
  activeId: string;
  switchCount: number;
  characters: ReturnType<Character['getDebugSnapshot']>[];
  companionDistance: number;
  camera: ReturnType<ThirdPersonCamera['getDebugInfo']>;
  perf: ReturnType<Loop['getStats']> & {
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
    programs: number;
  };
  physics: { bodies: number; colliders: number };
  skin: Record<string, SkinMeshDiagnostic[]>;
  bones: Record<string, Record<string, number[]>>;
  maxBoneScaleAnisotropy: Record<string, number>;
  companionAIPositionsTeleported: number;
}

export class Game {
  readonly engine: Engine;
  readonly physics: PhysicsWorld;
  readonly world: WorldBuilder;
  readonly characters: [Character, Character]; // [girl, boy]
  readonly cameraRig: ThirdPersonCamera;
  readonly hud: HUD;

  activeIndex = 1; // Start as the boy; the girl follows as the companion.
  switchCount = 0;
  /** When true, RAF renders normally but fixed physics only advances via stepPhysics(). */
  manualPhysics = false;
  ready = false;

  private readonly input: Input;
  private readonly loop: Loop;
  private readonly companionAI = new CompanionAI();
  private readonly resizeBound: () => void;
  private readonly urlParams: URLSearchParams;
  private renderInfo = { calls: 0, triangles: 0, geometries: 0, textures: 0, programs: 0 };

  private constructor(
    engine: Engine,
    physics: PhysicsWorld,
    world: WorldBuilder,
    girl: Character,
    boy: Character,
    rawMaterials: boolean,
  ) {
    this.engine = engine;
    this.physics = physics;
    this.world = world;
    this.characters = [girl, boy];
    this.characters[this.activeIndex].role = 'player';
    this.characters[1 - this.activeIndex].role = 'companion';
    this.characters[0].setFallbackPalette(!rawMaterials);
    this.characters[1].setFallbackPalette(!rawMaterials);

    this.engine.scene.add(this.world.group);
    this.engine.scene.add(girl.root);
    this.engine.scene.add(boy.root);

    this.cameraRig = new ThirdPersonCamera(this.engine.camera, this.physics);
    this.cameraRig.resetBehind(this.active);
    this.hud = new HUD();
    this.input = new Input(this.engine.canvas);

    this.urlParams = new URLSearchParams(window.location.search);
    if (this.urlParams.get('hud') === '0') this.hud.setVisible(false);

    this.resizeBound = () => this.engine.handleResize();
    window.addEventListener('resize', this.resizeBound);

    this.loop = new Loop(
      (dt) => {
        if (!this.manualPhysics) this.fixedUpdate(dt);
      },
      (alpha, frameDt) => this.renderUpdate(alpha, frameDt),
    );
  }

  static async create(container: HTMLElement): Promise<Game> {
    await initRapier();

    const engine = new Engine(container);
    const physics = new PhysicsWorld();
    const world = new WorldBuilder(physics);
    // Populate Rapier's query pipeline with all static colliders BEFORE any character
    // body queries run; otherwise the first computeColliderMovement misses the floor.
    physics.step();
    physics.world.updateSceneQueries();

    const loader = new GLTFLoader();
    const params = new URLSearchParams(window.location.search);
    const rawMaterials = params.get('rawMaterials') === '1';

    // Initial three-quarter facing angle so the first frame shows faces, hair and capes.
    const girlYaw = Math.PI * 0.84;
    const boyYaw = Math.PI * 1.12;

    const [girl, boy] = await Promise.all([
      Character.load(GIRL_RIG, physics, loader, world.spawnPoints.girl, girlYaw, { fallbackMaterials: !rawMaterials }),
      Character.load(BOY_RIG, physics, loader, world.spawnPoints.boy, boyYaw, { fallbackMaterials: !rawMaterials }),
    ]);

    const game = new Game(engine, physics, world, girl, boy, rawMaterials);
    // Warm up one physics tick & render before revealing canvas.
    game.loop.stepOnce(FIXED_DT);
    game.ready = true;
    return game;
  }

  get active(): Character {
    return this.characters[this.activeIndex];
  }

  get companion(): Character {
    return this.characters[1 - this.activeIndex];
  }

  start(): void {
    this.loop.start();
  }

  stop(): void {
    this.loop.stop();
  }

  /** Enables deterministic manual physics stepping via stepPhysics() while RAF keeps rendering. */
  setManualPhysics(manual: boolean): void {
    this.manualPhysics = manual;
  }

  switchCharacter(): Character {
    // Pure control-authority swap: never touches position, velocity, yaw or bones of either character.
    this.activeIndex = 1 - this.activeIndex;
    this.characters[0].role = this.activeIndex === 0 ? 'player' : 'companion';
    this.characters[1].role = this.activeIndex === 1 ? 'player' : 'companion';
    this.companionAI.reset();
    this.switchCount++;
    return this.active;
  }

  private processDiscreteActions(): void {
    if (this.input.consumeSwitch()) this.switchCharacter();
    if (this.input.consumeResetCamera()) this.cameraRig.resetBehind(this.active);
    if (this.input.consumeToggleMaterials()) {
      const next = !this.characters[0].paletteApplied;
      for (const c of this.characters) c.setFallbackPalette(next);
    }
    if (this.input.consumeToggleHud()) this.hud.toggle();
  }

  private fixedUpdate(dt: number): void {
    const active = this.active;
    const companion = this.companion;

    const axes = this.input.getMoveAxes();
    const f = this.cameraRig.forwardGround;
    const r = this.cameraRig.rightGround;
    const moveX = f.x * axes.y + r.x * axes.x;
    const moveZ = f.z * axes.y + r.z * axes.x;
    const wantJump = this.input.consumeJump(dt, active.canJump);

    active.fixedUpdate(dt, moveX, moveZ, this.input.sprint, wantJump);

    const ai = this.companionAI.compute(dt, companion, active);
    companion.fixedUpdate(dt, ai.moveX, ai.moveZ, ai.sprint, ai.jump, ai.speedScale);

    this.physics.step();

    active.postPhysicsStep(dt);
    companion.postPhysicsStep(dt);
  }

  private renderUpdate(alpha: number, frameDt: number): void {
    this.stepVisual(alpha, frameDt);
    this.engine.render();

    const info = this.engine.renderer.info;
    this.renderInfo.calls = info.render.calls;
    this.renderInfo.triangles = info.render.triangles;
    this.renderInfo.geometries = info.memory.geometries;
    this.renderInfo.textures = info.memory.textures;
    this.renderInfo.programs = info.programs ? info.programs.length : 0;

    this.hud.update(
      frameDt,
      this.active,
      this.companion,
      this.loop.getStats(),
      this.engine.renderer,
      this.renderInfo,
      this.physics,
      this.cameraRig.getDebugInfo().currentDistance,
      this.cameraRig.collided,
    );
  }

  /** Deterministic manual physics stepping (1 step = 1/60s). Intended with manualPhysics = true. */
  stepPhysics(steps: number): void {
    const wasManual = this.manualPhysics;
    this.manualPhysics = true;
    const n = Math.max(1, Math.min(36000, Math.floor(steps)));
    for (let i = 0; i < n; i++) this.fixedUpdate(FIXED_DT);
    this.manualPhysics = wasManual;
  }

  /** Forces an immediate visual + camera + render update (for synchronous screenshot capture). */
  renderNow(frameDt = FIXED_DT): void {
    this.renderUpdate(1, frameDt);
  }

  /**
   * Advances discrete input actions, procedural animation and camera damping WITHOUT
   * issuing a GPU draw. Lets batch simulation/tests settle poses & cameras cheaply and
   * avoid queueing redundant frames to the graphics driver.
   */
  stepVisual(alpha = 1, frameDt = FIXED_DT): void {
    this.processDiscreteActions();

    const look = this.input.consumeLook();
    const simDt = this.manualPhysics ? Math.min(frameDt, 0.02) : frameDt;

    this.active.updateVisual(alpha, simDt);
    this.companion.updateVisual(alpha, simDt);
    this.cameraRig.update(
      simDt,
      this.active,
      look.yaw,
      look.pitch,
      look.wheel,
      characterColliderHandles,
    );

    this.engine.updateFocus(this.active.feet);
  }

  setCameraOrbit(yaw: number, pitch: number): void {
    this.cameraRig.yaw = yaw;
    this.cameraRig.pitch = pitch;
  }

  /** Full CPU-skinned mesh & rig diagnostics (forces skeleton bone texture update). */
  computeDiagnostics(): GameDiagnostics {
    const skin: Record<string, SkinMeshDiagnostic[]> = {};
    const bones: Record<string, Record<string, number[]>> = {};
    const maxBoneScaleAnisotropy: Record<string, number> = {};
    const v = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();

    for (const ch of this.characters) {
      ch.root.updateMatrixWorld(true);
      const list: SkinMeshDiagnostic[] = [];
      const skeletons = new Set<THREE.Skeleton>();

      ch.modelRoot.traverse((obj) => {
        const sm = obj as THREE.SkinnedMesh;
        if (!sm.isSkinnedMesh) return;
        sm.skeleton.update();
        skeletons.add(sm.skeleton);

        const posAttr = sm.geometry.getAttribute('position');
        const skinIndexAttr = sm.geometry.getAttribute('skinIndex');
        const skinWeightAttr = sm.geometry.getAttribute('skinWeight');
        let nanCount = 0;
        let minY = Infinity;
        let maxY = -Infinity;
        let minFootDelta = Infinity;
        let boneOOR = 0;
        let wMin = Infinity;
        let wMax = -Infinity;

        const boneCount = sm.skeleton.bones.length;
        // Sample all vertices for smaller meshes, dense stride for dense ones.
        const step = posAttr.count > 4000 ? 2 : 1;
        for (let i = 0; i < posAttr.count; i += step) {
          sm.getVertexPosition(i, v);
          if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) nanCount++;
          v.applyMatrix4(sm.matrixWorld);
          if (v.y < minY) minY = v.y;
          if (v.y > maxY) maxY = v.y;
          const fd = Math.abs(v.y - ch.feet.y);
          if (fd < minFootDelta) minFootDelta = fd;
        }

        if (skinIndexAttr && skinWeightAttr) {
          for (let i = 0; i < skinIndexAttr.count; i++) {
            const a = skinIndexAttr.getX(i);
            const b = skinIndexAttr.getY(i);
            const c = skinIndexAttr.getZ(i);
            const d = skinIndexAttr.getW(i);
            if (a >= boneCount || b >= boneCount || c >= boneCount || d >= boneCount) boneOOR++;
            const ws =
              skinWeightAttr.getX(i) +
              skinWeightAttr.getY(i) +
              skinWeightAttr.getZ(i) +
              skinWeightAttr.getW(i);
            if (ws < wMin) wMin = ws;
            if (ws > wMax) wMax = ws;
          }
        }

        const mat = (Array.isArray(sm.material) ? sm.material[0] : sm.material) as THREE.MeshStandardMaterial;
        list.push({
          meshName: sm.name,
          materialName: mat?.name ?? '',
          vertexCount: posAttr.count,
          nanVertices: nanCount,
          minY: +minY.toFixed(4),
          maxY: +maxY.toFixed(4),
          minFootDelta: +minFootDelta.toFixed(4),
          hasTexture: !!mat?.map,
          colorHex: mat?.color ? mat.color.getHexString() : '',
          boneIndexOutOfRange: boneOOR,
          weightSumMin: Number.isFinite(wMin) ? +wMin.toFixed(3) : 0,
          weightSumMax: Number.isFinite(wMax) ? +wMax.toFixed(3) : 0,
        });
      });

      let maxAniso = 1;
      for (const sk of skeletons) {
        for (const bone of sk.bones) {
          bone.matrixWorld.decompose(pos, q, scale);
          const mx = Math.max(scale.x, scale.y, scale.z);
          const mn = Math.min(scale.x, scale.y, scale.z);
          if (mn > 1e-6) maxAniso = Math.max(maxAniso, mx / mn);
        }
      }
      maxBoneScaleAnisotropy[ch.id] = +maxAniso.toFixed(5);

      // Key world-space joint positions (relative to feet origin, in world axes) for motion validation.
      const keyBones: Record<string, string | undefined> = {
        hips: ch.profile.coreBones.hips,
        head: ch.profile.coreBones.head,
        handL: ch.profile.coreBones.wristL,
        handR: ch.profile.coreBones.wristR,
        footL: ch.profile.coreBones.ankleL,
        footR: ch.profile.coreBones.ankleR,
        capeMain: ch.profile.scarfCapeBone ?? ch.profile.capeChains?.[0].names[2],
      };
      const map: Record<string, number[]> = {};
      for (const [k, name] of Object.entries(keyBones)) {
        if (!name) continue;
        const b = ch.modelRoot.getObjectByName(name);
        if (!b) continue;
        b.getWorldPosition(v);
        // Convert world delta into character-local model frame (unrotate root yaw)
        v.sub(ch.root.position);
        v.applyAxisAngle(new THREE.Vector3(0, 1, 0), -ch.root.rotation.y);
        map[k] = [+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)];
      }
      skin[ch.id] = list;
      bones[ch.id] = map;
    }

    const a = this.active.feet;
    const c = this.companion.feet;
    return {
      activeId: this.active.id,
      switchCount: this.switchCount,
      characters: this.characters.map((ch) => ch.getDebugSnapshot()),
      companionDistance: +Math.hypot(a.x - c.x, a.z - c.z).toFixed(4),
      camera: this.cameraRig.getDebugInfo(),
      perf: {
        ...this.loop.getStats(),
        drawCalls: this.renderInfo.calls,
        triangles: this.renderInfo.triangles,
        geometries: this.renderInfo.geometries,
        textures: this.renderInfo.textures,
        programs: this.renderInfo.programs,
      },
      physics: {
        bodies: this.physics.rigidBodyCount,
        colliders: this.physics.colliderCount,
      },
      skin,
      bones,
      maxBoneScaleAnisotropy,
      companionAIPositionsTeleported: 0,
    };
  }

  /** Screen-space projected positions (0..1 UV + depth) of both characters for visibility checks. */
  getCharacterScreenPositions(): Record<string, { x: number; y: number; depth: number; onScreen: boolean }> {
    const out: Record<string, { x: number; y: number; depth: number; onScreen: boolean }> = {};
    this.engine.camera.updateMatrixWorld();
    const v = new THREE.Vector3();
    for (const ch of this.characters) {
      v.copy(ch.root.position);
      v.y += ch.profile.capsuleHeight * 0.55;
      v.project(this.engine.camera);
      out[ch.id] = {
        x: +(v.x * 0.5 + 0.5).toFixed(4),
        y: +(-v.y * 0.5 + 0.5).toFixed(4),
        depth: +v.z.toFixed(4),
        onScreen: Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && v.z > 0 && v.z < 1,
      };
    }
    return out;
  }

  dispose(): void {
    this.loop.stop();
    window.removeEventListener('resize', this.resizeBound);
    this.input.dispose();
    this.hud.dispose();
    for (const ch of this.characters) {
      ch.dispose(this.physics); // disposes character meshes/materials & removes physics bodies
    }
    this.world.dispose();
    this.physics.dispose();
    this.engine.dispose();
  }
}
