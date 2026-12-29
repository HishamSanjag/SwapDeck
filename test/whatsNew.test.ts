import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const { version } = JSON.parse(read('package.json')) as { version: string };

interface News {
  version: string;
  items: Array<{ icon: string; title: string; text: string; tab?: string }>;
}
interface PanelGlobals {
  swapdeckNews: News[];
  swapdeckIcon: { names: string[] };
  swapdeckSettings: { groups: Record<string, string[]>; settings: Record<string, string[]> };
}
const panel = {} as PanelGlobals;
for (const file of ['media/icons.js', 'media/whats-new.js', 'media/settings-text.js']) new Function('window', 'document', read(file))(panel, {});

test('every release tells users what is new, in the panel, the changelog and the README', () => {
  const news = panel.swapdeckNews;
  // A small fix does not need news of its own, a feature release does.
  const series = (v: string | undefined): string | undefined => v?.split('.').slice(0, 2).join('.');
  assert.equal(series(news[0].version), series(version), 'add the new version to media/whats-new.js');
  assert.ok(read('CHANGELOG.md').includes(`## [${version}]`), 'add the new version to CHANGELOG.md');
  const latest = /## What's New[\s\S]*?\*\*(\d+\.\d+\.\d+)\*\*/.exec(read('README.md'))?.[1];
  assert.equal(series(latest), series(version), "add the new version to What's New in README.md");
  const order = news.map((n) => n.version.split('.').reduce((sum, part) => sum * 1000 + Number(part), 0));
  assert.deepEqual(order, [...order].sort((a, b) => b - a), 'newest first');
  for (const item of news.flatMap((n) => n.items)) {
    assert.ok(item.title && item.text.length < 190, `keep it short: ${item.title}`);
    assert.ok(item.tab === undefined || ['accounts', 'auto', 'config', 'system'].includes(item.tab), item.title);
  }
});

test('every setting of ccswap has a name and says what it does', () => {
  const { groups, settings } = panel.swapdeckSettings;
  // From `ccswap config list`. Add new ones here when a newer ccswap is checked.
  const known = read('test/fixtures/config-keys-v1.15.txt').split(/\s+/).filter(Boolean);
  assert.equal(known.length, 75);
  assert.deepEqual(known.filter((key) => !settings[key]), []);
  assert.deepEqual(known.filter((key) => !groups[key.split('.')[0]]), []);
  for (const [key, [name, text]] of [...Object.entries(settings), ...Object.entries(groups)]) {
    assert.ok(name && text && /[.]$/.test(text) && text.length < 150, `${key} needs one or two short sentences`);
  }
  const names = Object.keys(settings).map((key) => `${key.split('.')[0]}: ${settings[key][0]}`);
  assert.equal(new Set(names).size, names.length, 'no two settings of a group share a name');
});

test('every icon that the panel uses exists', () => {
  const names = new Set(panel.swapdeckIcon.names);
  const source = read('media/sidebar.js');
  const used = [
    ...[...source.matchAll(/\bicon(?:End)?: '([a-z-]+)'/g)].map((m) => m[1]),
    ...[...source.matchAll(/iconButton\('([a-z-]+)'/g)].map((m) => m[1]),
    ...[.../ACTION_ICONS = \{([\s\S]*?)\};/.exec(source)![1].matchAll(/: '([a-z-]+)'/g)].map((m) => m[1]),
    ...[.../sectionIcons = \{([\s\S]*?)\};/.exec(source)![1].matchAll(/: '([a-z-]+)'/g)].map((m) => m[1]),
    ...panel.swapdeckNews.flatMap((n) => n.items).map((i) => i.icon),
  ];
  assert.ok(used.length > 60);
  assert.deepEqual(used.filter((name) => !names.has(name)), []);
});
