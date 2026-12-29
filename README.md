# Lumen3D · 三维射线光学工作台

Lumen3D 是一个便携、可拖拽、参数化的三维几何射线光学模拟器。核心应用全部可以离线运行：光线追迹、透镜、反射镜、棱镜、分束器、光栅、检测屏和光谱扫描都实现在浏览器端。

这个仓库包含三个相互独立、可以分别使用的部分：

| 目录 | 内容 |
|---|---|
| [`Lumen3D/`](Lumen3D/README.md) | 核心模拟器：不包含在线 AI，不发起网络请求 |
| [`Lumen3D-AI/`](Lumen3D-AI/README.md) | 带 AI 光路助手的版本：模型通过工具读取和修改当前场景 |
| [`lumen3d-skill/`](lumen3d-skill/SKILL.md) | 给 DeepSeek Harness Agent 使用的光路 DSL 技能，可独立安装 |

## 快速开始

### 直接使用

打开 [`Lumen3D/index.html`](Lumen3D/index.html) 即可运行，不需要服务器。需要构建或测试时：

```bash
cd Lumen3D
npm install
npm test
npm start
```

`npm start` 会启动本地静态预览服务器。

### AI 版本

```bash
cd Lumen3D-AI
npm install
npm run build
npm start
```

打开页面后，在 AI 面板中手动填写自己的 API Key、接口地址和模型。默认接口是 DeepSeek Chat Completions；Key 只保存在当前浏览器的 `localStorage`。

**不要把 API Key 写入仓库、前端静态文件或公开网站。** 公开部署请使用自己的后端代理，并加登录、限流和每日预算。详见 [SECURITY.md](SECURITY.md)。

### Skill

从仓库根目录运行：

```powershell
.\lumen3d.cmd root
.\lumen3d.cmd build Lumen3D\scenes\demo.lm3d -o Lumen3D\scenes\demo.lumen3d.json
```

Linux/macOS 使用 `./lumen3d.sh`。Skill 默认指向同级的 `Lumen3D/`，也可以用 `LUMEN3D_HOME` 指定其他模拟器目录。它让 Agent 用紧凑 DSL 描述光路，编译成场景 JSON，做无界面追迹校验，再生成 `#scene=` 预览链接。

## 功能概览

- 三维自由相机、拖拽元件、移动/旋转手柄
- 单光线、平行光、宽谱、点光源、锥形光源
- 平面镜、球面镜/抛物面镜、理想镜、棱镜、分束镜（平板/立方体）、圆形平面镜和理想透镜
- 球面/非球面/柱面/理想透镜、GRIN 棒、自由曲面玻璃
- 衍射光栅、光阑、挡板、检测屏
- 实时检测热图、质心/RMS/功率统计、光谱扫描
- 参数扫描和实时往返扫描
- 元件组合、绝对/参考坐标轴
- 临时隐身元件
- 折叠元件库、批量图层操作
- AI 光路助手（仅在 `Lumen3D-AI` 中）

## 开发和验证

需要 Node.js 18+。两个应用分别执行：

```bash
cd Lumen3D       # 或 Lumen3D-AI
npm install
npm run build
npm test
```

核心测试共 57 项；在 `Lumen3D` 中运行 Skill DSL 测试时为 65 项。构建产物会写入各自目录的 `index.html` 和 `dist/Lumen3D.html`。

更多细节：

- [贡献指南](CONTRIBUTING.md)
- [安全策略](SECURITY.md)
- [Lumen3D 使用说明](Lumen3D/README.md)
- [Lumen3D-AI 使用说明](Lumen3D-AI/README.md)
- [第三方组件声明](Lumen3D/THIRD_PARTY_NOTICES.md)

## 开源发布说明

当前私有仓库的历史里保留了早期开发快照和早期工作区文件。**不要把当前私有仓库直接切换为公开**；建议把清理后的 `public-release` 分支推送到一个全新的公开仓库，或对历史做彻底重写。

`public-release` 是一个干净的 orphan 快照，不应包含任何 API Key、部署私钥、服务器开关脚本或本地配置。

## License

Lumen3D 源代码采用 MIT License，见 [LICENSE](LICENSE)。
