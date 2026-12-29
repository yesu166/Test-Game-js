import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Owns the renderer, scene, lighting, sky backdrop and environment map.
 */
export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly canvas: HTMLCanvasElement;

  private readonly sun: THREE.DirectionalLight;
  private readonly sunOffset = new THREE.Vector3(18, 34, 16);
  private readonly pmremTarget: THREE.WebGLRenderTarget;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private readonly skyMesh: THREE.Mesh;
  private readonly sunTargetObj = new THREE.Object3D();

  constructor(container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true, // enables reliable canvas screenshot capture at any time
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.canvas = this.renderer.domElement;
    this.canvas.classList.add('game-canvas');
    this.canvas.tabIndex = 0;
    container.appendChild(this.canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xbfdcec);
    this.scene.fog = new THREE.Fog(0xbfdcec, 42, 135);

    this.camera = new THREE.PerspectiveCamera(55, window.innerWidth / window.innerHeight, 0.12, 600);
    this.camera.position.set(0, 4, 8);

    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.pmremTarget = this.pmremGenerator.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    this.scene.environment = this.pmremTarget.texture;
    this.scene.environmentIntensity = 0.42;

    const hemi = new THREE.HemisphereLight(0xe3f2ff, 0x8c7b66, 0.95);
    this.scene.add(hemi);

    this.sun = new THREE.DirectionalLight(0xfff1d6, 2.25);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 95;
    this.sun.shadow.camera.left = -20;
    this.sun.shadow.camera.right = 20;
    this.sun.shadow.camera.top = 20;
    this.sun.shadow.camera.bottom = -20;
    this.sun.shadow.bias = -0.00035;
    this.sun.shadow.normalBias = 0.025;
    this.sun.position.copy(this.sunOffset);
    this.scene.add(this.sun);
    this.scene.add(this.sunTargetObj);
    this.sun.target = this.sunTargetObj;

    // Clean sky gradient dome (no volumetrics / post-processing).
    const skyGeo = new THREE.SphereGeometry(420, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        topColor: { value: new THREE.Color(0x6aa9e0) },
        midColor: { value: new THREE.Color(0xc9e4f4) },
        bottomColor: { value: new THREE.Color(0xf6ead4) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 midColor;
        uniform vec3 bottomColor;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col = mix(bottomColor, midColor, smoothstep(-0.15, 0.12, h));
          col = mix(col, topColor, smoothstep(0.12, 0.75, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.skyMesh.renderOrder = -100;
    this.scene.add(this.skyMesh);
  }

  /** Keeps crisp shadows and sky centered on the active character. */
  updateFocus(focus: THREE.Vector3): void {
    this.sunTargetObj.position.copy(focus);
    this.sun.position.copy(focus).add(this.sunOffset);
    this.skyMesh.position.set(focus.x, 0, focus.z);
  }

  handleResize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.skyMesh.removeFromParent();
    this.skyMesh.geometry.dispose();
    (this.skyMesh.material as THREE.Material).dispose();
    this.scene.environment = null;
    this.pmremTarget.dispose();
    this.pmremGenerator.dispose();
    this.sun.shadow.map?.dispose();
    this.sun.shadow.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }
}
