import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  detectPackageManager,
  discoverAiTools,
  discoverBackendBinary,
  discoverBinary,
  isForeignOsPath,
} from '../src/core/binaryDiscovery.ts';
import { buildCompatibilityGaps, detectCapabilitiesFromHelp } from '../src/core/capabilities.ts';
import { HELP_V1_10_CCSWAP, HELP_V1_7_LEGACY, HELP_V1_9_FULL } from './fixtures/help-outputs.ts';

test('detectCapabilitiesFromHelp accurately differentiates legacy 1.7 vs full 1.9', () => {
  const legacyCaps = detectCapabilitiesFromHelp(HELP_V1_7_LEGACY);
  assert.equal(legacyCaps.list, true);
  assert.equal(legacyCaps.usableFirstFlag, true);
  assert.equal(legacyCaps.standby, false);
  assert.equal(legacyCaps.history, false);
  assert.equal(legacyCaps.relogin, false);
  assert.equal(legacyCaps.codex, false);
  assert.equal(legacyCaps.threshold, true);
  assert.equal(legacyCaps.priority, true);
  assert.equal(legacyCaps.map, true);
  assert.equal(legacyCaps.desktop, true);
  assert.equal(legacyCaps.tokens, true);
  assert.equal(legacyCaps.exportImport, false);
  assert.deepEqual(legacyCaps.switchStrategies, ['best', 'next-available']);

  const modernCaps = detectCapabilitiesFromHelp(HELP_V1_9_FULL);
  assert.equal(modernCaps.standby, true);
  assert.equal(modernCaps.history, true);
  assert.equal(modernCaps.relogin, true);
  assert.equal(modernCaps.codex, true);
  assert.equal(modernCaps.agy, true);
  assert.equal(modernCaps.opencodeUltra, true);
  assert.equal(modernCaps.sortFlag, true);
  assert.equal(modernCaps.tokens, false);
  assert.deepEqual(modernCaps.switchStrategies, ['best', 'next-available', 'consume-first']);
});

test('detectCapabilitiesFromHelp ignores prose in options for ccswap 1.10.0', () => {
  const caps = detectCapabilitiesFromHelp(HELP_V1_10_CCSWAP);
  assert.equal(caps.tokens, false);
  assert.equal(caps.threshold, false);
  assert.equal(caps.priority, false);
  assert.equal(caps.desktop, false);

  assert.equal(caps.history, true);
  assert.equal(caps.standby, true);
  assert.equal(caps.map, true);
  assert.equal(caps.rc, true);
  assert.equal(caps.codex, true);
  assert.equal(caps.agy, true);
  assert.equal(caps.opencodeUltra, true);
  assert.equal(caps.relogin, true);
  assert.equal(caps.exportImport, true);
});

test('buildCompatibilityGaps reports legacy and Windows self-upgrade gaps honestly', () => {
  const legacyCaps = detectCapabilitiesFromHelp(HELP_V1_7_LEGACY);
  const gaps = buildCompatibilityGaps(
    { path: 'C:\\bin\\claude-swap.exe', kind: 'claude-swap', isLegacyBinary: true, source: 'path' },
    'legacy-compatible',
    legacyCaps,
    'win32',
  );
  const ids = gaps.map((g) => g.id);
  assert.ok(ids.includes('interactive-auth'));
  assert.ok(ids.includes('credential-safety-exclusions'));
  assert.ok(ids.includes('windows-self-upgrade'));
  assert.ok(ids.includes('legacy-feature-gaps'));

  const modernCaps = detectCapabilitiesFromHelp(HELP_V1_9_FULL);
  const modernGaps = buildCompatibilityGaps(
    { path: 'C:\\bin\\ccswap.exe', kind: 'ccswap', isLegacyBinary: false, source: 'path' },
    'tested',
    modernCaps,
    'win32',
  );
  assert.ok(modernGaps.map((g) => g.id).includes('windows-agy-native'));
});

