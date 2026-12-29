import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:net';
import {
  answerPairing,
  answerPeer,
  Beacons,
  callPeer,
  DeviceRefused,
  dial,
  identify,
  listen,
  ownAddresses,
  startPairing,
  type Channel,
  type DeviceName,
  type Json,
  type PairingOffer,
  type SecureChannel,
} from './deviceLink.ts';
import { adopt, EMPTY_LINEAGE, loginFingerprint, observe, related, shouldTake, type Lineage, type Offer } from './loginLineage.ts';
import { atomicWritePrivateFile, resolveBackupRoot, type ClaudeExportAccount, type SessionStoreEnv } from './sessionTransfer.ts';
import type { DevicesState } from './types.ts';

/** A Claude account of this device. `entry` is null when Claude Code deleted its login. */
export interface DeviceLogin {
  key: string;
  number: number;
  email: string;
  organizationName: string;
  active: boolean;
  entry: ClaudeExportAccount | null;
  /** When the check began that found the login refused or deleted; null when it is fine. */
  refusedAt: number | null;
}

export interface DeviceHost {
  /** Accounts by name only; cheap. Null when they cannot be read now. */
  listAccounts(): Array<Pick<DeviceLogin, 'key' | 'email' | 'organizationName'>> | null;
  readLogins(fresh?: boolean): Promise<DeviceLogin[] | null>;
  /** Changes when a login on this device may have changed. */
  signature(): string;
  /** Stores a login, and signs in with it when the account is the one in use. */
  store(entry: ClaudeExportAccount, existing: DeviceLogin | undefined): Promise<void>;
  /** Accounts are being moved or changed by hand. */
  busy(): boolean;
  changed(): void;
  tell(severity: 'success' | 'warning', message: string): void;
  log(message: string): void;
}

interface Peer extends DeviceName {
  key: string;
  hosts: string[];
  port: number;
}

interface Settings extends DeviceName {
  peers: Peer[];
  shared: string[];
  /** Not taken from other devices any more: removed here, or switched off. */
  stopped: string[];
}

type PeerStatus = { seen: number; problem: string | null };
interface Status {
  peers: Record<string, PeerStatus>;
  /** Accounts other devices share that are not used here. */
  offered: Array<{ key: string; email: string; organizationName: string; from: string }>;
}

export interface DeviceSyncOptions {
  bind?: string;
  /** False leaves out network broadcasts. */
  broadcast?: boolean;
  ports?: number[];
  pairPorts?: number[];
  name?: string;
  tickMs?: number;
}

const TICK_MS = 2_000;
const ROUND_MS = 10_000;
const BEACON_MS = 30_000;
const SEEN_MS = 60_000;
const UNREACHABLE_MS = 30_000;
/** WSL cannot call Windows, so Windows has to ask it. */
const SAME_COMPUTER_ROUND_MS = 4_000;
const QUICK_RETRIES = 3;
const PAIR_TIMEOUT_MS = 5 * 60_000;
const RETRY_STORE_MS = 5 * 60_000;
const BEACON_PORT = 47_610;
const range = (from: number): number[] => [0, 1, 2, 3, 4].map((n) => from + n);
/** Windows passes its own localhost ports to WSL, so the two use different ones. */
const PORTS = { sync: [range(47_615), range(47_635)], pair: [range(47_620), range(47_640)] };

export const accountKey = (email: string, organizationUuid: string | undefined): string =>
  `${email.trim().toLowerCase()}|${organizationUuid ?? ''}`;

const strings = (value: unknown, max = 200): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length <= 400).slice(0, max) : [];
const text = (value: unknown, max = 320): string => (typeof value === 'string' ? value.slice(0, max) : '');
const asObject = (value: unknown): Json | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;

function readOffers(value: unknown): Offer[] {
  return (Array.isArray(value) ? value.slice(0, 200) : []).flatMap((item) => {
    const o = asObject(item);
    if (!o || !text(o.key) || !text(o.email)) return [];
    return [{
      key: text(o.key, 400),
      email: text(o.email),
      organizationName: text(o.organizationName),
      current: text(o.current) || null,
      replaced: strings(o.replaced),
      works: o.works === true,
    }];
  });
}

