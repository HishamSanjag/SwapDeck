import assert from 'node:assert/strict';
import test from 'node:test';
import { adopt, EMPTY_LINEAGE, loginFingerprint, observe, related, shouldTake, type Lineage, type Offer } from '../src/core/loginLineage.ts';

const offer = (current: string | null, replaced: string[] = [], works = true): Offer => ({ key: 'k', email: 'a@x.dev', organizationName: '', current, replaced, works });
const seen = (...logins: string[]): Lineage => logins.reduce((l, f) => observe(l, f, false), EMPTY_LINEAGE);

test('a device takes a login only when it replaced its own', () => {
  assert.equal(shouldTake(seen('a'), false, offer('b', ['a'])), true, 'renewed on the other device');
  assert.equal(shouldTake(seen('a', 'b'), false, offer('a')), false, 'an older copy');
  assert.equal(shouldTake(seen('a'), false, offer('a')), false, 'the same login');
  assert.equal(shouldTake(seen('mine'), false, offer('theirs', ['older'])), false, 'each device signed in by itself');
  assert.equal(shouldTake(seen('a'), false, offer('b', ['a'], false)), false, 'it does not work there either');
  assert.equal(shouldTake(seen('a'), false, offer(null, ['a'])), false);
});

test('a dead login is repaired, but never with one already known to be dead', () => {
  const dead = observe(seen('a', 'b'), 'b', true);
  assert.equal(shouldTake(dead, true, offer('other')), true);
  assert.equal(shouldTake(dead, true, offer('a')), false, 'replaced here before');
  assert.equal(shouldTake(dead, true, offer('b')), false, 'refused here');
  const deleted = observe(seen('a'), null, true);
  assert.deepEqual([deleted.current, deleted.refused], ['a', ['a']], 'Claude Code deletes a login after a refusal');
  assert.equal(shouldTake(deleted, true, offer('b', ['a'])), true);
});

test('loading an old file does not make the old login look new', () => {
  const back = observe(seen('a', 'b', 'c'), 'a', false);
  assert.deepEqual(back, { current: 'a', replaced: [], refused: [] });
  // The device that still has "c" must not go back to "a", and this one gets "c" again.
  assert.equal(shouldTake(seen('a', 'b', 'c'), false, offer(back.current, back.replaced)), false);
  assert.equal(shouldTake(back, false, offer('c', ['a', 'b'])), true);
});

test('history survives taking a login over', () => {
  const own = adopt(seen('a'), offer('c', ['a', 'b']));
  assert.deepEqual(own, { current: 'c', replaced: ['a', 'b'], refused: [] });
  assert.equal(shouldTake(seen('b'), false, offer(own.current, own.replaced)), true, 'a third device that missed "c"');
  assert.equal(related(seen('b'), offer('c', ['a', 'b'])), true);
  assert.equal(related(seen('z'), offer('c', ['a', 'b'])), false);
});

test('a login is named without revealing it', () => {
  const named = loginFingerprint({ claudeAiOauth: { accessToken: 'access', refreshToken: 'secret' } });
  assert.match(String(named), /^[0-9a-f]{64}$/);
  assert.equal(loginFingerprint({ claudeAiOauth: { accessToken: 'renewed', refreshToken: 'secret' } }), named);
  for (const empty of [null, {}, 'sk-ant-api03-x', { claudeAiOauth: { accessToken: '', refreshToken: '' } }]) assert.equal(loginFingerprint(empty), null);
});
