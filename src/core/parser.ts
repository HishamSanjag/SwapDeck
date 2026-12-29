import { redactSecrets } from './redactor.ts';
import type {
  AccountRow,
  AutoEvent,
  AutoOnceResult,
  CliErrorEnvelope,
  CodexLoginProblem,
  CodexSessionInfo,
  ConfigEntry,
  ConfigSnapshot,
  DesktopWindowEntry,
  EarlyResetInfo,
  HistoryProjection,
  HistorySnapshot,
  ListPayloadFormat,
  ListSnapshot,
  ProviderCapabilities,
  ProviderSnapshot,
  QuotaWindow,
  ResetCredits,
  SpendInfo,
  SpendOffInfo,
  StatusSnapshot,
  SwitchResult,
  TokenStatsSnapshot,
  UnclaimedEntry,
  UsePlan,
} from './types.ts';

export const SUPPORTED_SCHEMA_VERSION = 1;

export class UnsupportedSchemaError extends Error {
  readonly schemaVersion: number;

  constructor(schemaVersion: number, context = 'ccswap JSON payload') {
    super(
      `Unsupported ${context} schemaVersion ${schemaVersion}. This extension supports schemaVersion ${SUPPORTED_SCHEMA_VERSION}. Update the extension for newer ccswap versions.`,
    );
    this.name = 'UnsupportedSchemaError';
    this.schemaVersion = schemaVersion;
  }
}

export class CliParseError extends Error {
  constructor(message: string) {
    super(redactSecrets(message));
    this.name = 'CliParseError';
  }
}

const DEFAULT_PROVIDER_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
  'opencode-ultra': 'OpenCode Ultra',
};

