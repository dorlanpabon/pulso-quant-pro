import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');
const srcDir = path.join(root, 'src');
const outDir = path.join(root, 'public', 'vendor');

const SHARED_MODULES = [
  'fees.js',
  'indicators.js',
  'legends.js',
  'strategies.js',
  'backtest.js',
  'ai-brain.js',
  'forward-benchmark.js',
  'autonomous-omega.js',
  'rebound.js',
  'flash.js'
];

await fs.mkdir(outDir, { recursive: true });
for (const file of SHARED_MODULES) {
  await fs.copyFile(path.join(srcDir, file), path.join(outDir, file));
}
console.log(`Cloud vendor bundle actualizado (${SHARED_MODULES.length} módulos en public/vendor/).`);
