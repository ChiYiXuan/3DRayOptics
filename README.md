# Lumen3D

**Lumen3D** is a portable, drag-and-drop 3D geometric ray optics studio. It supports real-time ray tracing through mirrors, lenses, prisms, beam splitters, diffraction gratings, apertures and detectors in a full 3D scene.

![Lumen3D AI interface](Lumen3D-AI/docs/screenshot.png)

## Repository layout

| Directory | Purpose |
|---|---|
| [`Lumen3D/`](Lumen3D/README.md) | Core simulator. Offline, single-file, no online AI or network requests. |
| [`Lumen3D-AI/`](Lumen3D-AI/README.md) | AI-enabled edition with an in-page optical assistant. Bring your own API key. |
| [`lumen3d-skill/`](lumen3d-skill/SKILL.md) | Separate DeepSeek Harness skill for building and validating optical scenes from natural language. |
| [`lumen3d.cmd`](lumen3d.cmd) / [`lumen3d.sh`](lumen3d.sh) | Convenience wrappers for the skill CLI. |

## Highlights

- Interactive 3D camera, drag-and-drop components, translate and rotate gizmos.
- Single ray, collimated beam, broadband beam, point source and cone source.
- Rectangular or circular plane mirrors; spherical, parabolic and ideal mirrors; silver reflective surfaces.
- Spherical, aspherical, cylindrical and ideal lenses; ball lenses, prisms, GRIN rods and freeform glass.
- Plate or cube beam splitters, dichroic mirrors, gratings, apertures and blockers.
- Single-sided detector screens with live heat maps, centroid, RMS radius and power statistics.
- High-density spectral scans, quasi-continuous spectrum approximation and CSV export.
- Real-time parameter sweeps: rotation about world/local axes or a reference-plane axis, forward, bounce or continuous loops, with pause and automatic pose restore.
- Component groups with absolute world axes or a reference component's local axes.
- Temporary ghost mode: keep a component visible as a translucent annotation while excluding it from tracing.
- Collapsible component library and multi-selection in the layer list.
- Optical bench, presets, local file save/open, undo/redo and PNG export.

## Quick start

Requirements: Node.js 18+ for building and development. The built single-file applications can be opened directly in a modern WebGL2 browser without Node.js.

### Lumen3D core

```bash
cd Lumen3D
npm install
npm test
npm run build
npm start
```

Open `http://127.0.0.1:8787` or open [`Lumen3D/index.html`](Lumen3D/index.html) directly. The core application is fully offline and contains no API key or online AI.

### Lumen3D-AI

```bash
cd Lumen3D-AI
npm install
npm test
npm run build
npm start
```

Open the local URL printed by `npm start`. The AI assistant is in the lower-left of the interface.

## Using the AI assistant with your own API key

Lumen3D-AI is **bring-your-own-key**. No API key is bundled with this repository, and the AI assistant has no service-side proxy included.

1. Open the AI assistant panel in `Lumen3D-AI`.
2. Open its model settings (the settings/sliders control in the assistant panel).
3. Enter:
   - **API key**: your own provider key.
   - **Endpoint**: an OpenAI-compatible chat-completions endpoint.
   - **Model**: a tool-calling model supported by that provider.
4. Save the settings and start a conversation.

### Default DeepSeek configuration

| Field | Value |
|---|---|
| Endpoint | `https://api.deepseek.com/chat/completions` |
| Model | `deepseek-chat` |
| API key | Your own key from the DeepSeek platform |

Create or manage a key in the provider's API-key console, then enter it in the assistant settings. The key is stored only in this browser's `localStorage` (`lumen3d.ai.v1`) and is not included in scene files or the repository.

### Other API providers

Use any OpenAI-compatible chat-completions endpoint that supports streaming responses and function/tool calling. Enter its endpoint, model name and key in the same settings panel. The endpoint must allow cross-origin browser requests (CORS) from the page's origin. If the provider does not allow browser CORS, use a small server-side proxy and point the endpoint field at that proxy.

The model is restricted to scene tools: read scene, query component catalog, add/update/remove/clear components, and trace the current scene. It has no tool for reading project files or running system commands.

### AI key security

**Never put an API key in a public GitHub repository, a static JavaScript file, a screenshot or a public web page.** A key in a browser build can be extracted by anyone.

For a public multi-user deployment:

1. Do not put the provider key in `index.html` or any asset.
2. Put the key in a server-side environment variable.
3. Expose a backend proxy with authentication, rate limits, daily budgets, timeouts and request auditing.
4. Point the assistant's endpoint setting at your proxy.

To remove a locally stored key, clear the assistant settings or clear site data for the page. If a key was ever exposed, revoke and rotate it immediately; deleting a file alone is not enough.

See [SECURITY.md](SECURITY.md) for the full policy.

## Skill CLI

The skill is independent of the in-page AI assistant. From the repository root:

```powershell
.\lumen3d.cmd root
.\lumen3d.cmd types prism
.\lumen3d.cmd build Lumen3D\scenes\michelson.lm3d -o Lumen3D\scenes\michelson.lumen3d.json
.\lumen3d.cmd trace Lumen3D\scenes\michelson.lumen3d.json
.\lumen3d.cmd preview Lumen3D\scenes\michelson.lumen3d.json
```

On Linux/macOS use `./lumen3d.sh`. The skill resolves the simulator at `Lumen3D/`; set `LUMEN3D_HOME` to override.

The skill converts a compact scene DSL into a validated Lumen3D JSON scene, traces it headlessly and produces a `#scene=` preview URL. It is intended for DeepSeek Harness and other agents that can read `lumen3d-skill/SKILL.md`.

## Development and tests

Each application has its own `package.json`, build script and tests. Both use esbuild and Three.js and produce a single self-contained HTML file plus a copy in `dist/`.

```bash
cd Lumen3D       # or Lumen3D-AI
npm install
npm test
npm run build
```

- Core + skill suite: 65 tests (28 engine, 19 beam/tracing, 10 lens, 8 skill DSL).
- AI edition: 57 tests (28 engine, 19 beam/tracing, 10 lens).

There are no runtime dependencies on CDNs or remote services in the core application. The AI edition makes network requests only after the user configures an API endpoint and sends a message.

## Documentation

- [Contributing](CONTRIBUTING.md)
- [Security policy](SECURITY.md)
- [Lumen3D core README](Lumen3D/README.md)
- [Lumen3D-AI README](Lumen3D-AI/README.md)
- [Third-party notices](Lumen3D/THIRD_PARTY_NOTICES.md)

## License

MIT License. See [LICENSE](LICENSE).

Third-party components retain their own licenses; see the notices in the application directories.
