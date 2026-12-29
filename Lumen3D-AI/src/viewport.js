/* Lumen3D — WebGL viewport, component visuals and direct manipulation. */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { icon } from './icons.js';
import {
  wavelengthToRGB, lensGeometry, prismGeometry, compileSurfaceFormula,
} from './engine.js';
import { TOOLS, isPolar } from './catalog.js';

const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function fmt(v, d = 1) { return Number(v).toFixed(d); }

function matOpts(overrides = {}) {
  return {
    metalness: 0.25,
    roughness: 0.35,
    envMapIntensity: 1,
    ...overrides,
  };
}

function roundedRectShape(w, h, r = 0.35) {
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function circleShape(r) {
  const s = new THREE.Shape();
  s.absarc(0, 0, r, 0, TAU, false);
  return s;
}

/** Clockwise rounded-rectangle contour, used as an extrusion hole. */
function roundedRectHole(w, h, r = 0.14) {
  const p = new THREE.Path();
  const x = -w / 2, y = -h / 2;
  const rr = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4);
  p.moveTo(x + rr, y);
  p.quadraticCurveTo(x, y, x, y + rr);
  p.lineTo(x, y + h - rr);
  p.quadraticCurveTo(x, y + h, x + rr, y + h);
  p.lineTo(x + w - rr, y + h);
  p.quadraticCurveTo(x + w, y + h, x + w, y + h - rr);
  p.lineTo(x + w, y + rr);
  p.quadraticCurveTo(x + w, y, x + w - rr, y);
  p.lineTo(x + rr, y);
  return p;
}

function planeGridGeometry(w, h, segX = 6, segY = 6) {
  const g = new THREE.PlaneGeometry(w, h, segX, segY);
  return g;
}