function defaultProviderLabel(id: string): string {
  return DEFAULT_PROVIDER_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

function defaultCapabilitiesFor(id: string): ProviderCapabilities {
  const isClaude = id === 'claude';
  const isCodex = id === 'codex';
  const isOpencode = id === 'opencode-ultra';
  return {
    switch: !isOpencode,
    strategies: isClaude ? ['best', 'next-available', 'consume-first'] : isCodex ? ['best'] : [],
    disable: !isOpencode,
    standby: isClaude || isCodex || id === 'agy',
    autoSwitch: isClaude || isCodex,
    restartAfterSwitch: isCodex || id === 'agy',
    sessionMode: isClaude || isCodex || isOpencode,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function checkSchemaVersion(obj: Record<string, unknown>, context: string): number {
  const sv = asNumber(obj.schemaVersion);
  if (sv !== undefined && sv > SUPPORTED_SCHEMA_VERSION) {
    throw new UnsupportedSchemaError(sv, context);
  }
  return sv ?? SUPPORTED_SCHEMA_VERSION;
}

export function parseErrorEnvelope(stdout: string, stderr: string): CliErrorEnvelope | null {
  const trimmed = stdout.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = asRecord(JSON.parse(trimmed));
      const errObj = parsed ? asRecord(parsed.error) : null;
      if (errObj) {
        return {
          type: asString(errObj.type),
          code: asString(errObj.code),
          message: redactSecrets(asString(errObj.message) ?? 'CLI returned an error envelope.'),
          disposition: asString(errObj.disposition),
        };
      }
    } catch {
      // Fall through to stderr.
    }
  }
  const cleanErr = stderr.trim();
  if (cleanErr.length > 0) {
    return { message: redactSecrets(cleanErr) };
  }
  return null;
}

function normalizeWindowObject(
  id: string,
  label: string,
  raw: Record<string, unknown>,
  durationS: number | null,
  scope: QuotaWindow['scope'] = null,
): QuotaWindow {
  return {
    id,
    label,
    pct: asNumber(raw.pct) ?? null,
    resetsAt: asString(raw.resetsAt) ?? asString(raw.resets_at) ?? null,
    countdown: asString(raw.countdown) ?? null,
    clock: asString(raw.clock) ?? null,
    durationS: asNumber(raw.durationS) ?? durationS,
    scope,
    expectedPct: asNumber(raw.expectedPct) ?? null,
    aheadOfPace: asBoolean(raw.aheadOfPace) ?? null,
    projectedExhaustionAt: asString(raw.projectedExhaustionAt) ?? null,
    willLastToReset: asBoolean(raw.willLastToReset) ?? null,
    share: asNumber(raw.share) ?? null,
    probeAfter: asString(raw.probeAfter) ?? null,
  };
}

function synthesizeWindows(usage: Record<string, unknown> | null): QuotaWindow[] {
  if (!usage) {
    return [];
  }
  const windows: QuotaWindow[] = [];
  const fiveHour = asRecord(usage.fiveHour);
  if (fiveHour) {
    windows.push(normalizeWindowObject('5h', '5h', fiveHour, 18_000, null));
  }
  const sevenDay = asRecord(usage.sevenDay);
  if (sevenDay) {
    windows.push(normalizeWindowObject('7d', '7d', sevenDay, 604_800, null));
  }
  const weekly = asRecord(usage.weekly);
  if (weekly) {
    windows.push(normalizeWindowObject('weekly', 'weekly', weekly, 604_800, null));
  }
  const scoped = Array.isArray(usage.scoped) ? usage.scoped : [];
  for (const item of scoped) {
    const rec = asRecord(item);
    if (!rec) {
      continue;
    }
    const name = asString(rec.name) ?? asString(rec.bucket_id) ?? 'Scoped';
    const win = asString(rec.window);
    const group = asString(rec.group);
    const bucket = asString(rec.bucketId) ?? asString(rec.bucket_id);
    const id = group && bucket ? `${group}/${bucket}/${win ?? 'window'}` : `model:${name}`;
    const label = win ? `${name} (${win})` : name;
    const durationS = win === '5h' ? 18_000 : win === 'weekly' ? 604_800 : null;
    const scope: QuotaWindow['scope'] = group || bucket ? { group, bucket } : { model: name };
    windows.push(normalizeWindowObject(id, label, rec, durationS, scope));
  }
  return windows;
}

function normalizeWindows(row: Record<string, unknown>): {
  windows: QuotaWindow[];
  source: 'usage' | 'lastGood' | null;
} {
  const usage = asRecord(row.usage);
  const lastGood = asRecord(row.lastGoodUsage);
  const rawSource = asString(row.windowsSource);
  const source: 'usage' | 'lastGood' | null =
    rawSource === 'usage' || rawSource === 'lastGood'
      ? rawSource
      : usage
        ? 'usage'
        : lastGood
          ? 'lastGood'
          : null;

  if (Array.isArray(row.windows) && row.windows.length > 0) {
    const windows: QuotaWindow[] = [];
    for (const item of row.windows) {
      const rec = asRecord(item);
      if (!rec) {
        continue;
      }
      const id = asString(rec.id) ?? asString(rec.label) ?? `window-${windows.length}`;
      const label = asString(rec.label) ?? id;
      const scopeRec = asRecord(rec.scope);
      const scope: QuotaWindow['scope'] = scopeRec
        ? {
            model: asString(scopeRec.model),
            group: asString(scopeRec.group),
            bucket: asString(scopeRec.bucket),
          }
        : null;
      windows.push(normalizeWindowObject(id, label, rec, asNumber(rec.durationS) ?? null, scope));
    }
    return { windows, source };
  }

  const fallbackUsage = usage ?? lastGood;
  return {
    windows: synthesizeWindows(fallbackUsage),
    source: fallbackUsage ? (usage ? 'usage' : 'lastGood') : null,
  };
}

function normalizeUsePlan(raw: unknown): UsePlan | null {
  const rec = asRecord(raw);
  if (!rec) {
    return null;
  }
  const state = asString(rec.state);
  if (!state) {
    return null;
  }
  return {
    state,
    until: asString(rec.until) ?? null,
    unusedPct: asNumber(rec.unusedPct) ?? null,
  };
}

function normalizeSpend(usage: Record<string, unknown> | null): SpendInfo | null {
  const rec = usage ? asRecord(usage.spend) : null;
  if (!rec) {
    return null;
  }
  return {
    used: asNumber(rec.used) ?? null,
    limit: asNumber(rec.limit) ?? null,
    pct: asNumber(rec.pct) ?? null,
    currency: asString(rec.currency) ?? null,
    limitReached: asBoolean(rec.limitReached),
    unlimited: asBoolean(rec.unlimited),
  };
}

function normalizeSpendOff(usage: Record<string, unknown> | null): SpendOffInfo | null {
  const rec = usage ? asRecord(usage.spendOff) : null;
  if (!rec) {
    return null;
  }
  return {
    reason: asString(rec.reason),
    userDisabled: asBoolean(rec.userDisabled),
  };
}

function normalizeResetCredits(usage: Record<string, unknown> | null): ResetCredits | null {
  const rec = usage ? asRecord(usage.resetCredits) : null;
  if (!rec) {
    return null;
  }
  const available = asNumber(rec.available);
  if (available == null || !Number.isSafeInteger(available) || available < 0) return null;
  return {
    available,
    earliestExpiresAt: asString(rec.earliestExpiresAt) ?? null,
  };
}

function normalizeEarlyResets(usage: Record<string, unknown> | null): EarlyResetInfo[] {
  if (!usage || !Array.isArray(usage.earlyResets)) {
    return [];
  }
  return usage.earlyResets
    .map((item) => {
      const rec = asRecord(item);
      if (!rec) {
        return null;
      }
      const win = asString(rec.window);
      if (!win) {
        return null;
      }
      return {
        window: win,
        due: typeof rec.due === 'number' || typeof rec.due === 'string' ? rec.due : null,
        seenAt:
          typeof rec.seenAt === 'number' || typeof rec.seenAt === 'string' ? rec.seenAt : null,
      };
    })
    .filter((item) => item !== null);
}

function normalizeSession(raw: unknown): CodexSessionInfo | null {
  const rec = asRecord(raw);
  if (!rec) {
    return null;
  }
  const state = asString(rec.state);
  if (!state) {
    return null;
  }
  return {
    state,
    capturePending: asBoolean(rec.capturePending) ?? false,
    runCount: asNumber(rec.runCount) ?? 0,
    shared: asBoolean(rec.shared) ?? false,
  };
}

function normalizeAccountRow(raw: unknown): AccountRow | null {
  const rec = asRecord(raw);
  if (!rec) {
    return null;
  }
  const number = asNumber(rec.number) ?? 0;
  const email = asString(rec.email) ?? `account-${number}`;
  const usage = asRecord(rec.usage);
  const lastGoodUsage = asRecord(rec.lastGoodUsage);
  const effectiveUsage = usage ?? lastGoodUsage;
  const { windows, source } = normalizeWindows(rec);
  const rawTokens30d = asRecord(rec.tokens30d);
  let tokens30d: Record<string, number> | null = null;
  if (rawTokens30d) {
    tokens30d = {};
    for (const [k, v] of Object.entries(rawTokens30d)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        tokens30d[k] = v;
      }
    }
  }
  const tokenStatusRec = asRecord(rec.tokenStatus);
  const planRec = asRecord(rec.plan);
  const creditsVal = effectiveUsage?.credits;
  const creditAllowanceVal = effectiveUsage?.creditAllowance;

  return {
    number,
    email,
    alias: asString(rec.alias),
    organizationName: asString(rec.organizationName),
    authMode: asString(rec.authMode),
    planType: asString(rec.planType),
    planLabel: planRec ? asString(planRec.label) : undefined,
    planExpired: planRec ? asBoolean(planRec.expired) : undefined,
    threshold: asNumber(rec.threshold) ?? null,
    usableAt: asString(rec.usableAt) ?? null,
    label: asString(rec.label),
    active: asBoolean(rec.active) ?? false,
    disabled: asBoolean(rec.disabled) ?? false,
    standby: asBoolean(rec.standby) ?? false,
    usageStatus: asString(rec.usageStatus) ?? 'unknown',
    windows,
    windowsSource: source,
    binding: effectiveUsage ? (asString(effectiveUsage.binding) ?? null) : null,
    usePlan: normalizeUsePlan(rec.usePlan),
    spend: normalizeSpend(effectiveUsage),
    spendOff: normalizeSpendOff(effectiveUsage),
    credits: typeof creditsVal === 'number' || typeof creditsVal === 'string' ? creditsVal : null,
    creditAllowance:
      typeof creditAllowanceVal === 'number' || typeof creditAllowanceVal === 'string'
        ? creditAllowanceVal
        : null,
    resetCredits: normalizeResetCredits(effectiveUsage),
    earlyResets: normalizeEarlyResets(effectiveUsage),
    session: normalizeSession(rec.session),
    usageFetchedAt: asString(rec.usageFetchedAt) ?? null,
    usageAgeSeconds: asNumber(rec.usageAgeSeconds) ?? null,
    lastGoodFetchedAt: asString(rec.lastGoodFetchedAt) ?? null,
    lastGoodAgeSeconds: asNumber(rec.lastGoodAgeSeconds) ?? null,
    usageError: asString(rec.usageError) ? redactSecrets(asString(rec.usageError)!) : null,
    usageRetryAt: asString(rec.usageRetryAt) ?? null,
    usageNextPollAt: asString(rec.usageNextPollAt) ?? null,
    usageLast429At: asString(rec.usageLast429At) ?? null,
    usageBackoffUntil: asString(rec.usageBackoffUntil) ?? null,
    loginExpiresAt: asString(rec.loginExpiresAt) ?? null,
    liveSession: asBoolean(rec.liveSession),
    learnedCapUsd: asNumber(rec.learnedCapUsd) ?? null,
    resetsAt: asString(rec.resetsAt) ?? null,
    tokens30d,
    tokenStatus: tokenStatusRec ?? null,
    error: asString(rec.error) ? redactSecrets(asString(rec.error)!) : null,
  };
}

