"""Create a versioned WebODM plugin ZIP after building the frontend."""
from pathlib import Path
import json
import sys
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parent
version = json.loads((root / 'manifest.json').read_text(encoding='utf-8'))['version']
output = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else root.parent / 'releases' / f'preflight-check-{version}.zip'
files = ['__init__.py', 'plugin.py', 'geoid.py', 'manifest.json', 'README.md',
         'licenses/EXIFR-LICENSE.txt',
         'public/package.json', 'public/webpack.config.js', 'public/core.js',
         'public/scan.js', 'public/geoid.js', 'public/preflight.js', 'public/preflight.css',
         'public/build/preflight.js']
missing = [name for name in files if not (root / name).is_file()]
if missing:
    raise SystemExit('Build or license files missing: ' + ', '.join(missing))
output.parent.mkdir(parents=True, exist_ok=True)
with ZipFile(output, 'x', ZIP_DEFLATED) as archive:
    for name in files:
        archive.write(root / name, Path('preflight-check') / name)
with ZipFile(output) as archive:
    if archive.testzip() is not None:
        raise SystemExit('ZIP integrity check failed.')
print(f'{output}: {len(files)} files, {output.stat().st_size} bytes')