function surfaceMesh(fn, a, rings = 22, segments = 72) {
  const positions = [];
  const indices = [];
  positions.push(...fn(0, 0));
  for (let i = 1; i <= rings; i++) {
    const r = a * i / rings;
    for (let j = 0; j < segments; j++) {
      const th = TAU * j / segments;
      positions.push(...fn(r, th));
    }
  }
  for (let j = 0; j < segments; j++) {
    indices.push(0, 1 + j, 1 + ((j + 1) % segments));
  }
  for (let i = 1; i < rings; i++) {
    const base = 1 + (i - 1) * segments;
    const next = base + segments;
    for (let j = 0; j < segments; j++) {
      const j2 = (j + 1) % segments;
      indices.push(base + j, next + j, next + j2);
      indices.push(base + j, next + j2, base + j2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function ringMesh(radius, thickness, color, opacity = 1) {
  const g = new THREE.TorusGeometry(radius, thickness, 8, 128);
  const m = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, toneMapped: false });
  return new THREE.Mesh(g, m);
}

function canvasTexture(width, height, draw, srgb = true) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  draw(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return { canvas, ctx, texture: tex };
}

export class Viewport {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.objects = [];
    this.groups = new Map();
    this.labels = new Map();
    this.detectorCanvases = new Map();
    this.selectedId = null;
    this.groupSelection = null;
    this.options = { grid: true, labels: true, rays: true, glow: true, autoRotate: false };
    this.busy = false;
    this.transition = null;
    this.draggingTool = false;
    this._lastTrace = null;

    this._initRenderer();
    this._initScene();
    this._initControls();
    this._initInteraction();
    this._initResize();
    this._animate = this._animate.bind(this);
    this._raf = requestAnimationFrame(this._animate);
  }

  /* ---------------------------------------------------------------------- */
  /* Setup                                                                  */
  /* ---------------------------------------------------------------------- */

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.className = 'lumen-canvas';
    this.container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(this.container.clientWidth, this.container.clientHeight);
    Object.assign(this.labelRenderer.domElement.style, {
      position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden',
    });
    this.labelRenderer.domElement.className = 'label-layer';
    this.container.appendChild(this.labelRenderer.domElement);
  }

  _initScene() {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x05090d, 0.00012);
    this.camera = new THREE.PerspectiveCamera(42, this.container.clientWidth / this.container.clientHeight, 0.08, 30000);
    this.camera.position.set(23, 17, 26);
    this.scene.add(this.camera);

    this.scene.add(new THREE.HemisphereLight(0xa8efff, 0x07141c, 1.15));
    const key = new THREE.DirectionalLight(0xe9fbff, 2.25);
    key.position.set(18, 30, 18);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = -35;
    key.shadow.camera.right = 35;
    key.shadow.camera.top = 35;
    key.shadow.camera.bottom = -35;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 100;
    key.shadow.bias = -0.0008;
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x55cfff, 0.9);
    rim.position.set(-20, 12, -24);
    this.scene.add(rim);
    const warm = new THREE.PointLight(0xffb36c, 45, 60, 2);
    warm.position.set(18, 9, -10);
    this.scene.add(warm);
    const magenta = new THREE.PointLight(0xff6bd8, 28, 50, 2);
    magenta.position.set(-18, 8, 12);
    this.scene.add(magenta);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new RoomEnvironment();
    this.envMap = pmrem.fromScene(envScene, 0.06).texture;
    this.scene.environment = this.envMap;
    pmrem.dispose();

    this._initBackground();
    this._initTable();
    this._initMaterials();
    this._initComposer();

    this.objectLayer = new THREE.Group();
    this.objectLayer.name = 'objects';
    this.scene.add(this.objectLayer);
    this.rayLayer = new THREE.Group();
    this.rayLayer.name = 'rays';
    this.scene.add(this.rayLayer);
    this.labelRoot = new THREE.Group();
    this.labelRoot.name = 'labels';
    this.scene.add(this.labelRoot);

    this.sphereGeo = new THREE.SphereGeometry(1, 8, 8);
  }

  _initBackground() {
    const geo = new THREE.SphereGeometry(12000, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        c1: { value: new THREE.Color(0x071019) },
        c2: { value: new THREE.Color(0x030609) },
        c3: { value: new THREE.Color(0x10242c) },
      },
      vertexShader: `
        varying vec3 vWorld;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = normalize(world.xyz);
          gl_Position = projectionMatrix * viewMatrix * world;
        }`,
      fragmentShader: `
        varying vec3 vWorld;
        uniform vec3 c1, c2, c3;
        void main() {
          float h = clamp(vWorld.y * .5 + .5, 0.0, 1.0);
          vec3 col = mix(c2, c1, smoothstep(.15, .8, h));
          col = mix(col, c3, smoothstep(.35, 1.0, h) * .28);
          float glow = pow(max(0.0, dot(vWorld, normalize(vec3(-.35,.18,-.5)))), 16.0);
          col += vec3(.03,.15,.18) * glow;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.scene.add(new THREE.Mesh(geo, mat));

    const starGeo = new THREE.BufferGeometry();
    const n = 650;
    const pos = new Float32Array(n * 3);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const r = 400 + Math.random() * 4800;
      const th = Math.random() * TAU;
      const ph = Math.acos(1 - Math.random() * 0.75);
      pos[i * 3] = Math.cos(th) * Math.sin(ph) * r;
      pos[i * 3 + 1] = Math.cos(ph) * r * 0.75 + 5;
      pos[i * 3 + 2] = Math.sin(th) * Math.sin(ph) * r;
      const b = 0.2 + Math.random() * 0.8;
      col[i * 3] = 0.3 * b;
      col[i * 3 + 1] = 0.8 * b;
      col[i * 3 + 2] = 1.0 * b;
    }
    starGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    starGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({
      size: 0.24, vertexColors: true, transparent: true, opacity: 0.44,
      depthWrite: false, sizeAttenuation: true, blending: THREE.AdditiveBlending,
    }));
    this.scene.add(stars);
  }

  _initTable() {
    this.gridGroup = new THREE.Group();
    this.tableGroup = new THREE.Group();

    // A matte, edge-free bench. The grid is a fixed world-scale shader plane:
    // it follows the view target at 1 cm alignment instead of being scaled up.
    // A 100 cm seamless grid tile repeated over a large plane. The plane
    // follows the view target at 1 cm alignment; the cells stay 1 cm and are
    // never scaled with the camera.
    const tile = document.createElement('canvas');
    tile.width = tile.height = 2048;
    const ctx = tile.getContext('2d');
    ctx.fillStyle = '#09151a';
    ctx.fillRect(0, 0, 2048, 2048);
    const cells = 600;
    const cell = 2048 / cells;
    for (let i = 0; i <= cells; i++) {
      const p = Math.round(i * cell) + 0.5;
      const major = i % 10 === 0;
      ctx.beginPath();
      ctx.strokeStyle = major ? 'rgba(94,166,176,.34)' : 'rgba(42,86,94,.20)';
      ctx.lineWidth = major ? 1.2 : 1;
      ctx.moveTo(p, 0); ctx.lineTo(p, 2048);
      ctx.moveTo(0, p); ctx.lineTo(2048, p);
      ctx.stroke();
    }
    const texture = new THREE.CanvasTexture(tile);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(4, 4);
    texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const grid = new THREE.Mesh(
      new THREE.PlaneGeometry(2400, 2400),
      new THREE.MeshBasicMaterial({ map: texture })
    );
    grid.rotation.x = -Math.PI / 2;
    grid.position.y = -0.02;
    this.gridGroup.add(grid);

    // Axis guides, deliberately restrained so they never compete with rays.
    const axisGeo = new THREE.BufferGeometry();
    const ax = [];
    ax.push(-300, 0.02, 0, 300, 0.02, 0);
    ax.push(0, 0.02, -300, 0, 0.02, 300);
    axisGeo.setAttribute('position', new THREE.Float32BufferAttribute(ax, 3));
    const axis = new THREE.LineSegments(axisGeo, new THREE.LineBasicMaterial({ color: 0x2c6270, transparent: true, opacity: 0.28 }));
    this.tableGroup.add(axis);

    this.scene.add(this.tableGroup);
    this.scene.add(this.gridGroup);

    // A small XYZ compass at the edge of the table.
    const origin = new THREE.Vector3(-22, 0.1, 21);
    this._axisArrow(origin, new THREE.Vector3(3, 0, 0), 0xff7e8e);
    this._axisArrow(origin, new THREE.Vector3(0, 3, 0), 0xa8f38b);
    this._axisArrow(origin, new THREE.Vector3(0, 0, 3), 0x6dcfff);
  }

  _axisArrow(origin, vector, color) {
    const dir = vector.clone().normalize();
    const len = vector.length();
    const arrow = new THREE.ArrowHelper(dir, origin, len, color, 0.55, 0.22);
    arrow.line.material.transparent = true;
    arrow.line.material.opacity = 0.55;
    this.tableGroup.add(arrow);
  }

  _initMaterials() {
    const env = this.envMap;
    this.materials = {
      glass: new THREE.MeshPhysicalMaterial(matOpts({
        color: 0x4fc4dc, metalness: 0, roughness: 0.04, transparent: true, opacity: 0.115,
        side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 0.6,
        clearcoat: 0.65, clearcoatRoughness: 0.03, ior: 1.5,
      })),
      glassSolid: new THREE.MeshPhysicalMaterial(matOpts({
        color: 0x42b6cf, metalness: 0.02, roughness: 0.08, transparent: true, opacity: 0.16,
        side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 0.65,
        clearcoat: 0.6, ior: 1.55,
      })),
      mirror: new THREE.MeshPhysicalMaterial(matOpts({
        color: 0xd9f1fa, metalness: 1, roughness: 0.06, envMapIntensity: 1.9,
        side: THREE.DoubleSide,
      })),
      silver: new THREE.MeshPhysicalMaterial(matOpts({
        color: 0xf4f8f8, metalness: 1, roughness: 0.025,
        clearcoat: 1, clearcoatRoughness: 0.015, envMapIntensity: 2.2,
        side: THREE.DoubleSide,
      })),
      darkMirror: new THREE.MeshPhysicalMaterial(matOpts({
        color: 0x9ab6c1, metalness: 1, roughness: 0.12, envMapIntensity: 1.25,
        side: THREE.DoubleSide,
      })),
      metal: new THREE.MeshStandardMaterial(matOpts({
        color: 0x1a2a34, metalness: 0.85, roughness: 0.3, envMapIntensity: 1.1,
      })),
      steel: new THREE.MeshStandardMaterial(matOpts({
        color: 0x78909c, metalness: 0.92, roughness: 0.24, envMapIntensity: 1.1,
      })),
      black: new THREE.MeshStandardMaterial(matOpts({
        color: 0x060b0e, metalness: 0.15, roughness: 0.82, envMapIntensity: 0.3,
      })),
      blackSoft: new THREE.MeshStandardMaterial(matOpts({
        color: 0x0b1115, metalness: 0.2, roughness: 0.62, envMapIntensity: 0.5,
      })),
      amber: new THREE.MeshStandardMaterial(matOpts({
        color: 0xffb45e, emissive: 0xff792b, emissiveIntensity: 0.75, metalness: 0.35, roughness: 0.25,
      })),
      cyan: new THREE.MeshStandardMaterial(matOpts({
        color: 0x6ee8ff, emissive: 0x25b8d8, emissiveIntensity: 1.2, metalness: 0.15, roughness: 0.18,
      })),
      whiteGlow: new THREE.MeshBasicMaterial({ color: 0xf4ffff, toneMapped: false }),
      edge: new THREE.LineBasicMaterial({ color: 0x9beaff, transparent: true, opacity: 0.72 }),
      edgeWarm: new THREE.LineBasicMaterial({ color: 0xffc47d, transparent: true, opacity: 0.65 }),
      screenEdge: new THREE.LineBasicMaterial({ color: 0x6fe6ff, transparent: true, opacity: 0.9 }),
    };
  }

  _initComposer() {
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(this.container.clientWidth, this.container.clientHeight), 0.5, 0.5, 0.82
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());
  }

  _initControls() {
    this.orbit = new OrbitControls(this.camera, this.renderer.domElement);
    this.orbit.target.set(0, 4, 0);
    this.orbit.enableDamping = true;
    this.orbit.dampingFactor = 0.07;
    this.orbit.minDistance = 3;
    this.orbit.maxDistance = 8000;
    this.orbit.maxPolarAngle = Math.PI * 0.485;
    this.orbit.screenSpacePanning = true;
    this.orbit.zoomSpeed = 0.7;
    this.orbit.update();

    this.transform = new TransformControls(this.camera, this.renderer.domElement);
    this.transform.setSize(0.82);
    this.transform.setSpace('world');
    this.transform.getHelper().visible = false;
    this.scene.add(this.transform.getHelper());
    this.transform.addEventListener('dragging-changed', (e) => {
      this.orbit.enabled = !e.value;
      if (e.value) {
        this.callbacks.onTransformStart?.();
      } else {
        const wasGroup = !!this.groupSelection;
        if (wasGroup) this._endGroupTransform();
        this.callbacks.onTransformEnd?.(wasGroup);
      }
    });
    this.transform.addEventListener('objectChange', () => {
      if (this.groupSelection) {
        const updates = [];
        for (const id of this.groupSelection.ids) {
          const g = this.groups.get(id);
          if (!g) continue;
          const wp = new THREE.Vector3();
          const wq = new THREE.Quaternion();
          g.getWorldPosition(wp);
          g.getWorldQuaternion(wq);
          const e = new THREE.Euler().setFromQuaternion(wq, 'XYZ');
          updates.push({
            id, x: wp.x, y: wp.y, z: wp.z,
            rx: e.x / DEG, ry: e.y / DEG, rz: e.z / DEG,
          });
        }
        this._updateGroupSelectionBox();
        for (const id of this.groupSelection.ids) {
          const g = this.groups.get(id);
          const data = this.objects.find(o => o.id === id);
          if (g && data) this._updateLabel(data, g);
        }
        this.callbacks.onGroupTransform?.(updates, true);
        return;
      }
      const data = this._selectedData();
      if (!data) return;
      const g = this.groups.get(data.id);
      if (!g) return;
      data.x = g.position.x;
      data.y = g.position.y;
      data.z = g.position.z;
      data.rx = g.rotation.x / DEG;
      data.ry = g.rotation.y / DEG;
      data.rz = g.rotation.z / DEG;
      this._clampData(data);
      this._updateLabel(data, g);
      this.callbacks.onTransform?.(data, true);
    });
    this.transform.addEventListener('change', () => this._syncSelectionHelpers());
  }

  _initInteraction() {
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.drag = null;

    this._onPointerDown = (ev) => this.handlePointerDown(ev);
    this._onPointerMove = (ev) => this.handlePointerMove(ev);
    this._onPointerUp = (ev) => this.handlePointerUp(ev);
    this.renderer.domElement.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    this.renderer.domElement.addEventListener('pointerleave', () => {
      if (!this.drag) this.renderer.domElement.style.cursor = '';
    });
    this.renderer.domElement.addEventListener('contextmenu', e => e.preventDefault());
  }

  _initResize() {
    this._resize = () => {
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (!w || !h) return;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
      this.composer.setSize(w, h);
      this.labelRenderer.setSize(w, h);
    };
    this.resizeObserver = new ResizeObserver(this._resize);
    this.resizeObserver.observe(this.container);
    window.addEventListener('resize', this._resize);
  }

  /* ---------------------------------------------------------------------- */
  /* Public API                                                             */
  /* ---------------------------------------------------------------------- */

  setObjects(objects, selectedId = this.selectedId) {
    if (this.groupSelection) this._clearGroupSelection();
    this.objects = objects;
    const liveIds = new Set(objects.map(o => o.id));
    for (const [id, group] of [...this.groups]) {
      if (!liveIds.has(id)) this._removeGroup(id);
    }
    for (const obj of objects) {
      let group = this.groups.get(obj.id);
      const buildKey = JSON.stringify({ type: obj.type, params: obj.params, label: obj.name });
      if (!group || group.userData.buildKey !== buildKey) {
        const existed = !!group;
        if (existed) this._removeGroup(obj.id);
        group = this._buildObject(obj);
        group.userData.buildKey = buildKey;
        this.groups.set(obj.id, group);
        this.objectLayer.add(group);
      }
      group.position.set(obj.x || 0, obj.y || 0, obj.z || 0);
      group.rotation.order = 'XYZ';
      group.rotation.set((obj.rx || 0) * DEG, (obj.ry || 0) * DEG, (obj.rz || 0) * DEG);
      group.visible = obj.visible !== false;
      this._applyGhostStyle(group, obj);
      this._updateLabel(obj, group);
    }
    this._refreshPickables();
    this.setSelected(selectedId, false);
    this._applyOptions();
  }

  setSelected(id, emit = true) {
    if (this.groupSelection) this._clearGroupSelection();
    if (id && !this.groups.has(id)) id = null;
    if (this.selectedId === id && this.selectionBox && this.transform.object === this.groups.get(id)) {
      this._syncSelectionHelpers();
      return;
    }
    this.selectedId = id;
    if (this.selectionBox) {
      this.scene.remove(this.selectionBox);
      this.selectionBox.geometry?.dispose();
      this.selectionBox.material?.dispose();
      this.selectionBox = null;
    }
    if (this.selectionRing) {
      this.selectionRing.visible = false;
    }
    if (id) {
      const group = this.groups.get(id);
      this.selectionBox = new THREE.BoxHelper(group, 0x7eeaff);
      this.selectionBox.material.transparent = true;
      this.selectionBox.material.opacity = 0.8;
      this.selectionBox.material.depthTest = false;
      this.selectionBox.renderOrder = 12;
      this.scene.add(this.selectionBox);
      this.transform.attach(group);
      this.transform.getHelper().visible = true;
      const data = this._selectedData();
      if (data) this._ensureSelectionRing();
      this._syncSelectionHelpers();
    } else {
      this.transform.detach();
      this.transform.getHelper().visible = false;
    }
    if (emit) this.callbacks.onSelectionChange?.(id);
  }

  setGroupSelection(ids, reference = null, mode = 'world') {
    this.setSelected(null, false);
    const memberIds = [...new Set(ids)].filter(id => this.groups.has(id));
    if (!memberIds.length) return;
    const pivot = new THREE.Group();
    pivot.name = 'lumen-group-pivot';
    const members = memberIds.map(id => this.groups.get(id));
    const center = new THREE.Vector3();
    for (const g of members) center.add(g.position);
    center.multiplyScalar(1 / members.length);
    pivot.position.copy(center);
    if (mode === 'reference' && reference) {
      pivot.quaternion.setFromEuler(new THREE.Euler(
        (reference.rx || 0) * DEG, (reference.ry || 0) * DEG, (reference.rz || 0) * DEG, 'XYZ',
      ));
    }
    pivot.updateMatrixWorld(true);
    this.objectLayer.add(pivot);
    for (const g of members) pivot.attach(g);
    pivot.updateMatrixWorld(true);
    this.groupSelection = {
      ids: memberIds,
      pivot,
      mode,
      referenceId: reference?.id || null,
    };
    this.selectedId = null;
    this.transform.attach(pivot);
    this.transform.setSpace(mode === 'reference' ? 'local' : 'world');
    this.transform.getHelper().visible = true;
    this.selectionBox = new THREE.BoxHelper(pivot, 0x7eeaff);
    this.selectionBox.material.transparent = true;
    this.selectionBox.material.opacity = 0.8;
    this.selectionBox.material.depthTest = false;
    this.selectionBox.renderOrder = 12;
    this.scene.add(this.selectionBox);
    if (this.selectionRing) this.selectionRing.visible = false;
  }

  clearGroupSelection() {
    if (this.groupSelection) this._clearGroupSelection();
  }

  _clearGroupSelection() {
    if (!this.groupSelection) return;
    const { pivot, ids } = this.groupSelection;
    for (const id of ids) {
      const g = this.groups.get(id);
      if (g) this.objectLayer.attach(g);
    }
    this.objectLayer.remove(pivot);
    if (this.selectionBox) {
      this.scene.remove(this.selectionBox);
      this.selectionBox.geometry?.dispose();
      this.selectionBox.material?.dispose();
      this.selectionBox = null;
    }
    this.groupSelection = null;
    this.transform.detach();
    this.transform.getHelper().visible = false;
  }

  _endGroupTransform() {
    if (!this.groupSelection) return;
    this._clearGroupSelection();
  }

  _updateGroupSelectionBox() {
    if (this.selectionBox && this.groupSelection) this.selectionBox.update();
  }

  setTransformMode(mode) {
    if (mode === 'translate' || mode === 'rotate') this.transform.setMode(mode);
  }

  setOptions(patch) {
    Object.assign(this.options, patch);
    this._applyOptions();
  }

  _applyOptions() {
    if (this.gridGroup) this.gridGroup.visible = this.options.grid;
    if (this.rayLayer) this.rayLayer.visible = this.options.rays;
    if (this.bloomPass) this.bloomPass.enabled = this.options.glow;
    if (this.orbit) this.orbit.autoRotate = !!this.options.autoRotate;
    if (this.orbit) this.orbit.autoRotateSpeed = 0.45;
    for (const [id, label] of this.labels) {
      const obj = this.objects.find(o => o.id === id);
      label.visible = !!this.options.labels && obj?.visible !== false && obj?.type !== 'label';
    }
    if (this.selectionBox) this.selectionBox.visible = !!this.options.labels || true;
  }

  showDropMarker(point) {
    if (!this.dropMarker) {
      const g = new THREE.Group();
      const ring = ringMesh(1.5, 0.035, 0x83f7ff, 0.95);
      ring.rotation.x = -Math.PI / 2;
      g.add(ring);
      const ring2 = ringMesh(2.05, 0.012, 0x3a9cac, 0.55);
      ring2.rotation.x = -Math.PI / 2;
      g.add(ring2);
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 4, 8, 1, true),
        new THREE.MeshBasicMaterial({ color: 0x6eeaff, transparent: true, opacity: 0.26, depthWrite: false })
      );
      beam.position.y = 2;
      g.add(beam);
      g.position.y = 0.03;
      this.scene.add(g);
      this.dropMarker = g;
    }
    this.dropMarker.position.x = point.x;
    this.dropMarker.position.z = point.z;
    this.dropMarker.visible = true;
  }

  hideDropMarker() {
    if (this.dropMarker) this.dropMarker.visible = false;
  }

  groundPointFromEvent(ev) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const p = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(plane, p)) {
      p.x = clamp(p.x, -1000, 1000);
      p.z = clamp(p.z, -1000, 1000);
      return p;
    }
    return new THREE.Vector3(0, 0, 0);
  }

  focusObject(id) {
    const group = this.groups.get(id);
    if (!group) return;
    const box = new THREE.Box3().setFromObject(group);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(2.5, box.getSize(new THREE.Vector3()).length() / 2);
    const dir = this.camera.position.clone().sub(this.orbit.target).normalize();
    const dist = Math.max(8, radius / Math.sin((this.camera.fov * DEG) / 2) * 1.35);
    this._flyTo(center.clone().addScaledVector(dir, dist), center, 650);
  }

  frameAll(direction = null) {
    const box = new THREE.Box3();
    for (const group of this.groups.values()) {
      box.expandByObject(group);
    }
    if (box.isEmpty()) {
      this.setView('perspective');
      return;
    }
    const center = box.getCenter(new THREE.Vector3());
    const radius = Math.max(4, box.getSize(new THREE.Vector3()).length() / 2);
    const dir = direction
      ? new THREE.Vector3(direction.x, direction.y, direction.z).normalize()
      : (this.preferredViewDir ? this.preferredViewDir.clone() : new THREE.Vector3(1, 0.62, 1).normalize());
    const aspectPenalty = clamp(0.62 / Math.max(0.2, this.camera.aspect), 1, 1.45);
    const dist = Math.max(13, radius / Math.sin((this.camera.fov * DEG) / 2) * 1.35 * aspectPenalty);
    this._flyTo(center.clone().addScaledVector(dir, dist), center, 750);
  }

  frameAllFrom(pos, target) {
    if (!Array.isArray(pos) || !Array.isArray(target)) {
      this.frameAll();
      return;
    }
    const direction = new THREE.Vector3(
      pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]
    );
    if (direction.lengthSq() < 1e-6) direction.set(1, 0.62, 1);
    this.preferredViewDir = direction.clone().normalize();
    this.frameAll(direction);
  }

  setView(name) {
    const views = {
      perspective: { pos: [23, 17, 26], target: [0, 4, 0] },
      top: { pos: [0.01, 42, 0.01], target: [0, 0, 0] },
      front: { pos: [0, 6, 42], target: [0, 4, 0] },
      side: { pos: [42, 6, 0], target: [0, 4, 0] },
    };
    const v = views[name] || views.perspective;
    this._flyTo(new THREE.Vector3(...v.pos), new THREE.Vector3(...v.target), 800);
  }

  resetCamera() {
    if (this.preferredViewDir) this.frameAll(this.preferredViewDir);
    else this.setView('perspective');
  }

  getCameraState() {
    return {
      pos: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      target: [this.orbit.target.x, this.orbit.target.y, this.orbit.target.z],
    };
  }

  setCameraState(pos, target, instant = true) {
    if (!Array.isArray(pos) || !Array.isArray(target)) return;
    const p = new THREE.Vector3(...pos);
    const t = new THREE.Vector3(...target);
    if (instant) {
      this.transition = null;
      this.camera.position.copy(p);
      this.orbit.target.copy(t);
      this.orbit.update();
    } else {
      this._flyTo(p, t, 760);
    }
  }

  _flyTo(position, target, duration = 700) {
    this.transition = {
      start: performance.now(),
      duration,
      fromPos: this.camera.position.clone(),
      toPos: position.clone(),
      fromTarget: this.orbit.target.clone(),
      toTarget: target.clone(),
    };
  }

  setTraceResult(result) {
    this._lastTrace = result;
    if (!this.rayLayer) return;
    while (this.rayLayer.children.length) {
      const child = this.rayLayer.children.pop();
      child.geometry?.dispose();
      child.material?.dispose();
    }
    // Weak Fresnel ghost branches are physically present but visually noisy.
    // Legitimate low-power branches (e.g. high diffraction orders) are tagged
    // non-ghost, so they survive a much lower display floor.
    const segs = (result.segments || []).filter(s => {
      const base = s.baseIntensity || s.intensity;
      const floor = base * (s.ghost ? 0.065 : s.important ? 0.001 : 0.035);
      return s.intensity >= Math.max(1e-9, floor);
    });
    if (!segs.length) return;
    // Display LOD: keep every important (high diffraction order / branch)
    // segment, then uniformly sample the rest. The physics and detector hit
    // list remain complete; only the overdraw that would turn the beam into a
    // solid white wall is reduced.
    const displayCap = clamp(Number(this.options.rayDisplayCap) || 6000, 500, 20000);
    let drawSegs = segs;
    if (segs.length > displayCap) {
      const important = [];
      const normal = [];
      for (const s of segs) (s.important ? important : normal).push(s);
      if (important.length >= displayCap) {
        const stride = important.length / displayCap;
        drawSegs = Array.from({ length: displayCap }, (_, i) => important[Math.min(important.length - 1, Math.floor(i * stride))]);
      } else if (!normal.length) {
        drawSegs = important;
      } else {
        const room = displayCap - important.length;
        const stride = normal.length / Math.max(1, room);
        const sampled = [];
        for (let i = 0; i < room; i++) sampled.push(normal[Math.min(normal.length - 1, Math.floor(i * stride))]);
        drawSegs = important.concat(sampled);
      }
    }
    // Avoid the characteristic "solid white" overload of additive line
    // rendering when tens of thousands of rays overlap, but keep a floor so a
    // dense source beam does not fade to black just because it has many rays.
    const densityScale = clamp(Math.sqrt(18000 / Math.max(1, segs.length)), 0.32, 1);
    const positions = new Float32Array(drawSegs.length * 6);
    const colors = new Float32Array(drawSegs.length * 6);
    for (let i = 0; i < drawSegs.length; i++) {
      const s = drawSegs[i];
      const [r, g, b] = wavelengthToRGB(s.wavelength || 550, 1);
      // Display brightness must not depend on how many spectral samples a
      // source emits. Absolute intensity is divided by the seed count, so a
      // 1024-wavelength beam is hundreds of times dimmer per ray than a
      // 16-wavelength beam. Use the fraction of the ray's original power
      // instead, then compress it for additive blending.
      const segBase = s.baseIntensity || s.intensity || 1;
      const relPower = clamp(s.intensity / segBase, 0, 1);
      const absoluteStrength = 0.06 + Math.sqrt(Math.max(0, s.intensity) * 35);
      const isIncident = s.depth === 0;
      const relativeFloor = (isIncident ? 0.34 : 0.22) * Math.sqrt(relPower);
      // The first leg is what makes the source read as "emitting"; give it a
      // visibility floor even when the frame contains hundreds of thousands of
      // downstream segments.
      const strength = Math.max(absoluteStrength, relativeFloor)
        * (isIncident ? Math.max(densityScale, 0.55) : densityScale);
      const rr = Math.min(1.4, r * strength * 1.2);
      const gg = Math.min(1.4, g * strength * 1.2);
      const bb = Math.min(1.4, b * strength * 1.2);
      const j = i * 6;
      positions[j] = s.ax; positions[j + 1] = s.ay; positions[j + 2] = s.az;
      positions[j + 3] = s.bx; positions[j + 4] = s.by; positions[j + 5] = s.bz;
      colors[j] = rr; colors[j + 1] = gg; colors[j + 2] = bb;
      colors[j + 3] = rr; colors[j + 4] = gg; colors[j + 5] = bb;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true,
      opacity: 0.72 * clamp(18000 / Math.max(1, segs.length), 0.32, 1),
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    if (this.bloomPass) {
      this.bloomPass.strength = segs.length > 25000 ? 0.16 : segs.length > 8000 ? 0.28 : 0.5;
    }
    const lines = new THREE.LineSegments(geo, mat);
    lines.frustumCulled = false;
    lines.renderOrder = 8;
    this.rayLayer.add(lines);
    this.rayLayer.visible = this.options.rays;

    this._updateDetectors(result);
  }

  _updateDetectors(result) {
    for (const [id, entry] of this.detectorCanvases) {
      const obj = this.objects.find(o => o.id === id);
      if (!obj) continue;
      this._drawDetector(entry, obj, result.detectorHits.get(id));
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Component construction                                                 */
  /* ---------------------------------------------------------------------- */

  _buildObject(obj) {
    const group = new THREE.Group();
    group.userData.objectId = obj.id;
    group.userData.isLumenObject = true;
    let content;
    switch (obj.type) {
      case 'source-ray': content = this._buildRaySource(obj); break;
      case 'source-beam': content = this._buildBeamSource(obj); break;
      case 'source-broadband': content = this._buildBeamSource(obj); break;
      case 'source-point': content = this._buildPointSource(obj); break;
      case 'source-cone': content = this._buildConeSource(obj); break;
      case 'mirror-plane': content = this._buildPlaneMirror(obj); break;
      case 'mirror-spherical': content = this._buildSphericalMirror(obj); break;
      case 'mirror-parabolic': content = this._buildParabolicMirror(obj); break;
      case 'mirror-ideal': content = this._buildIdealMirror(obj); break;
      case 'splitter': content = this._buildSplitter(obj); break;
      case 'glass-plane': content = this._buildPlaneGlass(obj); break;
      case 'glass-ball': content = this._buildBallGlass(obj); break;
      case 'lens-spherical':
      case 'lens-aspheric': content = this._buildLens(obj); break;
      case 'lens-ideal': content = this._buildIdealLens(obj); break;
      case 'lens-cylindrical': content = this._buildCylindricalLens(obj); break;
      case 'prism': content = this._buildPrism(obj); break;
      case 'glass-grin': content = this._buildGrin(obj); break;
      case 'blocker-plane': content = this._buildPlaneBlocker(obj); break;
      case 'blocker-disk': content = this._buildDiskBlocker(obj); break;
      case 'aperture': content = this._buildAperture(obj); break;
      case 'aperture-rect': content = this._buildRectAperture(obj); break;
      case 'grating': content = this._buildGrating(obj); break;
      case 'detector': content = this._buildDetector(obj); break;
      case 'ruler': content = this._buildRuler(obj); break;
      case 'protractor': content = this._buildProtractor(obj); break;
      case 'label': content = this._buildLabel(obj); break;
      case 'arrow': content = this._buildArrow(obj); break;
      case 'custom-mirror': content = this._buildCustomMirror(obj); break;
      case 'custom-glass': content = this._buildCustomGlass(obj); break;
      default: content = this._buildUnknown(obj);
    }
    group.add(content);
    group.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(content);
    if (bbox.isEmpty()) bbox.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(2, 2, 2));
    const size = bbox.getSize(new THREE.Vector3());
    const center = bbox.getCenter(new THREE.Vector3());
    const proxy = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(1.2, size.x + 0.5), Math.max(1.2, size.y + 0.5), Math.max(0.9, size.z + 0.5)),
      new THREE.MeshBasicMaterial({
        transparent: true, opacity: 0, depthWrite: false, colorWrite: false,
      })
    );
    proxy.position.copy(center);
    proxy.userData.objectId = obj.id;
    proxy.userData.isPickProxy = true;
    group.add(proxy);
    group.userData.contentBox = bbox;
    group.userData.labelHeight = Math.max(1, bbox.max.y) + 0.8;
    // Elements whose behaviour depends on the facing side get an arrow that
    // points along local +Z (their "front").
    if (isPolar(obj.type) && obj.type !== 'detector') this._addFrontMarker(group, bbox);
    return group;
  }

  _addFrontMarker(group, bbox) {
    const size = bbox.getSize(new THREE.Vector3());
    const span = Math.max(size.x, size.y, size.z, 1);
    const len = clamp(span * 0.5, 0.9, 3.6);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffc37a, toneMapped: false, transparent: true, opacity: 0.9,
    });
    const marker = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, len, 8), mat);
    shaft.rotation.x = Math.PI / 2;
    shaft.position.z = len / 2;
    marker.add(shaft);
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.115, 0.34, 14), mat);
    head.rotation.x = Math.PI / 2;
    head.position.z = len + 0.17;
    marker.add(head);
    // Small pin at the tail so the back face reads as "behind the arrow".
    const tail = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.05, 12), mat);
    tail.rotation.x = Math.PI / 2;
    tail.position.z = 0.02;
    marker.add(tail);
    marker.position.set(bbox.min.x + 0.3, bbox.max.y + 0.6, 0);
    marker.userData.isFrontMarker = true;
    group.add(marker);
    return marker;
  }

  _newGroup() {
    return new THREE.Group();
  }

  _addEdges(parent, geo, material = this.materials.edge, threshold = 25) {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, threshold), material);
    parent.add(e);
    return e;
  }

  _addBox(parent, w, h, d, material, x = 0, y = 0, z = 0) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  _addLabel(obj, group) {
    const el = document.createElement('div');
    el.className = 'obj-label';
    el.dataset.id = obj.id;
    const tool = TOOLS[obj.type];
    const directional = obj.type === 'detector'
      ? '<span class="obj-label-dir">单面 +Z</span>'
      : obj.type === 'source-broadband'
        ? '<span class="obj-label-dir spec">宽谱</span><span class="obj-label-dir">出射 +Z</span>'
        : isPolar(obj.type)
          ? `<span class="obj-label-dir">${obj.type.startsWith('source-') ? '出射 +Z' : '正面 +Z'}</span>`
          : '';
    el.innerHTML = `<span class="obj-label-icon">${icon(tool?.icon || 'custom', 14)}</span><span class="obj-label-name">${escapeHtml(obj.name || tool?.name || obj.type)}</span><span class="obj-label-ghost" hidden>隐身</span>${directional}`;
    const label = new CSS2DObject(el);
    label.userData.kind = 'object-label';
    this.labelRoot.add(label);
    this.labels.set(obj.id, label);
    return label;
  }

  _updateLabel(obj, group) {
    let label = this.labels.get(obj.id);
    if (!label) label = this._addLabel(obj, group);
    const box = new THREE.Box3().setFromObject(group);
    if (!box.isEmpty()) {
      const center = box.getCenter(new THREE.Vector3());
      const floor = (obj.y || 0) + 2.15;
      label.position.set(center.x, Math.max(box.max.y + 0.7, floor), center.z);
    } else {
      label.position.set(obj.x || 0, (obj.y || 0) + 2.4, obj.z || 0);
    }
    const labelName = obj.name || TOOLS[obj.type]?.name || obj.type;
    const nameEl = label.element.querySelector('.obj-label-name');
    if (nameEl && nameEl.textContent !== labelName) {
      nameEl.textContent = labelName;
    }
    const ghostEl = label.element.querySelector('.obj-label-ghost');
    if (ghostEl) ghostEl.hidden = !obj.ghosted;
    // A text-label object already renders its words in 3D; a second CSS tag
    // would just duplicate the caption.
    label.visible = !!this.options.labels && obj.visible !== false && obj.type !== 'label';
    label.element.classList.toggle('selected', obj.id === this.selectedId);
    label.element.classList.toggle('ghosted', !!obj.ghosted);
  }

  _applyGhostStyle(group, obj) {
    const ghosted = !!obj.ghosted;
    if (group.userData.ghostApplied === ghosted) return;
    group.userData.ghostApplied = ghosted;
    group.traverse(node => {
      if (!node.material) return;
      if (ghosted) {
        if (node.userData.ghostOriginalMaterial) return;
        const original = Array.isArray(node.material) ? node.material.slice() : node.material;
        const makeGhost = (mat) => {
          const clone = mat.clone();
          clone.transparent = true;
          clone.opacity = Math.min(0.28, Math.max(0.075, (Number(mat.opacity) || 1) * 0.35));
          clone.depthWrite = false;
          return clone;
        };
        const clones = Array.isArray(original) ? original.map(makeGhost) : [makeGhost(original)];
        node.userData.ghostOriginalMaterial = original;
        node.material = Array.isArray(original) ? clones : clones[0];
      } else if (node.userData.ghostOriginalMaterial) {
        const current = node.material;
        if (Array.isArray(current)) current.forEach(mat => mat.dispose?.());
        else current?.dispose?.();
        node.material = node.userData.ghostOriginalMaterial;
        delete node.userData.ghostOriginalMaterial;
      }
    });
  }

  _buildRaySource(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const len = clamp(p.length || 2.2, 0.01, 500);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.44, len, 24), this.materials.metal);
    body.rotation.x = Math.PI / 2;
    body.position.z = -len / 2;
    body.castShadow = true;
    g.add(body);
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.06, 8, 32), this.materials.steel);
    collar.position.z = 0.02;
    g.add(collar);
    const emitter = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), this.materials.cyan);
    emitter.position.z = -0.01;
    g.add(emitter);
    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.3, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0x70f6ff, transparent: true, opacity: 0.16, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    g.add(glow);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.26, 0.012, 6, 32),
      new THREE.MeshBasicMaterial({ color: 0x8ff9ff, toneMapped: false }));
    ring.position.z = 0.16;
    g.add(ring);
    return g;
  }

  _buildBeamSource(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 7.5, 0.01, 500);
    const h = clamp(p.height || 7.5, 0.01, 400);
    const isDisk = (p.shape || 'disk') === 'disk';
    const r = Math.min(w, h) / 2;
    if (isDisk) {
      const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.92, 1.7, 48), this.materials.metal);
      body.rotation.x = Math.PI / 2;
      body.position.z = -0.95;
      body.castShadow = true;
      g.add(body);
      const lip = new THREE.Mesh(new THREE.TorusGeometry(r, Math.max(0.05, r * 0.035), 10, 64), this.materials.steel);
      lip.position.z = -0.09;
      g.add(lip);
      const aperture = new THREE.Mesh(
        new THREE.CircleGeometry(r * 0.82, 48),
        new THREE.MeshBasicMaterial({ color: 0x9beeff, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false })
      );
      aperture.position.z = 0.005;
      g.add(aperture);
      const core = new THREE.Mesh(
        new THREE.CircleGeometry(r * 0.18, 32),
        new THREE.MeshBasicMaterial({ color: 0xd5ffff, transparent: true, opacity: 0.24, side: THREE.DoubleSide, depthWrite: false })
      );
      core.position.z = 0.007;
      g.add(core);
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(r * 1.05, 0.02, 8, 64),
        new THREE.MeshBasicMaterial({ color: 0x6eeaff, transparent: true, opacity: 0.8, toneMapped: false })
      );
      ring.position.z = 0.03;
      g.add(ring);
    } else {
      const body = this._addBox(g, w, h, 1.7, this.materials.metal, 0, 0, -0.95);
      body.castShadow = true;
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(w * 0.9, h * 0.9),
        new THREE.MeshBasicMaterial({ color: 0x9beeff, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false })
      );
      face.position.z = 0.005;
      g.add(face);
      this._addEdges(g, body.geometry);
      const frame = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, h)),
        this.materials.edge
      );
      frame.position.z = 0.03;
      g.add(frame);
    }
    // A subtle direction cone at the aperture.
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(r * 0.78, 1.3, 36, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x76eaff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false,
      })
    );
    cone.rotation.x = -Math.PI / 2;
    cone.position.z = 0.65;
    g.add(cone);
    return g;
  }

  _buildPointSource(obj) {
    const g = this._newGroup();
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.37, 24, 18), this.materials.whiteGlow);
    g.add(core);
    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.65, 24, 18),
      new THREE.MeshBasicMaterial({ color: 0x8ff8ff, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    g.add(glow);
    const wire = new THREE.Mesh(
      new THREE.SphereGeometry(0.62, 12, 8),
      new THREE.MeshBasicMaterial({ color: 0x63c8dc, wireframe: true, transparent: true, opacity: 0.22 })
    );
    g.add(wire);
    return g;
  }

  _buildConeSource(obj) {
    const g = this._newGroup();
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.22, 18, 12), this.materials.whiteGlow);
    g.add(core);
    const p = obj.params || {};
    const half = clamp(p.angle || 32, 1, 89) * DEG;
    const len = 5.2;
    const rad = Math.tan(half) * len;
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(rad, 0.015, 6, 64),
      new THREE.MeshBasicMaterial({ color: 0x65dff3, transparent: true, opacity: 0.34 })
    );
    ring.position.z = len;
    g.add(ring);
    for (let i = 0; i < 12; i++) {
      const th = i / 12 * TAU;
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(Math.cos(th) * rad, Math.sin(th) * rad, len),
      ]);
      const line = new THREE.Line(geo, new THREE.LineBasicMaterial({
        color: 0x53c9dc, transparent: true, opacity: 0.16,
      }));
      g.add(line);
    }
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(rad, len, 48, 1, true),
      new THREE.MeshBasicMaterial({
        color: 0x57c9de, transparent: true, opacity: 0.045, side: THREE.DoubleSide, depthWrite: false,
      })
    );
    cone.rotation.x = Math.PI / 2;
    cone.position.z = len / 2;
    g.add(cone);
    return g;
  }

  _buildPlaneMirror(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const disk = (p.shape || 'rect') === 'disk';
    const w = clamp(p.width || 8, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const r = disk
      ? clamp(Number(p.diameter) || Math.min(w, h), 0.01, 500) / 2
      : 0;
    const geo = disk ? new THREE.CircleGeometry(r, 96) : new THREE.PlaneGeometry(w, h);
    const silver = new THREE.Mesh(geo, this.materials.silver);
    silver.castShadow = true;
    g.add(silver);
    const points = [];
    if (disk) {
      for (let i = 0; i < 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        points.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0.001));
      }
    } else {
      points.push(
        new THREE.Vector3(-w / 2, -h / 2, 0.001),
        new THREE.Vector3(w / 2, -h / 2, 0.001),
        new THREE.Vector3(w / 2, h / 2, 0.001),
        new THREE.Vector3(-w / 2, h / 2, 0.001),
      );
    }
    g.add(new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(points),
      new THREE.LineBasicMaterial({ color: 0xe8feff, transparent: true, opacity: 0.55 }),
    ));
    return g;
  }

  _buildSphericalMirror(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const a = clamp(p.diameter || 10, 0.01, 400) / 2;
    const fRaw = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 12;
    const f = clamp(fRaw, -50000, 50000);
    const R = Math.max(a * 1.05, Math.abs(2 * f) || 24);
    const sg = Math.sign(f || 1);
    const geo = surfaceMesh((r, th) => {
      if (Math.abs(f) < 1e-4) return [Math.cos(th) * r, Math.sin(th) * r, 0];
      const zz = f > 0 ? (R - Math.sqrt(Math.max(0, R * R - r * r))) : -(R - Math.sqrt(Math.max(0, R * R - r * r)));
      return [Math.cos(th) * r, Math.sin(th) * r, zz];
    }, a, 18, 72);
    const mirror = new THREE.Mesh(geo, this.materials.silver);
    mirror.castShadow = true;
    g.add(mirror);
    void sg;
    return g;
  }

  _buildParabolicMirror(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const a = clamp(p.diameter || 11, 0.01, 400) / 2;
    const fRaw = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 10;
    const f = clamp(fRaw, -50000, 50000);
    const geo = surfaceMesh((r, th) => {
      const zz = Math.abs(f) < 1e-4 ? 0 : (r * r) / (4 * f);
      return [Math.cos(th) * r, Math.sin(th) * r, zz];
    }, a, 18, 72);
    const mesh = new THREE.Mesh(geo, this.materials.silver);
    mesh.castShadow = true;
    g.add(mesh);
    return g;
  }

  _buildIdealMirror(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 8, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const f = p.focalLength || 0;
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(w, h), this.materials.silver);
    plate.castShadow = true;
    g.add(plate);
    this._addChevrons(g, w, h, f === 0 ? 1 : -Math.sign(f), this.materials.edgeWarm);
    // focal marker dots
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xffc271, toneMapped: false });
    for (const s of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 8), dotMat);
      d.position.set(0, 0, s * (Math.abs(f) > 0.1 ? Math.min(2.4, Math.abs(f) * 0.25) : 0.5) + 0.1);
      g.add(d);
    }
    return g;
  }

  _addChevrons(g, w, h, direction, material) {
    const pts = [];
    const ay = h / 2 - 0.35;
    const by = -h / 2 + 0.35;
    for (const y of [ay, by]) {
      const s = Math.sign(y) * 1;
      const dy = 0.7 * s;
      for (const x of [-w / 2 + 0.35, w / 2 - 0.35]) {
        const sx = Math.sign(x);
        pts.push(x, y, 0.18, x - sx * 0.65, y + dy * 0.25, 0.18);
        pts.push(x, y, 0.18, x - sx * 0.65, y - dy * 0.25, 0.18);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(geo, material));
  }

  _buildSplitter(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const dichroic = !!p.dichroic || obj.type === 'dichroic';
    if ((p.shape || 'plate') === 'cube') {
      const s = clamp(Number(p.size) || 5, 0.01, 500);
      const cube = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), this.materials.glass);
      cube.castShadow = false;
      g.add(cube);
      this._addEdges(g, cube.geometry, this.materials.edge, 20);
      const inv = Math.SQRT1_2;
      const e1 = new THREE.Vector3(inv, 0, -inv);
      const e2 = new THREE.Vector3(0, 1, 0);
      const n = new THREE.Vector3(inv, 0, inv);
      const diagonal = new THREE.Mesh(
        new THREE.PlaneGeometry(s * Math.SQRT2, s),
        new THREE.MeshPhysicalMaterial({
          color: dichroic ? 0xd8ff8a : 0xcfe8ef,
          metalness: 0.85, roughness: 0.08, transparent: true, opacity: 0.22,
          side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 1.6,
        }),
      );
      diagonal.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(e1, e2, n));
      g.add(diagonal);
      return g;
    }
    const w = clamp(p.width || 8, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const faceMat = new THREE.MeshPhysicalMaterial({
      color: dichroic ? 0xd8ff8a : 0x75d9f2,
      metalness: 0.2, roughness: 0.12, transparent: true, opacity: 0.16,
      side: THREE.DoubleSide, depthWrite: false, envMapIntensity: 1.2,
    });
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), faceMat);
    g.add(face);
    const holder = new THREE.Mesh(new THREE.BoxGeometry(w + 0.2, h + 0.2, 0.08), this.materials.metal);
    holder.material.transparent = true;
    holder.material.opacity = 0.3;
    g.add(holder);
    this._addEdges(g, holder.geometry, this.materials.edge, 10);
    const pts = [];
    const count = Math.max(4, Math.round(w / 1.3));
    for (let i = 0; i < count; i++) {
      const t = (i + 0.5) / count;
      const x0 = -w / 2 + t * w;
      const x1 = clamp(x0 + h * 0.55, -w / 2, w / 2);
      pts.push(x0, -h / 2, 0.06, x1, h / 2, 0.06);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color: dichroic ? 0xe8ff9c : 0x9defff, transparent: true, opacity: 0.25,
    })));
    return g;
  }

  _buildPlaneGlass(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 9, 0.01, 500);
    const h = clamp(p.height || 7, 0.01, 400);
    const t = clamp(p.thickness || 1.4, 0.001, 500);
    const glass = this._addBox(g, w, h, t, this.materials.glass, 0, 0, 0);
    glass.castShadow = false;
    this._addEdges(g, glass.geometry, this.materials.edge);
    // A faint pair of surface outlines sells the thickness.
    for (const z of [-t / 2, t / 2]) {
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, h)), this.materials.edge
      );
      outline.position.z = z;
      g.add(outline);
    }
    return g;
  }

  _buildBallGlass(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const r = clamp(p.diameter || 7, 0.01, 300) / 2;
    const sphere = new THREE.Mesh(new THREE.SphereGeometry(r, 48, 32), this.materials.glassSolid);
    sphere.castShadow = true;
    g.add(sphere);
    return g;
  }

  _buildLens(obj) {
    const g = this._newGroup();
    const geom = lensGeometry(obj);
    const { aperture, front, rear, focal } = geom;
    const surface = (surf, offset = 0) => surfaceMesh((r, th) => {
      const z = surf.zv + surf.sag(r) + offset;
      return [Math.cos(th) * r, Math.sin(th) * r, z];
    }, aperture, 22, 84);
    g.add(new THREE.Mesh(surface(front), this.materials.glass));
    g.add(new THREE.Mesh(surface(rear), this.materials.glass));
    // No mechanical rim/holder: keep only the optical glass surfaces.
    // Faint concentric glint on the front surface.
    const r0 = aperture * 0.66;
    const glint = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(
        Array.from({ length: 65 }, (_, i) => {
          const th = i / 64 * TAU;
          const z = front.zv + front.sag(r0) - 0.02;
          return new THREE.Vector3(Math.cos(th) * r0, Math.sin(th) * r0, z);
        })
      ),
      new THREE.LineBasicMaterial({ color: 0xc8f8ff, transparent: true, opacity: 0.22 })
    );
    g.add(glint);
    // Tiny marks on the optical axis at the paraxial focal distance.
    if (Number.isFinite(focal) && Math.abs(focal) > 0.01) {
      const dotMat = new THREE.MeshBasicMaterial({ color: 0xffc271, toneMapped: false });
      for (const s of [-1, 1]) {
        const d = new THREE.Mesh(new THREE.SphereGeometry(0.085, 10, 8), dotMat);
        d.position.set(0, 0, s * Math.min(3, Math.abs(focal) * 0.2));
        g.add(d);
      }
    }
    return g;
  }

  _buildIdealLens(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const f = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 14;
    if ((p.shape || 'rect') === 'disk') {
      const r = clamp(Number(p.diameter) || Math.min(p.width || 9, p.height || 8), 0.01, 500) / 2;
      const face = new THREE.Mesh(
        new THREE.CircleGeometry(r, 64),
        new THREE.MeshPhysicalMaterial({
          color: 0x9ce9ff, transparent: true, opacity: 0.08, side: THREE.DoubleSide,
          roughness: 0.05, metalness: 0, depthWrite: false, envMapIntensity: 1.6,
        })
      );
      g.add(face);
      const points = [];
      for (let i = 0; i < 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        points.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
      }
      g.add(new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(points),
        new THREE.LineBasicMaterial({ color: 0xa6f3ff, transparent: true, opacity: 0.55 }),
      ));
      const centerLine = new THREE.Mesh(
        new THREE.BoxGeometry(2 * r, 0.035, 0.035),
        new THREE.MeshBasicMaterial({ color: 0xffd28f, transparent: true, opacity: 0.6 })
      );
      centerLine.position.z = 0.03;
      g.add(centerLine);
      const dotMat = new THREE.MeshBasicMaterial({ color: 0xffc271, toneMapped: false });
      for (const s of [-1, 1]) {
        const d = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), dotMat);
        d.position.set(0, 0, s * Math.min(3, Math.abs(f) * 0.22));
        g.add(d);
      }
      return g;
    }
    const w = clamp(p.width || 9, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshPhysicalMaterial({
        color: 0x9ce9ff, transparent: true, opacity: 0.08, side: THREE.DoubleSide,
        roughness: 0.05, metalness: 0, depthWrite: false, envMapIntensity: 1.6,
      })
    );
    g.add(face);
    const outline = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.PlaneGeometry(w, h)),
      new THREE.LineBasicMaterial({ color: 0xa6f3ff, transparent: true, opacity: 0.55 })
    );
    g.add(outline);
    if (Math.abs(f) > 1e-4) this._addChevrons(g, w, h, f >= 0 ? 1 : -1, this.materials.edge);
    // Center lens plane line.
    const centerLine = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.035, 0.035),
      new THREE.MeshBasicMaterial({ color: 0xffd28f, transparent: true, opacity: 0.6 })
    );
    centerLine.position.z = 0.03;
    g.add(centerLine);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xffc271, toneMapped: false });
    for (const s of [-1, 1]) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), dotMat);
      d.position.set(0, 0, s * Math.min(3, Math.abs(f) * 0.22));
      g.add(d);
    }
    return g;
  }

  _buildCylindricalLens(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 9, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const f = Number.isFinite(Number(p.focalLength)) ? Number(p.focalLength) : 12;
    const sag = Math.abs(f) < 1e-4 ? 0 : Math.min(w * 0.18, Math.abs(w * w / (8 * f)));
    const sign = p.axis === 'vertical' ? 1 : 1;
    const geo = new THREE.PlaneGeometry(w, h, 28, 1);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const xx = p.axis === 'vertical' ? pos.getY(i) : x;
      const zz = sign * Math.sign(f) * (xx * xx / (w * w)) * sag * 4;
      pos.setZ(i, zz);
    }
    geo.computeVertexNormals();
    const glass = new THREE.Mesh(geo, this.materials.glass);
    g.add(glass);
    this._addEdges(g, geo, this.materials.edge, 40);
    if (Math.abs(f) > 1e-4) this._addChevrons(g, w, h, f >= 0 ? 1 : -1, this.materials.edge);
    return g;
  }

  _buildPrism(obj) {
    const g = this._newGroup();
    const geom = prismGeometry(obj);
    const { tri, y0, y1 } = geom;
    const A = tri[0], B = tri[1], C = tri[2];
    const v = [];
    const verts = [
      [A[0], y0, A[1]], [B[0], y0, B[1]], [C[0], y0, C[1]],
      [A[0], y1, A[1]], [B[0], y1, B[1]], [C[0], y1, C[1]],
    ];
    const faces = [
      [0, 2, 1], [3, 4, 5],
      [0, 1, 4], [0, 4, 3],
      [1, 2, 5], [1, 5, 4],
      [2, 0, 3], [2, 3, 5],
    ];
    for (const f of faces) for (const i of f) v.push(...verts[i]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.materials.glassSolid);
    mesh.castShadow = true;
    g.add(mesh);
    this._addEdges(g, geo, this.materials.edge, 10);
    // faint internal caustic-ish lines
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(A[0], y0, A[1]), new THREE.Vector3(A[0], y1, A[1]),
      new THREE.Vector3(B[0], y0, B[1]), new THREE.Vector3(B[0], y1, B[1]),
      new THREE.Vector3(C[0], y0, C[1]), new THREE.Vector3(C[0], y1, C[1]),
    ]);
    g.add(new THREE.LineSegments(lineGeo, new THREE.LineBasicMaterial({
      color: 0x8edff0, transparent: true, opacity: 0.3,
    })));
    return g;
  }

  _buildGrin(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const r = clamp(p.diameter || 6, 0.01, 300) / 2;
    const l = clamp(p.length || 9, 0.01, 1000);
    const cyl = new THREE.Mesh(new THREE.CylinderGeometry(r, r, l, 48, 1, false), this.materials.glassSolid);
    cyl.rotation.x = Math.PI / 2;
    cyl.castShadow = true;
    g.add(cyl);
    for (const z of [-l / 2, l / 2]) {
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(r, 0.035, 8, 64),
        new THREE.MeshBasicMaterial({ color: 0x8ff4ff, transparent: true, opacity: 0.7, toneMapped: false })
      );
      ring.position.z = z;
      g.add(ring);
    }
    const capMat = new THREE.MeshPhysicalMaterial({
      color: 0x9bdcff, metalness: 0.1, roughness: 0.08, transparent: true, opacity: 0.075,
      side: THREE.DoubleSide, depthWrite: false,
    });
    const cap = new THREE.Mesh(new THREE.CircleGeometry(r * 0.98, 48), capMat);
    cap.position.z = l / 2 + 0.002;
    g.add(cap);
    return g;
  }

  _buildPlaneBlocker(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 8, 0.01, 500);
    const h = clamp(p.height || 7, 0.01, 400);
    const plate = this._addBox(g, w, h, 0.32, this.materials.black);
    plate.castShadow = true;
    this._addEdges(g, plate.geometry, new THREE.LineBasicMaterial({ color: 0x607d89, transparent: true, opacity: 0.5 }));
    const top = this._addBox(g, w + 0.25, 0.1, 0.5, this.materials.steel, 0, h / 2 + 0.18, 0);
    const bottom = this._addBox(g, w + 0.25, 0.1, 0.5, this.materials.steel, 0, -h / 2 - 0.18, 0);
    top.castShadow = bottom.castShadow = true;
    return g;
  }

  _buildDiskBlocker(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const r = clamp(p.diameter || 7, 0.01, 400) / 2;
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.45, 64), this.materials.black);
    mesh.rotation.x = Math.PI / 2;
    mesh.castShadow = true;
    g.add(mesh);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(r, 0.035, 8, 80), this.materials.steel);
    g.add(rim);
    return g;
  }

  _buildAperture(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 10, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const hr = clamp(p.holeDiameter || 3.2, 0.01, Math.min(w, h) * 0.8) / 2;
    const shape = roundedRectShape(w, h, 0.5);
    const hole = new THREE.Path();
    hole.absarc(0, 0, hr, 0, TAU, true);
    shape.holes.push(hole);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.32, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: 0.07, bevelThickness: 0.07,
    });
    geo.translate(0, 0, -0.16);
    const mesh = new THREE.Mesh(geo, this.materials.blackSoft);
    mesh.castShadow = true;
    g.add(mesh);
    this._addEdges(g, geo, this.materials.edge, 20);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(hr, 0.045, 8, 72),
      new THREE.MeshBasicMaterial({ color: 0xffcd85, transparent: true, opacity: 0.75, toneMapped: false })
    );
    ring.position.z = 0.24;
    g.add(ring);
    return g;
  }

  _buildRectAperture(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 12, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const hw = clamp(p.holeWidth || 5, 0.001, w * 0.98);
    const hh = clamp(p.holeHeight || 3, 0.001, h * 0.98);
    const shape = roundedRectShape(w, h, 0.5);
    shape.holes.push(roundedRectHole(hw, hh, Math.min(hw, hh) * 0.08));
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: 0.32, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: 0.07, bevelThickness: 0.07,
    });
    geo.translate(0, 0, -0.16);
    const mesh = new THREE.Mesh(geo, this.materials.blackSoft);
    mesh.castShadow = true;
    g.add(mesh);
    this._addEdges(g, geo, this.materials.edge, 20);
    const ringPts = roundedRectHole(hw, hh, Math.min(hw, hh) * 0.08)
      .getPoints(24)
      .map(pt => new THREE.Vector3(pt.x, pt.y, 0.24));
    g.add(new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(ringPts),
      new THREE.LineBasicMaterial({ color: 0xffcd85, transparent: true, opacity: 0.75, toneMapped: false })
    ));
    return g;
  }

  _buildGrating(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 9, 0.01, 500);
    const h = clamp(p.height || 7, 0.01, 400);
    const reflective = p.mode === 'reflection';
    const tex = canvasTexture(512, 512, (ctx, W, H) => {
      ctx.fillStyle = reflective ? '#161008' : '#06171b';
      ctx.fillRect(0, 0, W, H);
      const spacing = 9;
      for (let x = 0; x < W; x += spacing) {
        ctx.fillStyle = reflective ? 'rgba(255,190,100,.65)' : 'rgba(105,240,255,.65)';
        ctx.fillRect(x, 0, 2, H);
        ctx.fillStyle = reflective ? 'rgba(255,220,160,.12)' : 'rgba(180,250,255,.1)';
        ctx.fillRect(x + 2, 0, 3, H);
      }
      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, 'rgba(255,255,255,.09)');
      grad.addColorStop(0.5, 'rgba(255,255,255,0)');
      grad.addColorStop(1, 'rgba(0,0,0,.22)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    });
    const mat = new THREE.MeshStandardMaterial({
      map: tex.texture, color: 0xffffff, metalness: reflective ? 0.85 : 0.2,
      roughness: reflective ? 0.3 : 0.45, emissive: reflective ? 0x3b1e00 : 0x06232b,
      emissiveIntensity: 0.5, side: THREE.DoubleSide,
    });
    const plate = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.14), this.materials.blackSoft);
    g.add(plate);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    face.position.z = 0.077;
    g.add(face);
    this._addEdges(g, plate.geometry, reflective ? this.materials.edgeWarm : this.materials.edge);
    const holder = this._addBox(g, w + 0.2, h + 0.2, 0.06, this.materials.metal, 0, 0, -0.09);
    holder.material.transparent = true;
    holder.material.opacity = 0.5;
    return g;
  }

  _buildDetector(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 12, 0.01, 500);
    const h = clamp(p.height || 9, 0.01, 400);
    const { canvas, ctx, texture } = canvasTexture(512, 512, (c, W, H) => {
      c.fillStyle = '#0a2027'; c.fillRect(0, 0, W, H);
      c.strokeStyle = 'rgba(100,220,240,.16)'; c.lineWidth = 1;
      for (let i = 0; i <= 16; i++) {
        c.beginPath(); c.moveTo(i * W / 16, 0); c.lineTo(i * W / 16, H); c.stroke();
        c.beginPath(); c.moveTo(0, i * H / 16); c.lineTo(W, i * H / 16); c.stroke();
      }
      c.strokeStyle = 'rgba(140,245,255,.7)'; c.lineWidth = 4;
      c.strokeRect(6, 6, W - 12, H - 12);
    });
    const screenMat = new THREE.MeshBasicMaterial({
      map: texture, toneMapped: false, side: THREE.FrontSide, color: 0xdfffff,
    });
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMat);
    screen.position.z = 0.012;
    g.add(screen);

    // Draw each hit directly at its exact local coordinate on the screen.
    // This avoids an intermediate UV texture entirely and guarantees that the
    // screen splats line up with the ray endpoints regardless of screen aspect.
    const heatPositions = new Float32Array(100000 * 3);
    const heatColors = new Float32Array(100000 * 3);
    const heatGeometry = new THREE.BufferGeometry();
    heatGeometry.setAttribute('position', new THREE.BufferAttribute(heatPositions, 3).setUsage(THREE.DynamicDrawUsage));
    heatGeometry.setAttribute('color', new THREE.BufferAttribute(heatColors, 3).setUsage(THREE.DynamicDrawUsage));
    heatGeometry.setDrawRange(0, 0);
    const heatMaterial = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uSize: { value: 10.0 } },
      vertexShader: `
        uniform float uSize;
        attribute vec3 color;
        varying vec3 vColor;
        void main() {
          vColor = color;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = uSize;
        }`,
      fragmentShader: `
        varying vec3 vColor;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float d = length(p);
          float a = smoothstep(0.5, 0.0, d);
          a *= a;
          if (a < 0.005) discard;
          gl_FragColor = vec4(vColor * a, a);
        }`,
    });
    const heatPoints = new THREE.Points(heatGeometry, heatMaterial);
    heatPoints.frustumCulled = false;
    // Draw hit splats after the ray lines so the screen pattern is never
    // visually buried by the incoming beam.
    heatPoints.renderOrder = 12;
    g.add(heatPoints);
    // Opaque single-sided housing: the reverse side must not look active.
    const back = this._addBox(g, w + 0.34, h + 0.34, 0.18, this.materials.blackSoft, 0, 0, -0.09);
    back.castShadow = true;
    const backRing = this._addBox(g, w + 0.46, h + 0.46, 0.035, this.materials.metal, 0, 0, -0.15);
    backRing.castShadow = false;
    const frameTop = this._addBox(g, w + 0.5, 0.1, 0.22, this.materials.steel, 0, h / 2 + 0.17, 0.0);
    const frameBottom = this._addBox(g, w + 0.5, 0.1, 0.22, this.materials.steel, 0, -h / 2 - 0.17, 0.0);
    const frameL = this._addBox(g, 0.1, h + 0.5, 0.22, this.materials.steel, -w / 2 - 0.17, 0, 0.0);
    const frameR = this._addBox(g, 0.1, h + 0.5, 0.22, this.materials.steel, w / 2 + 0.17, 0, 0.0);
    frameTop.castShadow = frameBottom.castShadow = frameL.castShadow = frameR.castShadow = true;
    const cornerMat = new THREE.MeshBasicMaterial({ color: 0x70efff, toneMapped: false });
    for (const [x, y] of [[-w / 2, h / 2], [w / 2, h / 2], [-w / 2, -h / 2], [w / 2, -h / 2]]) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), cornerMat);
      dot.position.set(x, y, 0.06);
      g.add(dot);
    }
    // Explicit outward normal so the detecting side is readable from any view.
    const normal = new THREE.Group();
    const shaftLen = clamp(h * 0.22, 1.0, 4.5);
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.035, shaftLen, 10),
      new THREE.MeshBasicMaterial({ color: 0xffc37a, toneMapped: false })
    );
    shaft.rotation.x = Math.PI / 2;
    shaft.position.z = shaftLen / 2 + 0.12;
    normal.add(shaft);
    const head = new THREE.Mesh(
      new THREE.ConeGeometry(0.15, 0.48, 16),
      new THREE.MeshBasicMaterial({ color: 0xffc37a, toneMapped: false })
    );
    head.rotation.x = Math.PI / 2;
    head.position.z = shaftLen + 0.34;
    normal.add(head);
    normal.position.set(-w / 2 + 0.65, h / 2 + 0.72, 0);
    g.add(normal);
    this.detectorCanvases.set(obj.id, {
      canvas, ctx, texture, screen,
      heatGeometry, heatMaterial, heatPoints, heatPositions, heatColors,
    });
    return g;
  }

  _drawDetector(entry, obj, hits) {
    const { ctx, texture, canvas } = entry;
    const W = canvas.width, H = canvas.height;
    const p = obj.params || {};
    const w = clamp(p.width || 12, 0.01, 500);
    const h = clamp(p.height || 9, 0.01, 400);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#0a2027';
    ctx.fillRect(0, 0, W, H);
    const grad = ctx.createRadialGradient(W / 2, H / 2, 10, W / 2, H / 2, W * 0.7);
    grad.addColorStop(0, 'rgba(25,78,88,.6)');
    grad.addColorStop(1, 'rgba(4,13,17,.75)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    // grid
    ctx.strokeStyle = 'rgba(100,220,240,.16)';
    ctx.lineWidth = 1;
    if (p.showGrid !== false) {
      for (let i = 0; i <= 16; i++) {
        ctx.beginPath(); ctx.moveTo(i * W / 16, 0); ctx.lineTo(i * W / 16, H); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(0, i * H / 16); ctx.lineTo(W, i * H / 16); ctx.stroke();
      }
    }
    ctx.strokeStyle = 'rgba(120,240,255,.32)';
    ctx.setLineDash([4, 6]);
    ctx.beginPath(); ctx.moveTo(W / 2, 0); ctx.lineTo(W / 2, H);
    ctx.moveTo(0, H / 2); ctx.lineTo(W, H / 2); ctx.stroke();
    ctx.setLineDash([]);
    this._updateDetectorHeat(entry, obj, hits, w, h);
    const displayHits = entry.heatCount ?? hits?.displayCount ?? hits?.count ?? 0;
    if (displayHits) {
      ctx.fillStyle = 'rgba(190,255,255,.82)';
      ctx.font = '600 18px "Segoe UI", sans-serif';
      ctx.fillText(`${displayHits} HITS`, 24, H - 24);
    }
    ctx.strokeStyle = 'rgba(140,245,255,.7)';
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 6, W - 12, H - 12);
    texture.needsUpdate = true;
  }

  _updateDetectorHeat(entry, obj, hits, w, h) {
    const p = obj.params || {};
    const show = p.showHeatmap !== false;
    entry.heatPoints.visible = show;
    const list = show ? (hits?.hits || []) : [];
    const cap = entry.heatPositions.length / 3;
    let n = 0;
    for (let i = 0; i < list.length && n < cap; i++) {
      const hit = list[i];
      // Detector-only visibility threshold. It is exposed in Settings so weak
      // slit/ghost paths can be revealed without brightening every ray.
      const base = hit.baseIntensity ?? hit.intensity;
      const detFloor = Math.max(0, Number(this.options.detectorDisplayFloorPct ?? 3.5)) / 100;
      if (hit.intensity < Math.max(1e-9, base * detFloor)) continue;
      const [r, g, b] = wavelengthToRGB(hit.wl || 550, 1);
      // Density map: every visible hit contributes. Local centimeters map
      // directly onto the screen plane, so this cannot drift or rotate.
      const inten = Math.max(0.52, Math.min(1.35, (hit.intensity || 0) * 180));
      const j = n * 3;
      entry.heatPositions[j] = clamp(hit.x || 0, -w / 2, w / 2);
      entry.heatPositions[j + 1] = clamp(hit.y || 0, -h / 2, h / 2);
      entry.heatPositions[j + 2] = 0.02;
      entry.heatColors[j] = Math.min(1.6, r * inten);
      entry.heatColors[j + 1] = Math.min(1.6, g * inten);
      entry.heatColors[j + 2] = Math.min(1.6, b * inten);
      n++;
    }
    const pos = entry.heatGeometry.getAttribute('position');
    const col = entry.heatGeometry.getAttribute('color');
    pos.needsUpdate = true;
    col.needsUpdate = true;
    entry.heatGeometry.setDrawRange(0, n);
    entry.heatCount = n;
    // Adaptive pixel-size splat: sparse beams remain visible, dense beams
    // don't smear into bands.
    entry.heatMaterial.uniforms.uSize.value = clamp(1200 / Math.sqrt(Math.max(1, n)), 5, 20);
  }

  _buildRuler(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const len = clamp(p.length || 12, 0.01, 2000);
    const rail = this._addBox(g, len, 1.05, 0.12, this.materials.steel, 0, 0, 0);
    rail.material = this.materials.steel;
    const dark = this._addBox(g, len, 0.82, 0.135, this.materials.blackSoft, 0, 0, 0.01);
    dark.castShadow = false;
    const tickMat = new THREE.LineBasicMaterial({ color: 0xd7fbff, transparent: true, opacity: 0.75 });
    const pts = [];
    for (let x = -len / 2; x <= len / 2 + 1e-6; x += 1) {
      const major = Math.abs(Math.round(x) % 5) < 1e-6;
      pts.push(x, 0.41, 0.09, x, 0.41 - (major ? 0.34 : 0.2), 0.09);
      pts.push(x, -0.41, 0.09, x, -0.41 + (major ? 0.34 : 0.2), 0.09);
    }
    const tickGeo = new THREE.BufferGeometry();
    tickGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(tickGeo, tickMat));
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(3.2, 0.55),
      new THREE.MeshBasicMaterial({ color: 0x0c171d, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
    );
    label.position.set(0, 0, 0.08);
    g.add(label);
    return g;
  }

  _buildProtractor(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const r = clamp(p.radius || 6, 0.01, 500);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(r, 96),
      new THREE.MeshPhysicalMaterial({
        color: 0x83d9e8, transparent: true, opacity: 0.13, side: THREE.DoubleSide,
        roughness: 0.18, metalness: 0.2, depthWrite: false, envMapIntensity: 1.1,
      })
    );
    g.add(disc);
    const rim = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(
        Array.from({ length: 97 }, (_, i) => {
          const th = i / 96 * TAU;
          return new THREE.Vector3(Math.cos(th) * r, Math.sin(th) * r, 0.015);
        })
      ),
      new THREE.LineBasicMaterial({ color: 0x8eefff, transparent: true, opacity: 0.7 })
    );
    g.add(rim);
    const ticks = [];
    for (let a = 0; a < 360; a += 5) {
      const major = a % 30 === 0;
      const th = a * DEG;
      const r0 = r * (major ? 0.86 : 0.91);
      ticks.push(Math.cos(th) * r * 0.98, Math.sin(th) * r * 0.98, 0.02,
        Math.cos(th) * r0, Math.sin(th) * r0, 0.02);
    }
    const tGeo = new THREE.BufferGeometry();
    tGeo.setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3));
    g.add(new THREE.LineSegments(tGeo, new THREE.LineBasicMaterial({
      color: 0xa1f2ff, transparent: true, opacity: 0.58,
    })));
    const angle = (p.angle || 0) * DEG;
    const needle = new THREE.Mesh(
      new THREE.BoxGeometry(r * 0.82, 0.045, 0.045),
      new THREE.MeshBasicMaterial({ color: 0xffca7a, toneMapped: false })
    );
    needle.position.set(Math.cos(angle) * r * 0.43, Math.sin(angle) * r * 0.43, 0.045);
    needle.rotation.z = angle;
    g.add(needle);
    return g;
  }

  _buildLabel(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const text = (p.label || '').trim() || '标签';
    const size = clamp(p.size || 1.5, 0.01, 100);
    const pad = 24;
    const fontSize = 96;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.font = `600 ${fontSize}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    const metrics = ctx.measureText(text);
    const w = Math.ceil(metrics.width + pad * 2);
    const h = fontSize + pad * 2;
    c.width = w; c.height = h;
    ctx.font = `600 ${fontSize}px "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(4,14,19,.8)';
    ctx.strokeStyle = 'rgba(105,235,255,.65)';
    ctx.lineWidth = 4;
    const rr = 22;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(3, 3, w - 6, h - 6, rr);
    else ctx.rect(3, 3, w - 6, h - 6);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#d8fbff';
    ctx.fillText(text, pad, h / 2 + 2);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, transparent: true, depthWrite: false, toneMapped: false,
    }));
    const aspect = w / h;
    sprite.scale.set(size * aspect, size, 1);
    g.add(sprite);
    const marker = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), this.materials.cyan);
    marker.position.set(0, -size * 0.65, 0);
    g.add(marker);
    return g;
  }

  _buildArrow(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const len = clamp(p.length || 7, 0.01, 1000);
    const width = clamp(p.width || 0.18, 0.001, 100);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(width, width, Math.max(0.2, len - 1.2), 12), this.materials.amber);
    shaft.rotation.x = Math.PI / 2;
    shaft.position.z = len / 2;
    g.add(shaft);
    const head = new THREE.Mesh(new THREE.ConeGeometry(width * 3.2, 1.5, 24), this.materials.amber);
    head.rotation.x = Math.PI / 2;
    head.position.z = len - 0.1;
    g.add(head);
    const glow = new THREE.Mesh(
      new THREE.ConeGeometry(width * 5, 1.8, 20, 1, true),
      new THREE.MeshBasicMaterial({ color: 0xffa64d, transparent: true, opacity: 0.12, depthWrite: false })
    );
    glow.rotation.x = Math.PI / 2;
    glow.position.z = len - 0.1;
    g.add(glow);
    return g;
  }

  _buildCustomMirror(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 9, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const detail = clamp(p.detail || 26, 2, 160);
    let f = null;
    try { f = compileSurfaceFormula(p.formula); } catch (_) { f = null; }
    if (!f) {
      const plate = this._addBox(g, w, h, 0.15, this.materials.metal);
      this._addEdges(g, plate.geometry, this.materials.edge);
      return g;
    }
    const pos = [];
    const idx = [];
    for (let iy = 0; iy <= detail; iy++) {
      for (let ix = 0; ix <= detail; ix++) {
        const x = -w / 2 + w * ix / detail;
        const y = -h / 2 + h * iy / detail;
        let z = 0;
        try { z = f(x, y); } catch (_) { z = 0; }
        if (!Number.isFinite(z)) z = 0;
        pos.push(x, y, clamp(z, -5000, 5000));
      }
    }
    for (let iy = 0; iy < detail; iy++) {
      for (let ix = 0; ix < detail; ix++) {
        const a = iy * (detail + 1) + ix;
        const b = a + 1;
        const c = a + detail + 1;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.materials.mirror);
    mesh.castShadow = true;
    g.add(mesh);
    const wire = new THREE.LineSegments(
      new THREE.WireframeGeometry(geo),
      new THREE.LineBasicMaterial({ color: 0x69d8e8, transparent: true, opacity: 0.14 })
    );
    g.add(wire);
    return g;
  }

  _buildCustomGlass(obj) {
    const g = this._newGroup();
    const p = obj.params || {};
    const w = clamp(p.width || 9, 0.01, 500);
    const h = clamp(p.height || 8, 0.01, 400);
    const detail = clamp(p.detail || 26, 2, 160);
    const thick = clamp(p.thickness || 1.5, 0.001, 500);
    let f = null;
    try { f = compileSurfaceFormula(p.formula); } catch (_) { f = null; }
    if (!f) {
      const plate = this._addBox(g, w, h, thick, this.materials.glass);
      this._addEdges(g, plate.geometry, this.materials.edge);
      return g;
    }
    const buildSurface = (offset, flip) => {
      const pos = [];
      const idx = [];
      for (let iy = 0; iy <= detail; iy++) {
        for (let ix = 0; ix <= detail; ix++) {
          const x = -w / 2 + w * ix / detail;
          const y = -h / 2 + h * iy / detail;
          let z = 0;
          try { z = f(x, y) + offset; } catch (_) { z = offset; }
          if (!Number.isFinite(z)) z = offset;
          pos.push(x, y, clamp(z, -5000, 5000));
        }
      }
      for (let iy = 0; iy < detail; iy++) {
        for (let ix = 0; ix < detail; ix++) {
          const a = iy * (detail + 1) + ix;
          const b = a + 1;
          const c = a + detail + 1;
          const d = c + 1;
          if (flip) idx.push(a, b, c, b, d, c);
          else idx.push(a, c, b, b, c, d);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      return geo;
    };
    const front = new THREE.Mesh(buildSurface(-thick / 2, true), this.materials.glass);
    const back = new THREE.Mesh(buildSurface(thick / 2, false), this.materials.glassSolid);
    g.add(front, back);
    const wire = new THREE.LineSegments(
      new THREE.WireframeGeometry(front.geometry),
      new THREE.LineBasicMaterial({ color: 0x76dbea, transparent: true, opacity: 0.08 })
    );
    g.add(wire);
    const edge = [];
    const N = 24;
    for (let i = 0; i <= N; i++) edge.push([-w / 2 + w * i / N, -h / 2]);
    for (let i = 1; i <= N; i++) edge.push([w / 2, -h / 2 + h * i / N]);
    for (let i = 1; i <= N; i++) edge.push([w / 2 - w * i / N, h / 2]);
    for (let i = 1; i <= N; i++) edge.push([-w / 2, h / 2 - h * i / N]);
    const rimPoints = edge.map(([x, y]) => {
      let z = 0;
      try { z = f(x, y); } catch (_) { z = 0; }
      return new THREE.Vector3(x, y, Number.isFinite(z) ? z : 0);
    });
    const rim = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(rimPoints),
      new THREE.LineBasicMaterial({ color: 0x9fefff, transparent: true, opacity: 0.55 })
    );
    g.add(rim);
    return g;
  }

  _buildUnknown(obj) {
    const g = this._newGroup();
    const box = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({ color: 0x8a4cff, wireframe: true })
    );
    g.add(box);
    return g;
  }

  _removeGroup(id) {
    const group = this.groups.get(id);
    if (!group) return;
    if (this.selectedId === id) {
      this.transform.detach();
      this.transform.getHelper().visible = false;
      if (this.selectionBox) {
        this.scene.remove(this.selectionBox);
        this.selectionBox.geometry?.dispose();
        this.selectionBox.material?.dispose();
        this.selectionBox = null;
      }
    }
    this.objectLayer.remove(group);
    this._disposeObject(group);
    this.groups.delete(id);
    const label = this.labels.get(id);
    if (label) {
      label.removeFromParent();
      label.element?.remove();
      this.labels.delete(id);
    }
    const detEntry = this.detectorCanvases.get(id);
    if (detEntry) {
      detEntry.heatGeometry?.dispose();
      detEntry.heatMaterial?.dispose();
    }
    this.detectorCanvases.delete(id);
  }

  _disposeObject(root) {
    const shared = new Set(Object.values(this.materials));
    const disposed = new Set();
    root.traverse(n => {
      n.geometry?.dispose?.();
      if (n.isCSS2DObject) {
        n.element?.remove();
        return;
      }
      const mats = Array.isArray(n.material) ? n.material : (n.material ? [n.material] : []);
      for (const mat of mats) {
        if (!mat || shared.has(mat) || disposed.has(mat)) continue;
        disposed.add(mat);
        mat.map?.dispose?.();
        mat.dispose?.();
      }
    });
  }

  _refreshPickables() {
    this.pickables = [];
    for (const group of this.groups.values()) {
      group.children.forEach(child => {
        if (child.userData.isPickProxy) this.pickables.push(child);
      });
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Selection & direct manipulation                                        */
  /* ---------------------------------------------------------------------- */

  _selectedData() {
    return this.objects.find(o => o.id === this.selectedId);
  }

  _ensureSelectionRing() {
    if (!this.selectionRing) {
      const g = new THREE.Group();
      const ring = ringMesh(0.62, 0.022, 0x7eeaff, 0.8);
      ring.rotation.x = -Math.PI / 2;
      g.add(ring);
      const ring2 = ringMesh(0.92, 0.008, 0x4a9dad, 0.55);
      ring2.rotation.x = -Math.PI / 2;
      g.add(ring2);
      g.position.y = 0.02;
      this.scene.add(g);
      this.selectionRing = g;
    }
    this.selectionRing.visible = true;
  }

  _syncSelectionHelpers() {
    if (!this.selectionBox || !this.selectedId) return;
    const group = this.groups.get(this.selectedId);
    if (!group) return;
    this.selectionBox.setFromObject(group);
    this.selectionBox.update();
    const data = this._selectedData();
    if (data && this.selectionRing) {
      this.selectionRing.visible = true;
      this.selectionRing.position.set(data.x || 0, 0.025, data.z || 0);
    }
    for (const [id, label] of this.labels) {
      label.element.classList.toggle('selected', id === this.selectedId);
    }
  }

  _normalizedPointer(ev) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
  }

  _pick(ev) {
    this._normalizedPointer(ev);
    const hits = this.raycaster.intersectObjects(this.pickables, false);
    if (!hits.length) return null;
    let node = hits[0].object;
    while (node && !node.userData.objectId) node = node.parent;
    return node?.userData.objectId || null;
  }

  handlePointerDown(ev) {
    if (ev.button !== 0) return;
    if (this.transform.axis || this.transform.dragging) return;
    if (this._pointerOnUI(ev)) return;
    const id = this._pick(ev);
    if (this.groupSelection) {
      if (id && this.groupSelection.ids.includes(id)) return;
    }
    if (!id) {
      this.setSelected(null);
      return;
    }
    const data = this.objects.find(o => o.id === id);
    if (!data) return;
    if (this.selectedId !== id) this.setSelected(id);
    // The selection callback may have promoted this object to a group pivot.
    if (this.groupSelection || this.selectedId !== id) return;
    this.orbit.enabled = false;
    this.drag = {
      id,
      startX: ev.clientX,
      startY: ev.clientY,
      lastX: ev.clientX,
      lastY: ev.clientY,
      start: { x: data.x, y: data.y, z: data.z, rx: data.rx, ry: data.ry, rz: data.rz },
      moved: false,
      mode: ev.shiftKey ? 'vertical' : (ev.altKey ? 'rotate' : 'plane'),
      planeY: data.y || 4,
      worldPerPixel: 0,
      startPlanePoint: null,
    };
    this._normalizedPointer(ev);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -(data.y || 0));
    const hit = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(plane, hit)) this.drag.startPlanePoint = hit;
    const dist = this.camera.position.distanceTo(this.orbit.target);
    const vh = this.renderer.domElement.clientHeight;
    this.drag.worldPerPixel = 2 * Math.tan(this.camera.fov * DEG / 2) * dist / Math.max(1, vh);
    this.renderer.domElement.setPointerCapture?.(ev.pointerId);
    this.renderer.domElement.style.cursor = 'grabbing';
    ev.preventDefault();
  }

  _pointerOnUI(ev) {
    return ev.target !== this.renderer.domElement;
  }

  handlePointerMove(ev) {
    if (this.drag) {
      const d = this.drag;
      const dx = ev.clientX - d.startX;
      const dy = ev.clientY - d.startY;
      if (!d.moved && Math.hypot(dx, dy) > 3) {
        d.moved = true;
        this.callbacks.onTransformStart?.();
      }
      if (!d.moved) {
        this.callbacks.onHover?.(d.id);
        return;
      }
      const data = this.objects.find(o => o.id === d.id);
      if (!data) return;
      if (d.mode === 'vertical') {
        data.y = clamp(d.start.y - dy * d.worldPerPixel, -1000, 3000);
      } else if (d.mode === 'rotate') {
        data.ry = d.start.ry - dx * 0.6;
        data.ry = ((data.ry + 180) % 360 + 360) % 360 - 180;
      } else {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
        this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.pointer, this.camera);
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -d.planeY);
        const p = new THREE.Vector3();
        if (this.raycaster.ray.intersectPlane(plane, p)) {
          const startPlane = d.startPlanePoint || p;
          data.x = clamp(d.start.x + (p.x - startPlane.x), -1000, 1000);
          data.z = clamp(d.start.z + (p.z - startPlane.z), -1000, 1000);
        }
      }
      const group = this.groups.get(d.id);
      if (group) {
        group.position.set(data.x || 0, data.y || 0, data.z || 0);
        group.rotation.set((data.rx || 0) * DEG, (data.ry || 0) * DEG, (data.rz || 0) * DEG);
      }
      this._updateLabel(data, group);
      this._syncSelectionHelpers();
      this.callbacks.onTransform?.(data, true);
      this.callbacks.onHover?.(d.id);
      return;
    }
    if (ev.target === this.renderer.domElement) {
      if (this.transform.axis || this.transform.dragging) return;
      const id = this._pick(ev);
      this.renderer.domElement.style.cursor = id ? 'grab' : '';
      this.callbacks.onHover?.(id);
    }
  }

  handlePointerUp(ev) {
    if (!this.drag) {
      if (this.orbit) this.orbit.enabled = true;
      return;
    }
    const d = this.drag;
    this.drag = null;
    this.orbit.enabled = true;
    this.renderer.domElement.style.cursor = '';
    this.renderer.domElement.releasePointerCapture?.(ev.pointerId);
    if (d.moved) {
      this.callbacks.onTransformEnd?.();
    } else {
      const data = this.objects.find(o => o.id === d.id);
      if (data) this.callbacks.onSelectOnly?.(data);
    }
    this._syncSelectionHelpers();
  }

  _clampData(data) {
    data.x = clamp(data.x ?? 0, -1000, 1000);
    data.y = clamp(data.y ?? 0, -1000, 3000);
    data.z = clamp(data.z ?? 0, -1000, 1000);
  }

  /* ---------------------------------------------------------------------- */
  /* Frame loop                                                             */
  /* ---------------------------------------------------------------------- */

  _animate(now) {
    this._raf = requestAnimationFrame(this._animate);
    if (!this.renderer) return;
    if (this.transition) {
      const t = clamp((now - this.transition.start) / this.transition.duration, 0, 1);
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      this.camera.position.lerpVectors(this.transition.fromPos, this.transition.toPos, e);
      this.orbit.target.lerpVectors(this.transition.fromTarget, this.transition.toTarget, e);
      if (t >= 1) this.transition = null;
    }
    this.orbit.update();
    if (this.gridGroup) {
      // Fixed 1 cm world grid, shifted to the view center. Do not scale the
      // pattern with the camera: that makes the bench feel like a zoomed tile.
      this.gridGroup.position.x = Math.round(this.orbit.target.x);
      this.gridGroup.position.z = Math.round(this.orbit.target.z);
    }
    if (this.selectionRing) {
      const s = 1 + Math.sin(now * 0.0032) * 0.035;
      this.selectionRing.scale.set(s, s, s);
      const ring = this.selectionRing.children[0];
      if (ring) ring.material.opacity = 0.55 + Math.sin(now * 0.0032) * 0.18;
    }
    if (this.dropMarker && this.dropMarker.visible) {
      this.dropMarker.rotation.y = now * 0.0007;
    }
    this.composer.render();
    this.labelRenderer.render(this.scene, this.camera);

    this._frameCount = (this._frameCount || 0) + 1;
    if (!this._fpsStart) this._fpsStart = now;
    if (now - this._fpsStart > 600) {
      const fps = Math.round(this._frameCount * 1000 / (now - this._fpsStart));
      this._frameCount = 0;
      this._fpsStart = now;
      this.callbacks.onStats?.({ fps });
    }
  }

  screenshot() {
    const prevSelection = this.selectionBox?.visible;
    const prevRing = this.selectionRing?.visible;
    const prevHelper = this.transform.getHelper().visible;
    const prevLabels = this.options.labels;
    if (this.selectionBox) this.selectionBox.visible = false;
    if (this.selectionRing) this.selectionRing.visible = false;
    this.transform.getHelper().visible = false;
    this.scene.updateMatrixWorld(true);
    this.composer.render();
    const url = this.renderer.domElement.toDataURL('image/png');
    if (this.selectionBox) this.selectionBox.visible = prevSelection;
    if (this.selectionRing) this.selectionRing.visible = prevRing;
    this.transform.getHelper().visible = prevHelper;
    void prevLabels;
    return url;
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this._resize);
    this.renderer.domElement.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    this.resizeObserver?.disconnect();
    this.renderer?.dispose();
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
