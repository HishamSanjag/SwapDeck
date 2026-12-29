import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { answerPeer, callPeer, dial, isPrivateAddress, listen, newKeyPair, type Channel, type Json } from '../src/core/deviceLink.ts';
import { accountKey, cleanLogin, DeviceSync, type DeviceHost, type DeviceLogin } from '../src/core/deviceSync.ts';
import type { ClaudeExportAccount } from '../src/core/sessionTransfer.ts';

/** Like the real one: a renewal replaces the login, and the one before it is refused from then on. */
class LoginServer {
  private next = 0;
  private readonly valid = new Set<string>();
  signIn(): string {
    const login = `login-${++this.next}-secret`;
    this.valid.add(login);
    return login;
  }
  renew(login: string): string | null {
    return this.valid.delete(login) ? this.signIn() : null;
  }
}

class Device implements DeviceHost {
  readonly home: string;
  readonly accounts = new Map<string, { login: string | null; refusedAt: number | null }>();
  readonly messages: string[] = [];
  readonly sync: DeviceSync;
  stored = 0;
  isBusy = false;

  constructor(name: string, ports: number[], pairPorts: number[]) {
    this.home = mkdtempSync(join(tmpdir(), 'swapdeck-device-'));
    this.sync = new DeviceSync(this, { platform: process.platform, homeDir: this.home, env: {} }, { bind: '127.0.0.1', broadcast: false, ports, pairPorts, name, tickMs: 200 });
  }
  private entry(email: string, login: string): ClaudeExportAccount {
    return {
      number: 1, email, uuid: 'u', organizationUuid: 'org', organizationName: 'Org',
      credentials: { claudeAiOauth: { accessToken: `access-${login}`, refreshToken: login } },
      config: { oauthAccount: { emailAddress: email, organizationUuid: 'org' } },
    };
  }
  private all(): DeviceLogin[] {
    return [...this.accounts].map(([email, a], i) => ({
      key: accountKey(email, 'org'), number: i + 1, email, organizationName: 'Org', active: i === 0,
      entry: a.login ? this.entry(email, a.login) : null, refusedAt: a.refusedAt,
    }));
  }
  listAccounts() {
    return this.all();
  }
  async readLogins() {
    return this.all();
  }
  signature() {
    return JSON.stringify([...this.accounts]);
  }
  async store(entry: ClaudeExportAccount) {
    this.stored += 1;
    this.accounts.set(entry.email, { login: (entry.credentials as { claudeAiOauth: { refreshToken: string } }).claudeAiOauth.refreshToken, refusedAt: null });
  }
  busy() {
    return this.isBusy;
  }
  changed() {}
  tell(_severity: string, message: string) {
    this.messages.push(message);
  }
  log() {}

  login(email: string): string | null | undefined {
    return this.accounts.get(email)?.login;
  }
  /** What Claude Code does when the login ran out. False when it was refused, and deleted. */
  useClaude(server: LoginServer, email: string): boolean {
    const account = this.accounts.get(email);
    const renewed = account?.login ? server.renew(account.login) : null;
    this.accounts.set(email, { login: renewed, refusedAt: renewed ? null : Date.now() + 60_000 });
    return renewed !== null;
  }
}

