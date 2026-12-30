// Packs SwapDeck for Windows, with the icon next to the clock. The package for other systems leaves it out.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
for (const name of ['swapdeck-tray.exe', 'THIRD-PARTY-LICENSES.txt']) {
  if (!existsSync(join(root, 'bin', name))) throw new Error(`bin/${name} is missing. Run npm run build:tray on Windows first.`);
}
const temp = mkdtempSync(join(tmpdir(), 'swapdeck-package-'));
try {
  const ignore = readFileSync(join(root, '.vscodeignore'), 'utf8').split(/\r?\n/);
  if (!ignore.includes('bin/**')) throw new Error('.vscodeignore should leave out bin/**.');
  writeFileSync(join(temp, 'ignore'), ignore.filter((line) => line !== 'bin/**').join('\n'));
  mkdirSync(join(root, 'release'), { recursive: true });
  const vsce = join(root, 'node_modules', '@vscode', 'vsce', 'vsce');
  execFileSync(process.execPath, [vsce, 'package', '--no-dependencies', '--target', 'win32-x64', '--ignoreFile', join(temp, 'ignore'), '--out', 'release'], { cwd: root, stdio: 'inherit' });
} finally {
  rmSync(temp, { recursive: true, force: true });
}
