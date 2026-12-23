import type { AccountGroupId, AccountRow, AutoSwitchQueue, AutoSwitchQueueItem, ProviderSnapshot } from './types.ts';

export const DEFAULT_GROUP_ORDER: readonly AccountGroupId[] = [
  'active',
  'sign-in',
  'ready',
  'standby',
  'attention',
];

const VALID_GROUP_IDS = new Set<string>(DEFAULT_GROUP_ORDER);

export function normalizeGroupOrder(input: unknown): AccountGroupId[] {
  const result: AccountGroupId[] = [];
  const seen = new Set<AccountGroupId>();
  if (Array.isArray(input)) {
    for (const raw of input) {
      if (typeof raw === 'string' && VALID_GROUP_IDS.has(raw)) {
        const id = raw as AccountGroupId;
        if (!seen.has(id)) {
          seen.add(id);
          result.push(id);
        }
      }
    }
  }
  for (const id of DEFAULT_GROUP_ORDER) {
    if (!seen.has(id)) {
      result.push(id);
    }
  }
  return result;
}

export function reorderGroupIds(
  currentOrder: readonly AccountGroupId[],
  draggedId: AccountGroupId,
  targetId: AccountGroupId,
  position: 'before' | 'after',
): AccountGroupId[] {
  const normalized = normalizeGroupOrder(currentOrder);
  if (draggedId === targetId) {
    return normalized;
  }
  const without = normalized.filter((id) => id !== draggedId);
  const targetIdx = without.indexOf(targetId);
  if (targetIdx < 0) {
    return normalized;
  }
  const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;
  without.splice(insertIdx, 0, draggedId);
  return without;
}

const INELIGIBLE_USAGE_STATUSES = new Set([
  'token_expired',
  'relogin_required',
  'pilot_expired',
  'refresh_conflict',
]);

const WEEKLY_WINDOW_RE = /7d|week/i;
const SLOT_RING = 100000;

interface Candidate {
  account: AccountRow;
  headroomPct: number | null;
  soonestWeeklyMs: number;
}

function isEligible(account: AccountRow): boolean {
  if (account.active || account.disabled) {
    return false;
  }
  if (INELIGIBLE_USAGE_STATUSES.has(account.usageStatus)) {
    return false;
  }
  if (account.usePlan?.state === 'blocked') {
    return false;
  }
  if (account.windows.some((w) => typeof w.pct === 'number' && w.pct >= 100)) {
    return false;
  }
  return true;
}

function computeHeadroomPct(account: AccountRow): number | null {
  const pcts = account.windows
    .map((w) => w.pct)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  if (pcts.length === 0) {
    return null;
  }
  const maxPct = Math.max(...pcts);
  return Math.max(0, Math.min(100, Math.round(100 - maxPct)));
}

function computeSoonestWeeklyMs(account: AccountRow): number {
  let earliest = Infinity;
  for (const w of account.windows) {
    if (!WEEKLY_WINDOW_RE.test(w.id) && !WEEKLY_WINDOW_RE.test(w.label)) {
      continue;
    }
    if (!w.resetsAt) {
      continue;
    }
    const ms = Date.parse(w.resetsAt);
    if (Number.isFinite(ms) && ms < earliest) {
      earliest = ms;
    }
  }
  return earliest;
}

function compareHeadroomDesc(a: Candidate, b: Candidate): number {
  const ah = a.headroomPct ?? -1;
  const bh = b.headroomPct ?? -1;
  if (bh !== ah) {
    return bh - ah;
  }
  if (a.soonestWeeklyMs !== b.soonestWeeklyMs) {
    return a.soonestWeeklyMs - b.soonestWeeklyMs;
  }
  return a.account.number - b.account.number;
}

function sortCandidates(
  candidates: Candidate[],
  strategy: string,
  activeAccountNumber: number | null,
): Candidate[] {
  const copy = [...candidates];
  if (strategy === 'consume-first' || strategy === 'weekly-first') {
    copy.sort((a, b) => {
      if (a.soonestWeeklyMs !== b.soonestWeeklyMs) {
        return a.soonestWeeklyMs - b.soonestWeeklyMs;
      }
      return compareHeadroomDesc(a, b);
    });
    return copy;
  }
  if (strategy === 'next-available') {
    copy.sort((a, b) => {
      if (activeAccountNumber !== null) {
        const da = (a.account.number - activeAccountNumber + SLOT_RING) % SLOT_RING;
        const db = (b.account.number - activeAccountNumber + SLOT_RING) % SLOT_RING;
        if (da !== db) {
          return da - db;
        }
      }
      return a.account.number - b.account.number;
    });
    return copy;
  }
  copy.sort(compareHeadroomDesc);
  return copy;
}

function formatReason(candidate: Candidate, strategy: string): string {
  let base: string;
  if (strategy === 'consume-first' || strategy === 'weekly-first') {
    if (Number.isFinite(candidate.soonestWeeklyMs)) {
      base = 'resets soonest';
    } else {
      base = candidate.headroomPct !== null ? `${candidate.headroomPct}% left` : 'quota unknown';
    }
  } else if (strategy === 'next-available') {
    base = 'next slot';
  } else {
    base = candidate.headroomPct !== null ? `${candidate.headroomPct}% left` : 'quota unknown';
  }
  return candidate.account.standby ? `${base} · standby` : base;
}

export function computeAutoSwitchQueue(
  provider: ProviderSnapshot,
  strategy = 'best',
): AutoSwitchQueue {
  const normalizedStrategy = (strategy || 'best').trim() || 'best';
  const regular: Candidate[] = [];
  const standby: Candidate[] = [];

  for (const account of provider.accounts) {
    if (!isEligible(account)) {
      continue;
    }
    const candidate: Candidate = {
      account,
      headroomPct: computeHeadroomPct(account),
      soonestWeeklyMs: computeSoonestWeeklyMs(account),
    };
    if (account.standby) {
      standby.push(candidate);
    } else {
      regular.push(candidate);
    }
  }

  const ordered = [
    ...sortCandidates(regular, normalizedStrategy, provider.activeAccountNumber),
    ...sortCandidates(standby, normalizedStrategy, provider.activeAccountNumber),
  ];

  const items: AutoSwitchQueueItem[] = ordered.map((candidate, idx) => ({
    rank: idx + 1,
    accountNumber: candidate.account.number,
    label: candidate.account.alias || candidate.account.email,
    standby: candidate.account.standby,
    headroomPct: candidate.headroomPct,
    reason: formatReason(candidate, normalizedStrategy),
  }));

  return {
    strategy: normalizedStrategy,
    provider: provider.id,
    items,
  };
}

/** Follows the login, not its slot number, so moving a slot keeps the chosen place. */
export function accountOrderKey(account: Pick<AccountRow, 'email' | 'organizationName'>): string {
  return `${account.email.toLowerCase()}|${account.organizationName ?? ''}`;
}

/** Accounts missing from the saved order (new ones) go last, by slot number. */
export function applyAccountOrder(accounts: AccountRow[], order: string[] | undefined): AccountRow[] {
  if (!order?.length) {
    return accounts;
  }
  const place = (account: AccountRow): number => {
    const index = order.indexOf(accountOrderKey(account));
    return index < 0 ? order.length : index;
  };
  return [...accounts].sort((a, b) => place(a) - place(b) || a.number - b.number);
}
