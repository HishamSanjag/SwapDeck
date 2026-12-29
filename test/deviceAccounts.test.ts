import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CcswapClient } from '../src/core/ccswapClient.ts';
import { ClaudeLoginReader, claudeStoreSignature, listClaudeRecords } from '../src/core/deviceAccounts.ts';
import type { DetectedBinary } from '../src/core/types.ts';

test('reads each Claude login once, and only again after something changed', async () => {
  const home = mkdtempSync(join(tmpdir(), 'swapdeck-reader-'));
  const env = { platform: 'win32' as const, homeDir: home, env: {} };
  const root = join(home, '.claude-swap-backup');
  const account = (number: number, email: string, refreshToken = `r-${number}`) => ({
    number, email, organizationUuid: 'org', credentials: { claudeAiOauth: { accessToken: 'a', refreshToken } }, config: {},
  });
  let exports: string[] = [];
  let wiped = false;
  const client = new CcswapClient({
    platform: 'win32',
    runner: {
      async run(_bin, args) {
        exports.push(args.join(' '));
        const only = args.includes('--account') ? Number(args.at(-1)) : null;
        // ccswap stops at the first account without a login.
        if (wiped && only !== 2) return { exitCode: 1, stdout: '', stderr: 'Error: failed to read live credentials for active account', timedOut: false };
        const all = [account(1, 'one@x.dev'), account(2, 'two@x.dev')];
        return { exitCode: 0, stdout: JSON.stringify({ version: 1, accounts: all.filter((a) => only === null || a.number === only) }), stderr: '', timedOut: false };
      },
    },
  });
  const binary: DetectedBinary = { path: 'ccswap', kind: 'ccswap', isLegacyBinary: false, source: 'path' };
  try {
    assert.equal(listClaudeRecords(env), null, 'ccswap was never used here');
    mkdirSync(join(root, 'credentials'), { recursive: true });
    writeFileSync(join(root, 'sequence.json'), JSON.stringify({
      accounts: {
        '1': { email: 'one@x.dev', organizationUuid: 'org', alias: 'work', disabled: true },
        '2': { email: 'two@x.dev', organizationUuid: 'org' },
        '3': { email: 'key@x.dev', kind: 'api_key' },
      },
    }));
    assert.deepEqual(listClaudeRecords(env)?.map((r) => [r.number, r.key, r.alias, r.disabled]), [[1, 'one@x.dev|org', 'work', true], [2, 'two@x.dev|org', undefined, false]]);

    const reader = new ClaudeLoginReader(client, env);
    const status = (number: number) => ({ active: number === 1, refusedAt: null });
    const first = await reader.read(binary, status);
    assert.deepEqual(first?.map((l) => [l.number, l.active, Boolean(l.entry)]), [[1, true, true], [2, false, true]]);
    await reader.read(binary, status);
    assert.equal(exports.length, 1);

    const before = claudeStoreSignature(env);
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', '.credentials.json'), '{}');
    assert.notEqual(claudeStoreSignature(env), before);
    wiped = true;
    exports = [];
    const after = await reader.read(binary, status);
    assert.deepEqual(after?.map((l) => [l.number, Boolean(l.entry)]), [[1, false], [2, true]], 'the others are still read');
    assert.equal(exports.length, 3);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
