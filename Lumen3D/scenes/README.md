# 示例场景

每个 `.lm3d` 是技能用的紧凑源文件，旁边的 `.lumen3d.json` 是编译产物，可直接用应用「打开」载入。

| 文件 | 内容 | 追迹结果 |
|---|---|---|
| `michelson.lm3d` | 迈克尔逊干涉仪，两臂返回光在 +X 口合束 | 42 hits，rms 0.72 cm |
| `telescope.lm3d` | 开普勒望远镜，物镜 f=12、目镜 f=4、间距 16 cm | 52 hits，rms 0.55 cm |
| `spectrometer.lm3d` | 棱镜光谱仪，白光 380–780 nm 展开 | 290 hits，光谱覆盖 380–780 nm |
| [`inverted-microscope/`](inverted-microscope/README.md) | 完整倒置荧光显微系统：671 nm 激发 + 780 nm 收集 | 120 hits，仅 780 nm，RMS 0 cm |

重新编译或预览：

```powershell
.\lumen3d.cmd build scenes\michelson.lm3d -o scenes\michelson.lumen3d.json
.\lumen3d.cmd trace scenes\michelson.lumen3d.json
.\lumen3d.cmd preview scenes\michelson.lumen3d.json
```

`preview` 会打开浏览器并载入场景；也可以直接双击 `index.html`，再用「打开」选择 `.lumen3d.json`。
