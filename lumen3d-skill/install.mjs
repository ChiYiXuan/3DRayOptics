#!/usr/bin/env node
/* Install the portable Lumen3D skill folder.
 *
 *   node lumen3d-skill/install.mjs
 *
 * Project-level: a directory link to this folder, so there is only one copy.
 * User-level:   a copy with an absolute simulatorRoot for use in other workspaces.
 *
 * Set LUMEN3D_HOME to the simulator root if this folder is moved elsewhere.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = path.dirname(fileURLToPath(import.meta.url));
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
const skillName = 'lumen3d-optics';

function readRelativeRoot() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(source, 'config.json'), 'utf8'));
    return cfg.simulatorRoot || '..';
  } catch {
    return '..';
  }
}

function looksLikeSimulator(dir) {
  return ['src/catalog.js', 'src/engine.js', 'index.html'].every(rel => fs.existsSync(path.join(dir, rel)));
}

function findSimulatorRoot() {
  if (process.env.LUMEN3D_HOME) {
    const envRoot = path.resolve(process.env.LUMEN3D_HOME);
    if (looksLikeSimulator(envRoot)) return envRoot;
  }
  const configured = path.resolve(source, readRelativeRoot());
  if (looksLikeSimulator(configured)) return configured;
  let dir = path.resolve(source);
  for (let i = 0; i < 6; i++) {
    if (looksLikeSimulator(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function removeEntry(dest) {
  const st = fs.lstatSync(dest, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isSymbolicLink()) fs.unlinkSync(dest);
  else fs.rmSync(dest, { recursive: true, force: true });
}

function writeConfig(dest, simulatorRoot) {
  const config = simulatorRoot ? { simulatorRoot } : { simulatorRoot: readRelativeRoot() };
  fs.writeFileSync(path.join(dest, 'config.json'), JSON.stringify(config, null, 2) + '\n', 'utf8');
}

function linkProjectSkill(dest, simulatorRoot) {
  if (path.resolve(dest) === path.resolve(source)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  removeEntry(dest);
  try {
    fs.symlinkSync(source, dest, process.platform === 'win32' ? 'junction' : 'dir');
    console.log(`Linked -> ${dest}`);
  } catch (e) {
    fs.cpSync(source, dest, { recursive: true });
    writeConfig(dest, simulatorRoot);
    console.warn(`Link failed (${e.code}); copied instead -> ${dest}`);
  }
}

function copyUserSkill(dest, simulatorRoot) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  removeEntry(dest);
  fs.cpSync(source, dest, { recursive: true });
  writeConfig(dest, simulatorRoot);
  console.log(`Installed -> ${dest}`);
}

const simulatorRoot = findSimulatorRoot();
if (!simulatorRoot) {
  console.warn('Warning: Lumen3D simulator root not found.');
  console.warn('Set LUMEN3D_HOME or edit config.json before using build/trace/preview.');
}

if (simulatorRoot) {
  linkProjectSkill(path.join(simulatorRoot, '.dsh', 'skills', skillName), simulatorRoot);
}
copyUserSkill(path.join(dshHome, 'skills', skillName), simulatorRoot);

console.log(`Skill source: ${source}`);
console.log(`Simulator root: ${simulatorRoot || '(not found)'}`);
console.log('Project-level entry is a link; edit only lumen3d-skill/ and re-run if needed.');
