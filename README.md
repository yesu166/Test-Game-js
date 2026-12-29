# PROJECT: LITTLE LIGHTS — Milestone 01: Playable Game Foundation

Playable third-person 3D browser game foundation built with **Vite + TypeScript + Three.js (WebGL2) + Rapier physics** and two real rigged Sky Kid GLB characters.

## Run

```bash
npm install
npm run dev
```

Then open the local URL Vite prints (default `http://localhost:5173`).

Production check:

```bash
npm run build
npm run preview
```

## Controls

| Input | Action |
| --- | --- |
| `W A S D` (or arrows) | Move active character (camera-relative) |
| `Shift` | Sprint / run |
| `Space` | Jump (0.16 s input buffer + coyote time) |
| `Tab` | Switch active character between Boy and Girl (instant, zero teleport) |
| Mouse click canvas / drag | Orbit third-person camera (pointer lock with drag fallback) |
| Mouse wheel | Zoom camera (`2.0 m – 11.5 m`) |
| `R` | Reset camera behind active character |
| `F` | Toggle girl fallback material palette (`?rawMaterials=1` starts with it off) |
| `H` | Toggle HUD / performance overlay (`?hud=0` starts with it hidden) |

## World (Milestone 01 scope)

Per scope instruction, **`island.glb` is intentionally NOT loaded yet**. Instead, `WorldBuilder` builds a plain straight stone base slab (`80 m × 80 m`, top at `Y = 0`, procedural paving `CanvasTexture`) plus small traversal test structures:

- Raised terrace (top `Y = 1.2 m`) with three `0.3 m` autostep stairs and an approach ramp
- Low jump blocks, pillars, two freestanding walls (`x = ±11.5 m`, for camera-collision testing), and a perimeter parapet

## Characters, rigs and animation

- Source GLBs are **byte-identical** to the originals (SHA-256 verified, unmodified on disk):
  - Girl: `public/models/characters/girl.glb` ↔ `D:\skykid_-_sky_children_of_the_light.glb` (`ECE1A8EB…A64604`)
  - Boy: `public/models/characters/boy.glb` ↔ `D:\sky_cotl_-_sky_kid.glb` (`A38D309F…75AF7C`)
- Original rigs, bind matrices, skin weights and embedded textures are preserved. Both source GLBs contain **0 animation clips**, so locomotion is procedural.
- Bone names are verified against the actual GLB hierarchies (`RigProfile.ts` / `tools/verify_bones.mjs`) — none invented.
- `ProceduralAnimator` composes verified model-space rotation deltas (`Euler` XYZ, anatomical signs verified numerically) for blended **Idle / Walk / Run / Jump** plus spring-damper secondary motion for girl's hair/scarf/main cape and boy's hair and 5-chain cape. Each `Character` instance runs its own independent animator state.
- The **boy is the default playable character**; the girl starts as the companion and follows through the same physics controller. TAB still swaps control authority without teleporting either character.
- **Boy cape skeleton attachment**: the cape root `Root_Cape_067` sits under `_rootJoint_1` (world scale `0.35`), which is `attach()`ed to chest bone `Chest_02_JNT_04` (same world scale `0.35`) *before* bind snapshot. World drift at bind is `0.000000`, and the cape now follows chest lean/turn instead of staying at hip height.
- Scale stays at natural `1.0` on `modelRoot`; the outer `root` group holds world position/yaw and `modelRoot.position.y` aligns bind-pose soles to the capsule bottom (`+0.036` girl, `0` boy).

### Cape cloth motion and glow

- Both capes use **rig-driven spring-damper cloth motion** on their existing authored bones; the GLB skinning, bind matrices and source files are not rewritten.
- The girl's scarf root and nine cape-leaf bones each have independent spring state. The boy's five four-bone cape chains retain per-segment spring state with progressive lag.
- Cape response includes movement acceleration/deceleration inertia, turning drag, low-amplitude wind gusts, a gravity-rest bias and damped settling. This is a lightweight skeletal cloth approximation, not a vertex-by-vertex or self-colliding cloth solver.
- The cape meshes receive a soft material-emissive pulse plus one small, unshadowed point light attached to the cape rig. The girl's cape uses a rose-pink tint; the boy's cape uses a cool cyan tint.
- Original base-colour maps and embedded textures remain in place. The glow is applied in memory only; the GLB assets remain byte-identical on disk. The existing `F` material-palette toggle continues to control the girl's untextured base colours independently of the emissive layer.
- The added per-character cape light does not cast shadows and uses a short attenuation distance to limit scene cost.

### Cape cloth motion and glow

