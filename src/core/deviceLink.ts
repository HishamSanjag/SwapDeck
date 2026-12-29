import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { createSocket, type Socket as UdpSocket } from 'node:dgram';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { networkInterfaces } from 'node:os';

/** One JSON object per line over TCP. VS Code sends HTTP through its proxy, which cannot reach a LAN. */
export type Json = Record<string, unknown>;

const MAX_LINE = 1024 * 1024;

export class Channel {
  private readonly socket: Socket;
  private buffer = '';
  private readonly lines: string[] = [];
  private waiting: { resolve: (line: string) => void; reject: (err: Error) => void } | null = null;
  private ended: Error | null = null;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.setNoDelay(true);
    socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      let end: number;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        this.lines.push(this.buffer.slice(0, end));
        this.buffer = this.buffer.slice(end + 1);
      }
      if (this.buffer.length > MAX_LINE || this.lines.length > 16) this.fail(new Error('The other device sent too much data.'));
      this.deliver();
    });
    socket.on('error', (err) => this.fail(err));
    socket.on('close', () => this.fail(new Error('The other device closed the connection.')));
  }

  get remoteAddress(): string {
    return (this.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  }

  send(message: Json): void {
    if (!this.ended) this.socket.write(`${JSON.stringify(message)}\n`);
  }

  async receive(timeoutMs = 10_000): Promise<Json> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const line = await new Promise<string>((resolve, reject) => {
        this.waiting = { resolve, reject };
        timer = setTimeout(() => this.fail(new Error('The other device did not answer.')), timeoutMs);
        this.deliver();
      });
      const parsed: unknown = JSON.parse(line);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('Unexpected answer.');
      return parsed as Json;
    } finally {
      clearTimeout(timer);
    }
  }

  close(): void {
    this.socket.end();
    // `end` waits for the other side, which may be gone.
    setTimeout(() => this.socket.destroy(), 1_000).unref();
  }

  private fail(err: Error): void {
    this.ended ??= err;
    this.socket.destroy();
    this.deliver();
  }

  private deliver(): void {
    const waiting = this.waiting;
    if (!waiting) return;
    const line = this.lines.shift();
    if (line === undefined && !this.ended) return;
    this.waiting = null;
    if (line !== undefined) waiting.resolve(line);
    else waiting.reject(this.ended as Error);
  }
}

/** Encrypts both directions with their own key. The counter refuses repeated or reordered messages. */
export class SecureChannel {
  private readonly channel: Channel;
  private readonly keys: { out: Buffer; in: Buffer };
  private sent = 0;
  private received = 0;

  constructor(channel: Channel, keys: { out: Buffer; in: Buffer }) {
    this.channel = channel;
    this.keys = keys;
  }

  send(message: Json): void {
    const cipher = createCipheriv('aes-256-gcm', this.keys.out, counter(this.sent++));
    const data = Buffer.concat([cipher.update(JSON.stringify(message), 'utf8'), cipher.final()]);
    this.channel.send({ data: data.toString('base64'), tag: cipher.getAuthTag().toString('base64') });
  }

