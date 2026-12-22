import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_GROUP_ORDER,
  computeAutoSwitchQueue,
  normalizeGroupOrder,
  reorderGroupIds,
} from '../src/core/autoOrder.ts';
import type { AccountRow, ProviderSnapshot } from '../src/core/types.ts';

function makeAccount(overrides: Partial<AccountRow> & { number: number }): AccountRow {
  return {
    email: `acct${overrides.number}@acme.dev`,
    active: false,
    disabled: false,
    standby: false,
    usageStatus: 'ok',
    windows: [],
    windowsSource: 'usage',
    ...overrides,
  };
}

function makeProvider(
  accounts: AccountRow[],
  activeAccountNumber: number | null = 1,
): ProviderSnapshot {
  return {
    id: 'claude',
    label: 'Claude',
    schemaVersion: 1,
    capabilities: {
      switch: true,
      strategies: ['best'],
      disable: true,
      standby: true,
      autoSwitch: true,
      restartAfterSwitch: false,
      sessionMode: true,
    },
    activeAccountNumber,
    accounts,
    error: null,
  };
}

test('computeAutoSwitchQueue (best): orders by headroom desc, standby last, excludes ineligible', () => {
  const provider = makeProvider([
    makeAccount({ number: 1, alias: 'current', active: true, windows: [{ id: '5h', label: '5h', pct: 80 }] }),
    makeAccount({ number: 2, alias: 'busy', windows: [{ id: '5h', label: '5h', pct: 70 }, { id: '7d', label: '7d', pct: 20 }] }),
    makeAccount({ number: 3, alias: 'fresh', windows: [{ id: '5h', label: '5h', pct: 12 }, { id: '7d', label: '7d', pct: 15 }] }),
    makeAccount({ number: 4, alias: 'standby-hi', standby: true, windows: [{ id: '5h', label: '5h', pct: 5 }] }),
    makeAccount({ number: 5, alias: 'paused', disabled: true, windows: [{ id: '5h', label: '5h', pct: 0 }] }),
    makeAccount({ number: 6, alias: 'expired', usageStatus: 'token_expired', windows: [{ id: '5h', label: '5h', pct: 0 }] }),
    makeAccount({ number: 7, alias: 'blocked', usePlan: { state: 'blocked', until: null, unusedPct: null }, windows: [{ id: '5h', label: '5h', pct: 0 }] }),
    makeAccount({ number: 8, alias: 'exhausted', windows: [{ id: '5h', label: '5h', pct: 100 }] }),
  ]);

  const queue = computeAutoSwitchQueue(provider, 'best');
  assert.equal(queue.strategy, 'best');
  assert.equal(queue.provider, 'claude');
  assert.deepEqual(
    queue.items.map((i) => ({ rank: i.rank, accountNumber: i.accountNumber, label: i.label, standby: i.standby, headroomPct: i.headroomPct, reason: i.reason })),
    [
      { rank: 1, accountNumber: 3, label: 'fresh', standby: false, headroomPct: 85, reason: '85% left' },
      { rank: 2, accountNumber: 2, label: 'busy', standby: false, headroomPct: 30, reason: '30% left' },
      { rank: 3, accountNumber: 4, label: 'standby-hi', standby: true, headroomPct: 95, reason: '95% left · standby' },
    ],
  );
});

test('computeAutoSwitchQueue (consume-first): orders by soonest weekly reset', () => {
  const provider = makeProvider([
    makeAccount({ number: 1, active: true, windows: [{ id: '5h', label: '5h', pct: 50 }] }),
    makeAccount({
      number: 2,
      alias: 'later',
      windows: [{ id: '7d', label: '7d', pct: 10, resetsAt: '2026-12-28T00:00:00Z' }],
    }),
    makeAccount({
      number: 3,
      alias: 'soon',
      windows: [{ id: '7d', label: 'Weekly', pct: 40, resetsAt: '2026-12-22T00:00:00Z' }],
    }),
    makeAccount({
      number: 4,
      alias: 'no-weekly',
      windows: [{ id: '5h', label: '5h', pct: 5 }],
    }),
  ]);

  const queue = computeAutoSwitchQueue(provider, 'consume-first');
  assert.deepEqual(
    queue.items.map((i) => i.accountNumber),
    [3, 2, 4],
  );
  assert.equal(queue.items[0].reason, 'resets soonest');
  assert.equal(queue.items[2].reason, '95% left');
});

test('computeAutoSwitchQueue (next-available): orders circularly after activeAccountNumber', () => {
  const provider = makeProvider(
    [
      makeAccount({ number: 1, alias: 'one' }),
      makeAccount({ number: 2, alias: 'two' }),
      makeAccount({ number: 3, alias: 'three', active: true }),
      makeAccount({ number: 4, alias: 'four' }),
      makeAccount({ number: 5, alias: 'five', standby: true }),
    ],
    3,
  );

  const queue = computeAutoSwitchQueue(provider, 'next-available');
  assert.deepEqual(
    queue.items.map((i) => i.accountNumber),
    [4, 1, 2, 5],
  );
  assert.equal(queue.items[0].reason, 'next slot');
  assert.equal(queue.items[3].reason, 'next slot · standby');
});

test('normalizeGroupOrder deduplicates, ignores invalid IDs, and fills missing groups', () => {
  assert.deepEqual(normalizeGroupOrder(undefined), [...DEFAULT_GROUP_ORDER]);
  assert.deepEqual(
    normalizeGroupOrder(['ready', 'invalid', 'ready', 'sign-in']),
    ['ready', 'sign-in', 'active', 'standby', 'attention'],
  );
});

test('reorderGroupIds handles dragging before/after including hidden groups', () => {
  // User has active, sign-in, ready visible (standby/attention hidden) and drags sign-in after ready.
  assert.deepEqual(
    reorderGroupIds(DEFAULT_GROUP_ORDER, 'sign-in', 'ready', 'after'),
    ['active', 'ready', 'sign-in', 'standby', 'attention'],
  );
  // Drag ready before sign-in.
  assert.deepEqual(
    reorderGroupIds(DEFAULT_GROUP_ORDER, 'ready', 'sign-in', 'before'),
    ['active', 'ready', 'sign-in', 'standby', 'attention'],
  );
  // Drag attention to the very top before active.
  assert.deepEqual(
    reorderGroupIds(DEFAULT_GROUP_ORDER, 'attention', 'active', 'before'),
    ['attention', 'active', 'sign-in', 'ready', 'standby'],
  );
  // Same source & target is a no-op.
  assert.deepEqual(
    reorderGroupIds(DEFAULT_GROUP_ORDER, 'ready', 'ready', 'before'),
    [...DEFAULT_GROUP_ORDER],
  );
});
