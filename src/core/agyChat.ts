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
  /** Tells the panel that the login is now `email`; it would not look for minutes otherwise. */
  follow(email: string): Promise<void>;
  /**
   * Account that last pressed Continue on Google's "Before you get started" page. It asks
   * again for any other account, and leaving that page resets the chat once more.
   */
  termsAcceptedBy(): string | null | undefined;
}

// Another window learns of a switch only at its next check, after its chat was cleared.
const REMEMBER_MS = 90_000;
const RESET_WAIT_MS = 15_000;
const TERMS_WAIT_MS = 10 * 60_000;
// Usually the first request works; a panel that is still loading drops it.
const OPEN_DELAYS_MS = [0, 1_500, 4_000];

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class AgyChatKeeper {
  private readonly host: AgyChatHost;
  private readonly timing: { poll: number; resetWait: number; termsWait: number; openDelays: number[] };
  private seen: { id: string; at: number } | null = null;
  private run = 0;

  constructor(host: AgyChatHost, timing = { poll: 100, resetWait: RESET_WAIT_MS, termsWait: TERMS_WAIT_MS, openDelays: OPEN_DELAYS_MS }) {
    this.host = host;
    this.timing = timing;
  }

  /** Call regularly, and with `exact` right before this window switches accounts itself. */
  remember(exact = false): void {
    const id = this.host.current();
    if (id) this.seen = { id, at: Date.now() };
    else if (exact && id === null) this.seen = null;
  }

  /** Moves the panel to the new account and reopens its chat. True when the chat is open again. */
  async restore(email: string): Promise<boolean> {
    const chat = this.seen;
    const run = ++this.run;
    await this.host.follow(email);
    if (!chat || Date.now() - chat.at > REMEMBER_MS) return false;
    const deadline = Date.now() + this.timing.resetWait;
    // Still showing the chat means nothing was reset, for example because the panel is closed.
    while (this.host.current() === chat.id) {
      if (run !== this.run || Date.now() >= deadline) return false;
      await wait(this.timing.poll);
    }
    const termsDeadline = Date.now() + this.timing.termsWait;
    const waitingForTerms = (): boolean => {
      const accepted = this.host.termsAcceptedBy();
      return accepted !== undefined && accepted?.toLowerCase() !== email.toLowerCase();
    };
    while (waitingForTerms()) {
      if (run !== this.run || Date.now() >= termsDeadline) return false;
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

/** What the extension saved in a VS Code state file. Undefined when it cannot be read. */
function readSaved(ownStorage: string | undefined): Record<string, unknown> | null | undefined {
  if (!ownStorage) return undefined;
  const file = join(dirname(ownStorage), 'state.vscdb');
  // Older VS Code versions come without SQLite.
  const load = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  try {
    const sqlite = load?.('node:sqlite') as SqliteModule | undefined;
    if (!sqlite || !existsSync(file)) return undefined;
    const db = new sqlite.DatabaseSync(file, { readOnly: true });
    try {
      const value = db.prepare('SELECT value FROM ItemTable WHERE key = ?').get('google.google-antigravity')?.value;
      if (value === undefined) return null;
      const text = typeof value === 'string' ? value : Buffer.from(value as Uint8Array).toString('utf8');
      return JSON.parse(text) as Record<string, unknown>;
    } finally {
      db.close();
    }
  } catch {
    return undefined;
  }
}

/** `workspaceStorage` is SwapDeck's own folder in this window's storage. */
export function readOpenAgyChat(workspaceStorage: string | undefined): string | null | undefined {
  const saved = readSaved(workspaceStorage);
  const id = saved?.lastConversationId;
  return saved === undefined ? undefined : typeof id === 'string' && id ? id : null;
}

/** `globalStorage` is SwapDeck's own folder in the storage all windows share. */
export function readAgyTermsAcceptedBy(globalStorage: string | undefined): string | null | undefined {
  const saved = readSaved(globalStorage);
  if (saved === undefined) return undefined;
  const email = (saved?.['antigravity-storage'] as Record<string, unknown> | undefined)?.['agy.onboarding.lastLoginUsername'];
  return typeof email === 'string' && email ? email : null;
}
