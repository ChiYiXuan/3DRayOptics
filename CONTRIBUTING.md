# Contributing

## Requirements

- Node.js 18+
- npm
- Windows, Linux or macOS
- A modern WebGL2 browser (Chrome, Edge, Firefox or Safari)

## Development

Core application:

```bash
cd Lumen3D
npm install
npm run build
npm test
```

AI edition:

```bash
cd Lumen3D-AI
npm install
npm run build
npm test
```

`npm run build` updates `index.html` and `dist/Lumen3D.html`. Before committing, make sure tests pass and the generated files contain no local paths or credentials.

## Conventions

- Keep the single-file build working; do not turn runtime dependencies into CDN requests.
- Reuse existing CSS variables and the Obsidian Lime theme for UI changes.
- Optical tracing or parameter changes should include or update regression tests in `test/`.
- Never commit `node_modules`, temporary screenshots, `.probe` files, local configuration, API keys or deployment keys.
- AI changes should keep the model restricted to scene tools; do not add filesystem or system-command tools.
- When changing the skill, update `lumen3d-skill/scripts/dsl.mjs` and `Lumen3D/test/skill.test.mjs` together.

## Pull requests

Please describe:

1. What changed and why it is needed.
2. Which tests were run.
3. Whether existing scenes remain compatible.
4. Any security-boundary impact (network, API key, file access).

Do not paste keys or private server addresses into a PR description.