- Both capes use **rig-driven spring-damper cloth motion** on their existing authored bones; the GLB skinning, bind matrices and source files are not rewritten.
- The girl's scarf root and nine cape-leaf bones each have independent spring state. The boy's five four-bone cape chains retain per-segment spring state with progressive lag.
- Cape response includes movement acceleration/deceleration inertia, turning drag, low-amplitude wind gusts, a gravity-rest bias and damped settling. This is a lightweight skeletal cloth approximation, not a vertex-by-vertex or self-colliding cloth solver.
- The cape meshes receive a soft material-emissive pulse plus one small, unshadowed point light attached to the cape rig. The girl's cape uses a rose-pink tint; the boy's cape uses a cool cyan tint.
- Original base-colour maps and embedded textures remain in place. The glow is applied in memory only; the GLB assets remain byte-identical on disk. The existing `F` material-palette toggle continues to control the girl's untextured base colours independently of the emissive layer.
- The added per-character cape light does not cast shadows and uses a short attenuation distance to limit scene cost.

## Physics, movement and companion

- Rapier 60 Hz fixed-timestep kinematic capsule character controllers with autostep (`0.38 m` max height), snap-to-ground (`0.35 m`, disabled while ascending a jump so jump arcs are clean), 50° slope limit and a tiny grounded contact polish to eliminate mm-level solver residuals.
- Query pipeline is populated (`world.step()` + `updateSceneQueries()`) **before** characters are created so the very first movement sweep sees the floor.
- All character collider handles live in `characterColliderHandles` and are excluded from character movement and camera collision queries (characters never body-block or push the camera into walls).
- `CompanionAI` emits only steering intents (move direction, speed scale, sprint, jump) — it never writes character transforms. Follow slot sits behind/beside the leader with hysteresis and catch-up sprint; per-step companion motion is bounded by capsule speed.
- TAB switching only swaps control authority (`player` ↔ `companion` role flags) and never touches position, velocity, yaw or bones.

## Materials note (girl missing external PNGs)

The source archive for the girl model contains only `2021.blend` and `textures/rose.png`; the `.blend` file's external `//Materials/*.png` textures are missing from disk. Consequences and handling:

- GLBs are left byte-for-byte untouched; girl's embedded `rose` texture material and boy's 3 embedded textures are never recolored.
- Girl's 10 untextured materials receive a non-destructive fallback palette (including `.blend`'s red `mask` color `[0.8, 0.1678, 0.1586]` → `#c94136`) applied to material color/metalness/roughness in memory. Original values are backed up.
- Both capes receive a subtle profile-specific emissive accent (rose for the girl, cyan for the boy) and a short-range, unshadowed point light. The glow is added on top of original emissive values; original base-color maps, emissive maps and source GLB files are preserved.
- Press **`F`** (or load `?rawMaterials=1`) to restore exact raw GLB material colors — useful once original texture PNGs are supplied.

## Performance

- Shared world geometries/materials, no per-frame allocations in animation/physics hot paths, zero runtime mesh creation per frame.
- Measured scene load: ~57 draw calls, ~153.7k triangles. Geometry, texture, program and rigid-body counts remain unchanged over live loops.
- Pure game CPU cost per 60 Hz step measured in browser: **~0.23 ms** total (~0.10 ms physics + companion AI, ~0.13 ms procedural animation + camera).

## Validation

Baseline automated Playwright suite (before the cape-cloth/glow branch; real Chrome, WebGL2 via SwiftShader) — **38/38 checks passed on two consecutive runs**, with **0 console errors, 0 page errors, 0 failed network requests**. The cape-cloth/glow changes are additive and still require a fresh browser build/smoke run before merging.

Results and screenshots are saved in `screenshots/`:

- `01_idle_both.png` — both characters idle on the straight base (HUD visible)
- `01b_idle_clean_no_hud.png` — clean view with HUD toggled off (`H`)
- `02_walk_run.png` — girl sprinting, cape trailing, companion following
- `03_jump.png` — mid-jump (`Jump` state, ~1.51 m apex)
- `04_after_tab_switch.png` — after TAB: boy active (HUD), girl following as companion
- `05_camera_collision.png` — camera swept in front of wall (`collided = true`)
- `06_stairs_terrace.png` — autostep climb onto the `1.2 m` terrace
- `07_girl_raw_materials_toggle_off.png` — girl raw GLB materials (`F` palette off)
- `validation_report.json` — full metrics and pass/fail details

> Note: validation ran headless with SwiftShader (CPU software rasterization, no hardware GPU), so on-screen RAF frame rate during the headless test is low (~2.5 FPS); game logic itself costs ~0.23 ms per tick.
