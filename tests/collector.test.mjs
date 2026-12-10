// Acceptance tests for the news collector (written by Grok_개발 BEFORE implementation).
// DO NOT EDIT (builder must not modify files under tests/). Hashes recorded in ACCEPTANCE.sha256.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as lib from '../scripts/lib/news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => readFileSync(path.join(here, 'fixtures', f), 'utf8');
const CATS = ['FSD', '로보택시', '실적', 'Optimus', '에너지', '규제', '머스크발언', '주가', '기타'];
const SENTS = ['bullish', 'bearish', 'neutral'];
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function checkItem(it, { origin }) {
  assert.match(it.id, /^n_[0-9a-f]{16}$/, 'id = n_ + 16 hex');
  assert.equal(typeof it.source, 'string'); assert.ok(it.source.length > 0);
  assert.match(it.url, /^https:\/\//);
  assert.equal(typeof it.title_en, 'string'); assert.ok(it.title_en.length > 3);
  assert.ok(!/<[a-z\/][^>]*>/i.test(it.title_en), 'no HTML in title_en');
  assert.ok(!/&(amp|#8217|#038|lt|gt|quot);/.test(it.title_en), 'entities decoded in title_en');
  assert.equal(typeof it.summary_en, 'string');
  assert.ok(it.summary_en.length <= 300, 'summary_en <= 300 chars');
  assert.ok(!/<[a-z\/][^>]*>/i.test(it.summary_en), 'no HTML in summary_en');
  assert.ok(!/Read More/i.test(it.summary_en), 'no "Read More" boilerplate');
  assert.match(it.date, DAY);
  assert.match(it.collected_at, ISO);
  assert.ok(CATS.includes(it.category));
  assert.ok(Number.isInteger(it.impact) && it.impact >= 1 && it.impact <= 5);
  assert.ok(SENTS.includes(it.sentiment));
  assert.equal(it.origin, origin);
  for (const k of ['title_ko', 'summary_ko', 'translated_at', 'translated_by']) assert.ok(k in it, `field ${k} present`);
  if (origin === 'rss') {
    assert.match(it.published_at, ISO);
    assert.equal(it.date_basis, 'published');
    assert.equal(it.date, lib.kstDate(it.published_at), 'date = KST day of published_at');
    assert.equal(it.title_ko, null); assert.equal(it.summary_ko, null);
    assert.equal(it.translated_at, null); assert.equal(it.translated_by, null);
  }
}

test('canonicalUrl normalizes host/www/query/hash/trailing slash/scheme', () => {
  const a = lib.canonicalUrl('http://WWW.Teslarati.com/some-post/?utm_source=rss#x');
  assert.equal(a, 'https://teslarati.com/some-post');
  assert.equal(lib.canonicalUrl('https://teslarati.com/some-post'), a);
  assert.equal(lib.makeId('https://www.teslarati.com/some-post/'), lib.makeId('http://teslarati.com/some-post?x=1'));
  assert.match(lib.makeId('https://electrek.co/a'), /^n_[0-9a-f]{16}$/);
  assert.notEqual(lib.makeId('https://electrek.co/a'), lib.makeId('https://electrek.co/b'));
});

test('kstDate converts UTC to Asia/Seoul calendar day', () => {
  assert.equal(lib.kstDate('2026-12-09T22:22:00Z'), '2026-12-10');
  assert.equal(lib.kstDate('2026-12-09T14:59:59Z'), '2026-12-09');
  assert.equal(lib.kstDate('2026-12-09T15:00:00Z'), '2026-12-10');
});

for (const [file, source] of [['rss_electrek.xml', 'Electrek'], ['rss_notateslaapp.xml', 'Not a Tesla App'], ['rss_teslarati.xml', 'Teslarati']]) {
  test(`parseFeed ${source}: 3 valid items, RFC822 pubDate -> ISO UTC`, () => {
    const now = '2026-12-10T13:00:00.000Z';
    const items = lib.parseFeed(fx(file), source, now);
    assert.equal(items.length, 3);
    for (const it of items) { checkItem(it, { origin: 'rss' }); assert.equal(it.source, source); assert.equal(it.collected_at, now); }
  });
}

test('parseFeed Not a Tesla App: exact pubDate and KST date of first item', () => {
  const [first] = lib.parseFeed(fx('rss_notateslaapp.xml'), 'Not a Tesla App', '2026-12-10T13:00:00.000Z');
  assert.equal(first.published_at.slice(0, 19), '2026-12-09T22:22:00');
  assert.equal(first.date, '2026-12-10');
  assert.ok(first.title_en.includes('&') && !first.title_en.includes('&amp;'));
  assert.ok(first.summary_en.startsWith('Tesla'));
});

test('parseWpPosts Teslarati: uses date_gmt as UTC, decodes title, strips excerpt HTML', () => {
  const now = '2026-12-10T13:00:00.000Z';
  const items = lib.parseWpPosts(JSON.parse(fx('wp_teslarati.json')), 'Teslarati', now);
  assert.equal(items.length, 3);
  for (const it of items) checkItem(it, { origin: 'rss' });
  assert.equal(items[0].published_at.slice(0, 19), '2026-12-10T07:22:02');
  assert.ok(items[0].title_en.includes('AT&T'));
  // same article from RSS and WP API must get the same id
  const rss = lib.parseFeed(fx('rss_teslarati.xml'), 'Teslarati', now);
  assert.equal(rss[0].id, items[0].id);
});

test('fromSnapshotItem keeps Korean fields and original KV date (legacy)', () => {
  const snap = JSON.parse(fx('worker_news_sample.json'));
  const conv = snap.news.map((n) => lib.fromSnapshotItem(n));
  conv.forEach((it, i) => {
    const src = snap.news[i];
    checkItem(it, { origin: 'worker-snapshot' });
    assert.equal(it.date, src.date);
    assert.equal(it.date_basis, 'collected');
    assert.equal(it.title_ko, src.titleKo);
    assert.equal(it.summary_ko, src.summaryKo);
    assert.equal(it.title_en, src.titleEn);
    assert.equal(it.category, src.category); assert.equal(it.impact, src.impact); assert.equal(it.sentiment, src.sentiment);
    assert.equal(it.translated_at, src.collectedAt);
    assert.equal(it.translated_by, 'legacy-claude-routine');
    assert.equal(it.legacy_id, src.id);
    assert.equal(it.id, lib.makeId(src.sourceUrl));
  });
});

test('mergeItems: dedupe by id and normalized title; existing (translated) items win; sorted newest first', () => {
  const now = '2026-12-10T13:00:00.000Z';
  const snap = JSON.parse(fx('worker_news_sample.json')).news.map((n) => lib.fromSnapshotItem(n));
  const rss = lib.parseFeed(fx('rss_electrek.xml'), 'Electrek', now);
  // incoming duplicate of a snapshot article (same URL with tracking params, no Korean)
  const dupUrl = { ...rss[0], url: snap[0].url.replace('https://', 'http://www.') + '?utm_source=feed', id: lib.makeId(snap[0].url), title_ko: null };
  // incoming duplicate by title only (different URL)
  const dupTitle = { ...rss[1], url: 'https://electrek.co/other-path', id: lib.makeId('https://electrek.co/other-path'), title_en: '  ' + snap[1].title_en.toUpperCase() + ' ' };
  const out = lib.mergeItems(snap, [...rss, dupUrl, dupTitle, rss[2]], now);
  const ids = out.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length, 'unique ids');
  assert.equal(out.length, snap.length + 3, 'only the 3 genuinely new RSS items are added');
  const kept = out.find((x) => x.id === snap[0].id);
  assert.equal(kept.title_ko, snap[0].title_ko, 'existing translation preserved');
  const keys = out.map((x) => (x.published_at || x.date));
  for (let i = 1; i < out.length; i++) assert.ok(out[i - 1].date >= out[i].date, 'sorted by date desc');
  // idempotent
  const again = lib.mergeItems(out, rss, now);
  assert.deepEqual(again.map((x) => x.id), ids);
});

test('mergeItems never overwrites translations written by the routine', () => {
  const now = '2026-12-10T13:00:00.000Z';
  const rss = lib.parseFeed(fx('rss_notateslaapp.xml'), 'Not a Tesla App', now);
  const translated = rss.map((x) => ({ ...x, title_ko: '번역 제목', summary_ko: '번역 요약', translated_at: now, translated_by: 'grok-routine' }));
  const out = lib.mergeItems(translated, lib.parseFeed(fx('rss_notateslaapp.xml'), 'Not a Tesla App', '2026-12-11T00:00:00.000Z'), now);
  assert.equal(out.length, 3);
  for (const x of out) { assert.equal(x.title_ko, '번역 제목'); assert.equal(x.translated_by, 'grok-routine'); }
});

test('buildDoc: schema, counts, pending translation list, source_status', () => {
  const now = '2026-12-10T13:00:00.000Z';
  const snap = JSON.parse(fx('worker_news_sample.json')).news.map((n) => lib.fromSnapshotItem(n));
  const rss = lib.parseFeed(fx('rss_teslarati.xml'), 'Teslarati', now);
  const status = { Teslarati: { ok: true, count: 3, error: null, fetched_at: now }, Electrek: { ok: false, count: 0, error: 'HTTP 403', fetched_at: now } };
  const doc = lib.buildDoc(lib.mergeItems(snap, rss, now), status, now);
  assert.equal(doc.schema, 'teslahub-news/v1');
  assert.equal(doc.generated_at, now);
  assert.equal(doc.items.length, 8);
  assert.equal(doc.latest_date, doc.items[0].date);
  assert.deepEqual(doc.source_status, status);
  assert.equal(doc.pending_translation, 3, 'items with title_ko === null');
  assert.deepEqual(lib.pendingTranslation(doc).map((x) => x.id).sort(), rss.map((x) => x.id).sort());
  assert.deepEqual(lib.validateDoc(doc), []);
  const bad = structuredClone(doc); bad.items[0].impact = 9; delete bad.items[1].id;
  assert.ok(lib.validateDoc(bad).length >= 2);
});

test('classify returns allowed values and catches obvious categories', () => {
  const c = lib.classify('Tesla Starts Rolling Out FSD V15.1 to Employees', '');
  assert.equal(c.category, 'FSD');
  assert.equal(lib.classify('Tesla Robotaxi expands to Miami', '').category, '로보택시');
  assert.equal(lib.classify('Tesla Optimus robot walks', '').category, 'Optimus');
  assert.equal(lib.classify('Tesla installs Megapack battery in Netherlands', '').category, '에너지');
  for (const t of ['random words', 'SpaceX AT&T']) {
    const r = lib.classify(t, '');
    assert.ok(CATS.includes(r.category) && SENTS.includes(r.sentiment) && Number.isInteger(r.impact));
  }
});
