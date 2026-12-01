"""Package only the explicit extension build outputs, then verify the ZIP."""
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parent.parent
dist = root / 'dist'
manifest = json.loads((dist / 'manifest.json').read_text(encoding='utf-8'))
package = json.loads((root / 'package.json').read_text(encoding='utf-8'))
assert manifest['version'] == package['version']
assert manifest['manifest_version'] == 3
assert 'host_permissions' not in manifest, 'Do not ship the test manifest'
expected = {path.relative_to(root / 'public').as_posix() for path in (root / 'public').rglob('*') if path.is_file()}
expected |= {f'{entry}.js{suffix}' for entry in ('background', 'options', 'popup', 'reader', 'content') for suffix in ('', '.map')}
expected |= {'pdf.worker.mjs', 'PDFJS-LICENSE'}
for folder in ('cmaps', 'standard_fonts'):
    expected |= {f'{folder}/{path.relative_to(root / "node_modules/pdfjs-dist" / folder).as_posix()}' for path in (root / 'node_modules/pdfjs-dist' / folder).rglob('*') if path.is_file()}
expected |= {f'wasm/{name}' for name in ('jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js', 'LICENSE_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG')}
actual = {path.relative_to(dist).as_posix() for path in dist.rglob('*') if path.is_file()}
assert actual == expected, f'Build contents differ: missing={expected - actual}, unexpected={actual - expected}'
assert not any(path.is_symlink() for path in dist.rglob('*'))
output = root / 'deliverables'
output.mkdir(exist_ok=True)
archive = output / f'FaithfulTranslate-{manifest["version"]}.zip'
with ZipFile(archive, 'w', ZIP_DEFLATED) as bundle:
    for name in sorted(expected):
        bundle.write(dist / name, name)
with ZipFile(archive) as bundle:
    assert bundle.testzip() is None
    assert set(bundle.namelist()) == expected
    assert all(bundle.read(name) == (dist / name).read_bytes() for name in expected)
report = {'file': archive.name, 'version': manifest['version'], 'files': len(expected), 'bytes': archive.stat().st_size, 'sha256': hashlib.sha256(archive.read_bytes()).hexdigest(), 'verified': True}
(output / 'package.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
print(json.dumps(report, indent=2))