  async receive(timeoutMs?: number): Promise<Json> {
    const { data, tag, error } = await this.channel.receive(timeoutMs);
    if (typeof error === 'string') throw new DeviceRefused(error);
    const decipher = createDecipheriv('aes-256-gcm', this.keys.in, counter(this.received++), { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(String(tag), 'base64'));
    const text = Buffer.concat([decipher.update(Buffer.from(String(data), 'base64')), decipher.final()]).toString('utf8');
    return JSON.parse(text) as Json;
  }
}

function counter(n: number): Buffer {
  const iv = Buffer.alloc(12);
  iv.writeUInt32BE(n, 8);
  return iv;
}

export class DeviceRefused extends Error {}

export function newKeyPair(): { publicKey: string; privateKey: KeyObject } {
  const pair = generateKeyPairSync('x25519');
  return {
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: pair.privateKey,
  };
}

/** `secret` is the key both devices saved when they were paired; empty while pairing. */
function deriveKeys(own: KeyObject, theirPublic: unknown, transcript: string, secret: Buffer) {
  const publicKey = createPublicKey({ key: Buffer.from(String(theirPublic), 'base64'), type: 'spki', format: 'der' });
  if (publicKey.asymmetricKeyType !== 'x25519') throw new Error('Unexpected key.');
  const input = Buffer.concat([diffieHellman({ privateKey: own, publicKey }), secret]);
  const salt = createHash('sha256').update(transcript).digest();
  const key = (use: string): Buffer => Buffer.from(hkdfSync('sha256', input, salt, `swapdeck ${use}`, 32));
  return { caller: key('caller'), answerer: key('answerer'), pair: key('pair'), code: key('code') };
}

const commitTo = (publicKey: unknown, nonce: unknown): string =>
  createHash('sha256').update(`${String(publicKey)}.${String(nonce)}`).digest('base64');

const showCode = (key: Buffer): string => {
  const digits = String(key.readUInt32BE(0) % 1_000_000).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
};

export interface DeviceName {
  id: string;
  name: string;
}

export interface PairingOffer {
  device: DeviceName;
  address: string;
  /** Both devices show it. The same code means nobody sits in between. */
  code: string;
  key: string;
  link: SecureChannel;
}

const readName = (message: Json): DeviceName => {
  const id = String(message.id ?? '');
  if (!/^[0-9a-f-]{8,64}$/i.test(id)) throw new Error('Unexpected answer.');
  // Shown on screen, so nothing that could pass for more than a name.
  const name = String(message.name ?? '').replace(/[^\p{L}\p{N} ._()'-]/gu, '').trim().slice(0, 60);
  return { id, name: name || 'Unnamed device' };
};

/**
 * The caller commits to its key before it sees the other one, and shows it only afterwards. A
 * device in between would have to guess the six digits, with a single try.
 */
export async function startPairing(channel: Channel, own: DeviceName): Promise<PairingOffer> {
  const pair = newKeyPair();
  const nonce = randomBytes(16).toString('base64');
  const first = { op: 'pair', id: own.id, name: own.name, commit: commitTo(pair.publicKey, nonce) };
  channel.send(first);
  const answer = await channel.receive();
  if (typeof answer.error === 'string') throw new DeviceRefused(answer.error);
  const device = readName(answer);
  if (device.id === own.id) throw new Error('This is the same device.');
  const second = { publicKey: pair.publicKey, nonce };
  channel.send(second);
  const keys = deriveKeys(pair.privateKey, answer.publicKey, JSON.stringify([first, answer, second]), Buffer.alloc(0));
  return {
    device,
    address: channel.remoteAddress,
    code: showCode(keys.code),
    key: keys.pair.toString('base64'),
    link: new SecureChannel(channel, { out: keys.caller, in: keys.answerer }),
  };
}

export async function answerPairing(channel: Channel, first: Json, own: DeviceName): Promise<PairingOffer> {
  const device = readName(first);
  if (device.id === own.id) throw new Error('This is the same device.');
  const pair = newKeyPair();
  const answer = { id: own.id, name: own.name, publicKey: pair.publicKey, nonce: randomBytes(16).toString('base64') };
  channel.send(answer);
  const second = await channel.receive();
  if (commitTo(second.publicKey, second.nonce) !== first.commit) throw new Error('The other device changed its key.');
  const keys = deriveKeys(pair.privateKey, second.publicKey, JSON.stringify([first, answer, second]), Buffer.alloc(0));
  return {
    device,
    address: channel.remoteAddress,
    code: showCode(keys.code),
    key: keys.pair.toString('base64'),
    link: new SecureChannel(channel, { out: keys.answerer, in: keys.caller }),
  };
}

export async function callPeer(channel: Channel, own: string, peer: { id: string; key: string }): Promise<SecureChannel> {
  const pair = newKeyPair();
  const first = { op: 'sync', from: own, to: peer.id, publicKey: pair.publicKey, nonce: randomBytes(16).toString('base64') };
  channel.send(first);
  const answer = await channel.receive();
  if (typeof answer.error === 'string') throw new DeviceRefused(answer.error);
  const keys = deriveKeys(pair.privateKey, answer.publicKey, JSON.stringify([first, answer]), Buffer.from(peer.key, 'base64'));
  return new SecureChannel(channel, { out: keys.caller, in: keys.answerer });
}

export function answerPeer(channel: Channel, first: Json, peer: { key: string }): SecureChannel {
  const pair = newKeyPair();
  const answer = { publicKey: pair.publicKey, nonce: randomBytes(16).toString('base64') };
  const keys = deriveKeys(pair.privateKey, first.publicKey, JSON.stringify([first, answer]), Buffer.from(peer.key, 'base64'));
  channel.send(answer);
  return new SecureChannel(channel, { out: keys.answerer, in: keys.caller });
}

/** Home and office networks, VPNs such as Tailscale, and this computer; never the open internet. */
export function isPrivateAddress(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts;
  return (
    a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function dial(host: string, port: number, timeoutMs = 1_500): Promise<Channel> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, family: 4 });
    const timer = setTimeout(() => socket.destroy(Object.assign(new Error('No answer.'), { code: 'ETIMEDOUT' })), timeoutMs);
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.once('connect', () => {
      clearTimeout(timer);
      // A name can point anywhere; the login must stay inside a private network.
      if (!isPrivateAddress((socket.remoteAddress ?? '').replace(/^::ffff:/, ''))) {
        socket.destroy();
        reject(new Error('That address is on the public internet. Use a VPN such as Tailscale instead.'));
        return;
      }
      resolve(new Channel(socket));
    });
  });
}

