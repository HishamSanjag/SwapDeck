import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AgyChatKeeper, readAgyTermsAcceptedBy, readOpenAgyChat } from '../src/core/agyChat.ts';

const FAST = { poll: 5, resetWait: 80, termsWait: 400, openDelays: [10, 10, 10] };
const NEW = 'new@gmail.com';
const later = (ms: number, run: () => void) => setTimeout(run, ms);

function setup(initial: string | null) {
  const chat = { id: initial as string | null, opened: [] as string[], followed: [] as string[], ignoreOpens: 0, terms: NEW as string | undefined };
  const keeper = new AgyChatKeeper(
    {
      current: () => chat.id,
      termsAcceptedBy: () => chat.terms,
      follow: async (email) => {
        chat.followed.push(email);
      },
      open: async (id) => {
        chat.opened.push(id);
        if (chat.ignoreOpens > 0) chat.ignoreOpens -= 1;
        else chat.id = id;
      },
    },
    FAST,
  );
  return { chat, keeper };
}

test('the open Antigravity chat comes back after the extension resets', async () => {
  const { chat, keeper } = setup('chat-1');
  keeper.remember(true);
  later(20, () => (chat.id = null));
  assert.equal(await keeper.restore(NEW), true);
  assert.deepEqual(chat.opened, ['chat-1']);
  assert.deepEqual(chat.followed, [NEW]);

  // The welcome page can swallow the first attempt.
  chat.opened = [];
  chat.ignoreOpens = 1;
  keeper.remember(true);
  later(20, () => (chat.id = null));
  assert.equal(await keeper.restore(NEW), true);
  assert.equal(chat.opened.length, 2);
});

test('the chat waits until Google\'s welcome page is closed, which resets it again', async () => {
  const { chat, keeper } = setup('chat-1');
  chat.terms = 'old@gmail.com';
  keeper.remember(true);
  later(10, () => (chat.id = null));
  const restoring = keeper.restore(NEW);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(chat.opened, [], 'nothing opens behind the page');
  chat.terms = 'New@gmail.com';
  assert.equal(await restoring, true);
  assert.deepEqual(chat.opened, ['chat-1']);
});

test('no chat is forced open when there was none, nothing reset, or another one was opened', async () => {
  const fresh = setup(null);
  fresh.keeper.remember(true);
  assert.equal(await fresh.keeper.restore(NEW), false);
  assert.deepEqual(fresh.chat.followed, [NEW], 'the account is followed even without a chat');

  const closed = setup('chat-1');
  closed.keeper.remember(true);
  assert.equal(await closed.keeper.restore(NEW), false);

  const other = setup('chat-1');
  other.keeper.remember(true);
  later(10, () => (other.chat.id = 'chat-2'));
  assert.equal(await other.keeper.restore(NEW), false);
  assert.deepEqual([fresh.chat.opened, closed.chat.opened, other.chat.opened], [[], [], []]);
});

test('another window remembers its chat even if it checks after the reset', async () => {
  const { chat, keeper } = setup('chat-1');
  keeper.remember();
  chat.id = null;
  keeper.remember();
  assert.equal(await keeper.restore(NEW), true);
});

test('readOpenAgyChat reads what the extension saved for this window', () => {
  const dir = mkdtempSync(join(tmpdir(), 'swapdeck-chat-'));
  try {
    const own = join(dir, 'hishamsanjag.swapdeck');
    mkdirSync(own);
    assert.equal(readOpenAgyChat(undefined), undefined);
    assert.equal(readOpenAgyChat(own), undefined);
    const db = new DatabaseSync(join(dir, 'state.vscdb'));
    db.exec('CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB)');
    assert.equal(readOpenAgyChat(own), null);
    const save = db.prepare('INSERT OR REPLACE INTO ItemTable VALUES (?, ?)');
    save.run('google.google-antigravity', JSON.stringify({ lastConversationId: 'abc-123' }));
    assert.equal(readOpenAgyChat(own), 'abc-123');
    save.run('google.google-antigravity', JSON.stringify({ 'antigravity-storage': { 'agy.onboarding.lastLoginUsername': 'a@gmail.com' } }));
    assert.equal(readAgyTermsAcceptedBy(own), 'a@gmail.com');
    save.run('google.google-antigravity', Buffer.from('{}'));
    assert.equal(readAgyTermsAcceptedBy(own), null);
    assert.equal(readOpenAgyChat(own), null);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
