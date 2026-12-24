import { spawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';

/**
 * The Codex extension starts one engine per window and never restarts it, and a signed-in
 * engine ignores changes to auth.json. Its protocol does accept another login while it runs
 * (`account/login/start` with `chatgptAuthTokens`), which keeps open chats. Extensions of a
 * window share one process, so that message can be sent down the engine's own input.
 *
 * None of this is a public API. Every step can fail, and then the caller offers a reload.
 */

export interface CodexLogin {
  accessToken: string;
  accountId: string;
}

export type FollowResult = 'switched' | 'failed';

export interface CodexEngineLink {
  /** Whether this window's engine can be reached. Also starts watching for running replies. */
  attach(): boolean;
  /** A reply is being written, so a switch would wait for it. */
  readonly busy: boolean;
  /** Moves the engine to this login, once no reply is running. */
  follow(login: CodexLogin): Promise<FollowResult>;
}

interface EngineProcess {
  spawnfile: string;
  spawnargs: string[];
  exitCode: number | null;
  /** Set instead of `exitCode` when it was ended from outside. */
  signalCode: string | null;
  killed: boolean;
  stdin: Writable;
  stdout: Readable;
}

export interface CodexLiveOptions {
  /** Objects Node keeps alive in this process; child processes are among them. */
  handles: () => unknown[];
  /** Tells the Codex extension's engine from any other program. */
  isEngine: (spawnfile: string) => boolean;
  /** A login the server will accept, renewed if needed. Null when there is none. */
  renewLogin: (enginePath: string) => Promise<CodexLogin | null>;
  log: (message: string) => void;
  replyTimeoutMs?: number;
}

function isRunning(child: Partial<EngineProcess>): boolean {
  return child.exitCode === null && !child.signalCode && !child.killed;
}

const ID_PREFIX = 'swapdeck:';
// Messages that matter here are small. Long lines are only checked for their method name.
const MAX_LINE = 64 * 1024;

export class CodexLiveLink implements CodexEngineLink {
  private readonly options: CodexLiveOptions;
  private engine: EngineProcess | null = null;
  private readonly runningTurns = new Set<string>();
  private readonly replies = new Map<string, (ok: boolean) => void>();
  private idleWaiters: Array<() => void> = [];
  private sequence = 0;
  private latest = 0;

  constructor(options: CodexLiveOptions) {
    this.options = options;
  }

  get busy(): boolean {
    return this.runningTurns.size > 0;
  }

  attach(): boolean {
    if (this.engine && isRunning(this.engine) && this.engine.stdin.writable) return true;
    this.engine = null;
    this.runningTurns.clear();
    this.releaseWaiters();
    let found: EngineProcess | undefined;
    try {
      found = this.options.handles().find((handle): handle is EngineProcess => {
        const child = handle as Partial<EngineProcess> | null;
        return (
          typeof child?.spawnfile === 'string' &&
          Array.isArray(child.spawnargs) &&
          child.spawnargs.includes('app-server') &&
          isRunning(child) &&
          Boolean(child.stdin?.writable && child.stdout) &&
          this.options.isEngine(child.spawnfile)
        );
      });
    } catch (err) {
      this.options.log(`Looking for the Codex engine failed: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
    if (!found) return false;
    this.engine = found;
    this.watch(found);
    return true;
  }

  async follow(login: CodexLogin): Promise<FollowResult> {
    const turn = ++this.latest;
    if (!this.attach()) return 'failed';
    while (this.busy) {
      await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
      // A later switch replaces this one.
      if (turn !== this.latest) return 'failed';
    }
    if (!this.attach()) return 'failed';
    const id = `${ID_PREFIX}${++this.sequence}`;
    const accepted = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.replies.delete(id);
        resolve(false);
      }, this.options.replyTimeoutMs ?? 8_000);
      this.replies.set(id, (ok) => {
        clearTimeout(timer);
        resolve(ok);
      });
    });
    this.send({
      id,
      method: 'account/login/start',
      params: {
        type: 'chatgptAuthTokens',
        accessToken: login.accessToken,
        chatgptAccountId: login.accountId,
        chatgptPlanType: null,
      },
    });
    return (await accepted) ? 'switched' : 'failed';
  }

  /** One write per message, so it cannot land inside one the extension is sending. */
  private send(message: Record<string, unknown>): void {
    this.engine?.stdin.write(`${JSON.stringify(message)}\n`);
  }

  /** Listens beside the extension, which keeps receiving everything unchanged. */
  private watch(engine: EngineProcess): void {
    let line = '';
    const decoder = new TextDecoder();
    engine.stdout.on('data', (chunk: Uint8Array | string) => {
      if (engine !== this.engine) return;
      const parts = (typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })).split('\n');
      parts.forEach((part, index) => {
        if (line.length < MAX_LINE) line += part.slice(0, MAX_LINE - line.length);
        if (index < parts.length - 1) {
          this.read(line, engine);
          line = '';
        }
      });
    });
    engine.stdout.once('close', () => {
      if (engine !== this.engine) return;
      this.engine = null;
      this.runningTurns.clear();
      this.releaseWaiters();
    });
  }

  private read(line: string, engine: EngineProcess): void {
    const head = line.slice(0, 400);
    const turn = /"method":"turn\/(started|completed)"/.exec(head)?.[1];
    if (turn) {
      const thread = /"threadId":"([^"]+)"/.exec(head)?.[1] ?? 'unknown';
      if (turn === 'started') this.runningTurns.add(thread);
      else this.runningTurns.delete(thread);
      if (!this.busy) this.releaseWaiters();
      return;
    }
    const isReply = line.includes(`"${ID_PREFIX}`);
    const wantsToken = head.includes('"account/chatgptAuthTokens/refresh"');
    if (!isReply && !wantsToken) return;
    let message: { id?: unknown; error?: unknown };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    if (wantsToken) {
      void this.answerTokenRequest(message.id, engine);
    } else if (typeof message.id === 'string') {
      this.replies.get(message.id)?.(message.error === undefined);
      this.replies.delete(message.id);
    }
  }

  /** The engine asks for this when the server refuses its token; nobody else answers it. */
  private async answerTokenRequest(id: unknown, engine: EngineProcess): Promise<void> {
    let login: CodexLogin | null = null;
    try {
      login = await this.options.renewLogin(engine.spawnfile);
    } catch (err) {
      this.options.log(`Could not renew the Codex login: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (engine !== this.engine) return;
    this.send(
      login
        ? { id, result: { accessToken: login.accessToken, chatgptAccountId: login.accountId, chatgptPlanType: null } }
        : { id, error: { code: -32000, message: 'SwapDeck has no valid login for this Codex account. Sign in again.' } },
    );
  }

  private releaseWaiters(): void {
    const waiting = this.idleWaiters;
    this.idleWaiters = [];
    for (const release of waiting) release();
  }
}

/**
 * Has Codex renew the login in auth.json, the way it does at startup. Renewal tokens work
 * once, so this is left to Codex itself instead of being done here.
 */
export function renewCodexLoginFile(enginePath: string, timeoutMs = 20_000): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(enginePath, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let output = '';
    let settled = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // Closing its input lets it end by itself, so a renewal is never cut off.
      child.stdin.end();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.on('error', () => finish(false));
    child.on('exit', () => finish(false));
    child.stdin.on('error', () => finish(false));
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      for (const line of output.split('\n')) {
        try {
          const message = JSON.parse(line) as { id?: unknown; error?: unknown };
          if (message.id === 2) finish(message.error === undefined);
        } catch {
          // Not a complete message yet.
        }
      }
    });
    const send = (message: unknown): void => void child.stdin.write(`${JSON.stringify(message)}\n`);
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'swapdeck', version: '1' } } });
    send({ method: 'initialized' });
    send({ id: 2, method: 'account/read', params: { refreshToken: true } });
  });
}
