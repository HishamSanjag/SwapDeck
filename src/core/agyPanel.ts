/**
 * The Antigravity panel of this window. It checks its login only every ten minutes or when it
 * is clicked, and remembers for one account at a time that its "Before you get started" page
 * was accepted. This tells it about a switch at once, and puts back the acceptance of an
 * account that already accepted the page here. It never accepts the page for anyone.
 *
 * Both go through VS Code objects that are not public API. When those look different, nothing
 * is written and the panel behaves as it does without SwapDeck.
 */
export interface AgyPanelDeps {
  /** `context.globalState` and `context.secrets` of this extension. */
  memory: { get(key: string): unknown; update(key: string, value: unknown): PromiseLike<void> } | undefined;
  secrets: { store(key: string, value: string): PromiseLike<void> } | undefined;
  log(message: string): void;
}

const EXTENSION = 'google.google-antigravity';
const STORAGE = 'antigravity-storage';
const ACCEPTED_BY = 'agy.onboarding.lastLoginUsername';
const ACCEPTED_KIND = 'agy.onboarding.lastLoginIsGcpTos';
const SYNC_SIGNAL = 'antigravity.authSync';
const KNOWN = 'swapdeck.agyTermsAccepted';

interface SharedStorage {
  initializeExtensionStorage(shared: boolean, extension: string): Promise<unknown>;
  setValue(shared: boolean, extension: string, value: object): Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

export class AgyPanelLink {
  private readonly deps: AgyPanelDeps;

  constructor(deps: AgyPanelDeps) {
    this.deps = deps;
  }

  /** Call after the login was switched to `email`. */
  async follow(email: string): Promise<void> {
    // The panel reads the acceptance while it reloads, so it has to be there first.
    await this.attempt('keep the accepted welcome page', () => this.restoreAcceptance(email));
    await this.attempt('tell the panel about the switch', () => this.signal(email));
  }

  private async attempt(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      this.deps.log(`Antigravity: could not ${what}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async restoreAcceptance(email: string): Promise<void> {
    const { memory } = this.deps;
    const storage = (memory as unknown as { _storage?: Partial<SharedStorage> } | undefined)?._storage;
    if (!memory || typeof storage?.initializeExtensionStorage !== 'function' || typeof storage.setValue !== 'function') {
      throw new Error('this VS Code version stores it differently');
    }
    const saved = await storage.initializeExtensionStorage(true, EXTENSION);
    const panel = isRecord(saved) ? saved[STORAGE] : undefined;
    const acceptedBy = isRecord(panel) ? text(panel[ACCEPTED_BY]) : undefined;
    // No record at all means Google wants to ask again.
    if (!isRecord(saved) || !isRecord(panel) || !acceptedBy) return;

    const before = memory.get(KNOWN);
    const known: Record<string, unknown> = isRecord(before) ? before : {};
    const kind = text(panel[ACCEPTED_KIND]) ?? '';
    if (known[acceptedBy.toLowerCase()] !== kind) {
      await memory.update(KNOWN, { ...known, [acceptedBy.toLowerCase()]: kind });
    }

    const target = email.toLowerCase();
    if (acceptedBy.toLowerCase() === target || !Object.hasOwn(known, target)) return;
    const next: Record<string, unknown> = { ...panel, [ACCEPTED_BY]: email };
    const targetKind = text(known[target]);
    if (targetKind) next[ACCEPTED_KIND] = targetKind;
    else delete next[ACCEPTED_KIND];
    await storage.setValue(true, EXTENSION, { ...saved, [STORAGE]: next });
  }

  /** The message Google's own windows send each other after a sign-in. Its secrets are not read. */
  private async signal(email: string): Promise<void> {
    const secrets = this.deps.secrets as (AgyPanelDeps['secrets'] & { _id?: unknown }) | undefined;
    const own = secrets?._id;
    if (!secrets || typeof own !== 'string') throw new Error('this VS Code version works differently');
    let sent: PromiseLike<void>;
    // `store` reads the id before it first waits, so no other call can see the changed one.
    secrets._id = EXTENSION;
    try {
      sent = secrets.store(SYNC_SIGNAL, JSON.stringify({ signedIn: true, email, at: Date.now() }));
    } finally {
      secrets._id = own;
    }
    await sent;
  }
}
