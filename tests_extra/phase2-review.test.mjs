// Regression tests for phase 2 review fixes (normalizeBranchDoc clusters, clusterItems seeding,
// collector reading stale cluster fields). No network; temp files only under os.tmpdir().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as nd from '../src/newsData.js';
import * as cl from '../scripts/lib/cluster.mjs';
import * as lib from '../scripts/lib/news.mjs';
import { collect } from '../scripts/collect-news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => readFileSync(path.join(here, '..', 'tests', 'fixtures', f), 'utf8');

const item = (id, date, extra = {}) => ({
  id, date, title_en: 'Title ' + id, source: 'Src' + id, url: 'https://news.example/' + id, impact: 3, ...extra,
});
const doc = (items) => ({ schema: 'teslahub-news/v1', items });

/* ── 1. normalizeBranchDoc ── */

test('1a representative outside the window: 2 in-window members -> 1 card, clusterSize 2, sources 2', () => {
  const r = nd.normalizeBranchDoc(doc([
    item('R', '2026-10-01', { cluster_id: 'R' }),
    item('m2', '2026-12-02', { cluster_id: 'R' }),
    item('m1', '2026-12-01', { cluster_id: 'R' }),
    item('solo', '2026-12-10'),
  ]));
  assert.deepEqual(r.news.map((n) => n.id).sort(), ['m1', 'solo']);
  const card = r.news.find((n) => n.id === 'm1');
  assert.equal(card.clusterSize, 2);
  assert.deepEqual(card.memberIds, ['m1', 'm2']);
  assert.deepEqual(card.sources, [
    { id: 'm1', source: 'Srcm1', url: 'https://news.example/m1' },
    { id: 'm2', source: 'Srcm2', url: 'https://news.example/m2' },
  ]);
  assert.equal(r.total, 2);
});

test('1b bogus sources field ([null], http:// urls) never throws and forged urls are not exposed', () => {
  const run = (sources, memberUrl) => nd.normalizeBranchDoc(doc([
    item('A', '2026-12-10', { cluster_id: 'A', sources }),
    item('B', '2026-12-10', { cluster_id: 'A', url: memberUrl }),
    item('C', '2026-12-09', { cluster_id: 'A' }),
  ]));
  for (const s of [[null], null, 'x', 42, [{ id: 'A', source: 'Evil', url: 'http://evil.example/a' }, { id: 'Z', source: 'Evil', url: 'https://evil.example/z' }]]) {
    const r = run(s, 'http://insecure.example/b');
    assert.equal(r.news.length, 1);
    const card = r.news[0];
    assert.equal(card.id, 'A');
    assert.equal(card.clusterSize, 3);
    assert.deepEqual(card.memberIds, ['A', 'C', 'B']);
    // built from member records only, https only (B's http:// url dropped)
    assert.deepEqual(card.sources.map((x) => x.id), ['A', 'C']);
    const json = JSON.stringify(r);
    assert.ok(!json.includes('evil.example'), 'forged url from sources field leaked');
    assert.ok(!json.includes('insecure.example'), 'non-https member url exposed');
  }
  // fewer than 2 valid sources -> []
  const one = nd.normalizeBranchDoc(doc([
    item('A', '2026-12-10', { cluster_id: 'A' }),
    item('B', '2026-12-10', { cluster_id: 'A', url: 'http://insecure.example/b' }),
  ]));
  assert.deepEqual(one.news[0].sources, []);
  assert.equal(one.news[0].clusterSize, 2);
});

test('1c today impact-5 member under yesterday impact-3 rep: latestDate today, breaking = rep card once', () => {
  const r = nd.normalizeBranchDoc(doc([
    item('R', '2026-12-09', { cluster_id: 'R', impact: 3 }),
    item('M', '2026-12-10', { cluster_id: 'R', impact: 5 }),
    item('M2', '2026-12-10', { cluster_id: 'R', impact: 5 }),
    item('old', '2026-12-01'),
  ]));
  assert.equal(r.latestDate, '2026-12-10');
  assert.deepEqual(r.dates, ['2026-12-10', '2026-12-09', '2026-12-01']);
  assert.deepEqual(r.news.map((n) => n.id).sort(), ['R', 'old']);
  assert.equal(r.breaking.length, 1);
  assert.equal(r.breaking[0].id, 'R');
  assert.equal(r.breaking[0], r.news.find((n) => n.id === 'R'));
});

/* ── 5. clusterItems seeding ── */

const art = (id, source, day, title, extra = {}) => ({
  id, source, url: 'https://news.example/' + id, published_at: day + 'T03:00:00.000Z', date: day,
  title_en: title, summary_en: '', title_ko: null, summary_ko: null, translated_at: null, translated_by: null,
  category: '기타', impact: 3, sentiment: 'neutral', ...extra,
});

