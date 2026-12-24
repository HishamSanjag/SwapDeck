import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CliChannel, CliRunner } from './cliRunner.ts';
import { atomicWritePrivateFile, importAgyAccounts, resolveBackupRoot } from './sessionTransfer.ts';
import type { SessionStoreEnv } from './sessionTransfer.ts';

/**
 * Antigravity's CLI, desktop app and VS Code extension share one login. (The separate
 * "Antigravity IDE" program keeps its own, inside its user-data folder.) On Windows it
 * sits in Credential Manager, which ccswap cannot read. This module moves that login
 * in and out of ccswap's own account store, so every other ccswap command keeps working.
 */

// agy 1.6+ reads the unified entry only while its marker file exists, else the legacy one.
// The desktop app always reads the legacy one.
const LEGACY = { target: 'gemini:antigravity', user: 'antigravity' };
const UNIFIED = { target: 'gemini:antigravity-unified', user: 'antigravity-unified' };
// Credential Manager refuses larger generic credentials (CRED_MAX_CREDENTIAL_BLOB_SIZE).
const MAX_BLOB_BYTES = 2560;

export interface CredentialVault {
  /** Marker file, relative to the home folder, that makes agy use its unified entry. */
  readonly unifiedMarker?: string;
  read(target: string): Promise<string | null>;
  write(target: string, user: string, secret: string): Promise<void>;
}