/** Asks who is there without telling it anything. */
export async function identify(host: string, port: number): Promise<DeviceName | null> {
  let channel: Channel | null = null;
  try {
    channel = await dial(host, port);
    channel.send({ op: 'who' });
    return readName(await channel.receive(2_000));
  } catch {
    return null;
  } finally {
    channel?.close();
  }
}

/** Takes the first free port. Null when all are in use. */
export async function listen(
  ports: number[],
  bind: string,
  onChannel: (channel: Channel, first: Json) => Promise<void>,
): Promise<{ port: number; server: Server } | null> {
  for (const port of ports) {
    const server = createServer((socket) => {
      const channel = new Channel(socket);
      if (!isPrivateAddress(channel.remoteAddress)) {
        socket.destroy();
        return;
      }
      void channel
        .receive()
        .then((first) => onChannel(channel, first))
        .catch(() => {})
        .finally(() => channel.close());
    });
    server.maxConnections = 20;
    const ok = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false));
      // Without `exclusive`, windows of one VS Code would share the port.
      server.listen({ port, host: bind, exclusive: true }, () => resolve(true));
    });
    if (ok) {
      server.on('error', () => {});
      return { port, server };
    }
  }
  return null;
}

/** Addresses another device could use to reach this one. */
export function ownAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal && isPrivateAddress(a.address) && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
}

function broadcastAddresses(): string[] {
  const found = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === 'IPv4' && !a.internal)
    .map((a) => {
      const mask = a.netmask.split('.').map(Number);
      return a.address.split('.').map((part, i) => (Number(part) | (~mask[i] & 255)) & 255).join('.');
    });
  return [...new Set(found)];
}

export interface Beacon {
  id: string;
  port: number;
  /** Only sent while someone is connecting a new device. */
  name?: string;
}

/** Tells other devices on this network where this one is. What it hears is only a hint. */
export class Beacons {
  private socket: UdpSocket | null = null;
  private readonly port: number;
  private readonly onBeacon: (beacon: Beacon, address: string) => void;

  constructor(port: number, onBeacon: (beacon: Beacon, address: string) => void) {
    this.port = port;
    this.onBeacon = onBeacon;
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', () => this.close());
    socket.on('message', (data, from) => {
      if (data.length > 1_000 || !isPrivateAddress(from.address)) return;
      try {
        const message = JSON.parse(data.toString('utf8')) as Json;
        const port = Number(message.port);
        if (message.swapdeck !== 1 || !Number.isInteger(port) || port < 1024 || port > 65535) return;
        const { id, name } = readName(message);
        this.onBeacon({ id, port, ...(message.name ? { name } : {}) }, from.address);
      } catch {
        // Not ours.
      }
    });
    socket.bind(port, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        this.close();
      }
    });
    socket.unref();
    this.socket = socket;
  }

  send(beacon: Beacon): void {
    const data = Buffer.from(JSON.stringify({ swapdeck: 1, ...beacon }));
    for (const address of broadcastAddresses()) {
      try {
        this.socket?.send(data, this.port, address, () => {});
      } catch {
        // Not bound yet, or the network just went away. The next one follows soon.
      }
    }
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    try {
      socket?.close();
    } catch {
      // Already closed.
    }
  }
}
