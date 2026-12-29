# Contributing

## 环境

- Node.js 18+
- npm
- Windows / Linux / macOS
- 浏览器：Chrome、Edge 或其他支持 WebGL2 的现代浏览器

## 开发

核心应用：

```bash
cd Lumen3D
npm install
npm run build
npm test
```

AI 应用：

```bash
cd Lumen3D-AI
npm install
npm run build
npm test
```

`npm run build` 会更新 `index.html` 和 `dist/Lumen3D.html`。提交前请确保测试通过，并检查生成文件没有带入本地路径或密钥。

## 修改约定

- 保持单文件构建可用；不要把运行时依赖改成 CDN。
- UI 改动尽量沿用现有 CSS 变量和酸柠主题。
- 光线追迹/光学参数改动请同时补充或更新 `test/` 中的回归测试。
- 不要把 `node_modules`、临时截图、`.probe`、本机配置、API Key 或部署私钥提交到仓库。
- AI 相关改动只修改场景工具；不要给模型增加文件系统或系统命令工具。
- 修改 Skill 时同时检查 `lumen3d-skill/scripts/dsl.mjs` 和 `Lumen3D/test/skill.test.mjs`。

## Pull Request

请说明：

1. 改了什么、为什么需要；
2. 运行了哪些测试；
3. 是否影响旧场景兼容性；
4. 是否涉及安全边界（网络、API Key、文件访问）。

不要在 PR 描述中粘贴密钥或服务器地址。
