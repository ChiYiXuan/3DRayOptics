# 元件与参数参考

需要精确范围、单位、默认值和选项时，运行 `lumen3d.cmd types <id>`，它直接读取当前模拟器的 catalog，永远不会过时。本文件只讲**怎么选、怎么摆、容易错在哪**。

## 坐标系与朝向

- 世界坐标：X 向右、Y 向上、Z 向前；单位 cm。光学台面 `y=0`，向下光线被吸收。
- 每个元件有局部坐标系，**局部 +Z 是法线/光轴/出射方向**；局部 XY 是元件平面。
- `dir=x,y,z` 指定局部 +Z 的世界方向；`look=x,y,z` 指定 +Z 指向的世界点。
- 局部 X/Y 的朝向由最短旋转（three.js `setFromUnitVectors`）决定。对旋转对称元件（平面镜、球面镜、球透镜、理想透镜、挡板）无所谓；对**棱镜、光栅、柱面透镜、非球面镜、自由曲面**会影响结果。需要固定滚转时用 `rot=rx,ry,rz`。
- 两个坐标 `x,z` 表示同一水平面，y 取 `@plane`。**不要**把 `x,y` 写成两个坐标。

## 通用参数语义

- 所有尺寸 cm，角度度，波长 nm。
- `n` 折射率，`disp` / `dispersion` 是 Cauchy 色散强度：`n(λ)=n₀+B(1/λ²−1/0.55²)`，λ 以 μm 计。
- `w/h` 宽高，`d` 口径/直径，`f` 焦距，`thick` 厚度（棱镜用 `h`），`lines` 刻线密度 lines/mm。
- 光谱模式 `spec=mono|white|custom|list`；`white` 是 11 个可见光波长，`custom` 用 `start/end/count`，`list` 用 `wlList=450,532,633`。
- 布尔参数 `grid`、`heat`、`ticks` 等写 `true/false`。

## 光源

| id | 用途 | 关键参数 | 备注 |
|---|---|---|---|
| `source-ray` | 单条光线 | `wl,bright,len` | 调试光路最快，看单根光线走向 |
| `source-beam` | 平行光束 | `shape,w,h,count,div,spec,bright` | 最常用；`count` 每方向采样，总光线约 count² |
| `source-broadband` | 宽谱平行光 | `start,end,count,w,h,div` | 做色散/光谱扫描，波长数可到 4096 |
| `source-point` | 点光源 | `count,spec,bright` | 向全空间发光，光线多，先用小 count |
| `source-cone` | 锥形光 | `angle,count,spec,bright` | `angle` 是半锥角 |

光源沿局部 +Z 发射。`divergence` 负值表示会聚。光线过多时提高 `count` 要谨慎。

## 反射与分束

| id | 用途 | 关键参数 | 备注 |
|---|---|---|---|
| `mirror-plane` | 平面镜 | `w,h,refl` | 双面反射；法线 +Z |
| `mirror-spherical` | 球面镜 | `d,f,refl` | `f>0` 凹面朝 +Z；有球差 |
| `mirror-parabolic` | 抛物面镜 | `d,f,refl` | 平行光精确聚焦，无球差 |
| `mirror-ideal` | 理想曲面镜 | `w,h,f,refl` | `f=0` 即平面镜；无像差 |
| `splitter` | 分束镜 | `w,h,trans,dichroic,wl,bandwidth` | 透射比 `trans`，其余反射；`dichroic=true` 只对目标波段分束 |
| `dichroic` | 二向色镜 | `w,h,trans,wl,bandwidth` | 等价于 `splitter` + `dichroic=true` |

45° 镜速查（入射 +Z）：
- `dir=1,0,1` → 反射到 −X
- `dir=-1,0,1` → 反射到 +X
- `dir=0,-1,1` → 反射到 +Y（向上）
- `dir=0,1,1` → 反射到 −Y（向下，注意台面吸收）

## 透镜与透光介质

