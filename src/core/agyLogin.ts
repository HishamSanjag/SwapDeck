import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { CliRunner } from './cliRunner.ts';
import { importAgyAccounts, resolveBackupRoot } from './sessionTransfer.ts';
import type { SessionStoreEnv } from './sessionTransfer.ts';

/**
 * Antigravity's CLI, desktop app and IDE extensions share one login. On Windows it
 * sits in Credential Manager, which ccswap cannot read. This module moves that login
 * in and out of ccswap's own account store, so every other ccswap command keeps working.
 */

// Newer agy builds use the "unified" entry and fall back to the older one.
const TARGETS = ['gemini:antigravity-unified', 'gemini:antigravity'] as const;
const VAULT_USER: Record<string, string> = {
  'gemini:antigravity-unified': 'antigravity-unified',
  'gemini:antigravity': 'antigravity',
};
const DEFAULT_TARGET = 'gemini:antigravity';
// Credential Manager refuses larger generic credentials (CRED_MAX_CREDENTIAL_BLOB_SIZE).
const MAX_BLOB_BYTES = 2560;

export interface CredentialVault {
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
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($request.op -eq 'write') {
  [SwapDeckVault]::Write($request.target, $request.user, [Convert]::FromBase64String($request.blob))
  [Console]::Out.Write('OK')
} else {
  $value = [SwapDeckVault]::Read($request.target)
  if ($null -eq $value) { [Console]::Out.Write('ABSENT') } else { [Console]::Out.Write('B64:' + $value) }
}
`;

export class WindowsCredentialVault implements CredentialVault {
  private readonly runner: CliRunner;

  constructor(runner: CliRunner) {
    this.runner = runner;
  }

  private async call(request: Record<string, string>): Promise<string> {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const res = await this.runner.run(
      join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', VAULT_SCRIPT],
      { stdinText: JSON.stringify(request), timeoutMs: 30_000 },
    );
    if (res.timedOut || res.exitCode !== 0) {
      // Raw PowerShell output is left out: it could echo part of the request.
      throw new Error('Windows Credential Manager could not be reached. PowerShell may be restricted on this PC.');
    }
    return res.stdout.trim();
  }

  async read(target: string): Promise<string | null> {
    const out = await this.call({ op: 'read', target });
    return out.startsWith('B64:') ? Buffer.from(out.slice(4), 'base64').toString('utf8') : null;
  }

  async write(target: string, user: string, secret: string): Promise<void> {
    await this.call({ op: 'write', target, user, blob: Buffer.from(secret, 'utf8').toString('base64') });
  }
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

/** Reads the login `agy login` left in a throwaway home folder. */
export function readAgySignIn(homeDir: string): AgyLogin | null {
  const file = join(homeDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
  return existsSync(file) ? parseAgyLogin(readFileSync(file, 'utf8')) : null;
}

/** Makes `agy` keep its login in `homeDir`, away from the shared one. */
export function agySignInEnv(homeDir: string): Record<string, string> {
  return { HOME: homeDir, USERPROFILE: homeDir, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' };
}

interface AgyRoster {
  accounts: Record<string, { email?: string; standby?: boolean; added?: string }>;
}

export class AgyWindowsAccounts {
  private readonly vault: CredentialVault;
  private readonly env: SessionStoreEnv | undefined;

  constructor(vault: CredentialVault, env?: SessionStoreEnv) {
    this.vault = vault;
    this.env = env;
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

  private async readLive(): Promise<{ target: string; raw: string } | null> {
    for (const target of TARGETS) {
      const raw = await this.vault.read(target);
      if (raw !== null) return { target, raw };
    }
    return null;
  }

  /** Slot number of the signed-in account, or null when it is not saved. */
  async activeNumber(): Promise<number | null> {
    const live = await this.readLive();
    if (!live) return null;
    const slot = this.slotFor(parseAgyLogin(live.raw).email);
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

  async addCurrent(): Promise<{ number: number; email: string }> {
    const live = await this.readLive();
    if (!live) {
      throw new Error('Antigravity is not signed in on this PC. Use Browser Login, or sign in to Antigravity first.');
    }
    const saved = this.save(parseAgyLogin(live.raw));
    this.clearUsageError(saved.number);
    return saved;
  }

  /** A fresh sign-in makes an earlier quota failure meaningless. */
  clearUsageError(number: number): void {
    rmSync(this.storePath(`usage-${number}.json`), { force: true });
  }

  async switchTo(number: number): Promise<{ switched: boolean; email: string }> {
    const email = this.roster().accounts[String(number)]?.email;
    if (!email) {
      throw new Error(`Antigravity account #${number} is not saved here.`);
    }
    const target = parseAgyLogin(readFileSync(this.storePath(`account-${number}.json`), 'utf8'));
    if (target.email !== email.toLowerCase()) {
      throw new Error(`The saved login for Antigravity #${number} belongs to a different account.`);
    }
    const live = await this.readLive();
    if (live) {
      // Throws for a login that cannot be saved, so it is never overwritten unsaved.
      const current = parseAgyLogin(live.raw);
      if (current.email === target.email) {
        this.save(current);
        return { switched: false, email };
      }
      this.save(current);
    }
    await this.activate(target, live?.target ?? DEFAULT_TARGET);
    return { switched: true, email };
  }

  async activate(login: AgyLogin, vaultTarget?: string): Promise<void> {
    const target = vaultTarget ?? (await this.readLive())?.target ?? DEFAULT_TARGET;
    const secret = JSON.stringify(login.document);
    if (Buffer.byteLength(secret, 'utf8') > MAX_BLOB_BYTES) {
      throw new Error('This Antigravity login is too large for Windows Credential Manager.');
    }
    await this.vault.write(target, VAULT_USER[target], secret);
    if ((await this.vault.read(target)) !== secret) {
      throw new Error('Windows did not keep the new Antigravity login. Close Antigravity and try again.');
    }
  }

  /** Stores a login from the browser flow; goes live only if that account already is. */
  async applySignIn(login: AgyLogin, expectedNumber?: number): Promise<{ number: number; email: string; activated: boolean }> {
    if (expectedNumber !== undefined) {
      const expected = this.roster().accounts[String(expectedNumber)]?.email;
      if (expected?.toLowerCase() !== login.email) {
        throw new Error(`You signed in as ${login.email}, not ${expected ?? `#${expectedNumber}`}. Nothing was changed.`);
      }
    }
    const live = await this.readLive();
    const isLive = live === null || parseAgyLogin(live.raw).email === login.email;
    const saved = this.save(login);
    this.clearUsageError(saved.number);
    if (isLive) {
      await this.activate(login, live?.target);
    }
    return { ...saved, activated: isLive };
  }
}