function normalizeProviderCapabilities(
  id: string,
  rawCaps: Record<string, unknown> | null,
): ProviderCapabilities {
  const defaults = defaultCapabilitiesFor(id);
  if (!rawCaps) {
    return defaults;
  }
  const strategies = Array.isArray(rawCaps.strategies)
    ? rawCaps.strategies.filter((s): s is string => typeof s === 'string')
    : defaults.strategies;
  return {
    switch: asBoolean(rawCaps.switch) ?? defaults.switch,
    strategies,
    disable: asBoolean(rawCaps.disable) ?? defaults.disable,
    standby: asBoolean(rawCaps.standby) ?? defaults.standby,
    // ccswap has no loop for Antigravity alone, whatever an older one says about it.
    autoSwitch: id !== 'agy' && (asBoolean(rawCaps.autoSwitch) ?? defaults.autoSwitch),
    restartAfterSwitch: asBoolean(rawCaps.restartAfterSwitch) ?? defaults.restartAfterSwitch,
    sessionMode: asBoolean(rawCaps.sessionMode) ?? defaults.sessionMode,
  };
}

function normalizeProviderSection(
  id: string,
  section: Record<string, unknown>,
  labelOverride?: string,
): ProviderSnapshot {
  const schemaVersion = checkSchemaVersion(section, `provider "${id}"`);
  const accounts = Array.isArray(section.accounts)
    ? section.accounts
        .map((row) => normalizeAccountRow(row))
        .filter((row): row is AccountRow => row !== null)
    : [];
  const rawError = asString(section.error);
  return {
    id,
    label: labelOverride ?? asString(section.label) ?? defaultProviderLabel(id),
    schemaVersion,
    capabilities: normalizeProviderCapabilities(id, asRecord(section.capabilities)),
    activeAccountNumber: asNumber(section.activeAccountNumber) ?? null,
    accounts,
    error: rawError ? redactSecrets(rawError) : null,
  };
}