| id | 用途 | 关键参数 | 备注 |
|---|---|---|---|
| `lens-spherical` | 真实厚透镜 | `mode,d,f,thick,R1,R2,n,disp` | `mode=focal` 按焦距生成等凸双球面；`mode=radii` 用 R1/R2/厚度 |
| `lens-aspheric` | 非球面透镜 | `d,thick,R1,conic,a4,a6,a8,R2,n,disp` | 前表面圆锥+偶次多项式，可校球差 |
| `lens-ideal` | 理想薄透镜 | `w,h,f` | 严格薄透镜，无球差；建模首选 |
| `lens-cylindrical` | 柱面透镜 | `w,h,f,axis` | 只在一个方向聚焦；`axis=horizontal|vertical` |
| `glass-plane` | 平行玻璃板 | `w,h,thick,n,disp` | 有两次折射和菲涅耳鬼像 |
| `glass-ball` | 球透镜 | `d,n,disp` | 球差明显 |
| `prism` | 色散棱镜 | `size,h,apex,n,disp` | 等腰三角，`h` 是厚度/高度，`apex` 顶角 |
| `glass-grin` | GRIN 棒 | `d,len,n,delta,disp` | `n(r)=n0−Δn(r/R)²`，数值积分 |
| `custom-glass` | 自由曲面玻璃 | `w,h,thick,formula,n,disp,detail` | `formula` 是 z=f(x,y)，含空格要引号 |

透镜焦距正负：正 = 会聚。球面镜 `f` 与透镜符号规则不同，按各自 `types` 提示。

## 遮挡与衍射

| id | 用途 | 关键参数 | 备注 |
|---|---|---|---|
| `blocker-plane` | 矩形挡板 | `w,h` | 吸收所有命中 |
| `blocker-disk` | 圆形挡板 | `d` | 吸收所有命中 |
| `aperture` | 圆孔光阑 | `w,h,hole` | 孔外吸收 |
| `aperture-rect` | 矩形光阑 | `w,h,holew,holeh` | 孔外吸收 |
| `grating` | 衍射光栅 | `w,h,lines,orders,mode,eff` | 槽线沿局部 Y；`mode=transmission|reflection`；级次 ±orders |

光栅屏上位置：`d sinθ=mλ`，`d=1/lines(mm)`；屏距 L 时偏移约 `L tanθ`。`orders` 越大分支越多。

## 检测与辅助

| id | 用途 | 关键参数 | 备注 |
|---|---|---|---|
| `detector` | 检测屏 | `w,h,grid,heat` | **单面**：只接收从局部 +Z 正面来的光；背面吸收 |
| `ruler` | 标尺 | `len,ticks` | 辅助，不参与追迹 |
| `protractor` | 量角器 | `radius,angle` | 辅助，不参与追迹 |
| `label` | 文字 | `label,size` | 注释；含空格要引号 |
| `arrow` | 方向箭头 | `len,width` | 辅助 |
| `custom-mirror` | 自由曲面镜 | `w,h,formula,refl,detail` | `z=f(x,y)`，支持 sin/cos/exp/sqrt/abs |

## 常见错误

1. **检测屏背对光**：`hits=0` 时先看 `look` 是否指向光源；检测屏 +Z 是接收面。
2. **两坐标歧义**：`0,15.2` 是 `x=0,z=15.2`，不是 `x=0,y=15.2`。三维位置必须写三个数。
3. **镜面法线写反**：平面镜反射关于法线所在平面对称；45° 镜的 `dir` 是法线，不是反射方向。
4. **元件太小**：光束口径大于镜面/透镜口径时边缘光漏过；把 `w/h/d` 调到光束的 1.2 倍以上。
5. **台面吸收**：向下传播或 y<0 的元件会被台面截断。
6. **棱镜厚度写成 `thick`**：棱镜用 `h`；其他透光元件用 `thick`。
7. **光线爆炸**：`source-point` 默认 180 条、`source-beam count` 是平方增长；先小后大。
8. **光栅方向**：槽线沿局部 Y，色散沿局部 X；旋转光栅要用 `dir` 而不是只改位置。
