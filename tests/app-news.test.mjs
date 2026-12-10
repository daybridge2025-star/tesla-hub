// Acceptance tests for the app-side news adapter (src/newsData.js, plain JS, no JSX). DO NOT EDIT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as nd from '../src/newsData.js';
import * as lib from '../scripts/lib/news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => readFileSync(path.join(here, 'fixtures', f), 'utf8');
const NOW = new Date('2026-12-10T13:00:00Z'); // 22:00 KST

test('constants: branch URL first, Worker /news fallback', () => {
  assert.equal(nd.BRANCH_NEWS_URL, 'https://raw.githubusercontent.com/daybridge2025-star/tesla-hub/news-data/news.json');
  assert.equal(nd.WORKER_NEWS_URL, 'https://tesla-proxy.daybridge2025.workers.dev/news?days=30');
});

test('normalizeBranchDoc -> legacy item shape used by NewsTab; Korean preferred, English fallback flagged', () => {
  const now = '2026-12-10T13:00:00.000Z';
  const snap = JSON.parse(fx('worker_news_sample.json')).news.map((n) => lib.fromSnapshotItem(n));
  const rss = lib.parseFeed(fx('rss_teslarati.xml'), 'Teslarati', now);
  const doc = lib.buildDoc(lib.mergeItems(snap, rss, now), {}, now);
  const r = nd.normalizeBranchDoc(doc);
  assert.equal(r.news.length, 8);
  for (const n of r.news) {
    for (const k of ['id', 'date', 'source', 'sourceUrl', 'titleKo', 'titleEn', 'summaryKo', 'category', 'impact', 'sentiment', 'translated']) assert.ok(k in n, k);
    assert.ok(n.titleKo && n.titleKo.length > 0, 'titleKo never empty (falls back to English)');
  }
  const en = r.news.find((n) => n.id === rss[0].id);
  assert.equal(en.translated, false); assert.equal(en.titleKo, rss[0].title_en);
  const ko = r.news.find((n) => n.id === snap[0].id);
  assert.equal(ko.translated, true); assert.equal(ko.titleKo, snap[0].title_ko);
  assert.deepEqual(r.dates, [...new Set(r.news.map((n) => n.date))].sort().reverse());
  assert.equal(r.latestDate, r.dates[0]);
  assert.ok(r.breaking.every((n) => n.impact === 5) && r.breaking.length <= 3);
});

test('normalizeWorkerResponse keeps Worker data usable (fallback path)', () => {
  const w = JSON.parse(fx('worker_news_sample.json'));
  const r = nd.normalizeWorkerResponse(w);
  assert.equal(r.news.length, 5);
  assert.equal(r.latestDate, '2026-11-27');
  assert.deepEqual(r.dates, [...new Set(w.news.map((n) => n.date))].sort().reverse());
  assert.ok(r.news.every((n) => n.translated === true));
});

test('daysAgo / freshnessLabel use KST calendar days and the newest ARTICLE date, not response time', () => {
  assert.equal(nd.daysAgo('2026-11-27', NOW), 13);
  assert.equal(nd.daysAgo('2026-12-10', NOW), 0);
  assert.equal(nd.daysAgo('2026-12-10', new Date('2026-12-10T15:30:00Z')), 1, '00:30 KST next day');
  assert.equal(nd.freshnessLabel('2026-11-27', NOW), '최신 기사 13일 전 (2026-11-27)');
  assert.equal(nd.freshnessLabel('2026-12-10', NOW), '최신 기사 오늘 (2026-12-10)');
  assert.equal(nd.freshnessLabel(null, NOW), '최신 기사 없음');
  assert.equal(nd.agoLabel('2026-11-03', NOW), '2026-11-03 (37일 전)');
});

test('loadNews: branch first, falls back to Worker on error/invalid/empty, reports which source', async () => {
  const now = '2026-12-10T13:00:00.000Z';
  const doc = lib.buildDoc(lib.mergeItems([], lib.parseFeed(fx('rss_electrek.xml'), 'Electrek', now), now), {}, now);
  const worker = JSON.parse(fx('worker_news_sample.json'));
  const mk = (map) => async (url) => {
    const v = map[url];
    if (v instanceof Error) throw v;
    return { ok: v !== 404, status: v === 404 ? 404 : 200, json: async () => v };
  };
  let r = await nd.loadNews(mk({ [nd.BRANCH_NEWS_URL]: doc, [nd.WORKER_NEWS_URL]: worker }));
  assert.equal(r.via, 'branch'); assert.equal(r.news.length, 3);
  r = await nd.loadNews(mk({ [nd.BRANCH_NEWS_URL]: 404, [nd.WORKER_NEWS_URL]: worker }));
  assert.equal(r.via, 'worker'); assert.equal(r.news.length, 5);
  r = await nd.loadNews(mk({ [nd.BRANCH_NEWS_URL]: new Error('network'), [nd.WORKER_NEWS_URL]: worker }));
  assert.equal(r.via, 'worker');
  r = await nd.loadNews(mk({ [nd.BRANCH_NEWS_URL]: { schema: 'x' }, [nd.WORKER_NEWS_URL]: worker }));
  assert.equal(r.via, 'worker', 'invalid schema -> fallback');
  r = await nd.loadNews(mk({ [nd.BRANCH_NEWS_URL]: { ...doc, items: [] }, [nd.WORKER_NEWS_URL]: worker }));
  assert.equal(r.via, 'worker', 'empty -> fallback');
  await assert.rejects(nd.loadNews(mk({ [nd.BRANCH_NEWS_URL]: 404, [nd.WORKER_NEWS_URL]: 404 })));
});
