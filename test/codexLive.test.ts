import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { CodexLiveLink, renewCodexLoginFile } from '../src/core/codexLive.ts';

// Stands in for `codex app-server`: same line protocol, no account and no network.
const ENGINE = `
let account = 'old'; let buffer = '';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
process.stdin.on('data', (d) => { buffer += d; let i; while ((i = buffer.indexOf('\\n')) >= 0) {
  const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
  if (m.method === 'account/login/start') {
    if (m.params.accessToken === 'refused') { out({ id: m.id, error: { message: 'no' } }); continue; }
    account = m.params.chatgptAccountId; out({ id: m.id, result: { type: m.params.type } }); out({ method: 'account/updated', params: {} });
  } else if (m.method === 'who') out({ id: m.id, result: account });
  else if (m.method === 'turn') { out({ method: 'turn/started', params: { threadId: 't' } }); setTimeout(() => out({ method: 'turn/completed', params: { threadId: 't', pad: 'x'.repeat(200000) } }), 150); }
  else if (m.method === 'expire') out({ id: 77, method: 'account/chatgptAuthTokens/refresh', params: { reason: 'unauthorized' } });
  else if (m.id === 77) out({ method: 'answered', params: m.result ?? m.error });
} });`;

function setup(renewed: { accessToken: string; accountId: string } | null = null) {
  const child = spawn(process.execPath, ['-e', ENGINE, 'app-server'], { stdio: ['pipe', 'pipe', 'inherit'] });
  // The extension reads the same output through a pipe and must miss nothing.
  const seen: Array<Record<string, any>> = [];
  const parser = new PassThrough();
  let text = '';
  parser.on('data', (chunk) => {
    text += chunk;
    const lines = text.split('\n');
    text = lines.pop() ?? '';
    for (const line of lines) seen.push(JSON.parse(line));
  });
  child.stdout.pipe(parser);
  const link = new CodexLiveLink({
    handles: () => (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles(),
    isEngine: (file) => file === process.execPath,
    renewLogin: async () => renewed,
    log: () => {},
    replyTimeoutMs: 3_000,
  });
  const until = async (check: () => unknown) => {
    for (let i = 0; i < 200 && !check(); i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.ok(check());
  };
  const send = (message: unknown) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const who = async () => {
    const id = `ext:${seen.length}-${Math.random()}`;
    send({ id, method: 'who' });
    await until(() => seen.find((m) => m.id === id));
    return seen.find((m) => m.id === id)?.result;
  };
  return { child, link, seen, send, until, who };
}

test('a running engine is moved to another account, after its reply ends', async () => {
  const s = setup();
  try {
    assert.equal(s.link.attach(), true);
    assert.equal(await s.link.follow({ accessToken: 'at', accountId: 'one' }), 'switched');
    assert.equal(await s.who(), 'one');

    s.send({ method: 'turn' });
    await s.until(() => s.link.busy);
    const moving = s.link.follow({ accessToken: 'at', accountId: 'two' });
    assert.equal(await s.who(), 'one', 'a reply being written keeps its account');
    assert.equal(await moving, 'switched');
    assert.equal(await s.who(), 'two');

    assert.equal(await s.link.follow({ accessToken: 'refused', accountId: 'three' }), 'failed');
    assert.equal(await s.who(), 'two');
    assert.equal(s.seen.find((m) => m.method === 'turn/completed')?.params.pad.length, 200_000);
  } finally {
    s.child.kill();
  }
});

test('the engine gets a renewed login when it asks, or a clear refusal', async () => {
  for (const renewed of [{ accessToken: 'fresh', accountId: 'one' }, null]) {
    const s = setup(renewed);
    try {
      s.link.attach();
      s.send({ method: 'expire' });
      await s.until(() => s.seen.find((m) => m.method === 'answered'));
      const answer = s.seen.find((m) => m.method === 'answered')?.params;
      if (renewed) assert.equal(answer.accessToken, 'fresh');
      else assert.match(answer.message, /Sign in again/);
    } finally {
      s.child.kill();
    }
  }
});

test('no engine, or one that stopped, means no live switch', async () => {
  const s = setup();
  s.link.attach();
  s.child.kill();
  await new Promise((resolve) => s.child.once('exit', resolve));
  assert.equal(await s.link.follow({ accessToken: 'at', accountId: 'one' }), 'failed');
  assert.equal(await renewCodexLoginFile('/no/such/codex'), false);
});
