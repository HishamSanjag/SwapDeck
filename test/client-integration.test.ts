import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CcswapClient } from '../src/core/ccswapClient.ts';
import type { CliExecResult, CliRunOptions, CliRunner } from '../src/core/cliRunner.ts';
import { NodeCliRunner } from '../src/core/cliRunner.ts';
import { UnsupportedSchemaError } from '../src/core/parser.ts';
import type { DetectedBinary } from '../src/core/types.ts';

const fakeScript = join(import.meta.dirname, 'fakeCli', 'fake-ccswap.mjs');

class FakeScriptRunner implements CliRunner {
  private readonly nodeRunner = new NodeCliRunner();
  private readonly mode: string;
  private readonly logPath: string;

  constructor(mode: string, logPath: string) {
    this.mode = mode;
    this.logPath = logPath;
  }

  run(_binaryPath: string, args: string[], options?: CliRunOptions): Promise<CliExecResult> {
    return this.nodeRunner.run(process.execPath, [fakeScript, ...args], {
      ...options,
      env: {
        ...options?.env,
        FAKE_CCSWAP_MODE: this.mode,
        FAKE_CCSWAP_LOG: this.logPath,
      },
    });
  }
}

const fakeBinary: DetectedBinary = {
  path: fakeScript,
  kind: 'ccswap',
  isLegacyBinary: false,
  source: 'configured',
};

test('CcswapClient integration against fake CLI (v1.9, partial error, stdin token, win-upgrade, v2.0)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ccswap-test-'));
  const logPath = join(dir, 'calls.jsonl');
  try {
    // 1. v1.9 full flow + stdin token isolation
    const clientV19 = new CcswapClient({ runner: new FakeScriptRunner('v1.9', logPath), platform: 'win32' });
    const report = await clientV19.probe(fakeBinary, true);
    assert.equal(report.tier, 'tested');
    assert.equal(report.capabilities.history, true);

    const list = await clientV19.list(fakeBinary);
    assert.equal(list.providers.length, 3);

    const secretToken = 'sk-ant-oat01-TEST_SECRET_VALUE_123456';
    await clientV19.addTokenAccount(fakeBinary, secretToken, { slot: 3 });

    const calls = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { args: string[]; stdin: string });
    const tokenCall = calls.find((c) => c.args[0] === 'add-token');
    assert.ok(tokenCall);
    assert.equal(tokenCall.args.includes(secretToken), false);
    assert.equal(tokenCall.args[1], '-');
    assert.equal(tokenCall.stdin.trim(), secretToken);

    // 2. Partial provider error (exit 1 still yields healthy providers)
    const clientPartial = new CcswapClient({ runner: new FakeScriptRunner('v1.9-partial', logPath), platform: 'win32' });
    const partialList = await clientPartial.list(fakeBinary);
    assert.equal(partialList.partialError, true);
    assert.equal(partialList.providers[0].accounts.length, 1);

    // 3. Windows upgrade plan parses allowlisted command
    const clientWin = new CcswapClient({ runner: new FakeScriptRunner('win-upgrade', logPath), platform: 'win32' });
    const winReport = await clientWin.probe(fakeBinary, true);
    const plan = await clientWin.planUpdate(fakeBinary, winReport);
    assert.equal(plan.canRunDirectly, true);
    assert.equal(plan.displayCommand, 'uv tool upgrade ccswap');

    // 4. Breaking v2.0 schema fails loudly and updates compatibility tier
    const clientV2 = new CcswapClient({ runner: new FakeScriptRunner('v2.0-breaking', logPath), platform: 'win32' });
    await assert.rejects(() => clientV2.list(fakeBinary), UnsupportedSchemaError);
    const postReport = await clientV2.probe(fakeBinary, false);
    assert.equal(postReport.tier, 'unsupported-schema');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
