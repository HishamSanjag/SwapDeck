import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

export interface SessionStoreEnv {
  platform?: NodeJS.Platform;
  homeDir?: string;
  env?: Record<string, string | undefined>;
}

export interface ClaudeExportAccount {
  number: number;
  email: string;
  uuid?: string;
  organizationUuid?: string;
  organizationName?: string;
  added?: string;
  kind?: string;
  alias?: string;
  standby?: boolean;
  credentials: Record<string, unknown> | string;
  config: Record<string, unknown>;
}

export interface ClaudeExportEnvelope {
  version: number;
  exportedAt?: string;
  exportedFrom?: string;
  swapVersion?: string;
  encrypted?: boolean;
  activeAccountNumber?: number | null;
  accounts: ClaudeExportAccount[];
  [key: string]: unknown;
}

export interface CodexExportAccount {
  number: number;
  email: string;
  accountId?: string;
  planType?: string;
  alias?: string;
  standby?: boolean;
  disabled?: boolean;
  added?: string;
  auth: Record<string, unknown>;
}

export interface CodexExportPayload {
  activeAccountNumber: number | null;
  accounts: CodexExportAccount[];
}

export interface AgyExportAccount {
  number: number;
  email: string;
  authMethod: string;
  standby?: boolean;
  added?: string;
  credential: Record<string, unknown>;
}

export interface AgyExportPayload {
  activeAccountNumber?: number | null;
  accounts: AgyExportAccount[];
}

export interface SessionBundle {
  format: 'swapdeck-session-bundle';
  version: 1;
  exportedAt: string;
  exportedFrom: string;
  swapdeckVersion?: string;
  providers: {
    claude?: ClaudeExportEnvelope;
    codex?: CodexExportPayload;
    agy?: AgyExportPayload;
  };
}

