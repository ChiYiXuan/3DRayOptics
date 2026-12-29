/* Lumen3D — component catalog and parameter schemas. */

export const CATEGORIES = [
  { id: 'sources', name: '光源', en: 'Light sources', icon: 'ray' },
  { id: 'mirrors', name: '反射与分束', en: 'Mirrors & splitters', icon: 'mirror' },
  { id: 'glass', name: '透镜与透光介质', en: 'Lenses & media', icon: 'lens' },
  { id: 'blockers', name: '遮挡与衍射', en: 'Blockers & gratings', icon: 'aperture' },
  { id: 'other', name: '检测与辅助', en: 'Detection & aids', icon: 'detector' },
];

/**
 * Elements whose behaviour depends on which side faces the light. Their local
 * +Z is the "front": they get an orientation arrow in the 3D view and a
 * front/back card in the inspector. Symmetric parts (plane/ideal mirrors, ball
 * glass, ideal lenses, blockers, GRIN rods, point source) are excluded.
 */
export const POLAR_TYPES = new Set([
  'source-ray', 'source-beam', 'source-broadband', 'source-cone',
  'mirror-spherical', 'mirror-parabolic',
  'lens-spherical', 'lens-aspheric', 'prism', 'grating',
  'custom-glass', 'custom-mirror', 'detector',
]);
export const isPolar = type => POLAR_TYPES.has(type);

const WL_COUNT_HINT = '自定义范围内均匀分布的波长个数。可见光束最多按 64 个波长绘制，检测屏光谱扫描仍使用完整采样。';

const num = (key, label, opts = {}) => ({
  key, label, type: 'number',
  min: opts.min ?? -Infinity,
  max: opts.max ?? Infinity,
  step: opts.step ?? 0.1,
  unit: opts.unit ?? '',
  hint: opts.hint ?? '',
  slider: opts.slider ?? true,
  showIf: opts.showIf,
});
const bool = (key, label, opts = {}) => ({ key, label, type: 'boolean', hint: opts.hint ?? '', showIf: opts.showIf });
const select = (key, label, choices, opts = {}) => ({ key, label, type: 'select', choices, hint: opts.hint ?? '', showIf: opts.showIf });
const text = (key, label, opts = {}) => ({ key, label, type: 'text', placeholder: opts.placeholder ?? '', hint: opts.hint ?? '', showIf: opts.showIf });

const wavelength = (def = 532) => num('wavelength', '波长', {
  min: 10, max: 100000, step: 1, unit: 'nm', slider: true,
  hint: '单色光波长。UV / IR 会以靠近可见光端点的暗色显示；切换为白光时按光谱展开。',
});

