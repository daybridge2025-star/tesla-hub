// Phase 2 acceptance tests: X posts adapter (src/xData.js) + cluster-aware news adapter (src/newsData.js). Written by Grok_개발 BEFORE implementation. DO NOT EDIT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as xd from '../src/xData.js';
import * as nd from '../src/newsData.js';
import * as cl from '../scripts/lib/cluster.mjs';
import * as lib from '../scripts/lib/news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => JSON.parse(readFileSync(path.join(here, 'fixtures', f), 'utf8'));
const clusteredDoc = () => { const d = fx('news_ccf4de1.json'); return lib.buildDoc(cl.clusterItems(d.items), d.source_status, '2026-12-11T00:00:00.000Z'); };
const okRes = (body) => ({ ok: true, status: 200, json: async () => body });

test('A1 constants', () => {
  assert.equal(xd.X_POSTS_URL, 'https://raw.githubusercontent.com/daybridge2025-star/tesla-hub/news-data/x_posts.json');
  assert.deepEqual([...xd.X_HANDLES], ['SawyerMerritt', 'Tesla', 'robotaxi', 'elonmusk', 'SpaceX']);
});

test('A2/A3/A5/A6 normalizeXDoc: valid only, deduped, 30-day window, posted_at desc, app shape', () => {
  const r = xd.normalizeXDoc(fx('x_posts_sample.json'));
  assert.equal(r.ok, true);
  assert.deepEqual(r.posts.map((p) => p.id), ['x_2000000000000000001', 'x_2000000000000000002', 'x_2000000000000000004', 'x_2000000000000000005', 'x_2000000000000000003']);
  const p = r.posts[0];
  for (const k of ['id', 'postId', 'handle', 'postedAt', 'date', 'url', 'textKo', 'relatedIds']) assert.ok(k in p, k);
  assert.equal(p.url, 'https://x.com/SawyerMerritt/status/2000000000000000001');
  assert.equal(p.textKo, '[테스트] 테슬라, 마이애미에서 무감독 사이버캡 운행 시작.');
  assert.deepEqual(p.relatedIds, ['n_f6bb611ad2f35f29']);
});

test('A3 invalid docs -> ok:false, posts []', () => {
  for (const bad of [null, {}, { schema: 'teslahub-news/v1', posts: [] }, { schema: 'teslahub-x/v1', posts: 'x' }, { schema: 'teslahub-x/v1', posts: [] }]) {
    const r = xd.normalizeXDoc(bad);
    assert.deepEqual(r, { posts: [], ok: false });
  }
  const long = fx('x_posts_sample.json'); long.posts = [{ ...long.posts[0], text_ko: '가'.repeat(201) }];
  assert.deepEqual(xd.normalizeXDoc(long), { posts: [], ok: false }, 'text_ko > 200 chars rejected');
  const mism = fx('x_posts_sample.json'); mism.posts = [{ ...mism.posts[0], id: 'x_1' }];
  assert.deepEqual(xd.normalizeXDoc(mism), { posts: [], ok: false }, 'id must be x_+post_id');
});

test('A4 loadXPosts never throws; uses X_POSTS_URL', async () => {
  let seen;
  const r = await xd.loadXPosts(async (u) => { seen = u; return okRes(fx('x_posts_sample.json')); });
  assert.equal(seen, xd.X_POSTS_URL); assert.equal(r.ok, true); assert.equal(r.posts.length, 5);
  assert.deepEqual(await xd.loadXPosts(async () => ({ ok: false, status: 404, json: async () => ({}) })), { posts: [], ok: false });
  assert.deepEqual(await xd.loadXPosts(async () => { throw new Error('net'); }), { posts: [], ok: false });
  assert.deepEqual(await xd.loadXPosts(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } })), { posts: [], ok: false });
});

test('cluster-aware normalizeBranchDoc: members hidden under representative, sources/memberIds exposed', () => {
  const r = nd.normalizeBranchDoc(clusteredDoc());
  assert.equal(r.total, 208, '218 in 30-day window - 10 hidden members');
  const ids = new Set(r.news.map((n) => n.id));
  assert.ok(!ids.has('n_f5807b4ea1ec4014') && !ids.has('n_a90f4c30164f6df8'));
  const rep = r.news.find((n) => n.id === 'n_20ec2e47a1458433');
  assert.equal(rep.clusterSize, 3);
  assert.deepEqual(rep.memberIds.slice().sort(), ['n_20ec2e47a1458433', 'n_a90f4c30164f6df8', 'n_f5807b4ea1ec4014']);
  assert.equal(rep.sources.length, 3);
  for (const s of rep.sources) assert.ok(s.source && /^https:\/\//.test(s.url));
  assert.equal(nd.sourcesLabel(rep), 'Electrek 외 2곳');
  const single = r.news.find((n) => n.id === 'n_f6bb611ad2f35f29');
  assert.equal(single.clusterSize, 1); assert.deepEqual(single.memberIds, ['n_f6bb611ad2f35f29']); assert.deepEqual(single.sources, []);
  assert.equal(nd.sourcesLabel(single), single.source);
});

test('unclustered (old) branch docs still work: every item shown, clusterSize 1', () => {
  const d = fx('news_ccf4de1.json');
  const r = nd.normalizeBranchDoc(d);
  assert.equal(r.total, 218);
  assert.ok(r.news.every((n) => n.clusterSize === 1 && n.sources.length === 0));
});

test('B1/B2/B3 attachXReactions: by id and via cluster members, unknown ids ignored, input not mutated', () => {
  const news = nd.normalizeBranchDoc(clusteredDoc()).news;
  const posts = xd.normalizeXDoc(fx('x_posts_sample.json')).posts;
  const before = JSON.stringify(news);
  const out = xd.attachXReactions(news, posts);
  assert.equal(JSON.stringify(news), before, 'no mutation');
  assert.equal(out.length, news.length);
  const get = (id) => out.find((n) => n.id === id);
  assert.deepEqual(get('n_f6bb611ad2f35f29').xReactions.map((p) => p.id), ['x_2000000000000000001', 'x_2000000000000000002']);
  assert.deepEqual(get('n_20ec2e47a1458433').xReactions.map((p) => p.id), ['x_2000000000000000003'], 'via member n_f5807b4ea1ec4014');
  assert.deepEqual(get('n_ec69417c69f27616').xReactions.map((p) => p.id), ['x_2000000000000000004']);
  const others = out.filter((n) => !['n_f6bb611ad2f35f29', 'n_20ec2e47a1458433', 'n_ec69417c69f27616'].includes(n.id));
  assert.ok(others.every((n) => Array.isArray(n.xReactions) && n.xReactions.length === 0 && n.xMore === 0));
});

test('B4 at most 3 reactions per article + xMore count (newest first)', () => {
  const news = [{ id: 'n_aaaaaaaaaaaaaaaa', memberIds: ['n_aaaaaaaaaaaaaaaa'] }];
  const posts = [1, 2, 3, 4, 5].map((i) => ({ id: 'x_' + i, postedAt: `2026-12-0${i}T00:00:00Z`, relatedIds: ['n_aaaaaaaaaaaaaaaa'] }));
  const [n] = xd.attachXReactions(news, posts);
  assert.deepEqual(n.xReactions.map((p) => p.id), ['x_5', 'x_4', 'x_3']);
  assert.equal(n.xMore, 2);
});

test('B5 no X data -> no reactions anywhere', () => {
  const news = nd.normalizeBranchDoc(clusteredDoc()).news;
  assert.ok(xd.attachXReactions(news, []).every((n) => n.xReactions.length === 0 && n.xMore === 0));
});