export interface EncryptedSessionBundle {
  format: 'swapdeck-session-bundle-encrypted';
  version: 1;
  kdf: 'scrypt';
  kdfParams: {
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  cipher: 'aes-256-gcm';
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface BundleProviderSummary {
  count: number;
  emails: string[];
}

export interface BundleSummary {
  exportedAt: string | null;
  exportedFrom: string | null;
  totalAccounts: number;
  claude: BundleProviderSummary;
  codex: BundleProviderSummary;
  agy: BundleProviderSummary;
}

export interface ProviderImportCounts {
  imported: number;
  overwritten: number;
  skipped: number;
  activatedSlot: number | null;
  warnings: string[];
}

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LEN = 32;

function getHome(opts?: SessionStoreEnv): string {
  return opts?.homeDir ?? homedir();
}

function getPlatform(opts?: SessionStoreEnv): NodeJS.Platform {
  return opts?.platform ?? process.platform;
}

function getEnv(opts?: SessionStoreEnv): Record<string, string | undefined> {
  return opts?.env ?? process.env;
}

function expandHome(rawPath: string, homeDir: string): string {
  if (rawPath === '~') {
    return homeDir;
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

export function platformTag(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  if (platform === 'linux') return 'linux';
  return 'unknown';
}

export function resolveBackupRoot(opts?: SessionStoreEnv, forWrite = false): string {
  const platform = getPlatform(opts);
  const homeDir = getHome(opts);
  const env = getEnv(opts);
  const legacy = join(homeDir, '.claude-swap-backup');

  if (platform === 'linux') {
    const xdgRaw = env.XDG_DATA_HOME?.trim() ?? '';
    let xdgRoot = join(homeDir, '.local', 'share', 'claude-swap');
    if (xdgRaw.length > 0) {
      const expanded = expandHome(xdgRaw, homeDir);
      if (isAbsolute(expanded)) {
        xdgRoot = join(expanded, 'claude-swap');
      }
    }
    if (!forWrite && !existsSync(xdgRoot) && existsSync(legacy)) {
      return legacy;
    }
    return xdgRoot;
  }

  return legacy;
}

export function resolveCodexHome(opts?: SessionStoreEnv): string {
  const homeDir = getHome(opts);
  const configured = getEnv(opts).CODEX_HOME?.trim();
  if (configured) {
    return expandHome(configured, homeDir);
  }
  return join(homeDir, '.codex');
}

function pickClaudeGlobalConfig(legacy: string, globalCfg: string): string {
  try {
    const st = statSync(legacy);
    if (st.isFile() && (st.size > 0 || !existsSync(globalCfg))) {
      return legacy;
    }
  } catch {
    // Legacy file does not exist or cannot be stat'd.
  }
  return globalCfg;
}

export function resolveClaudeGlobalConfigPath(opts?: SessionStoreEnv): string {
  const homeDir = getHome(opts);
  const env = getEnv(opts);
  const cfgDirRaw = env.CLAUDE_CONFIG_DIR?.trim();
  const cfgDir = cfgDirRaw ? expandHome(cfgDirRaw, homeDir) : join(homeDir, '.claude');
  const baseDir = cfgDirRaw ? expandHome(cfgDirRaw, homeDir) : homeDir;
  return pickClaudeGlobalConfig(join(cfgDir, '.config.json'), join(baseDir, '.claude.json'));
}

export function atomicWritePrivateFile(
  filePath: string,
  content: string,
  platform: NodeJS.Platform = process.platform,
): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (platform !== 'win32') {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // Best effort on filesystems that ignore POSIX mode bits.
    }
  }
  const tmpPath = join(dir, `.tmp-${process.pid}-${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
    if (platform !== 'win32') {
      try {
        chmodSync(filePath, 0o600);
      } catch {
        // Best effort.
      }
    }
  } catch (err) {
    try {
      if (existsSync(tmpPath)) {
        unlinkSync(tmpPath);
      }
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }
}

function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function encryptSessionBundle(
  bundle: SessionBundle,
  passphrase: string,
): EncryptedSessionBundle {
  if (passphrase.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, SCRYPT_KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(bundle), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'swapdeck-session-bundle-encrypted',
    version: 1,
    kdf: 'scrypt',
    kdfParams: {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      keyLen: SCRYPT_KEY_LEN,
    },
    cipher: 'aes-256-gcm',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64'),
  };
}

export function isEncryptedBundleObject(obj: unknown): obj is EncryptedSessionBundle {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    return false;
  }
  const rec = obj as Record<string, unknown>;
  return rec.format === 'swapdeck-session-bundle-encrypted' && rec.version === 1;
}

export function decryptSessionBundle(
  encrypted: EncryptedSessionBundle,
  passphrase: string,
): SessionBundle {
  try {
    const params = encrypted.kdfParams;
    if (
      encrypted.kdf !== 'scrypt' ||
      encrypted.cipher !== 'aes-256-gcm' ||
      !params ||
      typeof params.N !== 'number' ||
      typeof params.r !== 'number' ||
      typeof params.p !== 'number' ||
      typeof params.keyLen !== 'number' ||
      params.N < 1024 ||
      params.N > 1048576 ||
      params.keyLen !== 32
    ) {
      throw new Error('Unsupported encryption parameters.');
    }
    const salt = Buffer.from(encrypted.salt, 'base64');
    const iv = Buffer.from(encrypted.iv, 'base64');
    const tag = Buffer.from(encrypted.tag, 'base64');
    const ciphertext = Buffer.from(encrypted.ciphertext, 'base64');
    const key = scryptSync(passphrase, salt, params.keyLen, {
      N: params.N,
      r: params.r,
      p: params.p,
    });
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed: unknown = JSON.parse(decrypted);
    return normalizeImportedBundle(parsed);
  } catch {
    throw new Error('Wrong password (or damaged file). Enter the password you created when saving this file.');
  }
}

export function normalizeImportedBundle(parsed: unknown): SessionBundle {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Session bundle must be a JSON object.');
  }
  const rec = parsed as Record<string, unknown>;

  if (rec.encrypted === true) {
    throw new Error('This file is marked as encrypted in an unsupported format.');
  }

  // SwapDeck multi-provider v1 bundle.
  if (rec.format === 'swapdeck-session-bundle') {
    if (rec.version !== 1) {
      throw new Error(`Unsupported SwapDeck bundle version: ${String(rec.version)}.`);
    }
    const providersRaw = rec.providers;
    if (providersRaw === null || typeof providersRaw !== 'object' || Array.isArray(providersRaw)) {
      throw new Error('SwapDeck bundle is missing the providers object.');
    }
    const providersObj = providersRaw as Record<string, unknown>;
    const providers: SessionBundle['providers'] = {};
    if (providersObj.claude !== undefined) {
      const c = providersObj.claude as Record<string, unknown>;
      if (c === null || typeof c !== 'object' || !Array.isArray(c.accounts)) {
        throw new Error('Invalid Claude section in session bundle.');
      }
      providers.claude = c as ClaudeExportEnvelope;
    }
    if (providersObj.codex !== undefined) {
      const cx = providersObj.codex as Record<string, unknown>;
      if (cx === null || typeof cx !== 'object' || !Array.isArray(cx.accounts)) {
        throw new Error('Invalid Codex section in session bundle.');
      }
      providers.codex = cx as unknown as CodexExportPayload;
    }
    if (providersObj.agy !== undefined) {
      const a = providersObj.agy as Record<string, unknown>;
      if (a === null || typeof a !== 'object' || !Array.isArray(a.accounts)) {
        throw new Error('Invalid Antigravity section in session bundle.');
      }
      providers.agy = a as unknown as AgyExportPayload;
    }
    return {
      format: 'swapdeck-session-bundle',
      version: 1,
      exportedAt: typeof rec.exportedAt === 'string' ? rec.exportedAt : new Date().toISOString(),
      exportedFrom: typeof rec.exportedFrom === 'string' ? rec.exportedFrom : 'unknown',
      swapdeckVersion: typeof rec.swapdeckVersion === 'string' ? rec.swapdeckVersion : undefined,
      providers,
    };
  }

  // Native ccswap / claude-swap export JSON envelope (Claude only).
  if (rec.version === 1 && Array.isArray(rec.accounts)) {
    return {
      format: 'swapdeck-session-bundle',
      version: 1,
      exportedAt: typeof rec.exportedAt === 'string' ? rec.exportedAt : new Date().toISOString(),
      exportedFrom: typeof rec.exportedFrom === 'string' ? rec.exportedFrom : 'unknown',
      providers: {
        claude: rec as ClaudeExportEnvelope,
      },
    };
  }

  throw new Error('Could not read this file. Pick a .swapdeck or .json accounts file saved from SwapDeck or ccswap.');
}

export function summarizeSessionBundle(bundle: SessionBundle): BundleSummary {
  const claudeEmails = (bundle.providers.claude?.accounts ?? []).map((a) => a.email).filter(Boolean);
  const codexEmails = (bundle.providers.codex?.accounts ?? []).map((a) => a.email).filter(Boolean);
  const agyEmails = (bundle.providers.agy?.accounts ?? []).map((a) => a.email).filter(Boolean);
  return {
    exportedAt: bundle.exportedAt || null,
    exportedFrom: bundle.exportedFrom || null,
    totalAccounts: claudeEmails.length + codexEmails.length + agyEmails.length,
    claude: { count: claudeEmails.length, emails: claudeEmails },
    codex: { count: codexEmails.length, emails: codexEmails },
    agy: { count: agyEmails.length, emails: agyEmails },
  };
}

function decodeJwtPayload(token: unknown): Record<string, unknown> {
  if (typeof token !== 'string') return {};
  const parts = token.split('.');
  if (parts.length !== 3) return {};
  try {
    const padded = parts[1].replaceAll('-', '+').replaceAll('_', '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const json = Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

interface CodexIdentity {
  email: string;
  accountId: string;
  planType: string;
}

function extractCodexIdentity(auth: Record<string, unknown>): CodexIdentity {
  const tokens =
    auth.tokens !== null && typeof auth.tokens === 'object' && !Array.isArray(auth.tokens)
      ? (auth.tokens as Record<string, unknown>)
      : {};
  const idClaims = decodeJwtPayload(tokens.id_token);
  const accessClaims = decodeJwtPayload(tokens.access_token);
  const authClaim =
    idClaims['https://api.openai.com/auth'] && typeof idClaims['https://api.openai.com/auth'] === 'object'
      ? (idClaims['https://api.openai.com/auth'] as Record<string, unknown>)
      : {};
  const profileClaim =
    accessClaims['https://api.openai.com/profile'] &&
    typeof accessClaims['https://api.openai.com/profile'] === 'object'
      ? (accessClaims['https://api.openai.com/profile'] as Record<string, unknown>)
      : {};

  const email =
    (typeof idClaims.email === 'string' && idClaims.email) ||
    (typeof profileClaim.email === 'string' && profileClaim.email) ||
    '';
  const accountId =
    (typeof tokens.account_id === 'string' && tokens.account_id) ||
    (typeof authClaim.chatgpt_account_id === 'string' && authClaim.chatgpt_account_id) ||
    '';
  if (!email && typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY) {
    // Same label ccswap gives an API-key login, so both tools find the same slot.
    const digest = createHash('sha256').update(auth.OPENAI_API_KEY, 'utf8').digest('hex').slice(0, 10);
    const label = `api-key-${digest}@codex.local`;
    return { email: label, accountId: accountId || label, planType: '' };
  }
  const planType =
    (typeof authClaim.chatgpt_plan_type === 'string' && authClaim.chatgpt_plan_type) || '';

  return { email, accountId, planType };
}

/**
 * Whether two Codex logins are the same one. Neither field is enough alone: seats
 * in one ChatGPT workspace share an account id, and one email can hold seats in
 * several workspaces. Matching on either would overwrite another login's tokens.
 */
function sameCodexLogin(
  a: { email: string; accountId: string },
  b: { email: string; accountId: string },
): boolean {
  if (!a.email || !b.email) {
    return Boolean(a.accountId) && a.accountId === b.accountId;
  }
  if (a.email.toLowerCase() !== b.email.toLowerCase()) {
    return false;
  }
  // ccswap stores the email as the account id when a login has none.
  const known = (id: { email: string; accountId: string }): string =>
    id.accountId.toLowerCase() === id.email.toLowerCase() ? '' : id.accountId;
  const idA = known(a);
  const idB = known(b);
  return !idA || !idB || idA === idB;
}

function codexRecordIdentity(record: Record<string, unknown>): { email: string; accountId: string } {
  return {
    email: typeof record.email === 'string' ? record.email : '',
    accountId: typeof record.accountId === 'string' ? record.accountId : '',
  };
}

function findCodexSlot(
  accounts: Record<string, Record<string, unknown>>,
  id: { email: string; accountId: string },
): string | null {
  const matches = Object.entries(accounts).filter(([, rec]) => sameCodexLogin(id, codexRecordIdentity(rec)));
  const exact = matches.find(([, rec]) => codexRecordIdentity(rec).accountId === id.accountId);
  return (exact ?? matches[0])?.[0] ?? null;
}

function codexAuthMatchesRecord(
  live: Record<string, unknown>,
  record: Record<string, unknown>,
): boolean {
  return sameCodexLogin(extractCodexIdentity(live), codexRecordIdentity(record));
}

/** True only when both logins say when they were refreshed and `a` is later. */
function isNewerCodexAuth(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const at = typeof a.last_refresh === 'string' ? Date.parse(a.last_refresh) : NaN;
  const bt = typeof b.last_refresh === 'string' ? Date.parse(b.last_refresh) : NaN;
  return Number.isFinite(at) && Number.isFinite(bt) && at > bt;
}

function isValidCodexAuth(auth: unknown): auth is Record<string, unknown> {
  if (auth === null || typeof auth !== 'object' || Array.isArray(auth)) {
    return false;
  }
  const rec = auth as Record<string, unknown>;
  const hasTokens =
    rec.tokens !== null && typeof rec.tokens === 'object' && !Array.isArray(rec.tokens);
  const hasApiKey = typeof rec.OPENAI_API_KEY === 'string' && rec.OPENAI_API_KEY.length > 0;
  return hasTokens || hasApiKey;
}

function pickPreferredCodexAuth(
  backupAuth: Record<string, unknown> | null,
  liveAuth: Record<string, unknown> | null,
): Record<string, unknown> | null {
  if (!liveAuth) return backupAuth;
  if (!backupAuth) return liveAuth;

  const liveRefresh = typeof liveAuth.last_refresh === 'string' ? Date.parse(liveAuth.last_refresh) : NaN;
  const backupRefresh =
    typeof backupAuth.last_refresh === 'string' ? Date.parse(backupAuth.last_refresh) : NaN;
  if (Number.isFinite(liveRefresh) && Number.isFinite(backupRefresh)) {
    return liveRefresh >= backupRefresh ? liveAuth : backupAuth;
  }
  const liveTokens = liveAuth.tokens as Record<string, unknown> | undefined;
  if (liveTokens && typeof liveTokens.refresh_token === 'string' && liveTokens.refresh_token) {
    return liveAuth;
  }
  return backupAuth;
}

export function exportCodexAccounts(
  options?: SessionStoreEnv & { accountNumber?: number },
): CodexExportPayload | null {
  const backupRoot = resolveBackupRoot(options, false);
  const codexDir = join(backupRoot, 'codex');
  const seqPath = join(codexDir, 'sequence.json');
  const credsDir = join(codexDir, 'credentials');
  const liveAuthPath = join(resolveCodexHome(options), 'auth.json');

  const seq = readJsonObject(seqPath);
  const liveAuthRaw = readJsonObject(liveAuthPath);
  const liveAuth = isValidCodexAuth(liveAuthRaw) ? liveAuthRaw : null;

  const rawAccounts =
    seq?.accounts && typeof seq.accounts === 'object' && !Array.isArray(seq.accounts)
      ? (seq.accounts as Record<string, Record<string, unknown>>)
      : {};
  const slotKeys = Object.keys(rawAccounts)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b));

  if (slotKeys.length === 0) {
    if (options?.accountNumber !== undefined || !liveAuth) {
      return null;
    }
    const id = extractCodexIdentity(liveAuth);
    return {
      activeAccountNumber: 1,
      accounts: [
        {
          number: 1,
          email: id.email || 'codex-account',
          accountId: id.accountId || undefined,
          planType: id.planType || undefined,
          added: new Date().toISOString(),
          auth: liveAuth,
        },
      ],
    };
  }

  const targetKeys =
    options?.accountNumber !== undefined
      ? slotKeys.filter((k) => Number(k) === options.accountNumber)
      : slotKeys;

  const accounts: CodexExportAccount[] = [];
  for (const key of targetKeys) {
    const rec = rawAccounts[key] ?? {};
    const backupAuthRaw = readJsonObject(join(credsDir, `account-${key}.json`));
    const backupAuth = isValidCodexAuth(backupAuthRaw) ? backupAuthRaw : null;
    const liveMatches =
      liveAuth !== null &&
      (codexAuthMatchesRecord(liveAuth, rec) ||
        (seq?.activeAccountNumber === Number(key) &&
          !extractCodexIdentity(liveAuth).email &&
          !extractCodexIdentity(liveAuth).accountId));
    const chosenAuth = liveMatches ? pickPreferredCodexAuth(backupAuth, liveAuth) : backupAuth;
    if (!chosenAuth) {
      continue;
    }
    const id = extractCodexIdentity(chosenAuth);
    accounts.push({
      number: Number(key),
      email: (typeof rec.email === 'string' && rec.email) || id.email || `codex-${key}`,
      accountId: (typeof rec.accountId === 'string' && rec.accountId) || id.accountId || undefined,
      planType: (typeof rec.planType === 'string' && rec.planType) || id.planType || undefined,
      alias: typeof rec.alias === 'string' ? rec.alias : undefined,
      standby: rec.standby === true ? true : undefined,
      disabled: rec.disabled === true ? true : undefined,
      added: typeof rec.added === 'string' ? rec.added : undefined,
      auth: chosenAuth,
    });
  }

  if (accounts.length === 0) {
    return null;
  }
  const recordedActive = typeof seq?.activeAccountNumber === 'number' ? seq.activeAccountNumber : null;
  const activeInPayload =
    recordedActive !== null && accounts.some((a) => a.number === recordedActive)
      ? recordedActive
      : accounts[0].number;

  return {
    activeAccountNumber: activeInPayload,
    accounts,
  };
}

export function ensureCodexFileStoreConfig(
  codexHome: string,
  platform: NodeJS.Platform = process.platform,
): { updated: boolean; warning: string | null } {
  const configPath = join(codexHome, 'config.toml');
  if (!existsSync(configPath)) {
    atomicWritePrivateFile(configPath, 'cli_auth_credentials_store = "file"\n', platform);
    return { updated: true, warning: null };
  }
  let text = '';
  try {
    text = readFileSync(configPath, 'utf8');
  } catch {
    return { updated: false, warning: 'Could not read Codex config.toml to verify file credential store.' };
  }
  const match = /^\s*cli_auth_credentials_store\s*=\s*["']?([^"'\r\n#]+)/m.exec(text);
  if (match) {
    const val = match[1].trim().toLowerCase();
    if (val === 'keyring') {
      return {
        updated: false,
        warning:
          'Codex config.toml uses cli_auth_credentials_store = "keyring". Change it to "file" so Codex reads the imported auth.json.',
      };
    }
    return { updated: false, warning: null };
  }
  // Must prepend at the very top (before any [table] header) so TOML parses it as a root key.
  const next = `cli_auth_credentials_store = "file"\n${text.startsWith('\n') ? '' : '\n'}${text}`;
  atomicWritePrivateFile(configPath, next, platform);
  return { updated: true, warning: null };
}

/** Next free slot. Skips numbers whose old ccswap session folder still exists. */
function nextCodexSlot(
  codexDir: string,
  accounts: Record<string, Record<string, unknown>>,
  desired?: number,
): string {
  let retained: string[] = [];
  try {
    retained = readdirSync(join(codexDir, 'sessions')).map((name) => name.split('-', 1)[0]);
  } catch {
    // No session folders yet.
  }
  const isFree = (slot: string): boolean => !(slot in accounts) && !retained.includes(slot);
  if (desired !== undefined && isFree(String(desired))) {
    return String(desired);
  }
  let next = Object.keys(accounts).reduce((max, k) => (/^\d+$/.test(k) ? Math.max(max, Number(k)) : max), 0) + 1;
  while (!isFree(String(next))) {
    next += 1;
  }
  return String(next);
}

export function importCodexAccounts(
  payload: CodexExportPayload,
  options?: SessionStoreEnv & {
    force?: boolean;
    activate?: boolean;
    /** The login was just issued, so it wins over whatever is stored. */
    freshSignIn?: boolean;
  },
): ProviderImportCounts {
  const platform = getPlatform(options);
  const force = options?.force ?? false;
  const activate = options?.activate ?? false;

  if (!payload || !Array.isArray(payload.accounts) || payload.accounts.length === 0) {
    throw new Error('Codex export payload has no accounts.');
  }

  // Pass 1: validate all entries before mutating disk state.
  for (const entry of payload.accounts) {
    if (!Number.isInteger(entry.number) || entry.number < 1) {
      throw new Error(`Invalid Codex slot number: ${String(entry.number)}`);
    }
    if (!isValidCodexAuth(entry.auth)) {
      throw new Error(`Invalid Codex auth document for ${entry.email || `slot ${entry.number}`}.`);
    }
  }

  const backupRoot = resolveBackupRoot(options, true);
  const codexDir = join(backupRoot, 'codex');
  const seqPath = join(codexDir, 'sequence.json');
  const codexHome = resolveCodexHome(options);
  const liveAuthPath = join(codexHome, 'auth.json');
  const credPath = (slot: string): string => join(codexDir, 'credentials', `account-${slot}.json`);
  const readSaved = (slot: string): Record<string, unknown> | null => {
    const saved = readJsonObject(credPath(slot));
    return isValidCodexAuth(saved) ? saved : null;
  };
  const writeAuth = (filePath: string, auth: Record<string, unknown>): void =>
    atomicWritePrivateFile(filePath, `${JSON.stringify(auth, null, 2)}\n`, platform);

  const existingSeq = readJsonObject(seqPath) ?? {
    activeAccountNumber: null,
    lastUpdated: new Date().toISOString(),
    accounts: {},
  };
  const accountsMap: Record<string, Record<string, unknown>> =
    existingSeq.accounts && typeof existingSeq.accounts === 'object' && !Array.isArray(existingSeq.accounts)
      ? { ...(existingSeq.accounts as Record<string, Record<string, unknown>>) }
      : {};

  const liveRaw = readJsonObject(liveAuthPath);
  const liveAuth = isValidCodexAuth(liveRaw) ? liveRaw : null;
  const liveExists = existsSync(liveAuthPath);

  // Codex rotates refresh tokens, so the live file is often the only copy that still
  // works. Bring its slot up to date before anything here can replace the live file.
  if (liveAuth) {
    const liveSlot = findCodexSlot(accountsMap, extractCodexIdentity(liveAuth));
    if (liveSlot !== null) {
      const newest = pickPreferredCodexAuth(readSaved(liveSlot), liveAuth);
      if (newest === liveAuth) {
        writeAuth(credPath(liveSlot), liveAuth);
      }
    }
  }

  const warnings: string[] = [];
  let mayActivate = activate || !liveExists;
  if (activate && liveExists) {
    // Someone may be signed in here who was never saved. Save them before any entry is
    // read, so an older copy of the same login in the file cannot take their place.
    const liveId = liveAuth ? extractCodexIdentity(liveAuth) : null;
    if (!liveAuth || !liveId?.email) {
      mayActivate = false;
      warnings.push('Codex is signed in with a login SwapDeck cannot identify, so it was left active.');
    } else if (findCodexSlot(accountsMap, liveId) === null) {
      const slot = nextCodexSlot(codexDir, accountsMap);
      writeAuth(credPath(slot), liveAuth);
      accountsMap[slot] = {
        email: liveId.email,
        accountId: liveId.accountId || liveId.email,
        ...(typeof liveAuth.auth_mode === 'string' ? { authMode: liveAuth.auth_mode } : {}),
        ...(liveId.planType ? { planType: liveId.planType } : {}),
        added: new Date().toISOString(),
      };
      warnings.push(`Saved ${liveId.email}, which was signed in to Codex here, as #${slot}.`);
    }
  }

  let imported = 0;
  let overwritten = 0;
  let skipped = 0;
  let resolvedActiveSlot: number | null = null;
  let activeAuthToWrite: Record<string, unknown> | null = null;

  for (const entry of payload.accounts) {
    const id = extractCodexIdentity(entry.auth);
    // The token decides whose login this is; the label in the file could be wrong.
    const entryEmail = id.email || entry.email || `codex-${entry.number}`;
    const entryAccountId = id.accountId || entry.accountId || '';
    const isTargetActive = payload.activeAccountNumber === entry.number;
    const existingSlot = findCodexSlot(accountsMap, { email: entryEmail, accountId: entryAccountId });

    if (existingSlot !== null) {
      const saved = readSaved(existingSlot);
      const localIsNewer = !options?.freshSignIn && saved !== null && isNewerCodexAuth(saved, entry.auth);
      if (!force || localIsNewer) {
        skipped += 1;
        if (force) {
          warnings.push(`Kept the newer Codex sign-in already here for ${entryEmail}.`);
        }
        if (isTargetActive) {
          resolvedActiveSlot = Number(existingSlot);
          activeAuthToWrite = saved ?? entry.auth;
        }
        continue;
      }
    }

    const targetSlot = existingSlot ?? nextCodexSlot(codexDir, accountsMap, entry.number);
    if (existingSlot !== null) {
      overwritten += 1;
    } else {
      imported += 1;
    }

    writeAuth(credPath(targetSlot), entry.auth);

    const record: Record<string, unknown> = {
      ...(accountsMap[targetSlot] ?? {}),
      email: entryEmail,
      added: entry.added ?? new Date().toISOString(),
    };
    if (typeof entry.auth.auth_mode === 'string') record.authMode = entry.auth.auth_mode;
    if (entryAccountId) record.accountId = entryAccountId;
    if (entry.planType || id.planType) record.planType = entry.planType || id.planType;
    if (entry.alias) record.alias = entry.alias;
    if (!options?.freshSignIn) {
      if (entry.standby) record.standby = true;
      else delete record.standby;
      if (entry.disabled) record.disabled = true;
      else delete record.disabled;
    }
    accountsMap[targetSlot] = record;

    if (isTargetActive || activeAuthToWrite === null) {
      resolvedActiveSlot = Number(targetSlot);
      activeAuthToWrite = entry.auth;
    }
  }

  const shouldActivate = activeAuthToWrite !== null && mayActivate;

  atomicWritePrivateFile(
    seqPath,
    `${JSON.stringify(
      {
        ...existingSeq,
        activeAccountNumber: shouldActivate ? resolvedActiveSlot : (existingSeq.activeAccountNumber ?? null),
        lastUpdated: new Date().toISOString(),
        accounts: accountsMap,
      },
      null,
      2,
    )}\n`,
    platform,
  );

  if (shouldActivate && activeAuthToWrite !== null) {
    writeAuth(liveAuthPath, activeAuthToWrite);
  }

  const cfgRes = ensureCodexFileStoreConfig(codexHome, platform);
  if (cfgRes.warning) {
    warnings.push(cfgRes.warning);
  }

  return {
    imported,
    overwritten,
    skipped,
    activatedSlot: shouldActivate ? resolvedActiveSlot : null,
    warnings,
  };
}

/** Reads the login a `codex login` run left in a throwaway CODEX_HOME. */
/** Same person and the same ChatGPT workspace. */
export function sameCodexAccount(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return sameCodexLogin(extractCodexIdentity(a), extractCodexIdentity(b));
}

export function readCodexSignIn(codexHome: string): Record<string, unknown> | null {
  const auth = readJsonObject(join(codexHome, 'auth.json'));
  return isValidCodexAuth(auth) ? auth : null;
}

/**
 * Stores a login that was just issued by `codex login`. The live login changes only
 * when the renewed account is the one Codex is using, or when nobody is signed in.
 */
export function applyCodexSignIn(
  auth: Record<string, unknown>,
  options?: SessionStoreEnv & { expectedNumber?: number },
): { number: number; email: string; activated: boolean } {
  const id = extractCodexIdentity(auth);
  if (!id.email) {
    throw new Error('The new Codex login does not say which account it belongs to. Nothing was changed.');
  }
  const seq = readJsonObject(join(resolveBackupRoot(options, true), 'codex', 'sequence.json'));
  const accounts = (seq?.accounts ?? {}) as Record<string, Record<string, unknown>>;
  if (options?.expectedNumber !== undefined) {
    const record = accounts[String(options.expectedNumber)];
    if (!record) {
      throw new Error(`Codex account #${options.expectedNumber} no longer exists. Nothing was changed.`);
    }
    if (!sameCodexLogin(id, codexRecordIdentity(record))) {
      const expected = codexRecordIdentity(record).email;
      throw new Error(
        id.email.toLowerCase() === expected.toLowerCase()
          ? `You signed in as ${id.email} in a different ChatGPT workspace than ${expected}. Nothing was changed.`
          : `You signed in as ${id.email}, not ${expected}. Nothing was changed.`,
      );
    }
  }
  const live = readJsonObject(join(resolveCodexHome(options), 'auth.json'));
  const isLive = isValidCodexAuth(live) && sameCodexLogin(id, extractCodexIdentity(live));
  const slot = findCodexSlot(accounts, id) ?? nextCodexSlot(join(resolveBackupRoot(options, true), 'codex'), accounts);
  const result = importCodexAccounts(
    {
      activeAccountNumber: Number(slot),
      accounts: [{ number: Number(slot), email: id.email, accountId: id.accountId, planType: id.planType, auth }],
    },
    { ...options, force: true, activate: isLive, freshSignIn: true },
  );
  return { number: Number(slot), email: id.email, activated: result.activatedSlot !== null };
}

/** Login the Codex CLI is using, for a running engine. Null for API keys and keyring logins. */
export function readLiveCodexLogin(
  options?: SessionStoreEnv,
  now = Date.now(),
): { accessToken: string; accountId: string; email: string; expired: boolean } | null {
  const live = readJsonObject(join(resolveCodexHome(options), 'auth.json'));
  if (!isValidCodexAuth(live)) return null;
  const tokens = live.tokens as Record<string, unknown> | undefined;
  const { email, accountId } = extractCodexIdentity(live);
  if (typeof tokens?.access_token !== 'string' || !tokens.access_token || !accountId) return null;
  const exp = decodeJwtPayload(tokens.access_token).exp;
  return {
    accessToken: tokens.access_token,
    accountId,
    email,
    expired: typeof exp === 'number' && exp * 1000 <= now + 5 * 60_000,
  };
}

/** Whether the live Codex access token has simply run out; Codex renews those itself. */
export function isLiveCodexTokenExpired(options?: SessionStoreEnv, now = Date.now()): boolean {
  const live = readJsonObject(join(resolveCodexHome(options), 'auth.json'));
  const tokens = live?.tokens as Record<string, unknown> | undefined;
  const exp = decodeJwtPayload(tokens?.access_token).exp;
  return typeof exp !== 'number' || exp * 1000 <= now;
}

export function exportAgyAccounts(
  options?: SessionStoreEnv & { accountNumber?: number },
): AgyExportPayload | null {
  const backupRoot = resolveBackupRoot(options, false);
  const agyDir = join(backupRoot, 'agy');
  const roster = readJsonObject(join(agyDir, 'accounts.json'));
  if (!roster || !roster.accounts || typeof roster.accounts !== 'object' || Array.isArray(roster.accounts)) {
    return null;
  }
  const rawAccounts = roster.accounts as Record<string, Record<string, unknown>>;
  const slotKeys = Object.keys(rawAccounts)
    .filter((k) => /^\d+$/.test(k))
    .sort((a, b) => Number(a) - Number(b));
  const targetKeys =
    options?.accountNumber !== undefined
      ? slotKeys.filter((k) => Number(k) === options.accountNumber)
      : slotKeys;

  const accounts: AgyExportAccount[] = [];
  for (const key of targetKeys) {
    const rec = rawAccounts[key];
    const cred = readJsonObject(join(agyDir, `account-${key}.json`));
    if (!cred) continue;
    const email = typeof rec.email === 'string' ? rec.email : '';
    if (!email) continue;
    accounts.push({
      number: Number(key),
      email,
      authMethod: typeof rec.authMethod === 'string' ? rec.authMethod : 'consumer',
      standby: rec.standby === true ? true : undefined,
      added: typeof rec.added === 'string' ? rec.added : undefined,
      credential: cred,
    });
  }

  if (accounts.length === 0) return null;
  return {
    activeAccountNumber:
      typeof roster.activeAccountNumber === 'number' ? roster.activeAccountNumber : null,
    accounts,
  };
}

export function importAgyAccounts(
  payload: AgyExportPayload,
  options?: SessionStoreEnv & { force?: boolean },
): ProviderImportCounts {
  const platform = getPlatform(options);
  const force = options?.force ?? false;

  if (!payload || !Array.isArray(payload.accounts) || payload.accounts.length === 0) {
    throw new Error('Antigravity export payload has no accounts.');
  }

  // Pass 1: validate all entries before writing.
  for (const entry of payload.accounts) {
    if (!entry.email || !entry.email.includes('@')) {
      throw new Error(`Invalid Antigravity email: ${String(entry.email)}`);
    }
    const token =
      entry.credential && typeof entry.credential.token === 'object' && entry.credential.token !== null
        ? (entry.credential.token as Record<string, unknown>)
        : null;
    if (
      !token ||
      typeof token.access_token !== 'string' ||
      !token.access_token ||
      typeof token.refresh_token !== 'string' ||
      !token.refresh_token
    ) {
      throw new Error(`Invalid Antigravity OAuth token for ${entry.email}.`);
    }
  }

  const backupRoot = resolveBackupRoot(options, true);
  const agyDir = join(backupRoot, 'agy');
  const rosterPath = join(agyDir, 'accounts.json');
  const existingRoster = readJsonObject(rosterPath) ?? { version: 1, accounts: {} };
  const accountsMap: Record<string, Record<string, unknown>> =
    existingRoster.accounts && typeof existingRoster.accounts === 'object' && !Array.isArray(existingRoster.accounts)
      ? { ...(existingRoster.accounts as Record<string, Record<string, unknown>>) }
      : {};

  let imported = 0;
  let overwritten = 0;
  let skipped = 0;

  for (const entry of payload.accounts) {
    // The credential decides whose login this is; the label in the file could be wrong.
    const owner = typeof entry.credential.id_token_email === 'string' ? entry.credential.id_token_email : '';
    const emailLower = (owner.includes('@') ? owner : entry.email).trim().toLowerCase();
    const existingSlot =
      Object.entries(accountsMap).find(
        ([, rec]) => typeof rec.email === 'string' && rec.email.toLowerCase() === emailLower,
      )?.[0] ?? null;

    let targetSlot: string;
    if (existingSlot !== null) {
      if (!force) {
        skipped += 1;
        continue;
      }
      targetSlot = existingSlot;
      overwritten += 1;
    } else {
      const desired = String(entry.number);
      if (Number.isInteger(entry.number) && entry.number >= 1 && !(desired in accountsMap)) {
        targetSlot = desired;
      } else {
        const maxNum = Object.keys(accountsMap)
          .filter((k) => /^\d+$/.test(k))
          .reduce((max, k) => Math.max(max, Number(k)), 0);
        targetSlot = String(maxNum + 1);
      }
      imported += 1;
    }

    atomicWritePrivateFile(
      join(agyDir, `account-${targetSlot}.json`),
      `${JSON.stringify(entry.credential, null, 2)}\n`,
      platform,
    );
    const rec: Record<string, unknown> = {
      email: emailLower,
      authMethod: entry.authMethod || 'consumer',
    };
    if (entry.standby) rec.standby = true;
    if (entry.added) rec.added = entry.added;
    accountsMap[targetSlot] = rec;
  }

  atomicWritePrivateFile(
    rosterPath,
    `${JSON.stringify({ ...existingRoster, version: 1, accounts: accountsMap }, null, 2)}\n`,
    platform,
  );

  return {
    imported,
    overwritten,
    skipped,
    activatedSlot: null,
    warnings: [],
  };
}

export function ensureClaudeOnboardingComplete(opts?: SessionStoreEnv): boolean {
  const cfgPath = resolveClaudeGlobalConfigPath(opts);
  if (!existsSync(cfgPath)) {
    return false;
  }
  const obj = readJsonObject(cfgPath);
  if (!obj || obj.hasCompletedOnboarding !== undefined) {
    return false;
  }
  obj.hasCompletedOnboarding = true;
  atomicWritePrivateFile(cfgPath, `${JSON.stringify(obj, null, 2)}\n`, getPlatform(opts));
  return true;
}

export function resolveClaudeCredentialsPath(opts?: SessionStoreEnv): string {
  const homeDir = getHome(opts);
  const env = getEnv(opts);
  const cfgDirRaw = env.CLAUDE_CONFIG_DIR?.trim();
  const cfgDir = cfgDirRaw ? expandHome(cfgDirRaw, homeDir) : join(homeDir, '.claude');
  const secureRaw = env.CLAUDE_SECURESTORAGE_CONFIG_DIR;
  if (secureRaw === undefined) {
    return join(cfgDir, '.credentials.json');
  }
  const trimmed = secureRaw.trim();
  const secureHome = trimmed ? expandHome(trimmed, homeDir) : join(homeDir, '.claude');
  return join(secureHome, '.credentials.json');
}

function claudeTokenExpiry(credentials: unknown): number | null {
  let doc = credentials;
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc);
    } catch {
      return null;
    }
  }
  const oauth = (doc as { claudeAiOauth?: { expiresAt?: unknown } } | null)?.claudeAiOauth;
  return typeof oauth?.expiresAt === 'number' ? oauth.expiresAt : null;
}

