/* Lumen3D — curated scenes. */
import { Vector3, Quaternion, Euler } from 'three';
import { TOOLS } from './catalog.js';

const DEG = 180 / Math.PI;

function rotTo(dir) {
  const d = new Vector3(...dir).normalize();
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), d);
  const e = new Euler().setFromQuaternion(q, 'XYZ');
  return [e.x * DEG, e.y * DEG, e.z * DEG];
}

function rotEuler(rx = 0, ry = 0, rz = 0) {
  return [rx, ry, rz];
}

function normalizeEuler([rx, ry, rz]) {
  const f = v => Math.round(v * 1000) / 1000;
  return [f(rx), f(ry), f(rz)];
}

function make(type, name, x, y, z, rot = [0, 0, 0], params = {}) {
  return {
    id: `o_${Math.random().toString(36).slice(2, 9)}`,
    type,
    name,
    x, y, z,
    rx: rot[0], ry: rot[1], rz: rot[2],
    visible: true,
    locked: false,
    params: { ...TOOLS[type].defaults, ...params },
  };
}

function buildPrismScene() {
  const y = 4.35;
  const prismParams = { size: 10, height: 7, apexAngle: 40, n: 1.58, dispersion: 0.038 };
  const objects = [
    make('source-beam', '白光光源', 0, y, -14.5, rotEuler(0, 0, 0), {
      shape: 'rect', width: 2.6, height: 4.2, count: 5, divergence: 0,
      spectrum: 'white', brightness: 0.72,
    }),
    make('prism', '色散棱镜', 0, y, 0, rotEuler(0, 180, 0), prismParams),
    make('detector', '光谱屏', -12.2, y, 15.4, rotTo([0.55, 0, -0.835]), {
      width: 20, height: 11, showGrid: true, showHeatmap: true,
    }),
    make('label', '白光', -2.9, y + 2.5, -11.7, rotEuler(0, 0, 0), { label: '白光', size: 1.1 }),
    make('arrow', '传播方向', -3.4, y, -10, rotEuler(0, 0, 0), { length: 4.5, width: 0.11 }),
  ];
  return { objects, camera: { pos: [27, 22, -24], target: [-4, 5, 4] } };
}

function buildSpectrumScene() {
  const y = 4.35;
  return {
    objects: [
      make('source-broadband', '宽谱光源', 0, y, -14.5, rotEuler(0, 0, 0), {
        shape: 'rect', width: 2.4, height: 4.2, count: 7, divergence: 0,
        wlStart: 400, wlEnd: 700, wlCount: 31, brightness: 0.72,
      }),
      make('prism', '色散棱镜', 0, y, 0, rotEuler(0, 180, 0), {
        size: 10, height: 7, apexAngle: 40, n: 1.58, dispersion: 0.038,
      }),
      make('detector', '光谱检测屏', -12.2, y, 15.4, rotTo([0.55, 0, -0.835]), {
        width: 20, height: 11, showGrid: true, showHeatmap: true,
      }),
      make('label', '宽谱 400–700 nm', -4.2, y + 2.5, -11.7, rotEuler(0, 0, 0), {
        label: '宽谱 400–700 nm', size: 1.05,
      }),
    ],
    camera: { pos: [27, 22, -24], target: [-4, 5, 4] },
  };
}

function buildLensScene() {
  const y = 4.35;
  return {
    objects: [
      make('source-beam', '平行光束', 0, y, -14, rotEuler(0, 0, 0), {
        shape: 'disk', width: 7.2, height: 7.2, count: 7, spectrum: 'mono', wavelength: 532, brightness: 0.65,
      }),
      make('lens-spherical', '球面透镜', 0, y, 0, rotEuler(0, 0, 0), {
        diameter: 11, focalLength: 14, n: 1.55, dispersion: 0.008,
      }),
      make('detector', '焦平面检测屏', 0, y, 14, rotEuler(0, 180, 0), {
        width: 12, height: 9, showGrid: true, showHeatmap: true,
      }),
      make('label', '焦点', 1.9, y + 1.2, 13.8, rotEuler(0, 0, 0), { label: '焦点', size: 1 }),
    ],
    camera: { pos: [28, 22, -26], target: [0, 4.5, 2] },
  };
}

