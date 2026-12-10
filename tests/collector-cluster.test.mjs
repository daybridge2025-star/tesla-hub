// Phase 2 acceptance: collector writes cluster fields, keeps translations, stays idempotent. No network. Written by Grok_개발 BEFORE implementation. DO NOT EDIT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { collect } from '../scripts/collect-news.mjs';
import * as lib from '../scripts/lib/news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => readFileSync(path.join(here, 'fixtures', f), 'utf8');
const NOW = '2026-12-11T07:00:00.000Z';
const routes = (url) => {
  if (url === 'https://electrek.co/guides/tesla/feed/') return [200, fx('rss_electrek.xml')];
  if (/^https:\/\/www\.notateslaapp\.com\/rss\?page=\d+$/.test(url)) return [200, fx('rss_notateslaapp.xml')];
  if (url === 'https://www.teslarati.com/feed/') return [200, fx('rss_teslarati.xml')];
  if (/^https:\/\/www\.teslarati\.com\/wp-json\/wp\/v2\/posts\?/.test(url)) return /page=1&/.test(url) ? [200, fx('wp_teslarati.json')] : [400, '{}'];
  return [404, ''];
};
const deps = { fetchFn: async (u) => { const [s, b] = routes(u); return { status: s, ok: s < 300, text: async () => b }; },
  execFileFn: (c, a, o, cb) => { const e = new Error('ENOENT'); e.code = 'ENOENT'; cb(e, '', ''); }, delayMs: 0, nowIso: NOW, log: () => {}, error: () => {} };

test('D collector run on real news.json: cluster fields on every item, translations/pending kept, second run no-change, only news.json written', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'teslahub-p2-'));
  try {
    const out = path.join(dir, 'news.json');
    const src = JSON.parse(fx('news_ccf4de1.json'));
    writeFileSync(out, JSON.stringify(src, null, 2) + '\n');
    assert.equal(await collect(['--out', out], deps), 0);
    const doc = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(lib.validateDoc(doc), []);
    const byId = new Map(doc.items.map((i) => [i.id, i]));
    for (const it of src.items) {
      const now = byId.get(it.id);
      assert.ok(now, 'never deletes ' + it.id);
      for (const k of ['title_ko', 'summary_ko', 'translated_at', 'translated_by', 'title_en', 'url', 'date']) assert.equal(now[k], it[k]);
    }
    assert.ok(doc.items.every((i) => typeof i.cluster_id === 'string' && Number.isInteger(i.cluster_size)));
    assert.equal(byId.get('n_f5807b4ea1ec4014').cluster_id, 'n_20ec2e47a1458433');
    assert.equal(byId.get('n_20ec2e47a1458433').sources.length, 3);
    assert.equal(doc.pending_translation, doc.items.filter((i) => i.title_ko === null).length);
    const bytes = readFileSync(out, 'utf8');
    assert.equal(await collect(['--out', out], deps), 0);
    assert.equal(readFileSync(out, 'utf8'), bytes, 'second identical run leaves file unchanged');
    assert.deepEqual(readdirSync(dir), ['news.json'], 'no x_posts.json or other files written');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