// Secrets travel over stdin/stdout only, base64 encoded, and never appear in argv.
const VAULT_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SwapDeckVault {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint BlobSize; public IntPtr Blob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref CREDENTIAL credential, uint flags);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr buffer);
  public static string Read(string target) {
    IntPtr handle;
    if (!CredReadW(target, 1, 0, out handle)) {
      int code = Marshal.GetLastWin32Error();
      if (code == 1168) return null;
      throw new System.ComponentModel.Win32Exception(code);
    }
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(handle, typeof(CREDENTIAL));
      var bytes = new byte[c.BlobSize];
      if (c.BlobSize > 0) Marshal.Copy(c.Blob, bytes, 0, bytes.Length);
      return Convert.ToBase64String(bytes);
    } finally { CredFree(handle); }
  }
  public static void Write(string target, string user, byte[] blob) {
    var c = new CREDENTIAL { Type = 1, TargetName = target, UserName = user, Persist = 2, BlobSize = (uint)blob.Length };
    c.Blob = Marshal.AllocHGlobal(blob.Length);
    try {
      Marshal.Copy(blob, 0, c.Blob, blob.Length);
      if (!CredWriteW(ref c, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(c.Blob); }
  }
}
'@
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $request = $line | ConvertFrom-Json
    if ($request.op -eq 'write') {
      [SwapDeckVault]::Write($request.target, $request.user, [Convert]::FromBase64String($request.blob))
      $answer = 'OK'
    } else {
      $value = [SwapDeckVault]::Read($request.target)
      if ($null -eq $value) { $answer = 'ABSENT' } else { $answer = 'B64:' + $value }
    }
  } catch { $answer = 'FAILED' }
  [Console]::Out.WriteLine($answer)
  [Console]::Out.Flush()
}
`;

export class WindowsCredentialVault implements CredentialVault {
  private readonly runner: CliRunner;
  private channel: CliChannel | null = null;

  constructor(runner: CliRunner) {
    this.runner = runner;
  }

  private async call(request: Record<string, string>): Promise<string> {
    const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', VAULT_SCRIPT];
    let answer = '';
    try {
      if (this.runner.openChannel) {
        // Starting PowerShell takes most of a second, and a switch needs several accesses.
        this.channel ??= this.runner.openChannel(powershell, args);
        answer = await this.channel.ask(JSON.stringify(request), 30_000);
      } else {
        const res = await this.runner.run(powershell, args, { stdinText: `${JSON.stringify(request)}\n`, timeoutMs: 30_000 });
        answer = res.exitCode === 0 ? res.stdout.trim() : '';
      }
    } catch {
      // Reported below without details, which could echo part of the request.
    }
    if (!/^(OK|ABSENT|B64:.*)$/.test(answer)) {
      throw new Error('Windows Credential Manager could not be reached. PowerShell may be restricted on this PC.');
    }
    return answer;
  }

  async read(target: string): Promise<string | null> {
    const out = await this.call({ op: 'read', target });
    return out.startsWith('B64:') ? Buffer.from(out.slice(4), 'base64').toString('utf8') : null;
  }

  async write(target: string, user: string, secret: string): Promise<void> {
    await this.call({ op: 'write', target, user, blob: Buffer.from(secret, 'utf8').toString('base64') });
  }
}

/**
 * Linux: agy uses the desktop keyring, or a private file over SSH, in WSL, in containers
 * and wherever no keyring service runs. ccswap only knows the file, and only over SSH.
 */
export class LinuxAgyVault implements CredentialVault {
  private readonly runner: CliRunner;
  private readonly homeDir: string;
  private readonly usesFile: boolean;

  constructor(runner: CliRunner, homeDir = homedir(), usesFile = linuxAgyUsesFile()) {
    this.runner = runner;
    this.homeDir = homeDir;
    this.usesFile = usesFile;
  }

  get unifiedMarker(): string {
    return this.usesFile
      ? '.gemini/antigravity-cli/antigravity-oauth-token-unified-session'
      : '.gemini/antigravity-unified-session';
  }

  private fileFor(target: string): string {
    const name = target === UNIFIED.target ? 'antigravity-oauth-token-unified' : 'antigravity-oauth-token';
    return join(this.homeDir, '.gemini', 'antigravity-cli', name);
  }

  private async secretTool(args: string[], stdinText?: string): Promise<string | null> {
    const res = await this.runner.run('secret-tool', args, { stdinText, timeoutMs: 30_000 });
    if (res.errorCode === 'ENOENT') {
      throw new Error('Install secret-tool (package libsecret-tools or libsecret) so SwapDeck can reach the Antigravity login.');
    }
    if (res.exitCode === 0) return res.stdout;
    // `lookup` fails silently when there is no such entry.
    if (args[0] === 'lookup' && !res.timedOut && !res.stderr.trim()) return null;
    throw new Error('The system keyring could not be reached. Unlock it and try again.');
  }

  async read(target: string): Promise<string | null> {
    if (this.usesFile) {
      const file = this.fileFor(target);
      return existsSync(file) ? readFileSync(file, 'utf8') : null;
    }
    const user = target === UNIFIED.target ? UNIFIED.user : LEGACY.user;
    return this.secretTool(['lookup', 'service', 'gemini', 'username', user]);
  }

  async write(target: string, user: string, secret: string): Promise<void> {
    if (this.usesFile) {
      atomicWritePrivateFile(this.fileFor(target), secret, 'linux');
      return;
    }
    await this.secretTool(['store', `--label=Password for '${user}' on 'gemini'`, 'service', 'gemini', 'username', user], secret);
  }
}

/** The same conditions under which agy itself skips the keyring. */
export function linuxAgyUsesFile(
  env: Record<string, string | undefined> = process.env,
  exists: (path: string) => boolean = existsSync,
  uid: number | undefined = process.getuid?.(),
): boolean {
  if (/^(1|true)$/i.test(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE ?? '')) return true;
  if (env.SSH_TTY || env.SSH_CLIENT || env.SSH_CONNECTION) return true;
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP || exists('/.dockerenv') || exists('/run/.containerenv')) return true;
  return ![env.XDG_RUNTIME_DIR, `/run/user/${uid}`].some((dir) => dir && exists(`${dir}/bus`));
}

export interface AgyLogin {
  email: string;
  document: Record<string, unknown>;
}

export function parseAgyLogin(raw: string): AgyLogin {
  let document: Record<string, unknown> | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    document = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    // Reported below without echoing the content.
  }
  const token = document?.token as Record<string, unknown> | undefined;
  const email = typeof document?.id_token_email === 'string' ? document.id_token_email.trim().toLowerCase() : '';
  if (
    !document ||
    document.auth_method !== 'consumer' ||
    !email.includes('@') ||
    typeof token?.access_token !== 'string' ||
    !token.access_token ||
    typeof token.refresh_token !== 'string' ||
    !token.refresh_token
  ) {
    throw new Error('Only personal Google sign-ins to Antigravity can be saved and switched.');
  }
  return { email, document };
}

/**
 * One `agy login` run that leaves the login in use alone. File mode makes agy save to a
 * private file that it ignores while it uses the keyring. The home folder stays the real
 * one, because the browser is started from here and would otherwise open an empty profile.
 */
export class AgySignIn {
  private readonly homeDir: string;
  private readonly temporaryHome: boolean;
  private readonly before = new Map<string, string | null>();
  private closed = false;

  constructor(homeDir = homedir(), usesFile = false) {
    // Where the file is itself the login in use, only another home keeps the two apart.
    this.temporaryHome = usesFile;
    this.homeDir = usesFile ? mkdtempSync(join(tmpdir(), 'swapdeck-signin-')) : homeDir;
    for (const file of this.files()) {
      this.before.set(file, existsSync(file) ? readFileSync(file, 'utf8') : null);
    }
    // An older leftover would make agy say it is signed in already.
    for (const file of this.files()) rmSync(file, { force: true });
  }

  private files(): string[] {
    const dir = join(this.homeDir, '.gemini', 'antigravity-cli');
    const names = ['antigravity-oauth-token-unified', 'antigravity-oauth-token', 'antigravity-oauth-token-unified-session'];
    return names.map((name) => join(dir, name));
  }

  get env(): Record<string, string> {
    const home: Record<string, string> = this.temporaryHome ? { HOME: this.homeDir, USERPROFILE: this.homeDir } : {};
    return { ...home, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' };
  }

  /** The new login, or null when the sign-in was not finished. */
  result(): AgyLogin | null {
    const file = this.files().slice(0, 2).find((path) => existsSync(path));
    return file ? parseAgyLogin(readFileSync(file, 'utf8')) : null;
  }

  /** Removes the new login from the file and puts back whatever was there. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [file, content] of this.before) {
      if (content === null) rmSync(file, { force: true });
      else atomicWritePrivateFile(file, content);
    }
    if (this.temporaryHome) rmSync(this.homeDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

interface AgyRoster {
  accounts: Record<string, { email?: string; standby?: boolean; added?: string }>;
}

export class AgyAccounts {
  private readonly vault: CredentialVault | null;
  private readonly env: SessionStoreEnv | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  /** Without a vault it only adds to the store, and ccswap handles the live login. */
  constructor(vault: CredentialVault | null, env?: SessionStoreEnv) {
    this.vault = vault;
    this.env = env;
  }

  get managesLiveLogin(): boolean {
    return this.vault !== null;
  }

  /** One change at a time: a sign-in finishing during a switch must not undo it. */
  private exclusive<T>(change: () => Promise<T>): Promise<T> {
    const run = this.queue.then(change, change);
    this.queue = run.catch(() => {});
    return run;
  }

  private storePath(name: string): string {
    return join(resolveBackupRoot(this.env, true), 'agy', name);
  }

  private roster(): AgyRoster {
    try {
      const parsed = JSON.parse(readFileSync(this.storePath('accounts.json'), 'utf8')) as Partial<AgyRoster>;
      return { accounts: parsed.accounts ?? {} };
    } catch {
      return { accounts: {} };
    }
  }

  private slotFor(email: string): string | null {
    return Object.entries(this.roster().accounts).find(([, rec]) => rec.email?.toLowerCase() === email)?.[0] ?? null;
  }

  private activeEntry(): typeof LEGACY {
    const marker = join(this.env?.homeDir ?? homedir(), this.vault?.unifiedMarker ?? '.gemini/antigravity-unified-session');
    return existsSync(marker) ? UNIFIED : LEGACY;
  }

  /** The login the CLI is using, as raw JSON. */
  private async readLive(): Promise<string | null> {
    return this.vault ? this.vault.read(this.activeEntry().target) : null;
  }

  /** Slot number of the signed-in account, or null when it is not saved. */
  async activeNumber(): Promise<number | null> {
    const live = await this.readLive();
    if (!live) return null;
    const slot = this.slotFor(parseAgyLogin(live).email);
    return slot === null ? null : Number(slot);
  }

  save(login: AgyLogin): { number: number; email: string } {
    const accounts = this.roster().accounts;
    const slot = this.slotFor(login.email);
    const next = Object.keys(accounts).reduce((max, k) => Math.max(max, Number(k) || 0), 0) + 1;
    const number = slot === null ? next : Number(slot);
    importAgyAccounts(
      {
        accounts: [
          {
            number,
            email: login.email,
            authMethod: 'consumer',
            standby: slot === null ? undefined : accounts[slot].standby,
            added: (slot === null ? undefined : accounts[slot].added) ?? new Date().toISOString(),
            credential: login.document,
          },
        ],
      },
      { ...this.env, force: true },
    );
    return { number, email: login.email };
  }

  addCurrent(): Promise<{ number: number; email: string }> {
    return this.exclusive(() => this.addCurrentNow());
  }

  private async addCurrentNow(): Promise<{ number: number; email: string }> {
    const live = await this.readLive();
    if (!live) {
      throw new Error('Antigravity is not signed in on this computer. Use Browser Login, or sign in to Antigravity first.');
    }
    const saved = this.save(parseAgyLogin(live));
    this.clearUsageError(saved.number);
    return saved;
  }

  /** A fresh sign-in makes an earlier quota failure meaningless. */
  clearUsageError(number: number): void {
    rmSync(this.storePath(`usage-${number}.json`), { force: true });
  }

  switchTo(number: number): Promise<{ switched: boolean; email: string }> {
    return this.exclusive(() => this.switchToNow(number));
  }

  private async switchToNow(number: number): Promise<{ switched: boolean; email: string }> {
    const email = this.roster().accounts[String(number)]?.email;
    if (!email) {
      throw new Error(`Antigravity account #${number} is not saved here.`);
    }
    const target = parseAgyLogin(readFileSync(this.storePath(`account-${number}.json`), 'utf8'));
    if (target.email !== email.toLowerCase()) {
      throw new Error(`The saved login for Antigravity #${number} belongs to a different account.`);
    }
    const live = await this.readLive();
    if (live && parseAgyLogin(live).email === target.email) {
      const current = parseAgyLogin(live);
      this.save(current);
      await this.activate(current);
      return { switched: false, email };
    }
    await this.activate(target);
    return { switched: true, email };
  }

  /** Puts a login where the CLI and the desktop app each look for it. */
  private async activate(login: AgyLogin): Promise<void> {
    const vault = this.vault;
    if (!vault) throw new Error('This system has no Antigravity login store.');
    const secret = JSON.stringify(login.document);
    if (vault instanceof WindowsCredentialVault && Buffer.byteLength(secret, 'utf8') > MAX_BLOB_BYTES) {
      throw new Error('This Antigravity login is too large for Windows Credential Manager.');
    }
    const active = this.activeEntry();
    const entries = active === LEGACY ? [LEGACY] : [LEGACY, UNIFIED];
    // Save every login about to be replaced, the one in use last so its copy wins. A login
    // that cannot be saved stops the change here, before anything is written.
    for (const entry of entries) {
      const raw = await vault.read(entry.target);
      const outgoing = raw === null ? null : parseAgyLogin(raw);
      if (outgoing && outgoing.email !== login.email) this.save(outgoing);
    }
    for (const entry of entries) {
      await vault.write(entry.target, entry.user, secret);
      if ((await vault.read(entry.target)) !== secret) {
        throw new Error('The new Antigravity login was not kept. Close Antigravity and try again.');
      }
    }
  }

  /** Stores a login from the browser flow; goes live only if that account already is. */
  applySignIn(login: AgyLogin, expectedNumber?: number): Promise<{ number: number; email: string; activated: boolean }> {
    return this.exclusive(() => this.applySignInNow(login, expectedNumber));
  }

  private async applySignInNow(login: AgyLogin, expectedNumber?: number): Promise<{ number: number; email: string; activated: boolean }> {
    if (expectedNumber !== undefined) {
      const expected = this.roster().accounts[String(expectedNumber)]?.email;
      if (expected?.toLowerCase() !== login.email) {
        throw new Error(`You signed in as ${login.email}, not ${expected ?? `#${expectedNumber}`}. Nothing was changed.`);
      }
    }
    const live = await this.readLive();
    const isLive = this.managesLiveLogin && (live === null || parseAgyLogin(live).email === login.email);
    const saved = this.save(login);
    this.clearUsageError(saved.number);
    if (isLive) {
      await this.activate(login);
    }
    return { ...saved, activated: isLive };
  }
}