function buildPeriscopeScene() {
  const w = 5.5;
  const normal1 = rotTo([-0.7071, 0.7071, 0]);
  const normal2 = rotTo([0.7071, -0.7071, 0]);
  return {
    objects: [
      make('source-beam', '入射光束', -16.5, 4.35, 0, rotTo([1, 0, 0]), {
        shape: 'rect', width: w, height: w, count: 6, spectrum: 'mono', wavelength: 505, brightness: 0.6,
      }),
      make('mirror-plane', '下方反射镜', 0, 4.35, 0, normal1, {
        width: 8.5, height: 8.5, reflectivity: 0.97,
      }),
      make('mirror-plane', '上方反射镜', 0, 13.5, 0, normal2, {
        width: 8.5, height: 8.5, reflectivity: 0.97,
      }),
      make('detector', '接收屏', 12.5, 13.5, 0, rotTo([-1, 0, 0]), {
        width: 10, height: 8, showGrid: true, showHeatmap: true,
      }),
      make('label', '三维折转', 1.7, 9, 0.2, rotEuler(0, 0, 0), { label: '三维折转', size: 1.05 }),
    ],
    camera: { pos: [-24, 20, 30], target: [1, 8, 0] },
  };
}

function buildGratingScene() {
  const y = 4.35;
  return {
    objects: [
      make('source-beam', '白光狭缝', 0, y, -13, rotEuler(0, 0, 0), {
        shape: 'rect', width: 2.2, height: 4.8, count: 7, spectrum: 'white', brightness: 0.72,
      }),
      make('grating', '透射光栅', 0, y, 0, rotEuler(0, 0, 0), {
        width: 8.5, height: 7, lineDensity: 420, orderCount: 2, mode: 'transmission', efficiency: 0.8,
      }),
      make('detector', '衍射屏', 0, y, 17, rotEuler(0, 180, 0), {
        width: 25, height: 12, showGrid: true, showHeatmap: true,
      }),
      make('label', '0 级', 0, y + 2.2, 16.9, rotEuler(0, 0, 0), { label: '0 级', size: 0.9 }),
      make('label', '±1 级', 4.1, y + 2.2, 16.9, rotEuler(0, 0, 0), { label: '±1 级', size: 0.9 }),
      make('label', '±2 级', 9.4, y + 2.2, 16.9, rotEuler(0, 0, 0), { label: '±2 级', size: 0.9 }),
    ],
    camera: { pos: [28, 22, -25], target: [0, 4.5, 4] },
  };
}

function buildSplitterScene() {
  const y = 4.35;
  return {
    objects: [
      make('source-beam', '入射光束', 0, y, -13, rotEuler(0, 0, 0), {
        shape: 'rect', width: 5.5, height: 5.5, count: 7, spectrum: 'mono', wavelength: 515, brightness: 0.68,
      }),
      make('splitter', '50 / 50 分束镜', 0, y, 0, rotEuler(45, 0, 0), {
        width: 9, height: 9, transmission: 0.5, dichroic: false,
      }),
      make('detector', '透射屏', 0, y, 14.5, rotEuler(0, 180, 0), {
        width: 11, height: 8, showGrid: true, showHeatmap: true,
      }),
      make('detector', '反射屏', 0, 15.2, 0, rotTo([0, -1, 0]), {
        width: 11, height: 8, showGrid: true, showHeatmap: true,
      }),
      make('label', '反射 50%', 2.2, 14.1, 0, rotEuler(0, 0, 0), { label: '反射 50%', size: 0.9 }),
      make('label', '透射 50%', 2.3, y + 1.4, 14.4, rotEuler(0, 0, 0), { label: '透射 50%', size: 0.9 }),
    ],
    camera: { pos: [28, 10, -22], target: [0, 10, 0] },
  };
}

function buildTelescopeScene() {
  const y = 4.35;
  return {
    objects: [
      make('source-beam', '远处平行光', 0, y, -18, rotEuler(0, 0, 0), {
        shape: 'disk', width: 4.6, height: 4.6, count: 8, spectrum: 'mono', wavelength: 570, brightness: 0.72,
      }),
      make('lens-ideal', '物镜 f=12', 0, y, -8, rotEuler(0, 0, 0), {
        width: 7.5, height: 7.5, focalLength: 12,
      }),
      make('lens-ideal', '目镜 f=4', 0, y, 8, rotEuler(0, 0, 0), {
        width: 7.5, height: 7.5, focalLength: 4,
      }),
      make('detector', '观察屏', 0, y, 17.5, rotEuler(0, 180, 0), {
        width: 10, height: 8, showGrid: true, showHeatmap: true,
      }),
      make('label', '物镜', -4.3, y + 2, -8, rotEuler(0, 0, 0), { label: '物镜', size: 0.9 }),
      make('label', '目镜', -4.3, y + 2, 8, rotEuler(0, 0, 0), { label: '目镜', size: 0.9 }),
    ],
    camera: { pos: [28, 22, -27], target: [0, 4.5, 0] },
  };
}

