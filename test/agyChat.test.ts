import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { AgyChatKeeper, readOpenAgyChat } from '../src/core/agyChat.ts';

const FAST = { poll: 5, resetWait: 80, openDelays: [10, 10, 10] };
const later = (ms: number, run: () => void) => setTimeout(run, ms);

function setup(initial: string | null) {
  const chat = { id: initial as string | null, opened: [] as string[], ignoreOpens: 0 };
  const keeper = new AgyChatKeeper(
    {
      current: () => chat.id,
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
  assert.equal(await keeper.restore(), true);
  assert.deepEqual(chat.opened, ['chat-1']);

  // The welcome page can swallow the first attempt.
  chat.opened = [];
  chat.ignoreOpens = 1;
  keeper.remember(true);
  later(20, () => (chat.id = null));
  assert.equal(await keeper.restore(), true);
  assert.equal(chat.opened.length, 2);
});

test('no chat is forced open when there was none, nothing reset, or another one was opened', async () => {
  const fresh = setup(null);
  fresh.keeper.remember(true);
  assert.equal(await fresh.keeper.restore(), false);

  const closed = setup('chat-1');
  closed.keeper.remember(true);
  assert.equal(await closed.keeper.restore(), false);

  const other = setup('chat-1');
  other.keeper.remember(true);
  later(10, () => (other.chat.id = 'chat-2'));
  assert.equal(await other.keeper.restore(), false);
  assert.deepEqual([fresh.chat.opened, closed.chat.opened, other.chat.opened], [[], [], []]);
});

test('another window remembers its chat even if it checks after the reset', async () => {
  const { chat, keeper } = setup('chat-1');
  keeper.remember();
  chat.id = null;
  keeper.remember();
  assert.equal(await keeper.restore(), true);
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
    save.run('google.google-antigravity', Buffer.from('{}'));
    assert.equal(readOpenAgyChat(own), null);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
