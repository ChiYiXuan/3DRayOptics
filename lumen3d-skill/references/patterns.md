# 已验证的光路模板

下面每个模板都可以直接 `build` + `trace`。复制后按需求改坐标/参数即可；省略了相机，应用会自动取景。
实测结果只列关键判据，具体 hits 会随采样预算变化。

## 1. 单透镜聚焦

```text
@name 透镜聚焦
beam "平行光" 0,-14 dir=0,0,1 w=6 h=6 count=9 wl=532
lens "球面透镜" 0,0 d=10 f=14
detector "焦平面" 0,14 look=0,4.35,0 w=12 h=9
```

判据：`DET 焦平面 hits>0`，rms 约 0.08 cm（球差与采样）。

## 2. 开普勒望远镜

物镜 f=12，目镜 f=4，间距 = f1+f2 = 16 cm。

```text
@name 开普勒望远镜
beam "远处平行光" 0,-18 dir=0,0,1 w=4.6 count=8 wl=570
lens-ideal "物镜 f=12" 0,-8 f=12 w=7.5 h=7.5
lens-ideal "目镜 f=4" 0,8 f=4 w=7.5 h=7.5
detector "观察屏" 0,17.5 look=0,4.35,0 w=10 h=8
```

判据：`DET 观察屏 hits>0`，rms 约 0.55 cm。

## 3. 迈克尔逊干涉仪

分束镜法线 `1,0,1`：+Z 入射透射到 +Z 臂，反射到 −X 臂。两臂返回光在 +X 口重新合束。
M1 在 −X，M2 在 +Z，检测屏放在 +X 自由端口。

```text
@name 迈克尔逊干涉仪
beam "激光" 0,-12 dir=0,0,1 w=2 count=5 wl=532
splitter "分束镜" 0,0 dir=1,0,1 trans=.5
mirror "M1" -10,0 dir=1,0,0
mirror "M2" 0,12 dir=0,0,-1
detector "干涉屏" 12,0 look=0,4.35,0 w=8 h=6
```

判据：`DET 干涉屏 hits>0`（两臂都有返回光）。改变 M1/M2 距离可改光程差；几何光学不显示干涉条纹。

## 4. 棱镜光谱仪

白光斜入射三角棱镜，检测屏斜放以接收展开的色带。

```text
@name 棱镜光谱仪
beam "白光" 0,-14.5 dir=0,0,1 shape=rect w=2.6 h=4.2 count=5 spec=white
prism "色散棱镜" 0,0 dir=0,0,-1 apex=40 size=10 h=7 n=1.58 disp=.038
detector "光谱屏" -12.2,15.4 dir=.55,0,-.835 w=20 h=11
```

判据：`DET 光谱屏 hits>0` 且 `wl=380-780nm`（出现色散）。棱镜的 `h` 是厚度。

## 5. 光栅光谱

光栅槽线沿局部 Y；屏放在 +Z，0 级与 ±级次沿 X 展开。

```text
@name 光栅光谱
beam "白光狭缝" 0,-13 dir=0,0,1 shape=rect w=2.2 h=4.8 count=7 spec=white
grating "透射光栅" 0,0 lines=420 orders=2 mode=transmission eff=.8 w=8.5 h=7
detector "衍射屏" 0,17 look=0,4.35,-13 w=25 h=12
```

判据：`DET 衍射屏 hits>0`，rms 约 5 cm（多级次展开）。

## 6. 分束与双屏

分束镜法线 `0,-1,1`（绕 X 倾斜 45°）：+Z 透射到 +Z 屏，反射到 +Y 屏。
注意反射屏是三维位置 `0,15.2,0`，不是 `0,15.2`（后者表示 x=0,z=15.2）。

```text
@name 分束与双屏
beam "入射光" 0,-13 dir=0,0,1 shape=rect w=5.5 h=5.5 count=7 wl=515
splitter "50/50 分束镜" 0,0 dir=0,-1,1 trans=.5 w=9 h=9
detector "透射屏" 0,14.5 look=0,4.35,-13 w=11 h=8
detector "反射屏" 0,15.2,0 dir=0,-1,0 w=11 h=8
```

判据：两个 `DET` 都有 hits，功率接近相等。

## 7. 三维潜望镜

两片 45° 镜让光束在竖直方向折转，再水平出射。

```text
@name 三维潜望镜
beam "入射光" -16.5,4.35,0 dir=1,0,0 shape=rect w=5.5 h=5.5 count=6 wl=505
mirror "下方反射镜" 0,4.35,0 dir=-1,1,0 w=8.5 h=8.5
mirror "上方反射镜" 0,13.5,0 dir=1,-1,0 w=8.5 h=8.5
detector "接收屏" 12.5,13.5,0 dir=-1,0,0 w=10 h=8
```

判据：`DET 接收屏 hits>0`。演示了 3 坐标与竖直方向传播。

## 组合技巧

- 共轴系统：所有元件 y 相同、`dir` 相同，沿 z 排布。
- 折叠光路：用 `dir=a,0,c` 的 45° 镜把 +Z 转到 ±X；需要向上/下折转时用 `dir=0,±1,1`。
- 分束后每个口放一个检测屏，才能同时验证透射与反射。
- 检测屏必须 `look` 向来光；不确定时先放屏，`trace` 报 0 命中再翻转/改 `look`。
- 大角度或大口径时增大元件尺寸，否则光线会从边缘漏过。