function buildGrinScene() {
  const y = 4.35;
  return {
    objects: [
      make('source-beam', '入射细光束', 0, y, -13.5, rotEuler(0, 0, 0), {
        shape: 'disk', width: 3.2, height: 3.2, count: 7, spectrum: 'mono', wavelength: 550, brightness: 0.7,
      }),
      make('glass-grin', 'GRIN 梯度折射率棒', 0, y, 0, rotEuler(0, 0, 0), {
        diameter: 5.4, length: 11, n: 1.62, deltaN: 0.09,
      }),
      make('detector', '出射屏', 0, y, 11.5, rotEuler(0, 180, 0), {
        width: 10, height: 8, showGrid: true, showHeatmap: true,
      }),
    ],
    camera: { pos: [25, 20, -24], target: [0, 4.5, 0] },
  };
}

function buildBallScene() {
  const y = 4.35;
  return {
    objects: [
      make('source-beam', '准直光束', 0, y, -11, rotEuler(0, 0, 0), {
        shape: 'disk', width: 4.2, height: 4.2, count: 7, spectrum: 'mono', wavelength: 560, brightness: 0.68,
      }),
      make('glass-ball', '球透镜', 0, y, 0, rotEuler(0, 0, 0), {
        diameter: 8, n: 1.62, dispersion: 0.015,
      }),
      make('detector', '焦平面', 0, y, 5.2, rotEuler(0, 180, 0), {
        width: 8, height: 7, showGrid: true, showHeatmap: true,
      }),
      make('label', '球透镜', 0, y + 6, 0, rotEuler(0, 0, 0), { label: '球透镜', size: 1 }),
    ],
    camera: { pos: [24, 19, -20], target: [0, 4.5, 0] },
  };
}

export const PRESETS = [
  {
    id: 'prism', name: '棱镜色散', en: 'Prism spectrum',
    desc: '白光通过三角棱镜展开为连续色带。',
    build: buildPrismScene,
  },
  {
    id: 'spectrum', name: '宽谱光谱测量', en: 'Spectral scan',
    desc: '宽谱光束经过棱镜后，在检测屏上执行高密度光谱扫描。',
    build: buildSpectrumScene,
  },
  {
    id: 'lens', name: '球面透镜聚焦', en: 'Spherical lens',
    desc: '真实球面界面与菲涅耳折射，观察焦平面上的会聚。',
    build: buildLensScene,
  },
  {
    id: 'periscope', name: '三维潜望镜', en: '3D periscope',
    desc: '两片 45° 反射镜让光束在竖直平面内折转。',
    build: buildPeriscopeScene,
  },
  {
    id: 'grating', name: '光栅光谱', en: 'Grating spectrum',
    desc: '多级衍射与白光色散，形成对称的彩色级次。',
    build: buildGratingScene,
  },
  {
    id: 'splitter', name: '分束与双屏', en: 'Beam splitting',
    desc: '一块 50/50 分束镜同时产生透射与反射光路。',
    build: buildSplitterScene,
  },
  {
    id: 'telescope', name: '开普勒望远镜', en: 'Keplerian telescope',
    desc: '两片理想透镜组成无焦系统，演示视角放大。',
    build: buildTelescopeScene,
  },
  {
    id: 'grin', name: 'GRIN 折射率棒', en: 'GRIN rod',
    desc: '径向梯度折射率介质，让光线沿曲线传播。',
    build: buildGrinScene,
  },
  {
    id: 'ball', name: '球透镜聚焦', en: 'Ball lens',
    desc: '准直光束经球透镜折射，展示球差与三维焦斑。',
    build: buildBallScene,
  },
];

export function getPreset(id) {
  return PRESETS.find(p => p.id === id) || PRESETS[0];
}

export function presetScene(id) {
  const scene = getPreset(id).build();
  return scene;
}

void normalizeEuler;