/**
 * Leaves out accounts whose login in the file is older than the one Claude Code uses
 * here. Loading it would replace a working refresh token with one already spent.
 */
export function dropStaleClaudeAccounts(
  envelope: ClaudeExportEnvelope,
  opts?: SessionStoreEnv,
): { envelope: ClaudeExportEnvelope; kept: string[] } {
  const account = readJsonObject(resolveClaudeGlobalConfigPath(opts))?.oauthAccount as
    | Record<string, unknown>
    | undefined;
  const liveEmail = typeof account?.emailAddress === 'string' ? account.emailAddress.toLowerCase() : '';
  const liveOrg = typeof account?.organizationUuid === 'string' ? account.organizationUuid : '';
  const liveExpiry = claudeTokenExpiry(readJsonObject(resolveClaudeCredentialsPath(opts)));
  if (!liveEmail || liveExpiry === null) {
    return { envelope, kept: [] };
  }
  const kept: string[] = [];
  const accounts = envelope.accounts.filter((entry) => {
    const expiry = claudeTokenExpiry(entry.credentials);
    const isLive =
      entry.email.toLowerCase() === liveEmail && (!entry.organizationUuid || entry.organizationUuid === liveOrg);
    if (!isLive || expiry === null || expiry >= liveExpiry) {
      return true;
    }
    kept.push(entry.email);
    return false;
  });
  return { envelope: { ...envelope, accounts }, kept };
}