/**
 * Reads `codex usage --json` for logins the server refused. ccswap reports these as
 * text only, so the wording is matched here and nowhere else. Null means no reading.
 */
export function parseCodexLoginProblems(stdout: string): CodexLoginProblem[] | null {
  let root: Record<string, unknown> | null = null;
  try {
    root = asRecord(JSON.parse(stdout));
  } catch {
    return null;
  }
  if (!Array.isArray(root?.accounts)) {
    return null;
  }
  const out: CodexLoginProblem[] = [];
  for (const item of root.accounts) {
    const rec = asRecord(item);
    const number = asNumber(rec?.number);
    const error = asString(rec?.error);
    if (number == null || !error) continue;
    if (/refresh token is expired|no ChatGPT refresh token/i.test(error)) {
      out.push({ number, refreshTokenDead: true });
    } else if (/token is expired or unauthorized/i.test(error)) {
      out.push({ number, refreshTokenDead: false });
    }
  }
  return out;
}

/**
 * ccswap leaves out Antigravity limits that have not been touched, so a model group can
 * lose its 5h bar. Puts them back as unused, for every group and period seen in the list.
 */
export function fillUntouchedAgyWindows(accounts: AccountRow[]): AccountRow[] {
  const periodOf = (w: QuotaWindow): string => w.label.split(' · ').at(-1) ?? '';
  const groups = new Set<string>();
  const periods = new Map<string, number | null>();
  for (const window of accounts.flatMap((a) => a.windows)) {
    if (!window.scope?.group) continue;
    groups.add(window.scope.group);
    periods.set(periodOf(window), window.durationS ?? null);
  }
  return accounts.map((account) => {
    // No windows at all means no reading, which is not the same as unused.
    if (account.windows.length === 0) return account;
    const windows = [...groups].flatMap((group) =>
      [...periods].map(
        ([period, durationS]): QuotaWindow =>
          account.windows.find((w) => w.scope?.group === group && periodOf(w) === period) ?? {
            id: `${group}/untouched/${period}`,
            label: `${group} · ${period}`,
            pct: 0,
            durationS,
            scope: { group },
          },
      ),
    );
    return { ...account, windows: [...windows, ...account.windows.filter((w) => !w.scope?.group)] };
  });
}

