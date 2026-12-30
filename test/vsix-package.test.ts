import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const rootDir = join(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as {
  name: string;
  version: string;
  publisher: string;
  engines: { vscode: string };
};
const vsixPath = join(rootDir, 'release', `${pkg.name}-${pkg.version}.vsix`);

test('packaged VSIX is valid ZIP with OPC metadata, required runtime files, and no dev files', () => {
  assert.equal(existsSync(vsixPath), true, `Expected VSIX at ${vsixPath}`);
  assert.ok(statSync(vsixPath).size > 0, 'VSIX must be non-empty');

  const pyScript = `
import json, sys, zipfile, xml.etree.ElementTree as ET

vsix_path = sys.argv[1]
with zipfile.ZipFile(vsix_path, 'r') as zf:
    bad = zf.testzip()
    if bad is not None:
        raise RuntimeError(f'CRC error on {bad}')
    names = zf.namelist()
    ct_xml = zf.read('[Content_Types].xml').decode('utf-8')
    mf_xml = zf.read('extension.vsixmanifest').decode('utf-8')
    ET.fromstring(ct_xml)
    root = ET.fromstring(mf_xml)
    ns = {'v': 'http://schemas.microsoft.com/developer/vsx-schema/2011'}
    ident = root.find('.//v:Identity', ns)
    props = {p.attrib['Id']: p.attrib['Value'] for p in root.findall('.//v:Property', ns)}
    print(json.dumps({
        'names': names,
        'identity': ident.attrib if ident is not None else None,
        'engine': props.get('Microsoft.VisualStudio.Code.Engine'),
    }))
`;

  const raw = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', pyScript, vsixPath], { encoding: 'utf8' });
  const result = JSON.parse(raw) as {
    names: string[];
    identity: { Id: string; Version: string; Publisher: string } | null;
    engine: string | null;
  };

  // Must use forward slashes only.
  for (const name of result.names) {
    assert.equal(name.includes('\\'), false, `Unexpected backslash in entry: ${name}`);
  }

  // Verify manifest identity matches package.json.
  assert.equal(result.identity?.Id, pkg.name);
  assert.equal(result.identity?.Version, pkg.version);
  assert.equal(result.identity?.Publisher, pkg.publisher);
  assert.equal(result.engine, pkg.engines.vscode);

  // Verify required entries exist.
  const nameSet = new Set(result.names);
  for (const required of [
    '[Content_Types].xml',
    'extension.vsixmanifest',
    'extension/package.json',
    'extension/dist/extension.js',
    'extension/media/sidebar.css',
    'extension/media/sidebar.js',
    'extension/media/icons.js',
    'extension/media/whats-new.js',
    'extension/media/settings-text.js',
    'extension/media/tray-options.js',
    'extension/resources/ccswap-icon.svg',
    'extension/resources/icon.png',
    'extension/COMPATIBILITY.md',
    'extension/GUIDE.md',
  ]) {
    assert.equal(nameSet.has(required), true, `Missing required VSIX entry: ${required}`);
  }

  // vsce normalizes filenames, while the offline packager preserves them.
  assert.ok(nameSet.has('extension/README.md') || nameSet.has('extension/readme.md'));
  assert.ok(nameSet.has('extension/LICENSE') || nameSet.has('extension/LICENSE.txt'));

  // Verify dev-only/forbidden paths are excluded.
  for (const name of result.names) {
    assert.equal(name.startsWith('extension/.github/'), false, `Workflow leaked: ${name}`);
    assert.equal(name.startsWith('extension/src/'), false, `Dev file leaked: ${name}`);
    assert.equal(name.startsWith('extension/test/'), false, `Dev file leaked: ${name}`);
    assert.equal(name.startsWith('extension/scripts/'), false, `Dev file leaked: ${name}`);
    assert.equal(name.startsWith('extension/node_modules/'), false, `node_modules leaked: ${name}`);
    assert.equal(name.startsWith('extension/.vscode/'), false, `.vscode leaked: ${name}`);
  }
});

test('only the Windows package has the app for the icon next to the clock', (t) => {
  const list = (file: string): string[] =>
    JSON.parse(execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', 'import json, sys, zipfile; print(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist()))', file], { encoding: 'utf8' })) as string[];
  const app = 'extension/bin/swapdeck-tray.exe';
  assert.equal(list(vsixPath).some((name) => name.startsWith('extension/bin/') || name.startsWith('extension/tray/')), false);
  const windows = join(rootDir, 'release', `${pkg.name}-win32-x64-${pkg.version}.vsix`);
  if (!existsSync(windows)) return t.skip('not packed here');
  const names = list(windows);
  assert.deepEqual(names.filter((name) => name.startsWith('extension/bin/')).sort(), ['extension/bin/THIRD-PARTY-LICENSES.txt', app]);
  assert.deepEqual(names.filter((name) => !name.startsWith('extension/bin/')).sort(), list(vsixPath).sort());
});
