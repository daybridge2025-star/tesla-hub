// Regression tests for review findings on src/newsData.js (validation, 30-day window, breaking window).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as nd from '../src/newsData.js';

const W = { news: [
  { id: 'w1', date: '2026-11-27', titleEn: 'A', titleKo: 'A', impact: 3 },
  { id: 'w2', titleEn: 'no date', titleKo: 'B', impact: 3 },
  { id: 'w3', date: 'yesterday', titleEn: 'bad date', titleKo: 'C', impact: 3 },
] };

const item = (id, date, extra = {}) => ({ id, date, title_en: 'Title ' + id, source: 'S', url: 'https://x/' + id, impact: 3, ...extra });
const doc = (items) => ({ schema: 'teslahub-news/v1', items });
const mk = (branch, worker = W) => async (url) => {
  const v = url === nd.BRANCH_NEWS_URL ? branch : worker;
  return { ok: true, status: 200, json: async () => v };
};

test('branch items:[{}] -> no valid items -> Worker fallback', async () => {
  const r = await nd.loadNews(mk(doc([{}])));
  assert.equal(r.via, 'worker');
});

test('branch: invalid items (missing id / non-string title_en / bad date) are dropped, valid ones kept', async () => {
  const r = await nd.loadNews(mk(doc([
    item('ok1', '2026-12-10'),
    { ...item('x1', '2026-12-10'), id: undefined },
    { ...item('x2', '2026-12-10'), title_en: 42 },
    item('x3', '2026-13-45x'),
    item('x4', null),
    null,
  ])));
  assert.equal(r.via, 'branch');
  assert.deepEqual(r.news.map((n) => n.id), ['ok1']);
});

test('Worker items without a valid date are dropped', () => {
  const r = nd.normalizeWorkerResponse(W);
  assert.deepEqual(r.news.map((n) => n.id), ['w1']);
});

test('branch keeps only latestDate-29 .. latestDate (30 days)', () => {
  const r = nd.normalizeBranchDoc(doc([
    item('d0', '2026-12-10'), item('d29', '2026-11-11'), item('d30', '2026-11-10'), item('old', '2026-09-01'),
  ]));
  assert.deepEqual(r.news.map((n) => n.id).sort(), ['d0', 'd29']);
  assert.equal(r.latestDate, '2026-12-10');
});

test('breaking: impact 5 only from latestDate and the day before, at most 3', () => {
  const r = nd.normalizeBranchDoc(doc([
    item('a', '2026-12-10', { impact: 5 }),
    item('b', '2026-12-09', { impact: 5 }),
    item('c', '2026-12-08', { impact: 5 }),
    item('d', '2026-12-10', { impact: 4 }),
  ]));
  assert.deepEqual(r.breaking.map((n) => n.id), ['a', 'b']);
  const many = nd.normalizeBranchDoc(doc(['p', 'q', 'r', 's'].map((id) => item(id, '2026-12-10', { impact: 5 }))));
  assert.equal(many.breaking.length, 3);
  // month boundary: day before 2026-12-01 is 2026-11-30
  const mb = nd.normalizeBranchDoc(doc([item('m1', '2026-12-01', { impact: 5 }), item('m2', '2026-11-30', { impact: 5 }), item('m3', '2026-11-29', { impact: 5 })]));
  assert.deepEqual(mb.breaking.map((n) => n.id), ['m1', 'm2']);
});

test('publishedAt is passed through from published_at (null when absent)', () => {
  const r = nd.normalizeBranchDoc(doc([
    item('p1', '2026-12-10', { published_at: '2026-12-10T07:22:02.000Z', collected_at: '2026-12-10T09:00:00.000Z' }),
    item('p2', '2026-12-09'),
  ]));
  const byId = Object.fromEntries(r.news.map((n) => [n.id, n]));
  assert.equal(byId.p1.publishedAt, '2026-12-10T07:22:02.000Z');
  assert.equal(byId.p1.collectedAt, '2026-12-10T09:00:00.000Z');
  assert.equal(byId.p2.publishedAt, null);
});