export function parseListOutput(
  stdout: string,
  exitCode = 0,
  singleProviderHint = 'claude',
): ListSnapshot {
  const trimmed = stdout.trim();
  if (!trimmed) {
    throw new CliParseError('Empty stdout received from list --json.');
  }
  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(trimmed);
  } catch (err) {
    throw new CliParseError(`Invalid JSON from list --json: ${(err as Error).message}`);
  }
  const root = asRecord(parsedRaw);
  if (!root) {
    throw new CliParseError('Expected JSON object from list --json.');
  }

  const rootError = asRecord(root.error);
  if (rootError) {
    throw new CliParseError(asString(rootError.message) ?? 'CLI returned an error.');
  }

  const rootSchema = checkSchemaVersion(root, 'list --json');
  const fetchedAt = new Date().toISOString();

  // Case 1: Modern v1.9+ with providers[]
  if (Array.isArray(root.providers)) {
    const providers: ProviderSnapshot[] = [];
    for (const item of root.providers) {
      const rec = asRecord(item);
      if (!rec) {
        continue;
      }
      const id = asString(rec.id) ?? `provider-${providers.length}`;
      providers.push(normalizeProviderSection(id, rec, asString(rec.label)));
    }
    const partialError = exitCode !== 0 || providers.some((p) => p.error !== null);
    return {
      format: 'providers-array' as ListPayloadFormat,
      schemaVersion: rootSchema,
      providers,
      partialError,
      fetchedAt,
    };
  }

  // Case 3: Legacy v1.7 bare single-provider payload (has top-level accounts[])
  if (Array.isArray(root.accounts)) {
    const providerId = asString(root.provider) ?? singleProviderHint;
    const section = normalizeProviderSection(providerId, root);
    return {
      format: 'legacy-bare',
      schemaVersion: section.schemaVersion,
      providers: [section],
      partialError: exitCode !== 0 || section.error !== null,
      fetchedAt,
    };
  }

  // Case 2: Transition v1.8 merged top-level provider keys (claude, codex, agy, ...)
  const providers: ProviderSnapshot[] = [];
  for (const [key, value] of Object.entries(root)) {
    if (key === 'schemaVersion' || key === 'error') {
      continue;
    }
    if (value === null) {
      providers.push({
        id: key,
        label: defaultProviderLabel(key),
        schemaVersion: rootSchema,
        capabilities: defaultCapabilitiesFor(key),
        activeAccountNumber: null,
        accounts: [],
        error: 'Provider returned no data.',
      });
      continue;
    }
    const sec = asRecord(value);
    if (sec && (Array.isArray(sec.accounts) || 'activeAccountNumber' in sec || 'provider' in sec)) {
      providers.push(normalizeProviderSection(key, sec));
    }
  }

  if (providers.length === 0) {
    throw new CliParseError('Unrecognized list --json payload shape (no providers or accounts found).');
  }

  return {
    format: 'merged-keys',
    schemaVersion: rootSchema,
    providers,
    partialError: exitCode !== 0 || providers.some((p) => p.error !== null),
    fetchedAt,
  };
}