test('5 previous group B,C kept even though earlier A matches only B', () => {
  const A = art('n_000000000000000a', 'Electrek', '2026-12-01', 'Tesla Cybercab launches Miami robotaxi rides 100');
  const B = art('n_000000000000000b', 'Teslarati', '2026-12-02', 'Tesla Cybercab launches Miami robotaxi rides');
  const C = art('n_000000000000000c', 'Not a Tesla App', '2026-12-02', 'Tesla Cybercab launches Miami robotaxi rides 200');
  assert.equal(cl.pairMatches(A, B), true);
  assert.equal(cl.pairMatches(B, C), true);
  assert.equal(cl.pairMatches(A, C), false);

  // without history the plain rule puts A,B together
  const fresh = new Map(cl.clusterItems([A, B, C]).map((x) => [x.id, x]));
  assert.equal(fresh.get(B.id).cluster_id, A.id);

  const prev = [A, { ...B, cluster_id: B.id, cluster_size: 2 }, { ...C, cluster_id: B.id, cluster_size: 2 }];
  const out = cl.clusterItems(prev);
  const by = new Map(out.map((x) => [x.id, x]));
  assert.equal(by.get(B.id).cluster_id, B.id);
  assert.equal(by.get(C.id).cluster_id, B.id);
  assert.equal(by.get(B.id).cluster_size, 2);
  assert.equal(by.get(A.id).cluster_id, A.id);
  assert.equal(by.get(A.id).cluster_size, 1);
  assert.deepEqual(by.get(B.id).sources.map((s) => s.id), [B.id, C.id]);
  assert.deepEqual(cl.clusterItems(out), out, 'idempotent');
});

test('5b a previous group that no longer matches pairwise is not seeded', () => {
  const A = art('n_000000000000000a', 'Electrek', '2026-12-01', 'Tesla Cybercab launches Miami robotaxi rides 100');
  const C = art('n_000000000000000c', 'Not a Tesla App', '2026-12-02', 'Tesla Cybercab launches Miami robotaxi rides 200');
  const out = cl.clusterItems([{ ...A, cluster_id: A.id }, { ...C, cluster_id: A.id }]);
  assert.ok(out.every((x) => x.cluster_size === 1 && x.cluster_id === x.id));
});

/* ── 6. collector with stale cluster fields in the existing file ── */

const NOW = '2026-12-11T07:00:00.000Z';
const routes = (url) => {
  if (url === 'https://electrek.co/guides/tesla/feed/') return [200, fx('rss_electrek.xml')];
  if (/^https:\/\/www\.notateslaapp\.com\/rss\?page=\d+$/.test(url)) return [200, fx('rss_notateslaapp.xml')];
  if (url === 'https://www.teslarati.com/feed/') return [200, fx('rss_teslarati.xml')];
  if (/^https:\/\/www\.teslarati\.com\/wp-json\/wp\/v2\/posts\?/.test(url)) return /page=1&/.test(url) ? [200, fx('wp_teslarati.json')] : [400, '{}'];
  return [404, ''];
};
const deps = {
  fetchFn: async (u) => { const [s, b] = routes(u); return { status: s, ok: s < 300, text: async () => b }; },
  execFileFn: (c, a, o, cb) => { const e = new Error('ENOENT'); e.code = 'ENOENT'; cb(e, '', ''); },
  delayMs: 0, nowIso: NOW, log: () => {}, error: () => {},
};

test('6 existing file with cluster_id pointing to a missing item: collect exits 0 and output passes validateDoc', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'teslahub-p2r-'));
  try {
    const out = path.join(dir, 'news.json');
    const src = JSON.parse(fx('news_ccf4de1.json'));
    const victim = src.items[0].id;
    src.items[0] = { ...src.items[0], cluster_id: 'n_ffffffffffffffff', cluster_size: 0, sources: [null] };
    assert.notDeepEqual(lib.validateDoc(src), [], 'precondition: raw file fails strict validation');
    writeFileSync(out, JSON.stringify(src, null, 2) + '\n');
    assert.equal(await collect(['--out', out], deps), 0);
    const res = JSON.parse(readFileSync(out, 'utf8'));
    assert.deepEqual(lib.validateDoc(res), []);
    const v = res.items.find((i) => i.id === victim);
    assert.ok(v && res.items.some((i) => i.id === v.cluster_id));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('6b core-field errors in the existing file still exit 3', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'teslahub-p2r-'));
  try {
    const out = path.join(dir, 'news.json');
    const src = JSON.parse(fx('news_ccf4de1.json'));
    delete src.items[0].title_ko;
    const before = JSON.stringify(src, null, 2) + '\n';
    writeFileSync(out, before);
    assert.equal(await collect(['--out', out], deps), 3);
    assert.equal(readFileSync(out, 'utf8'), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