export function clearLiveClaudeCredentialsIfMoved(
  moved: Array<{ email: string; organizationUuid?: string }>,
  opts?: SessionStoreEnv,
): boolean {
  const cfgPath = resolveClaudeGlobalConfigPath(opts);
  const cfg = readJsonObject(cfgPath);
  const oauthAccount =
    cfg?.oauthAccount && typeof cfg.oauthAccount === 'object' && !Array.isArray(cfg.oauthAccount)
      ? (cfg.oauthAccount as Record<string, unknown>)
      : null;
  const liveEmail =
    typeof oauthAccount?.emailAddress === 'string'
      ? oauthAccount.emailAddress.trim().toLowerCase()
      : '';

  const liveOrg = typeof oauthAccount?.organizationUuid === 'string' ? oauthAccount.organizationUuid : '';

  // Never touch a login that is not one of the moved accounts, or cannot be identified.
  const isMoved = moved.some(
    (a) =>
      Boolean(liveEmail) &&
      a.email.trim().toLowerCase() === liveEmail &&
      (!a.organizationUuid || !liveOrg || a.organizationUuid === liveOrg),
  );
  if (!isMoved) {
    return false;
  }

  let changed = false;
  if (cfg && 'oauthAccount' in cfg) {
    delete cfg.oauthAccount;
    atomicWritePrivateFile(cfgPath, `${JSON.stringify(cfg, null, 2)}\n`, getPlatform(opts));
    changed = true;
  }
  const credPath = resolveClaudeCredentialsPath(opts);
  if (existsSync(credPath)) {
    unlinkSync(credPath);
    changed = true;
  }
  return changed;
}

export function clearLiveCodexAuthIfMoved(
  moved: Array<{ email?: string; accountId?: string }>,
  opts?: SessionStoreEnv,
): boolean {
  const authPath = join(resolveCodexHome(opts), 'auth.json');
  if (!existsSync(authPath)) {
    return false;
  }
  const auth = readJsonObject(authPath);
  if (!auth) {
    return false;
  }
  const identity = extractCodexIdentity(auth);
  const isMoved = moved.some((a) => sameCodexLogin(identity, { email: a.email ?? '', accountId: a.accountId ?? '' }));
  if (!isMoved) {
    return false;
  }
  unlinkSync(authPath);
  return true;
}
