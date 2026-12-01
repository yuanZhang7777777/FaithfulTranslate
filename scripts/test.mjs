import { build } from 'esbuild';
import { readdir, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
const files = (await readdir('tests')).filter(name => name.endsWith('.test.ts'));
if (!files.length) throw new Error('No tests found');
await mkdir('.test-build', { recursive: true });
await build({ entryPoints: files.map(name => `tests/${name}`), bundle: true, outdir: '.test-build', platform: 'node', format: 'esm', target: 'node22', outExtension: { '.js': '.mjs' } });
const result = spawnSync(process.execPath, ['--test', ...files.map(name => `.test-build/${name.replace(/\.ts$/, '.mjs')}`)], { stdio: 'inherit' });
process.exit(result.status ?? 1);
