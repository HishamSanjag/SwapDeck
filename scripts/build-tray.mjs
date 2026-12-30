// Builds the app that shows the icon next to the clock and puts it in bin/, where the package takes it from.
// Windows only for now. Needs Rust: https://rustup.rs
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const cargo = readFileSync(join(root, 'tray', 'Cargo.toml'), 'utf8');
if (!cargo.includes(`\nversion = "${version}"`)) throw new Error(`Set the version in tray/Cargo.toml to ${version} too.`);
if (process.platform !== 'win32') throw new Error('The icon is built on Windows.');

execFileSync('cargo', ['build', '--release', '--locked'], { cwd: join(root, 'tray'), stdio: 'inherit' });
mkdirSync(join(root, 'bin'), { recursive: true });
const program = join(root, 'bin', 'swapdeck-tray.exe');
copyFileSync(join(root, 'tray', 'target', 'release', 'swapdeck-tray.exe'), program);
writeFileSync(join(root, 'bin', 'THIRD-PARTY-LICENSES.txt'), licenses());
console.log(`Built ${program} (${(statSync(program).size / 1024 / 1024).toFixed(1)} MB)`);

/** The license texts of everything that is part of the program. */
function licenses() {
  const args = ['metadata', '--format-version', '1', '--locked', '--filter-platform', 'x86_64-pc-windows-msvc'];
  const { packages, resolve: graph } = JSON.parse(execFileSync('cargo', args, { cwd: join(root, 'tray'), encoding: 'utf8', maxBuffer: 1 << 28 }));
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const used = new Set();
  const visit = (id) => {
    if (used.has(id)) return;
    used.add(id);
    for (const dep of nodes.get(id).deps) if (dep.dep_kinds.some((k) => k.kind === null)) visit(dep.pkg);
  };
  visit(graph.root);
  used.delete(graph.root);
  const byText = new Map();
  for (const pkg of packages.filter((p) => used.has(p.id))) {
    const dir = dirname(pkg.manifest_path);
    const files = readdirSync(dir).filter((name) => /^(licen[cs]e|copying|notice|unlicense)/i.test(name) && statSync(join(dir, name)).isFile());
    const text = files.sort().map((name) => readFileSync(join(dir, name), 'utf8').replaceAll('\r', '').trim()).join('\n\n');
    const key = text || `License: ${pkg.license ?? 'see the source'}. ${pkg.repository ?? ''}`;
    byText.set(key, [...(byText.get(key) ?? []), `${pkg.name} ${pkg.version} (${pkg.license})`]);
  }
  const rule = '='.repeat(80);
  return `swapdeck-tray.exe contains the following open source software.\n\n${[...byText].map(([text, names]) => `${rule}\n${names.join('\n')}\n${rule}\n\n${text}\n`).join('\n')}`;
}
