import { build } from 'esbuild';
import { cp, mkdir } from 'node:fs/promises';
await mkdir('dist', { recursive: true });
await cp('public', 'dist', { recursive: true });
await build({
  entryPoints: ['src/background.ts', 'src/options.ts', 'src/popup.ts', 'src/reader.ts'],
  bundle: true, outdir: 'dist', format: 'esm', target: 'chrome154', sourcemap: true,
});
await build({ entryPoints: ['src/content.ts'], bundle: true, outdir: 'dist', format: 'iife', target: 'chrome154', sourcemap: true });
await cp('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', 'dist/pdf.worker.mjs');
await cp('node_modules/pdfjs-dist/cmaps', 'dist/cmaps', { recursive: true });
await cp('node_modules/pdfjs-dist/standard_fonts', 'dist/standard_fonts', { recursive: true });
await mkdir('dist/wasm', { recursive: true });
for (const name of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG']) {
  await cp(`node_modules/pdfjs-dist/wasm/${name}`, `dist/wasm/${name}`);
}
await cp('node_modules/pdfjs-dist/LICENSE', 'dist/PDFJS-LICENSE');
console.log('Built dist/ — load this directory as an unpacked extension.');
