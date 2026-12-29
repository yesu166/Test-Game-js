import * as THREE from 'three';
import type { PhysicsWorld } from './PhysicsWorld';

/**
 * Builds the Milestone 01 base environment: a straight, flat stone base platform
 * (island.glb intentionally skipped per scope) plus a small set of simple blocks,
 * steps, a ramp, low walls and pillars to test jumping, autostep, slopes and
 * third-person camera collision.
 *
 * Geometries and materials are shared and reused across all meshes.
 */
export class WorldBuilder {
  readonly group = new THREE.Group();
  readonly spawnPoints: Readonly<Record<'girl' | 'boy', THREE.Vector3>> = {
    girl: new THREE.Vector3(-1.15, 0, 0),
    boy: new THREE.Vector3(1.15, 0, 0.25),
  };

  private readonly geometries = new Set<THREE.BufferGeometry>();
  private readonly materials = new Set<THREE.Material>();
  private readonly textures = new Set<THREE.Texture>();

  // Shared primitives
  private readonly unitBox: THREE.BoxGeometry;
  private readonly pillarGeo: THREE.CylinderGeometry;
  private readonly capGeo: THREE.CylinderGeometry;
  private readonly stoneMat: THREE.MeshStandardMaterial;
  private readonly darkStoneMat: THREE.MeshStandardMaterial;
  private readonly accentMat: THREE.MeshStandardMaterial;
  private readonly groundMat: THREE.MeshStandardMaterial;

