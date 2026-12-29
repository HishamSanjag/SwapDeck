import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CcswapClient } from './ccswapClient.ts';
import { accountKey, type DeviceLogin } from './deviceSync.ts';
import { loginFingerprint } from './loginLineage.ts';
import { resolveBackupRoot, resolveClaudeCredentialsPath, type ClaudeExportAccount, type SessionStoreEnv } from './sessionTransfer.ts';
import type { DetectedBinary } from './types.ts';

interface ClaudeRecord {
  key: string;
  number: number;
  email: string;
  organizationName: string;
  alias?: string;
  standby: boolean;
  disabled: boolean;
}

/** The subscription accounts ccswap has saved. API keys never expire, so they need no other device. */
export function listClaudeRecords(env: SessionStoreEnv | undefined): ClaudeRecord[] | null {
  try {
    const saved = JSON.parse(readFileSync(join(resolveBackupRoot(env), 'sequence.json'), 'utf8')) as {
      accounts?: Record<string, Record<string, unknown>>;
    };
    if (typeof saved?.accounts !== 'object' || saved.accounts === null) return null;
    return Object.entries(saved.accounts)
      .filter(([number, a]) => /^\d+$/.test(number) && typeof a?.email === 'string' && a.kind !== 'api_key')
      .map(([number, a]) => ({
        key: accountKey(String(a.email), typeof a.organizationUuid === 'string' ? a.organizationUuid : ''),
        number: Number(number),
        email: String(a.email),
        organizationName: typeof a.organizationName === 'string' ? a.organizationName : '',
        ...(typeof a.alias === 'string' && a.alias ? { alias: a.alias } : {}),
        standby: a.standby === true,
        disabled: a.disabled === true,
      }));
  } catch {
    return null;
  }
}

/** Changes whenever a Claude login file does. A Mac keeps logins in the Keychain, which has no such sign. */
export function claudeStoreSignature(env: SessionStoreEnv | undefined): string {
  const root = resolveBackupRoot(env);
  const stamp = (file: string): string => {
    try {
      const { mtimeMs, size } = statSync(file);
      return `${mtimeMs}:${size}`;
    } catch {
      return '-';
    }
  };
  let saved: string[] = [];
  try {
    saved = readdirSync(join(root, 'credentials')).filter((name) => !name.endsWith('.lock')).sort();
  } catch {
    // No saved accounts, or a Mac.
  }
  return [resolveClaudeCredentialsPath(env), join(root, 'sequence.json'), ...saved.map((name) => join(root, 'credentials', name))]
    .map((file) => `${file}=${stamp(file)}`)
    .join('\n');
}

/** Reads the logins through the CLI, and again only after something changed. */
export class ClaudeLoginReader {
  private readonly client: CcswapClient;
  private readonly env: SessionStoreEnv | undefined;
  private cached: { signature: string; at: number; entries: Map<number, ClaudeExportAccount> } | null = null;

  constructor(client: CcswapClient, env: SessionStoreEnv | undefined) {
    this.client = client;
    this.env = env;
  }

  forget(): void {
    this.cached = null;
  }

  async read(
    binary: DetectedBinary,
    status: (number: number) => { active: boolean; refusedAt: number | null } | undefined,
  ): Promise<DeviceLogin[] | null> {
    const records = listClaudeRecords(this.env);
    if (!records) return null;
    if (records.length === 0) return [];
    const signature = claudeStoreSignature(this.env);
    const maxAge = (this.env?.platform ?? process.platform) === 'darwin' ? 30_000 : 5 * 60_000;
    if (this.cached?.signature !== signature || Date.now() - this.cached.at > maxAge) {
      const entries = await this.export(binary, records.map((r) => r.number));
      // A login that changed meanwhile is read again next time.
      this.cached = { signature, at: Date.now(), entries };
    }
    const { entries } = this.cached;
    return records.map((record) => {
      const entry = entries.get(record.number);
      const usable = entry && accountKey(entry.email, entry.organizationUuid) === record.key && loginFingerprint(entry.credentials) ? entry : null;
      return {
        key: record.key,
        number: record.number,
        email: record.email,
        organizationName: record.organizationName,
        active: status(record.number)?.active ?? false,
        refusedAt: status(record.number)?.refusedAt ?? null,
        entry: usable,
      };
    });
  }

  private async export(binary: DetectedBinary, numbers: number[]): Promise<Map<number, ClaudeExportAccount>> {
    const read = async (account?: number): Promise<ClaudeExportAccount[]> =>
      (await this.client.exportClaudeAccounts(binary, account === undefined ? {} : { account })).accounts as ClaudeExportAccount[];
    let accounts: ClaudeExportAccount[];
    try {
      accounts = await read();
    } catch {
      // The export of all accounts stops at the first one without a login.
      accounts = [];
      let failed = 0;
      for (const number of numbers) {
        try {
          accounts.push(...(await read(number)));
        } catch (err) {
          failed += 1;
          if (!/credential/i.test(err instanceof Error ? err.message : '')) throw err;
        }
      }
      if (failed === numbers.length && failed > 1) throw new Error('No saved login could be read.');
    }
    return new Map(accounts.map((a) => [a.number, a]));
  }
}