test('discoverBinary prioritizes ccswap over legacy claude-swap and respects configuredPath', () => {
  const files = new Set(['C:\\tools\\claude-swap.exe', 'C:\\tools\\ccswap.exe', 'C:\\custom\\mycli.exe']);
  const detected = discoverBinary({
    platform: 'win32',
    env: { PATH: 'C:\\tools' },
    homeDir: 'C:\\Users\\test',
    existsSync: (p) => files.has(p),
  });
  assert.equal(detected?.kind, 'ccswap');
  assert.equal(detected?.isLegacyBinary, false);

  const configured = discoverBinary({
    configuredPath: 'C:\\custom\\mycli.exe',
    platform: 'win32',
    existsSync: (p) => files.has(p),
  });
  assert.equal(configured?.source, 'configured');

  const ccOnly = discoverBackendBinary('ccswap', {
    platform: 'win32',
    env: { PATH: 'C:\\tools' },
    homeDir: 'C:\\Users\\test',
    existsSync: (p) => files.has(p),
  });
  assert.equal(ccOnly?.kind, 'ccswap');

  const cswapOnly = discoverBackendBinary('claude-swap', {
    platform: 'win32',
    env: { PATH: 'C:\\tools' },
    homeDir: 'C:\\Users\\test',
    existsSync: (p) => files.has(p),
  });
  assert.equal(cswapOnly?.kind, 'claude-swap');

  const pkgFiles = new Set(['C:\\Users\\test\\AppData\\Local\\hermes\\bin\\uv.exe']);
  const pm = detectPackageManager({
    platform: 'win32',
    env: { PATH: 'C:\\tools', LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' },
    homeDir: 'C:\\Users\\test',
    existsSync: (p) => pkgFiles.has(p),
  });
  assert.equal(pm?.kind, 'uv');
});

test('discoverBinary ignores foreign-OS configuredPath and discoverAiTools finds claude/codex', () => {
  assert.equal(isForeignOsPath('C:\\Users\\hisha\\.local\\bin\\ccswap.exe', 'linux'), true);
  assert.equal(isForeignOsPath('/usr/local/bin/ccswap', 'win32'), true);
  assert.equal(isForeignOsPath('/usr/local/bin/ccswap', 'linux'), false);

  const linuxFiles = new Set(['/home/dev/.local/bin/ccswap', '/home/dev/.local/bin/claude']);
  const linuxExists = (p: string): boolean => linuxFiles.has(p);
  const detectedOnLinux = discoverBinary({
    configuredPath: 'C:\\Users\\hisha\\.local\\bin\\ccswap.exe',
    platform: 'linux',
    homeDir: '/home/dev',
    env: { PATH: '' },
    existsSync: linuxExists,
  });
  assert.equal(detectedOnLinux?.path, '/home/dev/.local/bin/ccswap');

  const tools = discoverAiTools({
    platform: 'linux',
    homeDir: '/home/dev',
    env: { PATH: '' },
    existsSync: linuxExists,
  });
  const claude = tools.find((t) => t.id === 'claude');
  const codex = tools.find((t) => t.id === 'codex');
  assert.equal(claude?.installed, true);
  assert.equal(codex?.installed, false);
});

test('discoverBinary splits POSIX PATH independently of the host OS', () => {
  const result = discoverBinary({
    platform: 'linux',
    env: { PATH: '/usr/bin:/custom/bin' },
    homeDir: '/home/dev',
    existsSync: (p) => p === '/custom/bin/ccswap',
  });
  assert.equal(result?.path, '/custom/bin/ccswap');
  assert.equal(result?.source, 'path');
});

test('the sidebar only checks capabilities the host really sends', () => {
  const root = join(import.meta.dirname, '..');
  const ui = readFileSync(join(root, 'media', 'sidebar.js'), 'utf8');
  const types = readFileSync(join(root, 'src', 'core', 'types.ts'), 'utf8');
  const fieldsOf = (name: string): string[] => {
    const body = types.slice(types.indexOf(`export interface ${name} {`));
    return [...body.slice(0, body.indexOf('\n}')).matchAll(/^\s+(\w+)\??:/gm)].map((m) => m[1]);
  };
  const known = new Set([...fieldsOf('CliCapabilities'), ...fieldsOf('ProviderCapabilities')]);
  const used = [...ui.matchAll(/\b(?:caps|pCaps|capabilities)\??\.(\w+)/g)].map((m) => m[1]);
  assert.ok(used.length > 20);
  assert.deepEqual([...new Set(used)].filter((name) => !known.has(name)), []);
});
