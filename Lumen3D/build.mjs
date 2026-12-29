import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, 'src');

async function main() {
  const template = await readFile(path.join(src, 'index.template.html'), 'utf8');
  const css = await readFile(path.join(src, 'style.css'), 'utf8');
  const workerBuild = await build({
    entryPoints: [path.join(src, 'spectrum-worker.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome100', 'edge100', 'safari16', 'firefox100'],
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'silent',
  });
  const workerCode = workerBuild.outputFiles[0].text;
  const scanWorkerBuild = await build({
    entryPoints: [path.join(src, 'scan-worker.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome100', 'edge100', 'safari16', 'firefox100'],
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'silent',
  });
  const scanWorkerCode = scanWorkerBuild.outputFiles[0].text;
  const result = await build({
    entryPoints: [path.join(src, 'main.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['chrome100', 'edge100', 'safari16', 'firefox100'],
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'silent',
    define: {
      __SPECTRUM_WORKER_SOURCE__: JSON.stringify(workerCode),
      __SCAN_WORKER_SOURCE__: JSON.stringify(scanWorkerCode),
    },
  });
  const js = result.outputFiles[0].text;
  if (js.includes('</script')) {
    throw new Error('Bundled JavaScript contains a closing script tag.');
  }
  let html = template.replace('/*__CSS__*/', () => css);
  html = html.replace('/*__JS__*/', () => js);
  html = html.replace('<title>', '<meta name="generator" content="Lumen3D 1.0" />\n  <title>');
  await writeFile(path.join(root, 'index.html'), html, 'utf8');
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'Lumen3D.html'), html, 'utf8');
  const kb = (Buffer.byteLength(html) / 1024).toFixed(0);
  console.log(`Built index.html and dist/Lumen3D.html — ${kb} KB single file.`);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
