---
name: lumen3d-optics
description: 用对话搭建、修改、校验和预览 Lumen3D 三维射线光学场景。Use when the user asks to build or adjust an optical layout, light path, lens/mirror/prism/grating/splitter/detector setup, telescope, interferometer, spectrometer, or "光路/光学模拟" in Lumen3D. Generates a compact DSL, compiles it, traces it headlessly, and opens a browser preview.
---

# Lumen3D 光路生成

把自然语言需求变成可运行的 Lumen3D 场景。核心是**紧凑 DSL → 编译 → 无界面追迹 → 预览**，而不是读源码或手写大 JSON。

## 省 token 的硬规则

- **不要读** `index.html`、`src/*.js`、`test/*`。元件参数只按需运行 `types`。
- **只写 DSL**：每元件一行，省略默认参数。不要手写完整 JSON，不要把编译后的 JSON 贴回对话。
- 编译/追迹成功时只看一行摘要；失败时只改报错行，最多迭代 2 次。
- 不要用截图判断光路；`trace` 的检测屏摘要足够。
- 回复只给：文件链接、2–3 行设计说明、追迹结果、预览命令结果；不要贴完整 URL 或大段日志。

## 命令

项目内（cwd 为 Lumen3D 根目录）优先用短命令 `lumen3d.cmd`：

```powershell
.\lumen3d.cmd types prism
.\lumen3d.cmd build scenes\demo.lm3d -o scenes\demo.lumen3d.json
.\lumen3d.cmd trace scenes\demo.lumen3d.json
.\lumen3d.cmd preview scenes\demo.lumen3d.json
```

等价完整路径（其他目录或全局安装时）：

```powershell
node "$env:USERPROFILE\.dsh\skills\lumen3d-optics\scripts\lumen3d.mjs" <命令>
```

`types` 不带参数列出 31 个元件；带 id 显示范围/单位/默认值/选项。`trace` 加 `--strict` 在无命中时退出码 1。`preview` 加 `--no-open` 只生成不打开。

## 场景 DSL

```text
@name 迈克尔逊干涉仪
@plane 4.35
@camera 26,20,-26>0,4,0

beam "入射光" 0,-12 dir=0,0,1 w=2 count=5 wl=532
splitter "分束镜" 0,0 dir=1,0,1 trans=.5
mirror "M1" -10,0 dir=1,0,0
mirror "M2" 0,12 dir=0,0,-1
detector "干涉屏" 12,0 look=0,4.35,0 w=8 h=6
```

- 一行一个元件：`类型 ["名称"] x,z [key=value ...]`；写三个坐标 `x,y,z` 可离开默认平面。
- `x,z` 两坐标时 y 取 `@plane`（默认 4.35 cm）。单位固定：cm、度、nm。
- `dir=x,y,z`：元件局部 **+Z** 的世界方向（法线/出射方向），自动归一化。
- `look=x,y,z`：让局部 +Z 指向该世界点；与 `dir` 二选一。
- `rot=rx,ry,rz`：直接给欧拉角（度），仅在必须时用。
- 不写朝向 = 局部 +Z 指向世界 +Z。
- 参数用目录里的规范名；常用缩写：`w,h,d,f,wl,div,bright,spec,trans,refl,thick,len,lines,orders,eff,disp,apex,delta,hole,grid,heat,ticks`。布尔写 `true/false`；选项写字符串；含空格的文本用引号。
- `@camera pos>target` 可省略；省略时应用自动取景。

## 光学约定（最容易错的地方）

- **光源**沿局部 +Z 发射；**检测屏**只接收从局部 +Z 正面入射的光，所以检测屏的 `look` 应指向来光方向（通常是光源）。
- **镜面**的局部 +Z 是法线。45° 镜：`dir=1,0,1` 把 +Z 来光反射到 −X；`dir=-1,0,1` 反射到 +X。
- 正焦距 = 会聚；球面镜 `f>0` 表示凹面朝 +Z。理想透镜/球面透镜的 +Z 是光轴方向。
- 台面在 y=0 并吸收向下光线；光学元件放在 y≈4.35，避免 y<0。
- 分束镜默认 50/50；`trans=0.5` 可调。光栅槽线沿局部 Y，`lines` 单位为 lines/mm。
- 棱镜、光栅、柱面透镜、非球面镜的局部 X/Y 朝向会影响结果；需要精确方位时给完整 `dir`，必要时再加 `rot`。

## 元件速查

- 光源：`source-ray` 单光线 · `source-beam` 平行光束 · `source-broadband` 宽谱 · `source-point` 点光源 · `source-cone` 锥形
- 反射：`mirror-plane` · `mirror-spherical` · `mirror-parabolic` · `mirror-ideal` · `splitter` · `dichroic`
- 透光：`glass-plane` · `glass-ball` · `lens-spherical` · `lens-aspheric` · `lens-ideal` · `lens-cylindrical` · `prism` · `glass-grin` · `custom-glass`
- 遮挡：`blocker-plane` · `blocker-disk` · `aperture` · `aperture-rect` · `grating`
- 检测：`detector` · `ruler` · `protractor` · `label` · `arrow` · `custom-mirror`

常用别名：`beam`=平行光束，`wide`=宽谱，`mirror`=平面镜，`spherical`=球面镜，`parabola`=抛物面镜，`lens`=球面透镜，`asphere`=非球面，`ideal-lens`，`cyl-lens`，`grin`，`bs`=分束镜，`screen`=检测屏，`surface`=自由曲面镜。

## 工作流

1. **确定 3–8 个关键元件**。只在缺关键信息时提问（波长/探测器位置/要观察什么），最多 2 个问题；其余按默认值先做，再说明假设。
2. 在 `scenes/<英文短名>.lm3d` 写 DSL。用 `@plane` 和两坐标省 token。
3. `build`。有 `ERROR` 就改对应行；`WARN` 里检测屏背对光源、y<0、无检测屏通常要处理。
4. `trace`。`DET ... hits>0` 表示光到达检测屏；hits=0 时优先查：检测屏 `look`、光源 `dir`、元件是否挡光/偏离轴线。
5. `preview` 打开结果。最终回复给文件链接与追迹摘要。

## 常用光路公式

- 两透镜望远镜：间距 `f1+f2`；放大率 `f1/f2`。
- 单透镜成像：物距 `u`、像距 `v` 满足 `1/v=1/f-1/u`；平行光聚焦在 `f`。
- 迈克尔逊：分束镜到两臂末端镜距离相等时，两返回到屏的光程相同。
- 光栅：`d sinθ = mλ`，`d=1/(lines/mm)`；屏上位置约 `L tanθ`。
- 光束扩束：`f2/f1` 为扩束比，间距 `f1+f2`。

需要完整参数表或可复制的成组光路时，再读 `references/elements.md`、`references/patterns.md`。
