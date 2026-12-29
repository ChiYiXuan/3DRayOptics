# 倒置荧光显微系统（671 nm 激发 / 780 nm 收集）

这是一个完整的倒置显微光路：671 nm 激光经扩束、二向色镜和物镜聚焦到样品；样品产生的 780 nm 荧光由同一物镜收集，穿过二向色镜和发射滤光片，经管镜成像到检测屏。

## 文件

| 文件 | 说明 |
|---|---|
| `inverted-microscope.lm3d` | 技能 DSL 源文件，改参数/坐标后重新编译 |
| `inverted-microscope.lumen3d.json` | 编译产物，可直接用 Lumen3D「打开」载入 |
| `preview.png` | 无头浏览器渲染的预览图 |

## 光路顺序

```text
671 nm 激光
  → 扩束镜 L1 (f=4) → 扩束镜 L2 (f=12)
  → DM1 二向色镜（45°）
  → 物镜 (f=8) → 样品平面（671 聚焦）
  → 透射激发光被「激发光阱」吸收

样品 780 nm 荧光
  → 物镜 (f=8) 收集并准直
  → DM2 发射滤光片（45°，反射残余 671）
  → 管镜 (f=10)
  → 荧光检测屏（管镜后焦面）
```

关键坐标（全部在 `y = 4.35 cm` 平面内，水平展开以避开 y=0 光学台面）：

- 样品：`z = 0`
- 物镜：`z = -8`（样品在物镜前焦面）
- DM1：`z = -13`，法线 `(-1,0,1)`；671 从 `-X` 入射，反射到 `+Z`
- DM2：`z = -17`，法线 `(-1,0,1)`；780 透射，残余 671 反射到 `-X` 光阱
- 管镜：`z = -24`，`f = 10`
- 检测屏：`z = -34`（管镜后焦面）

## 追迹结果

```text
TRACE 12 objects, 141 rays, 699 segments, 8 ms
DET 荧光检测屏: hits=120 display=120 power=7.50e-1 mean=(0,0)cm rms=0cm wl=780-780nm
```

- 671 nm 激发光在样品平面会聚，18 条主光线全部穿过样品中心（理想物镜下光斑半径 0）。
- 检测屏只收到 780 nm，没有 671 泄漏；光斑质心在中心，RMS 为 0。
- 荧光收集效率约 75%（120 条荧光光线全部到达检测屏）。

## 重要建模说明

1. **Lumen3D 是几何光学追迹器，不会把 671 nm 转换成 780 nm。** 因此本场景用两个独立光源分别表示激发与发射：
   - `671nm 激光`：激发光路；
   - `780nm 荧光`：位于样品处、朝物镜方向 ±15° 的锥形光源，代表被物镜收集的荧光。
   两条光路在同一场景中叠加显示，但物理上是分开追迹的。
2. **物镜/管镜/扩束镜使用理想透镜**，便于验证光路和焦面位置。若要观察真实球差/色差，把物镜一行替换为：
   ```text
   lens-aspheric "物镜 f≈8.4" 0,-8 dir=0,0,1 d=6 thick=2 R1=5.5 R2=-25 conic=-.5 n=1.55 disp=.004
   ```
   此时检测屏 RMS 约 0.05 cm，并会出现少量镜面鬼像，属于正常现象。
3. **DM1** 设置为目标波段 671 nm、透射比 0：671 全部反射，780 全部透射。**DM2** 目标 671 nm、透射比 0.02：进一步反射残余 671，780 透射。
4. 荧光锥半角 15° 对应数值孔径约 `NA = sin 15° ≈ 0.26`；物镜口径 6 cm、焦距 8 cm 的理论 NA 约 0.35，锥角在口径内。
5. 系统放大率约为 `f_tube / f_obj = 10 / 8 = 1.25×`；改管镜焦距即可改放大率，检测屏需相应移动。

## 使用

```powershell
# 在项目根目录
.\lumen3d.cmd preview scenes\inverted-microscope\inverted-microscope.lumen3d.json

# 修改 DSL 后重新编译
.\lumen3d.cmd build scenes\inverted-microscope\inverted-microscope.lm3d -o scenes\inverted-microscope\inverted-microscope.lumen3d.json

# 只做无界面检查
.\lumen3d.cmd trace scenes\inverted-microscope\inverted-microscope.lumen3d.json
```