export const TOOLS = {
  'source-ray': {
    id: 'source-ray', category: 'sources', name: '单光线', en: 'Single ray', icon: 'ray',
    desc: '从一个点沿局部 +Z 方向发射一条光线。',
    params: [
      wavelength(), num('brightness', '亮度', { min: 0, max: 10, step: 0.01, slider: true }),
      num('length', '发射器长度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
    ],
    defaults: { wavelength: 532, brightness: 0.9, length: 2.2 },
  },

  'source-beam': {
    id: 'source-beam', category: 'sources', name: '平行光束', en: 'Collimated beam', icon: 'beam',
    desc: '从矩形或圆形口径发射一束平行光，可设置发散角、白光或自定义光谱范围。',
    params: [
      select('shape', '口径形状', [['disk', '圆形'], ['rect', '矩形']]),
      num('width', '口径宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '口径高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm', hint: '圆形口径时取宽度与高度中的较小值作为直径。' }),
      num('count', '采样密度', { min: 2, max: 128, step: 1, slider: true, hint: '每个方向的采样数；总光线条数会相应增加。极端设置会受光线预算限制。' }),
      num('divergence', '发散角', { min: -89, max: 89, step: 0.5, unit: '°', hint: '负值表示会聚光束。' }),
      select('spectrum', '光谱', [['mono', '单色'], ['white', '白光（11 波段）'], ['custom', '自定义范围'], ['list', '自定义列表']]),
      wavelength(),
      num('wlStart', '光谱起点', { min: 10, max: 100000, step: 1, unit: 'nm', hint: '仅“自定义范围”模式使用。' }),
      num('wlEnd', '光谱终点', { min: 10, max: 100000, step: 1, unit: 'nm' }),
      num('wlCount', '波长数', { min: 1, max: 4096, step: 1, hint: WL_COUNT_HINT }),
      text('wlList', '波长列表', { placeholder: '450, 532, 633', hint: '用逗号或空格分隔，可随时增减；自动去重并夹到 10–100000 nm。' }),
      num('brightness', '亮度', { min: 0, max: 10, step: 0.01, slider: true }),
    ],
    defaults: {
      shape: 'disk', width: 7.5, height: 7.5, count: 7, divergence: 0,
      spectrum: 'mono', wavelength: 532, wlStart: 380, wlEnd: 780, wlCount: 31, wlList: '450, 532, 633', brightness: 0.55,
    },
  },

  'source-broadband': {
    id: 'source-broadband', category: 'sources', name: '宽谱光束', en: 'Broadband beam', icon: 'broadband',
    desc: '可指定波长范围与波长个数的宽谱平行光束，适合做色散与光谱测量。',
    params: [
      select('shape', '口径形状', [['disk', '圆形'], ['rect', '矩形']]),
      num('width', '口径宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '口径高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('count', '采样密度', { min: 2, max: 128, step: 1, slider: true }),
      num('divergence', '发散角', { min: -89, max: 89, step: 0.5, unit: '°' }),
      num('wlStart', '光谱起点', { min: 10, max: 100000, step: 1, unit: 'nm' }),
      num('wlEnd', '光谱终点', { min: 10, max: 100000, step: 1, unit: 'nm' }),
      num('wlCount', '波长数', { min: 1, max: 4096, step: 1, slider: true, hint: WL_COUNT_HINT }),
      num('brightness', '亮度', { min: 0, max: 10, step: 0.01, slider: true }),
    ],
    defaults: {
      shape: 'disk', width: 6, height: 6, count: 7, divergence: 0,
      wlStart: 380, wlEnd: 780, wlCount: 61, brightness: 0.55,
    },
  },

  'source-point': {
    id: 'source-point', category: 'sources', name: '点光源', en: 'Point source', icon: 'point',
    desc: '向整个三维空间均匀发射光线，适合观察球面波与三维光场。',
    params: [
      num('count', '光线条数', { min: 12, max: 50000, step: 8, slider: true }),
      select('spectrum', '光谱', [['mono', '单色'], ['white', '白光（11 波段）'], ['custom', '自定义范围'], ['list', '自定义列表']]),
      wavelength(550),
      num('wlStart', '光谱起点', { min: 10, max: 100000, step: 1, unit: 'nm', hint: '仅“自定义范围”模式使用。' }),
      num('wlEnd', '光谱终点', { min: 10, max: 100000, step: 1, unit: 'nm' }),
      num('wlCount', '波长数', { min: 1, max: 4096, step: 1, hint: WL_COUNT_HINT }),
      text('wlList', '波长列表', { placeholder: '450, 532, 633', hint: '用逗号或空格分隔，可随时增减；自动去重并夹到 10–100000 nm。' }),
      num('brightness', '亮度', { min: 0, max: 10, step: 0.01, slider: true }),
    ],
    defaults: {
      count: 180, spectrum: 'mono', wavelength: 540,
      wlStart: 380, wlEnd: 780, wlCount: 31, wlList: '450, 532, 633', brightness: 0.55,
    },
  },

  'source-cone': {
    id: 'source-cone', category: 'sources', name: '锥形光源', en: 'Cone source', icon: 'cone',
    desc: '沿局部 +Z 方向发射一个圆锥形光束，覆盖角度可调。',
    params: [
      num('angle', '半锥角', { min: 1, max: 89, step: 1, unit: '°' }),
      num('count', '光线条数', { min: 4, max: 50000, step: 4, slider: true }),
      select('spectrum', '光谱', [['mono', '单色'], ['white', '白光（11 波段）'], ['custom', '自定义范围'], ['list', '自定义列表']]),
      wavelength(520),
      num('wlStart', '光谱起点', { min: 10, max: 100000, step: 1, unit: 'nm', hint: '仅“自定义范围”模式使用。' }),
      num('wlEnd', '光谱终点', { min: 10, max: 100000, step: 1, unit: 'nm' }),
      num('wlCount', '波长数', { min: 1, max: 4096, step: 1, hint: WL_COUNT_HINT }),
      text('wlList', '波长列表', { placeholder: '450, 532, 633', hint: '用逗号或空格分隔，可随时增减；自动去重并夹到 10–100000 nm。' }),
      num('brightness', '亮度', { min: 0, max: 10, step: 0.01, slider: true }),
    ],
    defaults: {
      angle: 32, count: 150, spectrum: 'mono', wavelength: 520,
      wlStart: 380, wlEnd: 780, wlCount: 31, wlList: '450, 532, 633', brightness: 0.5,
    },
  },

  'mirror-plane': {
    id: 'mirror-plane', category: 'mirrors', name: '平面镜', en: 'Plane mirror', icon: 'mirror',
    desc: '双面反射的平面镜，可选矩形或圆形口径。',
    params: [
      select('shape', '形状', [['rect', '矩形'], ['disk', '圆形']]),
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'rect' } }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'rect' } }),
      num('diameter', '直径', { min: 0.01, max: 500, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'disk' } }),
      num('reflectivity', '反射率', { min: 0, max: 1, step: 0.01, slider: true }),
    ],
    defaults: { shape: 'rect', width: 8, height: 8, diameter: 8, reflectivity: 0.96 },
  },

  'mirror-spherical': {
    id: 'mirror-spherical', category: 'mirrors', name: '球面镜', en: 'Spherical mirror', icon: 'arcMirror',
    desc: '球面反射镜；焦距为正时凹面朝向局部 +Z。',
    params: [
      num('diameter', '口径', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('focalLength', '焦距', { min: -50000, max: 50000, step: 1, unit: 'cm', hint: '正值：凹面朝 +Z；负值：凸面朝 +Z。' }),
      num('reflectivity', '反射率', { min: 0, max: 1, step: 0.01, slider: true }),
    ],
    defaults: { diameter: 10, focalLength: 12, reflectivity: 0.96 },
  },

  'mirror-parabolic': {
    id: 'mirror-parabolic', category: 'mirrors', name: '抛物面镜', en: 'Parabolic mirror', icon: 'parabola',
    desc: '抛物面反射镜，可将平行于光轴的光精确汇聚到焦点。',
    params: [
      num('diameter', '口径', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('focalLength', '焦距', { min: -50000, max: 50000, step: 1, unit: 'cm' }),
      num('reflectivity', '反射率', { min: 0, max: 1, step: 0.01, slider: true }),
    ],
    defaults: { diameter: 11, focalLength: 10, reflectivity: 0.97 },
  },

  'mirror-ideal': {
    id: 'mirror-ideal', category: 'mirrors', name: '理想曲面镜', en: 'Ideal mirror', icon: 'idealMirror',
    desc: '遵循理想镜面公式的薄镜面，不受球差限制；焦距绝对值很小时按平面镜处理。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('focalLength', '焦距', { min: -50000, max: 50000, step: 1, unit: 'cm', hint: '0 表示平面镜。' }),
      num('reflectivity', '反射率', { min: 0, max: 1, step: 0.01, slider: true }),
    ],
    defaults: { width: 8, height: 8, focalLength: 12, reflectivity: 0.96 },
  },

  'splitter': {
    id: 'splitter', category: 'mirrors', name: '分束镜', en: 'Beam splitter', icon: 'splitter',
    desc: '将入射光按比例分成反射与透射两束；可选平板或立方体分束镜，并切换二向色滤波。',
    params: [
      select('shape', '形状', [['plate', '平板分束镜'], ['cube', '立方体分束镜']]),
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'plate' } }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'plate' } }),
      num('size', '立方体边长', { min: 0.01, max: 500, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'cube' } }),
      num('transmission', '透射比', { min: 0, max: 1, step: 0.01, slider: true }),
      bool('dichroic', '二向色滤波', { hint: '仅目标波段发生分束，其余波段直接透射。' }),
      num('wavelength', '目标波长', { min: 10, max: 100000, step: 1, unit: 'nm' }),
      num('bandwidth', '带宽', { min: 0.01, max: 100000, step: 0.1, unit: 'nm' }),
    ],
    defaults: { shape: 'plate', width: 8, height: 8, size: 5, transmission: 0.5, dichroic: false, wavelength: 532, bandwidth: 36 },
  },

  'dichroic': {
    id: 'dichroic', category: 'mirrors', name: '二向色镜', en: 'Dichroic mirror', icon: 'dichroic',
    desc: '反射目标波段、透过其余波长的分色镜。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('transmission', '目标波段透射比', { min: 0, max: 1, step: 0.01, slider: true }),
      num('wavelength', '目标波长', { min: 10, max: 100000, step: 1, unit: 'nm' }),
      num('bandwidth', '带宽', { min: 0.01, max: 100000, step: 0.1, unit: 'nm' }),
    ],
    defaults: { width: 8, height: 8, transmission: 0.04, dichroic: true, wavelength: 532, bandwidth: 36 },
  },

  'glass-plane': {
    id: 'glass-plane', category: 'glass', name: '平行玻璃板', en: 'Plane glass', icon: 'glass',
    desc: '具有厚度的平行平面玻璃板，包含前后表面的折射与部分反射。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('thickness', '厚度', { min: 0.001, max: 500, step: 0.05, unit: 'cm' }),
      num('n', '折射率', { min: 1.001, max: 10, step: 0.005, slider: true }),
      num('dispersion', '色散强度', { min: 0, max: 2, step: 0.001, hint: 'Cauchy 型色散，数值越大不同波长折射率差异越明显。' }),
    ],
    defaults: { width: 9, height: 7, thickness: 1.4, n: 1.52, dispersion: 0.008 },
  },

  'glass-ball': {
    id: 'glass-ball', category: 'glass', name: '球体玻璃', en: 'Ball lens', icon: 'ball',
    desc: '一个完整的球形玻璃体，可作为球透镜或散射体。',
    params: [
      num('diameter', '直径', { min: 0.01, max: 300, step: 0.1, unit: 'cm' }),
      num('n', '折射率', { min: 1.001, max: 10, step: 0.005, slider: true }),
      num('dispersion', '色散强度', { min: 0, max: 2, step: 0.001 }),
    ],
    defaults: { diameter: 7, n: 1.6, dispersion: 0.012 },
  },

  'lens-spherical': {
    id: 'lens-spherical', category: 'glass', name: '球面透镜', en: 'Spherical lens', icon: 'lens',
    desc: '由前后两个球面构成的厚透镜，按真实界面进行三维折射。可按焦距自动生成等凸双球面，也可直接指定前后表面半径、中心厚度与折射率。',
    params: [
      select('mode', '定义方式', [['focal', '按焦距（等凸双球面）'], ['radii', '按前后表面半径']], {
        hint: '焦距模式保留原有行为：由焦距和折射率反推对称双球面。半径模式使用下方 R₁ / R₂ 与中心厚度。',
      }),
      num('diameter', '口径', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('focalLength', '焦距', { min: 0.01, max: 100000, step: 1, unit: 'cm', showIf: { key: 'mode', value: 'focal' } }),
      num('thickness', '中心厚度', { min: 0.01, max: 200, step: 0.05, unit: 'cm', showIf: { key: 'mode', value: 'radii' } }),
      num('R1', '前表面半径 R₁', { min: -50000, max: 50000, step: 0.5, unit: 'cm', showIf: { key: 'mode', value: 'radii' }, hint: '正值为凸向 -Z；0 表示平面。' }),
      num('R2', '后表面半径 R₂', { min: -50000, max: 50000, step: 0.5, unit: 'cm', showIf: { key: 'mode', value: 'radii' }, hint: '负值为凸向 +Z（双凸透镜取 R₂ < 0）；0 表示平面。' }),
      num('n', '折射率', { min: 1.001, max: 10, step: 0.005, slider: true }),
      num('dispersion', '色散强度', { min: 0, max: 2, step: 0.001 }),
    ],
    defaults: {
      mode: 'focal', diameter: 10, focalLength: 14, thickness: 2, R1: 20, R2: -20,
      n: 1.55, dispersion: 0.008,
    },
  },

  'lens-aspheric': {
    id: 'lens-aspheric', category: 'glass', name: '非球面透镜', en: 'Aspheric lens', icon: 'asphere',
    desc: '前表面为圆锥曲面 + 偶次非球面多项式（可消除球差），后表面为球面或平面；按真实界面折射。',
    params: [
      num('diameter', '口径', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('thickness', '中心厚度', { min: 0.01, max: 200, step: 0.05, unit: 'cm' }),
      num('R1', '前表面顶点半径 R₁', { min: -50000, max: 50000, step: 0.5, unit: 'cm', hint: '正值为凸向 -Z；0 表示顶点处为平面。' }),
      num('conic', '圆锥常数 k', { min: -20, max: 5, step: 0.05, slider: true, hint: 'k = 0 球面；k = −1 抛物面；−1 < k < 0 椭球面；k < −1 双曲面。' }),
      num('a4', '四阶系数 A₄', { min: -1, max: 1, step: 0.0001, unit: 'cm⁻³' }),
      num('a6', '六阶系数 A₆', { min: -1, max: 1, step: 0.000001, unit: 'cm⁻⁵' }),
      num('a8', '八阶系数 A₈', { min: -1, max: 1, step: 0.00000001, unit: 'cm⁻⁷' }),
      num('R2', '后表面半径 R₂', { min: -50000, max: 50000, step: 0.5, unit: 'cm', hint: '负值为凸向 +Z；0 表示平面。' }),
      num('n', '折射率', { min: 1.001, max: 10, step: 0.005, slider: true }),
      num('dispersion', '色散强度', { min: 0, max: 2, step: 0.001 }),
    ],
    defaults: {
      diameter: 8, thickness: 2.4, R1: 12, conic: -0.6, a4: 0, a6: 0, a8: 0,
      R2: -30, n: 1.52, dispersion: 0.006,
    },
  },

  'lens-ideal': {
    id: 'lens-ideal', category: 'glass', name: '理想透镜', en: 'Ideal lens', icon: 'idealLens',
    desc: '理想薄透镜，严格按薄透镜相位变换改变光线方向，不受球差影响。',
    params: [
      select('shape', '形状', [['rect', '矩形'], ['disk', '圆形']]),
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'rect' } }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'rect' } }),
      num('diameter', '直径', { min: 0.01, max: 500, step: 0.1, unit: 'cm', showIf: { key: 'shape', value: 'disk' } }),
      num('focalLength', '焦距', { min: -100000, max: 100000, step: 1, unit: 'cm', hint: '负值表示凹透镜。' }),
    ],
    defaults: { shape: 'rect', width: 9, height: 8, diameter: 9, focalLength: 14 },
  },

  'lens-cylindrical': {
    id: 'lens-cylindrical', category: 'glass', name: '柱面透镜', en: 'Cylindrical lens', icon: 'cylinder',
    desc: '只在一个方向聚焦的理想柱面透镜，可在另一个方向保持光束宽度。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('focalLength', '焦距', { min: -100000, max: 100000, step: 1, unit: 'cm' }),
      select('axis', '聚焦方向', [['horizontal', '水平（局部 X）'], ['vertical', '垂直（局部 Y）']]),
    ],
    defaults: { width: 9, height: 8, focalLength: 12, axis: 'horizontal' },
  },

  'prism': {
    id: 'prism', category: 'glass', name: '色散棱镜', en: 'Dispersing prism', icon: 'prism',
    desc: '等腰三角棱镜，具有真实三角界面与 Cauchy 色散，可产生三维彩虹。',
    params: [
      num('size', '尺寸', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('height', '厚度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('apexAngle', '顶角', { min: 1, max: 179, step: 1, unit: '°' }),
      num('n', '折射率', { min: 1.001, max: 10, step: 0.005, slider: true }),
      num('dispersion', '色散强度', { min: 0, max: 2, step: 0.001 }),
    ],
    defaults: { size: 10, height: 8, apexAngle: 46, n: 1.58, dispersion: 0.024 },
  },

  'glass-grin': {
    id: 'glass-grin', category: 'glass', name: 'GRIN 梯度折射率棒', en: 'GRIN rod', icon: 'grin',
    desc: '径向梯度折射率圆柱棒，光线在内部连续弯曲。用分段积分近似求解三维路径。',
    params: [
      num('diameter', '直径', { min: 0.01, max: 300, step: 0.1, unit: 'cm' }),
      num('length', '长度', { min: 0.001, max: 1000, step: 0.1, unit: 'cm' }),
      num('n', '中心折射率', { min: 1.001, max: 10, step: 0.005, slider: true }),
      num('deltaN', '边缘折射率降幅', { min: 0, max: 5, step: 0.001, hint: 'n(r) = n₀ − Δn·(r/R)²。' }),
      num('dispersion', '色散强度', { min: 0, max: 2, step: 0.001 }),
    ],
    defaults: { diameter: 6, length: 9, n: 1.62, deltaN: 0.035, dispersion: 0.006 },
  },

  'custom-glass': {
    id: 'custom-glass', category: 'glass', name: '自由曲面玻璃', en: 'Freeform glass', icon: 'custom',
    desc: '由 z = f(x, y) 生成前后两个曲面，中间填充玻璃介质；可模拟自由曲面透镜或厚度不均的窗口。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('thickness', '中心厚度', { min: 0.001, max: 500, step: 0.05, unit: 'cm' }),
      text('formula', '曲面公式 z =', { placeholder: '0.025*(x*x-y*y)' }),
      num('n', '折射率', { min: 1.001, max: 10, step: 0.005, slider: true }),
      num('dispersion', '色散强度', { min: 0, max: 2, step: 0.001 }),
      num('detail', '网格密度', { min: 2, max: 160, step: 1, slider: true }),
    ],
    defaults: {
      width: 9, height: 8, thickness: 1.5, formula: '0.015*(x*x-y*y)',
      n: 1.55, dispersion: 0.008, detail: 26,
    },
  },

  'blocker-plane': {
    id: 'blocker-plane', category: 'blockers', name: '矩形挡板', en: 'Rectangular blocker', icon: 'blocker',
    desc: '吸收所有命中的光线。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
    ],
    defaults: { width: 8, height: 7 },
  },

  'blocker-disk': {
    id: 'blocker-disk', category: 'blockers', name: '圆形挡板', en: 'Circular blocker', icon: 'disk',
    desc: '吸收所有命中的光线。',
    params: [num('diameter', '直径', { min: 0.01, max: 400, step: 0.1, unit: 'cm' })],
    defaults: { diameter: 7 },
  },

  'aperture': {
    id: 'aperture', category: 'blockers', name: '光阑', en: 'Aperture', icon: 'aperture',
    desc: '仅在中心圆孔内允许光线通过，外围吸收。',
    params: [
      num('width', '外框宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '外框高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('holeDiameter', '孔径', { min: 0.001, max: 400, step: 0.1, unit: 'cm' }),
    ],
    defaults: { width: 10, height: 8, holeDiameter: 3.2 },
  },

  'aperture-rect': {
    id: 'aperture-rect', category: 'blockers', name: '矩形光阑', en: 'Rectangular aperture', icon: 'rectAperture',
    desc: '仅在中心矩形孔内允许光线通过，外围挡板吸收。',
    params: [
      num('width', '外框宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '外框高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('holeWidth', '孔宽', { min: 0.001, max: 400, step: 0.1, unit: 'cm' }),
      num('holeHeight', '孔高', { min: 0.001, max: 400, step: 0.1, unit: 'cm' }),
    ],
    defaults: { width: 12, height: 8, holeWidth: 5, holeHeight: 3 },
  },

  'grating': {
    id: 'grating', category: 'blockers', name: '衍射光栅', en: 'Diffraction grating', icon: 'grating',
    desc: '按三维光栅方程产生多级衍射；槽线沿局部 Y 方向。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      num('lineDensity', '刻线密度', { min: 0.01, max: 20000, step: 0.01, unit: 'lines/mm' }),
      num('orderCount', '最大级次', { min: 1, max: 32, step: 1, slider: true }),
      select('mode', '工作模式', [['transmission', '透射'], ['reflection', '反射']]),
      num('efficiency', '总效率', { min: 0, max: 1, step: 0.01, slider: true }),
    ],
    defaults: { width: 9, height: 7, lineDensity: 600, orderCount: 2, mode: 'transmission', efficiency: 0.72 },
  },

  'detector': {
    id: 'detector', category: 'other', name: '检测屏', en: 'Detector screen', icon: 'detector',
    desc: '单面检测：只记录从正面（局部 +Z）入射的光线，背面外壳遮光。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      bool('showGrid', '显示网格'),
      bool('showHeatmap', '显示辐照热图'),
    ],
    defaults: { width: 12, height: 9, showGrid: true, showHeatmap: true },
  },

  'ruler': {
    id: 'ruler', category: 'other', name: '标尺', en: 'Ruler', icon: 'ruler',
    desc: '三维场景中的长度参考尺。',
    params: [
      num('length', '长度', { min: 0.01, max: 2000, step: 0.1, unit: 'cm' }),
      bool('showTicks', '显示刻度'),
    ],
    defaults: { length: 12, showTicks: true },
  },

  'protractor': {
    id: 'protractor', category: 'other', name: '量角器', en: 'Protractor', icon: 'protractor',
    desc: '用于估计方位角与入射角的刻度圆盘。',
    params: [
      num('radius', '半径', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('angle', '指示角度', { min: -360, max: 360, step: 1, unit: '°' }),
    ],
    defaults: { radius: 6, angle: 35 },
  },

  'label': {
    id: 'label', category: 'other', name: '文字标签', en: 'Text label', icon: 'label',
    desc: '在三维空间中放置一条注释。',
    params: [
      text('label', '文字', { placeholder: '输入注释' }),
      num('size', '字号', { min: 0.01, max: 100, step: 0.1, unit: 'cm' }),
    ],
    defaults: { label: '观察点', size: 1.5 },
  },

  'arrow': {
    id: 'arrow', category: 'other', name: '方向箭头', en: 'Direction arrow', icon: 'arrow',
    desc: '辅助标注光线方向或三维朝向，不参与光线追迹。',
    params: [
      num('length', '长度', { min: 0.01, max: 1000, step: 0.1, unit: 'cm' }),
      num('width', '线宽', { min: 0.001, max: 100, step: 0.01, unit: 'cm' }),
    ],
    defaults: { length: 7, width: 0.18 },
  },

  'custom-mirror': {
    id: 'custom-mirror', category: 'other', name: '自定义曲面镜', en: 'Custom surface', icon: 'custom',
    desc: '用 z = f(x, y) 定义镜面，支持 sin、cos、exp、sqrt、abs 等数学函数。',
    params: [
      num('width', '宽度', { min: 0.01, max: 500, step: 0.1, unit: 'cm' }),
      num('height', '高度', { min: 0.01, max: 400, step: 0.1, unit: 'cm' }),
      text('formula', '曲面公式 z =', { placeholder: '0.03*(x*x-y*y)' }),
      num('reflectivity', '反射率', { min: 0, max: 1, step: 0.01, slider: true }),
      num('detail', '网格密度', { min: 2, max: 160, step: 1, slider: true }),
    ],
    defaults: { width: 9, height: 8, formula: '0.035 * (x*x - y*y)', reflectivity: 0.95, detail: 26 },
  },
};

export const TOOL_LIST = Object.values(TOOLS);

export const TYPE_NAMES = Object.fromEntries(TOOL_LIST.map(t => [t.id, t.name]));

/** Resolve a palette id to its actual scene-object type. */
export function resolveType(id) {
  return id === 'dichroic' ? 'splitter' : id;
}

/** Build default params for a palette item. */
export function defaultParams(type) {
  return { ...TOOLS[type].defaults };
}

/** Category list with palette items resolved. */
export function toolsByCategory(category) {
  return TOOL_LIST.filter(t => t.category === category);
}

export function isGroundTool(type) {
  return ['ruler', 'protractor', 'label', 'arrow'].includes(type);
}

export function defaultHeight(type) {
  return isGroundTool(type) ? 0.14 : 4.2;
}
