// Builds public/ailander.exe as a Node single-executable application (SEA).
// Run on Windows:  node public\.ailander\build-exe.mjs
// The exe runs cli.mjs from next to itself, so profiles and assets stay plain files in the repo.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') { console.error('Run this on Windows: SEA embeds the local node.exe.'); process.exit(1); }
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '..', 'ailander.exe');
const shim = path.join(here, 'sea-entry.cjs');
fs.writeFileSync(shim, `
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cli = path.join(path.dirname(process.execPath), '.ailander', 'cli.mjs');
process.argv.splice(1, 0, cli);
import(pathToFileURL(cli).href);
`);
const cfg = path.join(here, 'sea-config.json');
fs.writeFileSync(cfg, JSON.stringify({ main: shim, output: path.join(here, 'sea.blob'), disableExperimentalSEAWarning: true }));
execFileSync(process.execPath, ['--experimental-sea-config', cfg], { stdio: 'inherit' });
fs.copyFileSync(process.execPath, out);
execFileSync('npx', ['--yes', 'postject', out, 'NODE_SEA_BLOB', path.join(here, 'sea.blob'),
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], { stdio: 'inherit', shell: true });
for (const f of [shim, cfg, path.join(here, 'sea.blob')]) fs.rmSync(f, { force: true });
console.log('Built', out);