/** Keeps only what a login needs, so a paired device cannot place other settings here. */
export function cleanLogin(value: unknown): ClaudeExportAccount | null {
  const raw = asObject(value);
  const login = asObject(asObject(raw?.credentials)?.claudeAiOauth);
  const owner = asObject(asObject(raw?.config)?.oauthAccount);
  const email = text(raw?.email).trim();
  if (!raw || !login || !owner || !text(login.accessToken, 10_000) || !/^[^\s@]+@[^\s@]+$/.test(email)) return null;
  if (text(owner.emailAddress).toLowerCase() !== email.toLowerCase()) return null;
  const organizationUuid = text(raw.organizationUuid);
  if (organizationUuid && text(owner.organizationUuid) !== organizationUuid) return null;
  const number = Number(raw.number);
  return {
    number: Number.isInteger(number) && number > 0 && number < 1_000 ? number : 1,
    email,
    uuid: text(raw.uuid),
    organizationUuid,
    organizationName: text(raw.organizationName),
    ...(text(raw.alias) ? { alias: text(raw.alias) } : {}),
    credentials: { claudeAiOauth: login },
    config: { oauthAccount: owner },
  };
}

export function deviceName(env: Record<string, string | undefined> = process.env): string {
  const name = hostname().replace(/\.(local|lan|home)$/i, '') || 'This device';
  return env.WSL_DISTRO_NAME ? `${name} (WSL ${env.WSL_DISTRO_NAME})` : name;
}

/**
 * Keeps Claude logins working on several devices. Paired devices talk to each other directly.
 * One window of each device does it; the files below are shared with the others.
 */
export class DeviceSync {
  private readonly host: DeviceHost;
  private readonly dir: string;
  private readonly platform: NodeJS.Platform;
  private readonly options: Required<Pick<DeviceSyncOptions, 'bind' | 'broadcast' | 'ports' | 'pairPorts' | 'name' | 'tickMs'>>;
  private settings: Settings;
  private settingsStamp = '';
  private lineages: Record<string, Lineage> = {};
  private status: Status = { peers: {}, offered: [] };
  private statusSaved = 0;
  private readonly offers = new Map<string, Offer[]>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private server: { port: number; server: Server } | null = null;
  private beacons: Beacons | null = null;
  private nextListen = 0;
  private lastSignature = '';
  private lastRound = 0;
  private lastBeacon = 0;
  private readonly calling = new Set<string>();
  private readonly notBefore = new Map<string, number>();
  private readonly failures = new Map<string, number>();
  /** The login last found for each account, and since when. */
  private readonly since = new Map<string, { found: string | null; at: number }>();
  private readonly retryAfter = new Map<string, number>();
  /** Reading and storing logins, one at a time. */
  private work: Promise<unknown> = Promise.resolve();
  private pairing: {
    state: NonNullable<DevicesState['pairing']>;
    listener: { port: number; server: Server } | null;
    beacons: Beacons | null;
    timers: Array<ReturnType<typeof setInterval>>;
    offer: PairingOffer | null;
    channel: Channel | null;
    confirmed: boolean;
    theyConfirmed: boolean;
  } | null = null;
  private disposed = false;

  constructor(host: DeviceHost, env: SessionStoreEnv | undefined, options: DeviceSyncOptions = {}) {
    this.host = host;
    this.platform = env?.platform ?? process.platform;
    this.dir = join(resolveBackupRoot(env, true), 'swapdeck');
    const wsl = process.env.WSL_DISTRO_NAME ? 1 : 0;
    this.options = {
      bind: options.bind ?? '0.0.0.0',
      broadcast: options.broadcast ?? true,
      ports: options.ports ?? PORTS.sync[wsl],
      pairPorts: options.pairPorts ?? PORTS.pair[wsl],
      name: options.name ?? deviceName(),
      tickMs: options.tickMs ?? TICK_MS,
    };
    this.settings = { id: '', name: this.options.name, peers: [], shared: [], stopped: [] };
    this.loadSettings();
  }

