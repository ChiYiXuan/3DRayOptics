# Lumen3D DeepSeek Skill（可分发文件夹）

把自然语言光路需求变成可运行的 Lumen3D 场景：紧凑 DSL → 编译校验 → 无界面追迹 → 浏览器预览。

## 目录结构

```text
lumen3d-skill/
├─ SKILL.md              # 技能主体（DSH 加载这个文件）
├─ README.md             # 本文件
├─ install.mjs           # 安装到项目级与用户级技能目录
├─ config.json           # 默认指向上一级 Lumen3D 项目
├─ scripts/
│  ├─ lumen3d.mjs        # CLI：types / build / check / trace / preview
│  └─ dsl.mjs            # DSL 解析、编译、校验
└─ references/
   ├─ elements.md        # 31 种元件与常见错误
   └─ patterns.md        # 7 个已验证光路模板
```

## 安装

在 Lumen3D 项目根目录执行：

```powershell
node lumen3d-skill\install.mjs
```

或：

```powershell
npm run install-skill
```

脚本会：

- 在 `<Lumen3D>/.dsh/skills/lumen3d-optics` 创建指向本文件夹的目录链接（Windows 为 junction，不复制文件）；
- 把本文件夹复制到 `<用户目录>/.dsh/skills/lumen3d-optics`，供其他工作区使用。

安装时会写入对应环境的 `simulatorRoot` 绝对路径。若把本文件夹移动到别处，设置环境变量 `LUMEN3D_HOME` 指向 Lumen3D 项目根目录，再运行安装。

## 使用

项目内短命令：

```powershell
.\lumen3d.cmd types prism
.\lumen3d.cmd build scenes\demo.lm3d -o scenes\demo.lumen3d.json
.\lumen3d.cmd trace scenes\demo.lumen3d.json
.\lumen3d.cmd preview scenes\demo.lumen3d.json
```

不依赖项目包装脚本时：

```powershell
node lumen3d-skill\scripts\lumen3d.mjs trace scenes\demo.lumen3d.json
```

在 DeepSeek 对话里直接说“用 Lumen3D 技能搭一个……”，agent 会读取 `SKILL.md` 并调用上面的脚本。

## 依赖

- Node.js 18+。
- Lumen3D 项目内有 `index.html`、`src/catalog.js`、`src/engine.js`。
- `trace` 需要项目已执行 `npm install`（用到 three.js）。
- `preview` 使用默认浏览器打开；Windows 下通过短重定向页保留 `#scene=` 片段。

## 说明

- 这个文件夹是**唯一的技能源**；项目内通过 `.dsh/skills/lumen3d-optics` 的链接加载，用户级则安装一份副本。
- 修改本文件夹后重新运行 `install.mjs` 即可安装到用户级；项目内链接始终指向最新内容。
- 技能不读 1 MB 的 `index.html`，参数按需查询，因此对话 token 消耗远低于直接生成完整场景 JSON。