export function parseStatusOutput(stdout: string, provider = 'claude'): StatusSnapshot {
  const root = asRecord(JSON.parse(stdout.trim()));
  if (!root) {
    throw new CliParseError('Expected JSON object from status --json.');
  }
  const errObj = asRecord(root.error);
  if (errObj) {
    throw new CliParseError(asString(errObj.message) ?? 'status --json returned an error.');
  }
  const schemaVersion = checkSchemaVersion(root, 'status --json');
  const activeObj = asRecord(root.active);
  const sessionsRaw = Array.isArray(root.sessions) ? root.sessions : undefined;
  const sessions = sessionsRaw
    ?.map((item) => {
      const rec = asRecord(item);
      if (!rec) {
        return null;
      }
      const num = asNumber(rec.number);
      const sess = normalizeSession(rec.session);
      if (num === undefined || !sess) {
        return null;
      }
      return { number: num, session: sess };
    })
    .filter((item): item is { number: number; session: CodexSessionInfo } => item !== null);

  return {
    schemaVersion,
    provider: asString(root.provider) ?? provider,
    activeAccountNumber: asNumber(root.activeAccountNumber) ?? asNumber(activeObj?.number) ?? null,
    account: activeObj ? normalizeAccountRow(activeObj) : null,
    sessions,
    rawError: null,
  };
}

export function parseSwitchOutput(stdout: string): SwitchResult {
  const root = asRecord(JSON.parse(stdout.trim()));
  if (!root) {
    throw new CliParseError('Expected JSON object from switch --json.');
  }
  const errObj = asRecord(root.error);
  if (errObj) {
    throw new CliParseError(asString(errObj.message) ?? 'switch --json returned an error.');
  }
  const schemaVersion = checkSchemaVersion(root, 'switch --json');
  return {
    schemaVersion,
    switched: asBoolean(root.switched) ?? false,
    from: typeof root.from === 'number' || typeof root.from === 'string' ? root.from : null,
    to: typeof root.to === 'number' || typeof root.to === 'string' ? root.to : null,
    reason: asString(root.reason) ?? null,
    message: asString(root.message) ? redactSecrets(asString(root.message)!) : null,
    restartRequired: asBoolean(root.restartRequired),
  };
}

export function parseHistoryOutput(stdout: string): HistorySnapshot {
  const root = asRecord(JSON.parse(stdout.trim()));
  if (!root) {
    throw new CliParseError('Expected JSON object from history --json.');
  }
  const errObj = asRecord(root.error);
  if (errObj) {
    throw new CliParseError(asString(errObj.message) ?? 'history --json returned an error.');
  }
  const schemaVersion = checkSchemaVersion(root, 'history --json');
  const days = asNumber(root.days) ?? 7;
  const rows = Array.isArray(root.rows) ? root.rows : [];
  const rawProjections = Array.isArray(root.projections) ? root.projections : [];

  const projections: HistoryProjection[] = rawProjections
    .map((item) => {
      const rec = asRecord(item);
      if (!rec) {
        return null;
      }
      const points = Array.isArray(rec.points)
        ? rec.points
            .map((p) => {
              const pr = asRecord(p);
              const ts = pr ? asString(pr.ts) : undefined;
              const pct = pr ? asNumber(pr.pct) : undefined;
              return ts !== undefined && pct !== undefined ? { ts, pct } : null;
            })
            .filter((p): p is { ts: string; pct: number } => p !== null)
        : [];
      return {
        provider: asString(rec.provider) ?? 'claude',
        accountNumber: asNumber(rec.accountNumber) ?? asNumber(rec.number) ?? 0,
        window: asString(rec.window) ?? '7d',
        latestPct: asNumber(rec.latestPct) ?? null,
        resetsAt: asString(rec.resetsAt) ?? null,
        ratePerDay: asNumber(rec.ratePerDay) ?? null,
        projectedFullAt: asString(rec.projectedFullAt) ?? null,
        willHitBeforeReset: asBoolean(rec.willHitBeforeReset) ?? null,
        summary: asString(rec.summary) ?? null,
        points,
      };
    })
    .filter((p) => p !== null);

  return {
    schemaVersion,
    days,
    projections,
    rowCount: rows.length,
  };
}