  constructor(private readonly physics: PhysicsWorld) {
    this.group.name = 'BaseWorld';
    this.unitBox = new THREE.BoxGeometry(1, 1, 1);
    this.pillarGeo = new THREE.CylinderGeometry(0.45, 0.5, 4, 24);
    this.capGeo = new THREE.CylinderGeometry(0.6, 0.6, 0.22, 24);

    const paving = this.createPavingTexture();
    this.textures.add(paving);

    this.groundMat = new THREE.MeshStandardMaterial({
      map: paving,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.stoneMat = new THREE.MeshStandardMaterial({
      color: 0xe6dcc8,
      roughness: 0.88,
      metalness: 0.0,
    });
    this.darkStoneMat = new THREE.MeshStandardMaterial({
      color: 0xb8ab94,
      roughness: 0.9,
      metalness: 0.0,
    });
    this.accentMat = new THREE.MeshStandardMaterial({
      color: 0xd9a45b,
      roughness: 0.7,
      metalness: 0.08,
    });
    this.materials.add(this.groundMat);
    this.materials.add(this.stoneMat);
    this.materials.add(this.darkStoneMat);
    this.materials.add(this.accentMat);
    this.geometries.add(this.unitBox);
    this.geometries.add(this.pillarGeo);
    this.geometries.add(this.capGeo);

    this.buildBase();
    this.buildPerimeter();
    this.buildFeatures();
  }

  private createPavingTexture(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#d8ccb6';
    ctx.fillRect(0, 0, size, size);

    const cells = 4;
    const cell = size / cells;
    for (let y = 0; y < cells; y++) {
      for (let x = 0; x < cells; x++) {
        const shade = 212 + ((x * 7 + y * 13) % 9) - 4;
        ctx.fillStyle = `rgb(${shade}, ${shade - 10}, ${shade - 26})`;
        ctx.fillRect(x * cell + 2, y * cell + 2, cell - 4, cell - 4);
      }
    }
    // Fine grid accent lines every half-cell for easy motion readability.
    ctx.strokeStyle = 'rgba(120, 105, 84, 0.22)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= cells * 2; i++) {
      const p = (i * size) / (cells * 2);
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(20, 20); // 1 tile cell = 1 meter on the 80m base
    tex.anisotropy = 8;
    return tex;
  }

  private addBox(
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    mat: THREE.Material,
    collidable = true,
    quaternion?: THREE.Quaternion,
    castShadow = true,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.unitBox, mat);
    mesh.position.set(x, y, z);
    mesh.scale.set(sx, sy, sz);
    if (quaternion) mesh.quaternion.copy(quaternion);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    if (collidable) {
      this.physics.addStaticBox(x, y, z, sx * 0.5, sy * 0.5, sz * 0.5, quaternion);
    }
    return mesh;
  }

  private buildBase(): void {
    // Straight base slab: 80m x 80m, top surface exactly at Y = 0.
    this.addBox(0, -0.75, 0, 80, 1.5, 80, this.groundMat, true, undefined, false);

    // Warm trim border ring along the outer top edge of the slab (visual only).
    const trimH = 0.08;
    const trimY = 0.01;
    this.addBox(0, trimY, 39.75, 80, trimH, 0.5, this.accentMat, false, undefined, false);
    this.addBox(0, trimY, -39.75, 80, trimH, 0.5, this.accentMat, false, undefined, false);
    this.addBox(39.75, trimY, 0, 0.5, trimH, 80, this.accentMat, false, undefined, false);
    this.addBox(-39.75, trimY, 0, 0.5, trimH, 80, this.accentMat, false, undefined, false);

    // Spawn plaza inlay ring (flat, no collision thickness).
    const ringGeo = new THREE.RingGeometry(2.4, 2.55, 64);
    this.geometries.add(ringGeo);
    const ring = new THREE.Mesh(ringGeo, this.accentMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(0, 0.008, 0);
    ring.receiveShadow = true;
    this.group.add(ring);
  }

  private buildPerimeter(): void {
    // Low parapet walls keep casual play on the base and provide camera collision surfaces.
    const wallH = 1.15;
    const wallT = 0.6;
    const offset = 39.4;
    this.addBox(0, wallH * 0.5, offset, 80, wallH, wallT, this.darkStoneMat);
    this.addBox(0, wallH * 0.5, -offset, 80, wallH, wallT, this.darkStoneMat);
    this.addBox(offset, wallH * 0.5, 0, wallT, wallH, 80, this.darkStoneMat);
    this.addBox(-offset, wallH * 0.5, 0, wallT, wallH, 80, this.darkStoneMat);
  }

  private buildFeatures(): void {
    // Raised terrace platform (top at y = 1.2m), ahead of spawn along +Z.
    this.addBox(0, 0.6, 22, 10, 1.2, 8, this.stoneMat);
    // Trim strip on terrace lip (visual only).
    this.addBox(0, 1.205, 18.05, 10.05, 0.06, 0.12, this.accentMat, false);

    // Three 0.3m steps up to the terrace (tests autostep & jumping).
    this.addBox(0, 0.15, 16.0, 8, 0.3, 0.8, this.darkStoneMat);
    this.addBox(0, 0.3, 16.8, 8, 0.6, 0.8, this.darkStoneMat);
    this.addBox(0, 0.45, 17.6, 8, 0.9, 0.8, this.darkStoneMat);

    // Ramp on +X side of terrace: rises from ground (x=9.5, y=0) to terrace lip (x=5, y=1.2).
    const x0 = 9.5;
    const y0 = 0;
    const x1 = 5.0;
    const y1 = 1.2;
    const dirX = x1 - x0;
    const dirY = y1 - y0;
    const runLen = Math.hypot(dirX, dirY);
    const theta = Math.atan2(dirY, dirX);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), theta);
    const halfThick = 0.15;
    // Top surface normal of ramp after Z-rotation:
    const normalX = -Math.sin(theta);
    const normalY = Math.cos(theta);
    const midTopX = (x0 + x1) * 0.5;
    const midTopY = (y0 + y1) * 0.5;
    this.addBox(
      midTopX - normalX * halfThick,
      midTopY - normalY * halfThick,
      22,
      runLen,
      halfThick * 2,
      3.4,
      this.darkStoneMat,
      true,
      q,
    );

    // Low jump blocks scattered around the plaza.
    this.addBox(4.6, 0.3, 5.5, 1.8, 0.6, 1.8, this.stoneMat);
    this.addBox(-4.6, 0.3, 5.5, 1.8, 0.6, 1.8, this.stoneMat);
    this.addBox(8.2, 0.45, 11.5, 2.0, 0.9, 2.0, this.stoneMat);
    this.addBox(-8.2, 0.45, 11.5, 2.0, 0.9, 2.0, this.stoneMat);

    // Freestanding stone walls (great for testing camera occlusion & collision sliding).
    this.addBox(-11.5, 1.5, 4.0, 0.7, 3.0, 7.0, this.stoneMat);
    this.addBox(11.5, 1.5, 4.0, 0.7, 3.0, 7.0, this.stoneMat);

    // Stone pillars with capitals (shared geometry/materials).
    const pillarPositions: [number, number][] = [
      [-6.2, 7.5],
      [6.2, 9.5],
      [-13.5, 15],
      [13.5, 15],
      [-6.5, 30],
      [6.5, 30],
    ];
    for (const [px, pz] of pillarPositions) {
      const mesh = new THREE.Mesh(this.pillarGeo, this.stoneMat);
      mesh.position.set(px, 2, pz);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);

      const cap = new THREE.Mesh(this.capGeo, this.accentMat);
      cap.position.set(px, 4.11, pz);
      cap.castShadow = true;
      cap.receiveShadow = true;
      this.group.add(cap);

      this.physics.addStaticCylinder(px, 2, pz, 2, 0.45);
    }
  }

  dispose(): void {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.geometries.clear();
    this.materials.clear();
    this.textures.clear();
    this.group.removeFromParent();
  }
}
