import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyCompatibilityTier,
  losesRenewedLogins,
  compareVersions,
  isNewerVersion,
  parseVersion,
  parseVersionOutput,
} from '../src/core/version.ts';

test('parseVersion handles standard releases and PEP 440 pre-releases', () => {
  const v1 = parseVersion('1.9.1');
  const v2 = parseVersion('1.10.0b1');
  const v3 = parseVersion('1.10.0');
  assert.ok(v1 && v2 && v3);
  assert.equal(compareVersions(v1, v2), -1);
  assert.equal(compareVersions(v2, v3), -1);
  assert.equal(compareVersions(parseVersion('1.9.0')!, parseVersion('1.9')!), 0);
});

test('parseVersionOutput extracts version from CLI banners', () => {
  const legacy = parseVersionOutput('claude-swap 1.7.0\n');
  assert.equal(legacy.versionRaw, 'claude-swap 1.7.0');
  assert.deepEqual(legacy.parsed?.release, [1, 7]);

  const modern = parseVersionOutput('ccswap 1.9.1');
  assert.deepEqual(modern.parsed?.release, [1, 9, 1]);

  const unknown = parseVersionOutput('');
  assert.equal(unknown.parsed, null);
});

test('isNewerVersion suppresses pre-release for final release users', () => {
  assert.equal(isNewerVersion('1.9.2', '1.9.1'), true);
  assert.equal(isNewerVersion('1.10.0b1', '1.9.1'), false);
  assert.equal(isNewerVersion('1.10.0b2', '1.10.0b1'), true);
});

test('classifyCompatibilityTier never guarantees unknown future versions', () => {
  assert.equal(classifyCompatibilityTier(parseVersion('1.7.0'), 'claude-swap', 1), 'legacy-compatible');
  assert.equal(classifyCompatibilityTier(parseVersion('1.8.5'), 'ccswap', 1), 'tested');
  assert.equal(classifyCompatibilityTier(parseVersion('1.9.1'), 'ccswap', 1), 'tested');
  assert.equal(classifyCompatibilityTier(parseVersion('1.10.0'), 'ccswap', 1), 'tested');
  assert.equal(classifyCompatibilityTier(parseVersion('1.11.1'), 'ccswap', 1), 'tested');
  assert.equal(classifyCompatibilityTier(parseVersion('1.15.0'), 'ccswap', 1), 'tested');
  assert.equal(classifyCompatibilityTier(parseVersion('1.16.0'), 'ccswap', 1), 'forward-unverified');
  assert.equal(classifyCompatibilityTier(parseVersion('2.0.0'), 'ccswap', 2), 'unsupported-schema');
  assert.equal(classifyCompatibilityTier(parseVersion('1.9.1'), 'ccswap', 2), 'unsupported-schema');
  assert.equal(classifyCompatibilityTier(null, 'ccswap', null), 'unknown');
});

test('ccswap before 1.15.0 is known to lose renewed logins', () => {
  assert.equal(losesRenewedLogins(parseVersion('1.14.0'), 'ccswap'), true);
  assert.equal(losesRenewedLogins(parseVersion('1.15.0'), 'ccswap'), false);
  assert.equal(losesRenewedLogins(parseVersion('1.7.0'), 'claude-swap'), false);
  assert.equal(losesRenewedLogins(null, 'ccswap'), false);
});