  start(): void {
    if (this.timer || this.disposed) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs);
    this.timer.unref?.();
    void this.tick();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.cancelPairing();
    this.stopServing();
  }

  view(): DevicesState {
    this.loadSettings();
    if (!this.server) this.status = { ...this.status, ...this.readFile<Status>('status.json') };
    const accounts = this.host.listAccounts() ?? [];
    const here = new Set(accounts.map((a) => a.key));
    return {
      name: this.settings.name,
      accounts: accounts.map((a) => ({ ...a, shared: this.settings.shared.includes(a.key) })),
      peers: this.settings.peers.map(({ id, name }) => {
        const status = this.status.peers?.[id];
        return {
          id,
          name,
          lastSeen: status?.seen ? new Date(status.seen).toISOString() : null,
          connected: Boolean(status?.seen && !status.problem && Date.now() - status.seen < SEEN_MS),
          problem: status?.problem ?? null,
        };
      }),
      offered: (this.status.offered ?? []).filter((o) => !here.has(o.key) && this.settings.stopped.includes(o.key)),
      pairing: this.pairing?.state ?? null,
    };
  }

  setShared(key: string, shared: boolean): void {
    // One that is not here yet counts as shared once another device has sent it.
    const here = this.host.listAccounts()?.some((a) => a.key === key);
    this.change((s) => {
      s.shared = s.shared.filter((k) => k !== key);
      s.stopped = s.stopped.filter((k) => k !== key);
      if (!shared) s.stopped.push(key);
      else if (here) s.shared.push(key);
    });
    this.lastRound = 0;
  }

  async removePeer(id: string): Promise<void> {
    const peer = this.settings.peers.find((p) => p.id === id);
    if (!peer) return;
    this.change((s) => {
      s.peers = s.peers.filter((p) => p.id !== id);
    });
    try {
      const { channel, link } = await this.reach(peer);
      link.send({ type: 'bye' });
      await link.receive(3_000).catch(() => {});
      channel.close();
    } catch {
      // It finds out the next time it calls.
    }
  }

  // --- Pairing -------------------------------------------------------------------------------

  async beginPairing(): Promise<void> {
    if (this.pairing) return;
    const pairing: NonNullable<DeviceSync['pairing']> = {
      state: { stage: 'search', addresses: ownAddresses(), found: [], code: null, device: null, waiting: false, problem: null },
      listener: null,
      beacons: null,
      timers: [],
      offer: null,
      channel: null,
      confirmed: false,
      theyConfirmed: false,
    };
    this.pairing = pairing;
    this.host.changed();
    const own = this.own();
    const listener = await listen(this.options.pairPorts, this.options.bind, async (channel, first) => {
      if (first.op === 'who') {
        channel.send({ ...own });
        return;
      }
      if (first.op !== 'pair' || this.pairing !== pairing) return;
      if (pairing.channel) {
        channel.send({ error: 'busy' });
        return;
      }
      pairing.channel = channel;
      await this.finishPairing(pairing, answerPairing(channel, first, own));
    });
    if (this.pairing !== pairing) {
      listener?.server.close();
      return;
    }
    pairing.listener = listener;
    const seen = (device: DeviceName, address: string, port: number): void => {
      if (device.id === own.id || this.pairing !== pairing) return;
      const found = { ...device, address, port };
      const known = pairing.state.found.findIndex((f) => f.id === device.id);
      if (known >= 0 && pairing.state.found[known].name === device.name) return;
      pairing.state.found = [...pairing.state.found.filter((f) => f.id !== device.id), found];
      this.host.changed();
    };
    if (this.options.broadcast) {
      pairing.beacons = new Beacons(BEACON_PORT, (b, address) => {
        if (b.name) seen({ id: b.id, name: b.name }, address, b.port);
      });
    }
    const look = (): void => {
      if (listener) pairing.beacons?.send({ ...own, port: listener.port });
      // WSL and Windows on the same computer do not hear each other's broadcasts.
      for (const port of this.otherPorts('pair')) {
        void identify('127.0.0.1', port).then((device) => device && seen(device, '127.0.0.1', port));
      }
    };
    pairing.timers.push(setInterval(look, 2_000));
    pairing.timers.push(setTimeout(() => this.cancelPairing(), PAIR_TIMEOUT_MS));
    setTimeout(look, 200);
  }

  async pairWith(id: string): Promise<void> {
    const found = this.pairing?.state.found.find((f) => f.id === id);
    if (found) await this.pairAt(found.address, [found.port]);
  }

  /** `address` as typed: a name or IP address, with or without a port. */
  async pairWithAddress(address: string): Promise<void> {
    const [, host, port] = /^\s*([^\s:]+)(?::(\d+))?\s*$/.exec(address) ?? [];
    if (!host) {
      this.pairingProblem('That is not an address. Example: 192.168.1.20');
      return;
    }
    await this.pairAt(host, port ? [Number(port)] : PORTS.pair.flat());
  }

  confirmPairing(same: boolean): void {
    const pairing = this.pairing;
    if (!pairing?.offer || pairing.confirmed) return;
    if (!same) {
      this.cancelPairing();
      return;
    }
    pairing.confirmed = true;
    pairing.state.waiting = true;
    pairing.offer.link.send({ type: 'ok' });
    this.completePairing(pairing);
    this.host.changed();
  }

  cancelPairing(): void {
    const pairing = this.pairing;
    if (!pairing) return;
    this.pairing = null;
    for (const timer of pairing.timers) clearInterval(timer);
    pairing.listener?.server.close();
    pairing.beacons?.close();
    pairing.channel?.close();
    if (!this.disposed) this.host.changed();
  }

  private async pairAt(host: string, ports: number[]): Promise<void> {
    const pairing = this.pairing;
    if (!pairing || pairing.channel) return;
    pairing.state.problem = null;
    let channel: Channel | null = null;
    let problem = 'No device answered there. Press "Connect a device" on it too, and allow VS Code in its firewall.';
    for (const port of ports) {
      try {
        const device = await identify(host, port);
        if (!device || device.id === this.settings.id) continue;
        channel = await dial(host, port);
        break;
      } catch (err) {
        problem = err instanceof Error ? err.message : String(err);
      }
    }
    if (this.pairing !== pairing || pairing.channel) {
      channel?.close();
      return;
    }
    if (!channel) {
      this.pairingProblem(problem);
      return;
    }
    pairing.channel = channel;
    // Ends only when both people have answered.
    void this.finishPairing(pairing, startPairing(channel, this.own()));
  }

  private async finishPairing(pairing: NonNullable<DeviceSync['pairing']>, handshake: Promise<PairingOffer>): Promise<void> {
    try {
      const offer = await handshake;
      if (this.pairing !== pairing) return;
      pairing.offer = offer;
      pairing.state = { ...pairing.state, stage: 'code', code: offer.code, device: offer.device.name, waiting: false, problem: null };
      this.host.changed();
      const answer = await offer.link.receive(PAIR_TIMEOUT_MS);
      if (answer.type !== 'ok') throw new Error('Unexpected answer.');
      pairing.theyConfirmed = true;
      this.completePairing(pairing);
      // Leaves the connection open until this side is confirmed too.
      while (this.pairing === pairing) await new Promise((resolve) => setTimeout(resolve, 200));
    } catch (err) {
      if (this.pairing !== pairing) return;
      pairing.channel?.close();
      pairing.channel = null;
      pairing.offer = null;
      pairing.confirmed = false;
      pairing.theyConfirmed = false;
      pairing.state = { ...pairing.state, stage: 'search', code: null, device: null, waiting: false };
      this.pairingProblem(
        err instanceof DeviceRefused ? 'That device is already connecting to another one.' : 'The other device stopped connecting. Try again.',
      );
    }
  }

  private completePairing(pairing: NonNullable<DeviceSync['pairing']>): void {
    const { offer } = pairing;
    if (!offer || !pairing.confirmed || !pairing.theyConfirmed || this.pairing !== pairing) return;
    const peer: Peer = { ...offer.device, key: offer.key, hosts: [offer.address], port: 0 };
    this.change((s) => {
      s.peers = [...s.peers.filter((p) => p.id !== peer.id), peer];
    });
    this.host.tell('success', `Connected to ${peer.name}. Choose the accounts to share.`);
    this.cancelPairing();
    this.lastRound = 0;
    void this.tick();
  }

  private pairingProblem(problem: string): void {
    if (!this.pairing) return;
    this.pairing.state = { ...this.pairing.state, problem };
    this.host.changed();
  }

  /** Ports a second SwapDeck on this computer could have, without our own. */
  private otherPorts(kind: 'sync' | 'pair'): number[] {
    const own = kind === 'pair' ? this.options.pairPorts : this.options.ports;
    return [...new Set([...PORTS[kind].flat(), ...own])];
  }

  // --- Keeping logins up to date -------------------------------------------------------------

  private async tick(): Promise<void> {
    if (this.ticking || this.disposed) return;
    this.ticking = true;
    try {
      this.loadSettings();
      if (this.settings.peers.length === 0) {
        this.stopServing();
        return;
      }
      if (!this.server && !(await this.serve())) return;
      const now = Date.now();
      if (this.beacons && this.server && now - this.lastBeacon >= BEACON_MS) {
        this.lastBeacon = now;
        this.beacons.send({ id: this.settings.id, port: this.server.port });
      }
      const signature = this.host.signature();
      const every = this.settings.peers.some((p) => p.hosts[0]?.startsWith('127.')) ? SAME_COMPUTER_ROUND_MS : ROUND_MS;
      if (this.host.busy() || (signature === this.lastSignature && now - this.lastRound < every)) return;
      this.lastSignature = signature;
      this.lastRound = now;
      await this.round();
    } catch (err) {
      this.host.log(`Device sync: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.ticking = false;
    }
  }

  /** Asks every device what it has, and exchanges what either side needs. */
  async round(): Promise<void> {
    const offers = await this.ownOffers();
    if (offers) await Promise.all(this.settings.peers.map((peer) => this.syncWith(peer, offers)));
  }

  /** Only one window answers other devices. False while another one does. */
  private async serve(): Promise<boolean> {
    if (Date.now() < this.nextListen) return false;
    this.nextListen = Date.now() + ROUND_MS;
    const taken = async (ports: number[]): Promise<boolean> =>
      (await Promise.all(ports.map((port) => identify('127.0.0.1', port)))).some((there) => there?.id === this.settings.id);
    if (await taken(this.options.ports)) return false;
    const server = await listen(this.options.ports, this.options.bind, (channel, first) => this.answer(channel, first));
    if (!server) return false;
    // Two windows that start together both find nobody; the one with the later port gives way.
    if ((await taken(this.options.ports.filter((port) => port < server.port))) || this.disposed) {
      server.server.close();
      return false;
    }
    this.server = server;
    this.lineages = this.readFile<Record<string, Lineage>>('logins.json') ?? {};
    if (this.options.broadcast) {
      this.beacons = new Beacons(BEACON_PORT, (beacon, address) => this.heard(beacon.id, address, beacon.name ? 0 : beacon.port));
    }
    return true;
  }

  private stopServing(): void {
    this.server?.server.close();
    this.server = null;
    this.beacons?.close();
    this.beacons = null;
  }

  private heard(id: string, address: string, port: number): void {
    const peer = this.settings.peers.find((p) => p.id === id);
    if (peer) {
      this.notBefore.delete(id);
      this.failures.delete(id);
    }
    if (!peer || !address || (peer.hosts[0] === address && (!port || peer.port === port))) return;
    this.change((s) => {
      const saved = s.peers.find((p) => p.id === id);
      if (!saved) return;
      saved.hosts = [address, ...saved.hosts.filter((h) => h !== address)].slice(0, 5);
      if (port) saved.port = port;
    });
  }

  private async answer(channel: Channel, first: Json): Promise<void> {
    if (first.op === 'who') {
      // The name is only for people who are connecting a device.
      channel.send({ id: this.settings.id });
      return;
    }
    if (first.op !== 'sync') return;
    this.loadSettings();
    const peer = this.settings.peers.find((p) => p.id === first.from);
    if (!peer || first.to !== this.settings.id) {
      channel.send({ error: 'not-connected' });
      return;
    }
    const link = answerPeer(channel, first, peer);
    const hello = await link.receive();
    if (hello.type === 'bye') {
      this.change((s) => {
        s.peers = s.peers.filter((p) => p.id !== peer.id);
      });
      this.host.tell('warning', `${peer.name} disconnected from this device.`);
      link.send({});
      return;
    }
    this.heard(peer.id, channel.remoteAddress, Number(hello.port) || 0);
    const mine = await this.ownOffers();
    if (!mine) {
      link.send({ busy: true });
      return;
    }
    const theirs = readOffers(hello.offers);
    const want = await this.compare(peer, theirs);
    link.send({ offers: mine, want });
    const exchange = await link.receive(20_000);
    link.send({ logins: await this.loginsFor(strings(exchange.get)) });
    await this.take(peer, exchange.give, theirs);
  }

  private async syncWith(peer: Peer, mine: Offer[]): Promise<void> {
    if (this.calling.has(peer.id) || (this.notBefore.get(peer.id) ?? 0) > Date.now()) return;
    this.calling.add(peer.id);
    let channel: Channel | null = null;
    try {
      const reached = await this.reach(peer);
      channel = reached.channel;
      const { link } = reached;
      link.send({ type: 'offers', port: this.server?.port ?? 0, offers: mine });
      const answer = await link.receive(20_000);
      if (answer.busy === true) return;
      const theirs = readOffers(answer.offers);
      const want = await this.compare(peer, theirs);
      link.send({ get: want, give: await this.loginsFor(strings(answer.want)) });
      const { logins } = await link.receive(20_000);
      channel.close();
      await this.take(peer, logins, theirs);
    } catch (err) {
      const failures = (this.failures.get(peer.id) ?? 0) + 1;
      this.failures.set(peer.id, failures);
      // It may only just be starting.
      if (failures < QUICK_RETRIES) return;
      this.notBefore.set(peer.id, Date.now() + UNREACHABLE_MS);
      // A firewall may allow only one direction, and that is enough.
      if (Date.now() - (this.status.peers[peer.id]?.seen ?? 0) < SEEN_MS) return;
      this.note(
        peer.id,
        err instanceof DeviceRefused
          ? 'It no longer knows this device. Disconnect it here and connect it again.'
          : 'Cannot be reached. It may be off, on another network, or blocked by a firewall.',
      );
    } finally {
      channel?.close();
      this.calling.delete(peer.id);
    }
  }

  private async reach(peer: Peer): Promise<{ channel: Channel; link: SecureChannel }> {
    const call = async (host: string, port: number): Promise<{ channel: Channel; link: SecureChannel }> => {
      const channel = await dial(host, port);
      try {
        return { channel, link: await callPeer(channel, this.settings.id, peer) };
      } catch (err) {
        channel.close();
        throw err;
      }
    };
    let refused: unknown = null;
    for (const host of peer.hosts) {
      if (peer.port) {
        try {
          return await call(host, peer.port);
        } catch (err) {
          if (err instanceof DeviceRefused) refused = err;
        }
      }
      // Another port, or another device at the old address.
      const ports = await Promise.all(this.otherPorts('sync').map(async (port) => ((await identify(host, port))?.id === peer.id ? port : 0)));
      const port = ports.find(Boolean);
      if (!port) continue;
      this.heard(peer.id, host, port);
      return await call(host, port);
    }
    throw refused ?? new Error('Cannot be reached.');
  }

  /** What this device has to offer. Null while accounts are being changed or cannot be read. */
  private async ownOffers(): Promise<Offer[] | null> {
    const logins = await this.observeLogins();
    if (!logins) return null;
    return logins
      .filter((l) => this.settings.shared.includes(l.key))
      .map((l) => {
        const lineage = this.lineages[l.key] ?? EMPTY_LINEAGE;
        const current = loginFingerprint(l.entry?.credentials);
        return {
          key: l.key,
          email: l.email,
          organizationName: l.organizationName,
          current,
          replaced: lineage.replaced,
          works: current !== null && !lineage.refused.includes(current),
        };
      });
  }

  /** Reads the logins here and notes which one replaced which. */
  private observeLogins(): Promise<DeviceLogin[] | null> {
    return this.queue(async () => {
      if (this.host.busy()) return null;
      const logins = await this.host.readLogins();
      if (!logins) return null;
      let changed = false;
      for (const login of logins) {
        const before = this.lineages[login.key] ?? EMPTY_LINEAGE;
        const found = loginFingerprint(login.entry?.credentials);
        if (this.since.get(login.key)?.found !== found) this.since.set(login.key, { found, at: Date.now() });
        const after = observe(before, found, this.isRefused(login));
        if (after !== before) {
          this.lineages[login.key] = after;
          changed = true;
        }
      }
      if (changed) this.writeFile('logins.json', this.lineages);
      this.forgetRemoved(new Set(logins.map((l) => l.key)));
      return logins;
    });
  }

  /** An older check says nothing about a login that has been replaced since. */
  private isRefused(login: DeviceLogin): boolean {
    const since = this.since.get(login.key);
    return login.refusedAt !== null && since !== undefined && since.found === loginFingerprint(login.entry?.credentials) && login.refusedAt > since.at;
  }

  /** An account removed here must not come back from another device. */
  private forgetRemoved(here: Set<string>): void {
    const gone = this.settings.shared.filter((key) => !here.has(key) && this.lineages[key]);
    if (gone.length === 0) return;
    this.change((s) => {
      s.shared = s.shared.filter((key) => !gone.includes(key));
      s.stopped = [...new Set([...s.stopped, ...gone])];
    });
  }

  /** The accounts to ask `peer` for. */
  private async compare(peer: Peer, theirs: Offer[]): Promise<string[]> {
    this.offers.set(peer.id, theirs);
    const logins = await this.observeLogins();
    this.note(peer.id, null);
    if (!logins) return [];
    const same = theirs.filter((o) => !this.settings.shared.includes(o.key) && !this.settings.stopped.includes(o.key))
      .filter((o) => related(this.lineages[o.key] ?? EMPTY_LINEAGE, o))
      .map((o) => o.key);
    // Loaded from a file before the devices were connected: already the same login.
    if (same.length > 0) this.change((s) => void s.shared.push(...same.filter((key) => !s.shared.includes(key))));
    return theirs.filter((offer) => this.wants(offer, logins)).map((o) => o.key);
  }

  private wants(offer: Offer, logins: DeviceLogin[]): boolean {
    if (this.settings.stopped.includes(offer.key)) return false;
    if ((this.retryAfter.get(`${offer.key}:${offer.current}`) ?? 0) > Date.now()) return false;
    const login = logins.find((l) => l.key === offer.key);
    if (!login) return offer.works && offer.current !== null;
    return shouldTake(this.lineages[offer.key] ?? EMPTY_LINEAGE, this.isRefused(login), offer);
  }

  private async loginsFor(keys: string[]): Promise<ClaudeExportAccount[]> {
    const allowed = keys.filter((key) => this.settings.shared.includes(key));
    if (allowed.length === 0) return [];
    const logins = (await this.observeLogins()) ?? [];
    return logins.flatMap((l) => (l.entry && allowed.includes(l.key) ? [l.entry] : []));
  }

  private take(peer: Peer, received: unknown, offers: Offer[]): Promise<void> {
    const entries = (Array.isArray(received) ? received : []).map(cleanLogin).filter((e) => e !== null);
    if (entries.length === 0) return Promise.resolve();
    return this.queue(async () => {
      for (const entry of entries) {
        const key = accountKey(entry.email, entry.organizationUuid);
        const offer = offers.find((o) => o.key === key);
        const current = loginFingerprint(entry.credentials);
        // It was renewed since the offer; the next round brings the new one with its history.
        if (!offer || offer.current !== current) continue;
        // Read again: Claude Code may have renewed the login here in the meantime.
        const logins = this.host.busy() ? null : await this.host.readLogins(true);
        if (!logins || !this.wants(offer, logins)) continue;
        const existing = logins.find((l) => l.key === key);
        const before = this.lineages[key] ?? EMPTY_LINEAGE;
        const found = loginFingerprint(existing?.entry?.credentials);
        if (found && found !== before.current) continue;
        try {
          await this.host.store(entry, existing);
        } catch (err) {
          this.retryAfter.set(`${key}:${current}`, Date.now() + RETRY_STORE_MS);
          this.host.log(`Could not store a login from ${peer.name}: ${err instanceof Error ? err.message : String(err)}`);
          continue;
        }
        this.lineages[key] = adopt(before, offer);
        this.writeFile('logins.json', this.lineages);
        if (!this.settings.shared.includes(key)) this.change((s) => void s.shared.push(key));
        if (!existing) this.host.tell('success', `${entry.email} was added from ${peer.name}.`);
        else this.host.log(`Took over a newer login from ${peer.name}.`);
      }
      // What was stored here is no news for the others.
      this.lastSignature = this.host.signature();
    });
  }

  private note(id: string, problem: string | null): void {
    if (!problem) this.failures.delete(id);
    const before = this.status.peers[id];
    const seen = problem ? (before?.seen ?? 0) : Date.now();
    const offered = this.settings.peers.flatMap((p) =>
      (this.offers.get(p.id) ?? []).map(({ key, email, organizationName }) => ({ key, email, organizationName, from: p.name })),
    );
    const unique = offered.filter((o, i) => offered.findIndex((x) => x.key === o.key) === i);
    const visible = !before || before.problem !== problem || JSON.stringify(unique) !== JSON.stringify(this.status.offered);
    this.status = { peers: { ...this.status.peers, [id]: { seen, problem } }, offered: unique };
    if (visible || Date.now() - this.statusSaved > SEEN_MS / 3) {
      this.statusSaved = Date.now();
      this.writeFile('status.json', this.status);
    }
    if (visible) this.host.changed();
  }

  private queue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.work.then(run, run);
    this.work = next.catch(() => {});
    return next;
  }

  // --- Files ---------------------------------------------------------------------------------

  private own(): DeviceName {
    if (!this.settings.id) {
      this.change((s) => {
        s.id ||= randomUUID();
      });
    }
    return { id: this.settings.id, name: this.settings.name };
  }

  private readFile<T>(name: string): T | null {
    try {
      return asObject(JSON.parse(readFileSync(join(this.dir, name), 'utf8'))) as T | null;
    } catch {
      return null;
    }
  }

  private writeFile(name: string, value: unknown): void {
    atomicWritePrivateFile(join(this.dir, name), `${JSON.stringify(value, null, 2)}\n`, this.platform);
  }

  private loadSettings(): void {
    let stamp = '';
    try {
      const { mtimeMs, size } = statSync(join(this.dir, 'devices.json'));
      stamp = `${mtimeMs}:${size}`;
    } catch {
      // No device was ever connected.
    }
    if (stamp === this.settingsStamp && stamp) return;
    const saved = stamp ? this.readFile<Settings>('devices.json') : null;
    if (stamp && !saved) return;
    this.settingsStamp = stamp;
    this.settings = {
      id: text(saved?.id),
      name: this.options.name,
      peers: (Array.isArray(saved?.peers) ? saved.peers : []).filter((p) => p?.id && p.key && Array.isArray(p.hosts)),
      shared: strings(saved?.shared),
      stopped: strings(saved?.stopped),
    };
  }

  /** Reads first, because another window may have changed the file. */
  private change(edit: (settings: Settings) => void): void {
    this.settingsStamp = '';
    this.loadSettings();
    edit(this.settings);
    this.writeFile('devices.json', this.settings);
    this.settingsStamp = '';
    this.loadSettings();
    this.host.changed();
  }
}