function configGroupFor(key: string): string {
  const dot = key.indexOf('.');
  if (dot <= 0) {
    return 'general';
  }
  return key.slice(0, dot);
}

function formatConfigDisplay(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  return JSON.stringify(value);
}

export function parseConfigListOutput(stdout: string): ConfigSnapshot {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { schemaVersion: SUPPORTED_SCHEMA_VERSION, entries: [], unrecognizedKeys: [], format: 'text' };
  }

  if (trimmed.startsWith('{')) {
    const root = asRecord(JSON.parse(trimmed));
    if (!root) {
      throw new CliParseError('Expected JSON object from config list --json.');
    }
    const errObj = asRecord(root.error);
    if (errObj) {
      throw new CliParseError(asString(errObj.message) ?? 'config list --json returned an error.');
    }
    const schemaVersion = checkSchemaVersion(root, 'config list --json');
    const entries: ConfigEntry[] = [];
    const unrecognizedKeys: string[] = Array.isArray(root.unrecognized)
      ? root.unrecognized.filter((k): k is string => typeof k === 'string')
      : [];

    if (Array.isArray(root.settings)) {
      for (const item of root.settings) {
        const rec = asRecord(item);
        const key = rec ? asString(rec.key) : undefined;
        if (!rec || !key) {
          continue;
        }
        entries.push({
          key,
          value: rec.value,
          displayValue: redactSecrets(formatConfigDisplay(rec.value)),
          isSet: asBoolean(rec.isSet) ?? false,
          group: configGroupFor(key),
          source: asString(rec.source),
        });
      }
    } else if (asRecord(root.settings)) {
      for (const [key, value] of Object.entries(asRecord(root.settings)!)) {
        entries.push({
          key,
          value,
          displayValue: redactSecrets(formatConfigDisplay(value)),
          isSet: true,
          group: configGroupFor(key),
        });
      }
    } else {
      for (const [key, value] of Object.entries(root)) {
        if (key === 'schemaVersion' || key === 'unrecognized' || key === 'path') {
          continue;
        }
        entries.push({
          key,
          value,
          displayValue: redactSecrets(formatConfigDisplay(value)),
          isSet: true,
          group: configGroupFor(key),
        });
      }
    }
    return { schemaVersion, entries, unrecognizedKeys, format: 'json' };
  }

  // Fallback for legacy plain-text `ccswap config list` output: "key = value (default)"
  const entries: ConfigEntry[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('Warning:')) {
      continue;
    }
    const match = /^([a-zA-Z0-9_.-]+)\s*=\s*(.+)$/.exec(clean);
    if (!match) {
      continue;
    }
    const key = match[1];
    const rawValue = match[2].trim();
    const isDefault = /\(default\)\s*$/i.test(rawValue);
    const displayValue = redactSecrets(rawValue.replace(/\s*\(default\)\s*$/i, '').trim());
    entries.push({
      key,
      value: displayValue,
      displayValue,
      isSet: !isDefault,
      group: configGroupFor(key),
    });
  }
  return { schemaVersion: SUPPORTED_SCHEMA_VERSION, entries, unrecognizedKeys: [], format: 'text' };
}

export function parseAutoOnceOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  provider: string,
  dryRun: boolean,
): AutoOnceResult {
  const events: AutoEvent[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) {
      continue;
    }
    try {
      const rec = asRecord(JSON.parse(trimmed));
      if (!rec) {
        continue;
      }
      const eventName = asString(rec.event) ?? 'unknown';
      const sv = asNumber(rec.schemaVersion) ?? SUPPORTED_SCHEMA_VERSION;
      events.push({
        ...rec,
        schemaVersion: sv,
        event: eventName,
        ts: asString(rec.ts),
        provider: asString(rec.provider),
        message: asString(rec.message) ? redactSecrets(asString(rec.message)!) : undefined,
        reason: asString(rec.reason) ? redactSecrets(asString(rec.reason)!) : undefined,
      });
    } catch {
      // Ignore non-JSON lines in event stream to stay tolerant of notices.
    }
  }

  let outcome: AutoOnceResult['outcome'] = 'error';
  if (exitCode === 0) {
    outcome = 'switched';
  } else if (exitCode === 2) {
    outcome = 'no-action';
  } else if (exitCode === 3) {
    outcome = 'blocked';
  } else {
    outcome = 'error';
  }

  let errEnvelope = outcome === 'error' ? parseErrorEnvelope(stdout, stderr) : null;
  if (outcome === 'switched' && !events.some((e) => e.event === 'switch')) {
    // It also exits with 0 when another auto-switch is running, and then it did nothing.
    errEnvelope = parseErrorEnvelope(stdout, '');
    if (errEnvelope) outcome = 'error';
  }
  return {
    provider,
    dryRun,
    exitCode,
    outcome,
    events,
    errorMessage: errEnvelope?.message ?? null,
  };
}

