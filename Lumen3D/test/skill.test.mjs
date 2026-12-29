import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirToEuler, parseDSL, compileScene } from '../.dsh/skills/lumen3d-optics/scripts/dsl.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { TOOLS, resolveType } = await import(pathToFileURL(path.join(root, 'src', 'catalog.js')).href);
const catalog = { TOOLS, resolveType };
const compile = text => compileScene(parseDSL(text, catalog), catalog);

console.log('Lumen3D skill DSL tests');

const e = dirToEuler([1, 0, 1]);
assert.ok(Math.abs(e[1] - 45) < 1e-6, '45° mirror normal maps to ry=45');

const michelson = compile(fs.readFileSync(path.join(root, 'scenes', 'michelson.lm3d'), 'utf8'));
assert.equal(michelson.errors.length, 0, michelson.errors.map(e => e.message).join('; '));
assert.equal(michelson.scene.objects.length, 5);
assert.deepEqual(michelson.scene.objects.map(o => o.type), ['source-beam', 'splitter', 'mirror-plane', 'mirror-plane', 'detector']);
assert.ok(Math.abs(michelson.scene.objects[1].ry - 45) < 1e-6);

const twoCoord = compile('beam "x" 2,-3 dir=0,0,1');
assert.deepEqual(twoCoord.scene.objects[0].y, 4.35);
assert.equal(twoCoord.scene.objects[0].x, 2);
assert.equal(twoCoord.scene.objects[0].z, -3);

const quoted = compile('lens-ideal "物镜 f=12" 0,-8 f=12');
assert.equal(quoted.errors.length, 0);
assert.equal(quoted.scene.objects[0].name, '物镜 f=12');

const bad = compile('beam "x" 0,-2 specturm=white');
assert.ok(bad.errors.some(e => e.message.includes('spectrum')), 'suggests the correct parameter');

const dm = compile('dichroic "dm" 0,0 wl=532');
assert.equal(dm.scene.objects[0].type, 'splitter');
assert.equal(dm.scene.objects[0].params.dichroic, true);

const prism = compile('prism "p" 0,0 thick=7');
assert.equal(prism.errors.length, 0);
assert.equal(prism.scene.objects[0].params.height, 7);

console.log('  ✓ orientation, 2-coordinate positions, quoted names, suggestions, dichroic, prism thickness');
console.log('8 skill DSL tests passed.');
