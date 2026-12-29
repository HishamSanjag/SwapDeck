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
}
const panel = {} as PanelGlobals;
for (const file of ['media/icons.js', 'media/whats-new.js']) new Function('window', 'document', read(file))(panel, {});

test('every release tells users what is new, in the panel, the changelog and the README', () => {
  const news = panel.swapdeckNews;
  assert.equal(news[0].version, version, 'add the new version to media/whats-new.js');
  assert.ok(read('CHANGELOG.md').includes(`## [${version}]`), 'add the new version to CHANGELOG.md');
  const latest = /## What's New[\s\S]*?\*\*(\d+\.\d+\.\d+)\*\*/.exec(read('README.md'))?.[1];
  assert.equal(latest, version, "add the new version to What's New in README.md");
  const order = news.map((n) => n.version.split('.').reduce((sum, part) => sum * 1000 + Number(part), 0));
  assert.deepEqual(order, [...order].sort((a, b) => b - a), 'newest first');
  for (const item of news.flatMap((n) => n.items)) {
    assert.ok(item.title && item.text.length < 190, `keep it short: ${item.title}`);
    assert.ok(item.tab === undefined || ['accounts', 'auto', 'config', 'system'].includes(item.tab), item.title);
  }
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