export function parseUnclaimedOutput(stdout: string): UnclaimedEntry[] {
  const entries: UnclaimedEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const clean = redactSecrets(line.trim());
    if (!clean || /^no unclaimed/i.test(clean) || /^unclaimed/i.test(clean) || clean.startsWith('---')) {
      continue;
    }
    const idMatch = /^([a-zA-Z0-9._:-]{4,})\s+(.*)$/.exec(clean);
    if (idMatch) {
      const [, slot, reason] = /^slot\s+(\S+)\s+(.+)$/i.exec(idMatch[2]) ?? [null, '', idMatch[2]];
      // The id begins with the time in UTC, as in 20261006T102044.
      const at = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/.exec(idMatch[1]);
      entries.push({
        id: idMatch[1],
        slot: /^\d+$/.test(slot) ? Number(slot) : undefined,
        reason: reason.trim(),
        savedAt: at ? `${at[1]}-${at[2]}-${at[3]}T${at[4]}:${at[5]}:${at[6]}Z` : null,
        // The newest sign-in of a saved account, which ccswap has yet to put in place.
        needed: /^consume-gate-(?!slot-removed)/.test(reason.trim()),
      });
    }
  }
  return entries;
}

export function parseDesktopWindowsOutput(stdout: string): DesktopWindowEntry[] {
  const entries: DesktopWindowEntry[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const clean = redactSecrets(line.trim());
    if (
      !clean ||
      /^no (?:claude )?desktop windows/i.test(clean) ||
      /^claude desktop windows/i.test(clean) ||
      clean.startsWith('---')
    ) {
      continue;
    }
    const open = /\b(open|running|active)\b/i.test(clean) && !/\bclosed\b/i.test(clean);
    const numMatch = /#?(\d+)\b/.exec(clean);
    const emailMatch = /([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+)/.exec(clean);
    const label = emailMatch?.[1] ?? (numMatch ? `Account #${numMatch[1]}` : clean.split(/\s{2,}/)[0] ?? clean);
    entries.push({
      label,
      accountHint: numMatch?.[1] ?? emailMatch?.[1],
      open,
      detail: clean,
      rawLine: clean,
    });
  }
  return entries;
}

export function parseTokensOutput(stdout: string, hours: number): TokenStatsSnapshot {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { hours, summary: 'No local prompt token logs found for this period.', totals: null, format: 'text' };
  }
  if (trimmed.startsWith('{')) {
    try {
      const root = asRecord(JSON.parse(trimmed));
      if (root) {
        const totalsSource = asRecord(root.totals) ?? asRecord(root.summary) ?? root;
        const totals: Record<string, number> = {};
        for (const [k, v] of Object.entries(totalsSource)) {
          if (k === 'schemaVersion' || k === 'hours' || k === 'limit') {
            continue;
          }
          if (typeof v === 'number' && Number.isFinite(v)) {
            totals[k] = v;
          }
        }
        const keys = Object.keys(totals);
        const summary =
          keys.length > 0
            ? keys.map((k) => `${k}: ${totals[k].toLocaleString()}`).join(' · ')
            : `Local prompt logs analyzed for last ${hours}h.`;
        return { hours, summary: redactSecrets(summary), totals: keys.length > 0 ? totals : null, format: 'json' };
      }
    } catch {
      // Fall through to plain-text mode.
    }
  }
  return {
    hours,
    summary: redactSecrets(trimmed.split(/\r?\n/).slice(0, 6).join(' · ')),
    totals: null,
    format: 'text',
  };
}
