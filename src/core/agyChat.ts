import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * The Antigravity extension follows an account switch by itself but starts an empty chat.
 * It remembers the open chat per window and clears that when it resets, so the reset can be
 * seen from outside, and the chat opened again with the extension's own command.
 */
export interface AgyChatHost {
  /** Chat open in this window: null for a new chat, undefined when it cannot be read. */
  current(): string | null | undefined;
  open(id: string): Promise<void>;
}

// Another window learns of a switch only at its next check, after its chat was cleared.
const REMEMBER_MS = 90_000;
const RESET_WAIT_MS = 15_000;
// The page needs a moment to load, and longer when Google shows its welcome page first.
const OPEN_DELAYS_MS = [1_500, 4_000, 10_000];

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class AgyChatKeeper {
  private readonly host: AgyChatHost;
  private readonly timing: { poll: number; resetWait: number; openDelays: number[] };
  private seen: { id: string; at: number } | null = null;
  private run = 0;

  constructor(host: AgyChatHost, timing = { poll: 300, resetWait: RESET_WAIT_MS, openDelays: OPEN_DELAYS_MS }) {
    this.host = host;
    this.timing = timing;
  }

  /** Call regularly, and with `exact` right before this window switches accounts itself. */
  remember(exact = false): void {
    const id = this.host.current();
    if (id) this.seen = { id, at: Date.now() };
    else if (exact && id === null) this.seen = null;
  }

  /** Brings the chat back once the extension has reset. True when it is open again. */
  async restore(): Promise<boolean> {
    const chat = this.seen;
    const run = ++this.run;
    if (!chat || Date.now() - chat.at > REMEMBER_MS) return false;
    const deadline = Date.now() + this.timing.resetWait;
    // Still showing the chat means nothing was reset, for example because the panel is closed.
    while (this.host.current() === chat.id) {
      if (Date.now() >= deadline) return false;
      await wait(this.timing.poll);
    }
    for (const delay of this.timing.openDelays) {
      await wait(delay);
      const now = this.host.current();
      if (now === chat.id) return true;
      // The person opened something else, or switched again, in the meantime.
      if (now || run !== this.run) return false;
      await this.host.open(chat.id);
    }
    await wait(this.timing.poll);
    return this.host.current() === chat.id;
  }
}

interface SqliteModule {
  DatabaseSync: new (
    file: string,
    options: { readOnly: boolean },
  ) => { prepare(sql: string): { get(key: string): { value?: unknown } | undefined }; close(): void };
}

/**
 * Reads the chat ID the extension saved for this window. `ownStorage` is SwapDeck's folder in
 * the same workspace storage. Undefined when VS Code is too old to include SQLite.
 */
export function readOpenAgyChat(ownStorage: string | undefined): string | null | undefined {
  if (!ownStorage) return undefined;
  const file = join(dirname(ownStorage), 'state.vscdb');
  const load = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  try {
    const sqlite = load?.('node:sqlite') as SqliteModule | undefined;
    if (!sqlite || !existsSync(file)) return undefined;
    const db = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
      const value = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get('google.google-antigravity')?.value;
      if (value === undefined) return null;
      const text = typeof value === 'string' ? value : Buffer.from(value as Uint8Array).toString('utf8');
      const id = (JSON.parse(text) as { lastConversationId?: unknown }).lastConversationId;
      return typeof id === 'string' && id ? id : null;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}
