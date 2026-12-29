import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ensureCodexFileStoreConfig,
  readCodexSignIn,
  sameCodexAccount,
  type ClaudeExportAccount,
  type CodexExportAccount,
  type SessionBundle,
} from './sessionTransfer.ts';

/**
 * Claude and Codex renew a sign-in by replacing it, so two machines cannot share one: the
 * first to renew signs the other out. An account that stays in use on both therefore gets a
 * second sign-in, made in a throwaway profile, and only that one goes to the other machine.
 * Google's sign-ins can be shared, and so can API keys and tokens that are never renewed.
 */
export interface SignInTarget {
  provider: 'claude' | 'codex';
  email: string;
  account: ClaudeExportAccount | CodexExportAccount;
}

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : null;
const parse = (text: string): Json | null => {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
};
const claudeDocument = (credentials: unknown): Json | null =>
  typeof credentials === 'string' ? parse(credentials) : asObject(credentials);

/** Accounts whose sign-in would be shared, and lost on one side. */
export function sharedSignIns(bundle: SessionBundle): SignInTarget[] {
  const claude = (bundle.providers.claude?.accounts ?? []).filter(
    (a) => asObject(claudeDocument(a.credentials)?.claudeAiOauth)?.refreshToken,
  );
  const codex = (bundle.providers.codex?.accounts ?? []).filter((a) => asObject(a.auth.tokens)?.refresh_token);
  return [
    ...claude.map((account) => ({ provider: 'claude' as const, email: account.email, account })),
    ...codex.map((account) => ({ provider: 'codex' as const, email: account.email, account })),
  ];
}

export function signInProfile(
  target: SignInTarget,
  dir: string,
  platform: NodeJS.Platform,
): { args: string[]; env: Record<string, string> } {
  if (target.provider === 'claude') {
    return { args: ['auth', 'login', '--email', target.email], env: { CLAUDE_CONFIG_DIR: dir } };
  }
  ensureCodexFileStoreConfig(dir, platform);
  return { args: ['login'], env: { CODEX_HOME: dir } };
}

export type RunSecurity = (args: string[]) => string;
const runSecurity: RunSecurity = (args) =>
  execFileSync('/usr/bin/security', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 });

/** On a Mac, Claude Code keeps the sign-in of a separate profile in the Keychain. */
function takeFromKeychain(dir: string, security: RunSecurity): Json | null {
  const service = `Claude Code-credentials-${createHash('sha256').update(dir.normalize('NFC')).digest('hex').slice(0, 8)}`;
  try {
    const found = parse(security(['find-generic-password', '-s', service, '-w']).trim());
    security(['delete-generic-password', '-s', service]);
    return found;
  } catch {
    return null;
  }
}

/**
 * Puts the sign-in made in `dir` into the bundle in place of the shared one. Throws, and
 * leaves the bundle alone, when there is none or it belongs to another account.
 */
export function useSeparateSignIn(
  target: SignInTarget,
  dir: string,
  platform: NodeJS.Platform,
  security: RunSecurity = runSecurity,
): void {
  if (target.provider === 'codex') {
    const account = target.account as CodexExportAccount;
    const auth = readCodexSignIn(dir);
    if (!auth) throw new Error('The sign-in did not finish.');
    if (!sameCodexAccount(auth, account.auth)) throw new Error(`That was a different account or workspace, not ${target.email}.`);
    account.auth = auth;
    return;
  }
  const read = (name: string): Json | null => {
    try {
      return parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      return null;
    }
  };
  const account = target.account as ClaudeExportAccount;
  const saved = read('.credentials.json') ?? (platform === 'darwin' ? takeFromKeychain(dir, security) : null);
  const login = asObject(saved?.claudeAiOauth);
  if (!login?.accessToken || !login.refreshToken) throw new Error('The sign-in did not finish.');
  const owner = asObject(read('.claude.json')?.oauthAccount);
  const same = (a: unknown, b: unknown): boolean => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
  if (!owner?.emailAddress) throw new Error('Claude Code did not say which account this sign-in belongs to.');
  if (!same(owner.emailAddress, account.email)) {
    throw new Error(`You signed in as ${String(owner.emailAddress)}, not ${account.email}.`);
  }
  if (account.organizationUuid && !same(owner.organizationUuid, account.organizationUuid)) {
    throw new Error(`You signed in to a different organization of ${account.email}${account.organizationName ? `, not ${account.organizationName}` : ''}.`);
  }
  const document = { ...claudeDocument(account.credentials), claudeAiOauth: login };
  account.credentials = typeof account.credentials === 'string' ? JSON.stringify(document) : document;
}

export function leaveOut(bundle: SessionBundle, target: SignInTarget): void {
  const { claude, codex } = bundle.providers;
  if (target.provider === 'claude' && claude) {
    claude.accounts = claude.accounts.filter((a) => a !== target.account);
    if (claude.accounts.length === 0) delete bundle.providers.claude;
  } else if (codex) {
    codex.accounts = codex.accounts.filter((a) => a !== target.account);
    if (codex.accounts.length === 0) delete bundle.providers.codex;
  }
}