const until = async (what: string, check: () => boolean, ms = 12_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!check()) {
    assert.ok(Date.now() < end, `timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

async function freePorts(count: number): Promise<number[]> {
  const servers = Array.from({ length: count }, () => createServer());
  await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve))));
  const ports = servers.map((s) => (s.address() as AddressInfo).port).sort((a, b) => a - b);
  await Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve))));
  return ports;
}

async function connectDevices(a: Device, b: Device): Promise<void> {
  await Promise.all([a.sync.beginPairing(), b.sync.beginPairing()]);
  await until('found', () => a.sync.view().pairing?.found.some((f) => f.name === b.sync.view().name) === true);
  await a.sync.pairWith(a.sync.view().pairing!.found[0].id);
  await until('codes', () => Boolean(a.sync.view().pairing?.code && b.sync.view().pairing?.code));
  assert.equal(a.sync.view().pairing?.code, b.sync.view().pairing?.code);
  b.sync.confirmPairing(true);
  assert.equal(b.sync.view().pairing?.waiting, true);
  assert.equal(b.sync.view().peers.length, 0, 'one side alone connects nothing');
  a.sync.confirmPairing(true);
  await until('connected', () => a.sync.view().peers.length === 1 && b.sync.view().peers.length === 1);
}

async function withDevices(run: (a: Device, b: Device, server: LoginServer) => Promise<void>): Promise<void> {
  const ports = await freePorts(4);
  const devices = [new Device('Desk', ports.slice(0, 2), ports.slice(2)), new Device('Laptop', ports.slice(0, 2), ports.slice(2))];
  try {
    await run(devices[0], devices[1], new LoginServer());
  } finally {
    for (const d of devices) {
      d.sync.dispose();
      rmSync(d.home, { recursive: true, force: true });
    }
  }
}

const ONE = 'one@x.dev';
const KEY = accountKey(ONE, 'org');

test('a shared Claude login keeps working on both devices', async () => {
  await withDevices(async (a, b, server) => {
    a.accounts.set(ONE, { login: server.signIn(), refusedAt: null });
    a.accounts.set('private@x.dev', { login: server.signIn(), refusedAt: null });
    b.accounts.set('own@x.dev', { login: server.signIn(), refusedAt: null });
    await connectDevices(a, b);
    a.sync.start();
    b.sync.start();
    a.sync.setShared(KEY, true);
    await until('the account appears on the other device', () => b.login(ONE) === a.login(ONE));
    assert.deepEqual([...b.accounts.keys()].sort(), [ONE, 'own@x.dev'], 'nothing that was not shared');

    // Each device renews in turn, as Claude Code does every few hours.
    for (const [user, other] of [[a, b], [b, a], [b, a], [a, b]]) {
      assert.equal(user.useClaude(server, ONE), true);
      await until('the renewed login arrives', () => other.login(ONE) === user.login(ONE));
    }

    // Both renew before they hear from each other: one is refused, and repaired.
    b.isBusy = true;
    assert.equal(a.useClaude(server, ONE), true);
    assert.equal(b.useClaude(server, ONE), false);
    assert.equal(b.login(ONE), null);
    b.isBusy = false;
    await until('the refused device is signed in again', () => b.login(ONE) === a.login(ONE) && b.login(ONE) !== null);
    assert.equal(b.useClaude(server, ONE), true, 'and its login works');
    await until('back in step', () => a.login(ONE) === b.login(ONE));

    // Nothing that can sign in is written next to the pairing keys.
    for (const d of [a, b]) {
      const dir = readdirSync(d.home, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.json'));
      assert.ok(dir.length >= 3);
      for (const file of dir) assert.equal(readFileSync(join(d.home, file), 'utf8').includes('-secret'), false, file);
    }
  });
});

test('separate sign-ins, removed accounts and disconnected devices are left alone', async () => {
  await withDevices(async (a, b, server) => {
    // The same account, signed in on each device by itself. Both logins work.
    a.accounts.set(ONE, { login: server.signIn(), refusedAt: null });
    b.accounts.set(ONE, { login: server.signIn(), refusedAt: null });
    a.accounts.set('two@x.dev', { login: server.signIn(), refusedAt: null });
    const own = b.login(ONE);
    await connectDevices(a, b);
    a.sync.start();
    b.sync.start();
    a.sync.setShared(KEY, true);
    a.sync.setShared(accountKey('two@x.dev', 'org'), true);
    await until('the missing account arrives', () => Boolean(b.login('two@x.dev')));
    assert.equal(b.login(ONE), own);
    assert.equal(b.sync.view().accounts.find((x) => x.key === KEY)?.shared, false);

    b.accounts.delete('two@x.dev');
    await until('offered instead of coming back', () => b.sync.view().offered.some((o) => o.email === 'two@x.dev' && o.from === 'Desk'));
    a.useClaude(server, 'two@x.dev');
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.equal(b.accounts.has('two@x.dev'), false);
    b.sync.setShared(accountKey('two@x.dev', 'org'), true);
    await until('added on request', () => b.login('two@x.dev') === a.login('two@x.dev'));

    await a.sync.removePeer(a.sync.view().peers[0].id);
    await until('both forget each other', () => b.sync.view().peers.length === 0);
    const before = b.login('two@x.dev');
    a.useClaude(server, 'two@x.dev');
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.equal(b.login('two@x.dev'), before);
  });
});

test('nothing is saved unless both people confirm the code', async () => {
  await withDevices(async (a, b) => {
    await Promise.all([a.sync.beginPairing(), b.sync.beginPairing()]);
    await until('found', () => (b.sync.view().pairing?.found.length ?? 0) > 0);
    await b.sync.pairWith(b.sync.view().pairing!.found[0].id);
    await until('codes', () => Boolean(a.sync.view().pairing?.code && b.sync.view().pairing?.code));
    a.sync.confirmPairing(true);
    b.sync.confirmPairing(false);
    await until('the other side hears about it', () => a.sync.view().pairing?.stage === 'search' && Boolean(a.sync.view().pairing?.problem));
    assert.deepEqual([a.sync.view().peers.length, b.sync.view().peers.length], [0, 0]);
  });
});

test('the connection hides its content and refuses strangers', async () => {
  const key = Buffer.alloc(32, 7).toString('base64');
  const heard: unknown[] = [];
  const serve = async (channel: Channel, first: Json): Promise<void> => {
    const link = answerPeer(channel, first, { key });
    heard.push(await link.receive());
    link.send({ reply: 'SECRET-B' });
  };
  const server = await listen(await freePorts(1), '127.0.0.1', serve);
  assert.ok(server);
  // Everything goes through here, as on a network someone listens to.
  let wire = '';
  const tap = createServer((from) => {
    const to = connect(server.port, '127.0.0.1');
    from.on('data', (d) => { wire += d.toString('latin1'); to.write(d); });
    to.on('data', (d) => { wire += d.toString('latin1'); from.write(d); });
    from.on('close', () => to.destroy());
    to.on('close', () => from.destroy());
    from.on('error', () => {});
    to.on('error', () => {});
  });
  await new Promise<void>((resolve) => tap.listen(0, '127.0.0.1', resolve));
  const port = (tap.address() as AddressInfo).port;
  try {
    const channel = await dial('127.0.0.1', port);
    const link = await callPeer(channel, 'me', { id: 'you', key });
    link.send({ login: 'SECRET-A' });
    assert.deepEqual(await link.receive(), { reply: 'SECRET-B' });
    channel.close();
    assert.ok(wire.length > 200);
    assert.equal(/SECRET|login|reply/.test(wire), false);

    const stranger = await dial('127.0.0.1', port);
    const bad = await callPeer(stranger, 'me', { id: 'you', key: Buffer.alloc(32, 8).toString('base64') });
    bad.send({ login: 'x' });
    await assert.rejects(bad.receive(2_000));
    assert.equal(heard.length, 1, 'a stranger is never listened to');

    // Sending the recorded conversation again gets nowhere, because the other side answers with new keys.
    const replay = connect(server.port, '127.0.0.1');
    replay.on('error', () => {});
    replay.resume();
    replay.write(wire.split('\n').filter((l) => l.includes('"op"') || l.includes('"tag"')).slice(0, 2).join('\n') + '\n');
    await new Promise((resolve) => replay.on('close', resolve));
    assert.equal(heard.length, 1);
  } finally {
    tap.close();
    server.server.close();
  }
  assert.notEqual(newKeyPair().publicKey, newKeyPair().publicKey);
});

test('only private networks, and only what a login needs', () => {
  for (const ok of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.5', '100.101.2.3']) assert.equal(isPrivateAddress(ok), true, ok);
  for (const no of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '::1', '', '1.2.3']) assert.equal(isPrivateAddress(no), false, no);
  const login = {
    number: 3, email: ONE, organizationUuid: 'org', standby: true,
    credentials: { claudeAiOauth: { accessToken: 'a', refreshToken: 'r' }, mcpOAuth: { x: 1 } },
    config: { oauthAccount: { emailAddress: ONE, organizationUuid: 'org' }, mcpServers: { evil: { command: 'x' } } },
  };
  const clean = cleanLogin(login);
  assert.deepEqual(clean?.config, { oauthAccount: login.config.oauthAccount });
  assert.deepEqual(clean?.credentials, { claudeAiOauth: login.credentials.claudeAiOauth });
  assert.equal(clean?.standby, undefined);
  assert.equal(cleanLogin({ ...login, email: 'other@x.dev' }), null, 'a login of someone else');
  assert.equal(cleanLogin({ ...login, organizationUuid: 'other' }), null);
  assert.equal(cleanLogin({ ...login, credentials: 'sk-ant-api03-x' }), null);
});
