import assert from 'node:assert/strict';
import test from 'node:test';
import { AgyPanelLink } from '../src/core/agyPanel.ts';

const GOOGLE = 'google.google-antigravity';

function setup(panel: Record<string, unknown> | null) {
  const world = {
    saved: { other: 1, ...(panel ? { 'antigravity-storage': panel } : {}) } as Record<string, unknown>,
    own: {} as Record<string, unknown>,
    writes: 0,
    signals: [] as Array<{ id: string; key: string; value: Record<string, unknown> }>,
    logs: [] as string[],
  };
  const memory = {
    get: (key: string) => world.own[key],
    update: async (key: string, value: unknown) => void (world.own[key] = value),
    _storage: {
      initializeExtensionStorage: async (shared: boolean, id: string) => {
        assert.deepEqual([shared, id], [true, GOOGLE]);
        return structuredClone(world.saved);
      },
      setValue: async (shared: boolean, id: string, value: Record<string, unknown>) => {
        assert.deepEqual([shared, id], [true, GOOGLE]);
        world.writes += 1;
        world.saved = value;
      },
    },
  };
  const secrets = {
    _id: 'hishamsanjag.swapdeck',
    async store(key: string, value: string) {
      const id = this._id;
      await Promise.resolve();
      world.signals.push({ id, key, value: JSON.parse(value) as Record<string, unknown> });
    },
  };
  const log = (message: string) => void world.logs.push(message);
  return { world, memory, secrets, log, link: new AgyPanelLink({ memory, secrets, log }) };
}

const accepted = (world: { saved: Record<string, unknown> }) =>
  (world.saved['antigravity-storage'] as Record<string, unknown>)['agy.onboarding.lastLoginUsername'];

test('an account that accepted the welcome page here is not asked again', async () => {
  const { world, link, secrets } = setup({ 'agy.onboarding.lastLoginUsername': 'One@gmail.com', 'agy.onboarding.lastLoginIsGcpTos': 'false', theme: 'x' });
  await link.follow('two@gmail.com');
  assert.equal(world.writes, 0, 'an account that never accepted still sees the page');
  assert.equal(accepted(world), 'One@gmail.com');

  // The person presses Continue for the second account, which Google records.
  const panel = world.saved['antigravity-storage'] as Record<string, unknown>;
  panel['agy.onboarding.lastLoginUsername'] = 'two@gmail.com';
  panel['agy.onboarding.lastLoginIsGcpTos'] = 'true';
  await link.follow('one@gmail.com');
  assert.deepEqual(world.saved, {
    other: 1,
    'antigravity-storage': { 'agy.onboarding.lastLoginUsername': 'one@gmail.com', 'agy.onboarding.lastLoginIsGcpTos': 'false', theme: 'x' },
  });
  await link.follow('two@gmail.com');
  assert.equal(accepted(world), 'two@gmail.com');
  assert.equal((world.saved['antigravity-storage'] as Record<string, unknown>)['agy.onboarding.lastLoginIsGcpTos'], 'true');

  assert.deepEqual(world.signals.map((s) => [s.id, s.key, s.value.email]), [
    [GOOGLE, 'antigravity.authSync', 'two@gmail.com'],
    [GOOGLE, 'antigravity.authSync', 'one@gmail.com'],
    [GOOGLE, 'antigravity.authSync', 'two@gmail.com'],
  ]);
  assert.equal(secrets._id, 'hishamsanjag.swapdeck');
  assert.deepEqual(world.logs, []);
});

test('when Google cleared the acceptance, it may ask again', async () => {
  const { world, link } = setup({ 'agy.onboarding.lastLoginUsername': 'one@gmail.com' });
  await link.follow('one@gmail.com');
  world.saved['antigravity-storage'] = {};
  await link.follow('one@gmail.com');
  assert.equal(world.writes, 0);
  const never = setup(null);
  await never.link.follow('one@gmail.com');
  assert.equal(never.world.writes, 0);
});

test('a VS Code version that works differently is left alone', async () => {
  const { world, memory, secrets, log } = setup({ 'agy.onboarding.lastLoginUsername': 'one@gmail.com' });
  const plain = new AgyPanelLink({ memory: { get: memory.get, update: memory.update }, secrets: { store: secrets.store }, log });
  await plain.follow('two@gmail.com');
  await new AgyPanelLink({ memory: undefined, secrets: undefined, log }).follow('two@gmail.com');
  assert.deepEqual([world.writes, world.signals.length, world.logs.length], [0, 0, 4]);
  assert.ok(world.logs.every((line) => !line.includes('@')), 'no email in the log');

  memory._storage.initializeExtensionStorage = () => Promise.reject(new Error('gone'));
  await new AgyPanelLink({ memory, secrets, log }).follow('two@gmail.com');
  assert.equal(world.signals.length, 1, 'the panel is still told');
});
