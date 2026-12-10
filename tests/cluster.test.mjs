// Phase 2 acceptance tests: event clustering (scripts/lib/cluster.mjs). Written by Grok_개발 BEFORE implementation. DO NOT EDIT.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as cl from '../scripts/lib/cluster.mjs';
import * as lib from '../scripts/lib/news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const real = () => JSON.parse(readFileSync(path.join(here, 'fixtures', 'news_ccf4de1.json'), 'utf8'));
const TRANSLATION = ['title_ko', 'summary_ko', 'translated_at', 'translated_by'];
const byTitle = (items, prefix) => items.find((i) => i.title_en.startsWith(prefix));
const mk = (o) => ({ id: o.id, source: o.source, url: o.url || `https://example.com/${o.id}`, published_at: o.published_at ?? null,
  date: o.date, date_basis: o.published_at ? 'published' : 'collected', collected_at: '2026-12-10T00:00:00.000Z',
  title_en: o.title, summary_en: '', title_ko: o.title_ko ?? null, summary_ko: null, translated_at: null, translated_by: null,
  category: '기타', impact: 3, sentiment: 'neutral', origin: o.published_at ? 'rss' : 'worker-snapshot', ...(o.extra || {}) });

test('C1 tokenize: lowercase, apostrophes removed, stopwords removed, tesla kept, len>=2', () => {
  assert.deepEqual([...cl.tokenize('Tesla’s Mobile Robovan Diner Is Coming to Superchargers')].sort(),
    ['coming', 'diner', 'mobile', 'robovan', 'superchargers', 'teslas']);
  assert.ok(cl.tokenize('Tesla and SpaceX').has('tesla'));
  assert.ok(!cl.tokenize('the report says a new X').has('x'));
});

test('C2 jaccard on known real pair = 0.75', () => {
  const it = real().items;
  const a = byTitle(it, 'Tesla and SpaceX call off merger talks officially');
  const b = byTitle(it, 'Tesla and SpaceX Call Off Merger Talks Over Valuation');
  assert.equal(Math.round(cl.jaccard(cl.tokenize(a.title_en), cl.tokenize(b.title_en)) * 100) / 100, 0.75);
});

test('C3 same-source pairs never match (Electrek crash stories J=0.38)', () => {
  const it = real().items;
  const a = byTitle(it, 'Tesla on Autopilot/FSD hit an overturned truck');
  const b = byTitle(it, 'Tesla Model X on Autopilot/FSD hit a pole');
  assert.ok(a && b);
  assert.equal(cl.pairMatches(a, b), false);
});

test('C4 bestDate: published_at(KST) -> URL /YYYY/MM/DD/ -> date', () => {
  assert.equal(cl.bestDate({ published_at: '2026-12-09T15:30:00.000Z', url: 'https://electrek.co/2026/12/01/x/', date: '2026-12-01' }), '2026-12-10');
  assert.equal(cl.bestDate({ published_at: null, url: 'https://electrek.co/2026/11/24/tesla-x/', date: '2026-11-27' }), '2026-11-24');
  assert.equal(cl.bestDate({ published_at: null, url: 'https://www.notateslaapp.com/news/1/x', date: '2026-11-27' }), '2026-11-27');
});

test('C4/C5 window and guards on synthetic pairs', () => {
  const base = { title: 'Tesla Cybercab launches Miami robotaxi rides today' };
  const a = mk({ id: 'n_000000000000000a', source: 'Electrek', date: '2026-12-01', published_at: '2026-12-01T03:00:00.000Z', ...base });
  const same = (d, src = 'Teslarati', title = base.title) => mk({ id: 'n_000000000000000b', source: src, date: d, published_at: d + 'T03:00:00.000Z', title });
  assert.equal(cl.pairMatches(a, same('2026-12-02')), true, 'gap 1, J=1');
  assert.equal(cl.pairMatches(a, same('2026-12-03')), true, 'gap 2, J=1 >= 0.40');
  assert.equal(cl.pairMatches(a, same('2026-12-04')), false, 'gap 3 never');
  // J between 0.30 and 0.40: matches at gap<=1, not at gap 2
  const t1 = 'Tesla Cybercab launches Miami robotaxi rides today';
  const t2 = 'Tesla Cybercab Miami robotaxi expansion begins soon with partners';
  const j = cl.jaccard(cl.tokenize(t1), cl.tokenize(t2));
  assert.ok(j >= 0.30 && j < 0.40, 'fixture J in [0.30,0.40): ' + j);
  assert.equal(cl.pairMatches(a, same('2026-12-01', 'Teslarati', t2)), true);
  assert.equal(cl.pairMatches(a, same('2026-12-03', 'Teslarati', t2)), false);
  // number conflict
  const n1 = mk({ id: 'n_000000000000000c', source: 'Electrek', date: '2026-12-01', published_at: '2026-12-01T03:00:00.000Z', title: 'Tesla Cybercab price set at $29,990 in Miami robotaxi zones' });
  const n2 = mk({ id: 'n_000000000000000d', source: 'Teslarati', date: '2026-12-01', published_at: '2026-12-01T04:00:00.000Z', title: 'Tesla Cybercab price set at $35,000 in Miami robotaxi zones' });
  assert.equal(cl.pairMatches(n1, n2), false, 'numbers conflict');
  // no shared entity
  const e1 = mk({ id: 'n_000000000000000e', source: 'Electrek', date: '2026-12-01', published_at: '2026-12-01T03:00:00.000Z', title: 'Tesla owners could add their vehicles to the network early next month' });
  const e2 = mk({ id: 'n_000000000000000f', source: 'Teslarati', date: '2026-12-01', published_at: '2026-12-01T04:00:00.000Z', title: 'Tesla owners may add their vehicles to the network next month' });
  assert.equal(cl.pairMatches(e1, e2), false, 'needs >=1 shared entity');
});

test('C6 real 228 items: 9 multi-item clusters (8x2 + 1x3), merger 3 together, holiday split in 2', () => {
  const out = cl.clusterItems(real().items);
  assert.equal(out.length, 228);
  const groups = new Map();
  for (const it of out) { const g = groups.get(it.cluster_id) || []; g.push(it); groups.set(it.cluster_id, g); }
  const multi = [...groups.values()].filter((g) => g.length > 1);
  assert.equal(multi.length, 9);
  const sizes = multi.map((g) => g.length).sort();
  assert.deepEqual(sizes, [2, 2, 2, 2, 2, 2, 2, 2, 3]);
  const merger = groups.get('n_20ec2e47a1458433');
  assert.ok(merger, 'merger rep = earliest (Electrek) n_20ec2e47a1458433');
  assert.deepEqual(merger.map((i) => i.id).sort(), ['n_20ec2e47a1458433', 'n_a90f4c30164f6df8', 'n_f5807b4ea1ec4014']);
  const holiday = multi.filter((g) => g.some((i) => /Holiday Update/.test(i.title_en)));
  assert.equal(holiday.length, 2);
  for (const it of out) assert.equal(it.cluster_size, groups.get(it.cluster_id).length);
});

test('C7 false positives stay apart', () => {
  const out = cl.clusterItems(real().items);
  const cid = (p) => byTitle(out, p).cluster_id;
  assert.notEqual(cid('Tesla’s 2026 Holiday Update Adds Live Scores'), cid('Tesla 2026 Holiday Update adds many new requested'));
  assert.notEqual(cid('Tesla Revamps TIDAL App'), cid('Tesla 2026 Holiday Update adds many new requested'));
  assert.notEqual(cid('EU pushes back Tesla'), cid('Tesla removed the most annoying part'));
  assert.notEqual(cid('Elon Musk hilariously breaks silence'), cid('Tesla and SpaceX call off merger talks officially'));
});

test('C8 complete-link: A~B and B~C but not A~C -> not all three together', () => {
  const a = mk({ id: 'n_00000000000000a1', source: 'Electrek', date: '2026-12-01', published_at: '2026-12-01T01:00:00.000Z', title: 'Tesla Cybercab Miami robotaxi launch alpha beta gamma' });
  const b = mk({ id: 'n_00000000000000b2', source: 'Teslarati', date: '2026-12-01', published_at: '2026-12-01T02:00:00.000Z', title: 'Tesla Cybercab Miami robotaxi launch delta epsilon zeta' });
  const c = mk({ id: 'n_00000000000000c3', source: 'Not a Tesla App', date: '2026-12-01', published_at: '2026-12-01T03:00:00.000Z', title: 'Tesla Cybercab Miami delta epsilon zeta theta iota kappa' });
  assert.equal(cl.pairMatches(a, b), true); assert.equal(cl.pairMatches(b, c), true); assert.equal(cl.pairMatches(a, c), false);
  const out = cl.clusterItems([a, b, c]);
  const ids = new Set(out.map((i) => i.cluster_id));
  assert.ok(ids.size >= 2, 'not one cluster');
  for (const g of ids) {
    const mem = out.filter((i) => i.cluster_id === g);
    for (const x of mem) for (const y of mem) if (x !== y) assert.equal(cl.pairMatches(x, y), true);
  }
});

test('C9 representative = earliest; existing cluster_id kept (stable)', () => {
  const out = cl.clusterItems(real().items);
  const again = cl.clusterItems(out);
  assert.deepEqual(again, out, 'idempotent (no-change runs stay no-change)');
  // simulate a previous run that chose the Teslarati item as rep: keep it
  const prev = real().items.map((i) => (['n_20ec2e47a1458433', 'n_a90f4c30164f6df8', 'n_f5807b4ea1ec4014'].includes(i.id) ? { ...i, cluster_id: 'n_f5807b4ea1ec4014' } : i));
  const kept = cl.clusterItems(prev);
  assert.equal(kept.find((i) => i.id === 'n_20ec2e47a1458433').cluster_id, 'n_f5807b4ea1ec4014');
});

test('C10 format: fields added only; rep has sources[{id,source,url}] rep first; singleton cluster_id=id size 1 no sources', () => {
  const src = real().items;
  const out = cl.clusterItems(src);
  out.forEach((it, i) => {
    for (const k of Object.keys(src[i])) assert.deepEqual(it[k], src[i][k], `field ${k} unchanged`);
    assert.equal(it.id, src[i].id, 'order kept');
  });
  const rep = out.find((i) => i.id === 'n_20ec2e47a1458433');
  assert.equal(rep.sources.length, 3);
  assert.deepEqual(rep.sources[0], { id: rep.id, source: rep.source, url: rep.url });
  for (const s of rep.sources) assert.deepEqual(Object.keys(s).sort(), ['id', 'source', 'url']);
  const member = out.find((i) => i.id === 'n_f5807b4ea1ec4014');
  assert.equal(member.cluster_id, rep.id); assert.ok(!('sources' in member));
  const single = out.find((i) => i.id === 'n_f6bb611ad2f35f29');
  assert.equal(single.cluster_id, single.id); assert.equal(single.cluster_size, 1); assert.ok(!('sources' in single));
});

test('D1/D2/D5 translations, ids, count, pending untouched; validateDoc accepts cluster fields', () => {
  const doc = real();
  const out = cl.clusterItems(doc.items);
  assert.deepEqual(out.map((i) => i.id), doc.items.map((i) => i.id));
  out.forEach((it, i) => { for (const k of TRANSLATION) assert.equal(it[k], doc.items[i][k]); });
  const built = lib.buildDoc(out, doc.source_status, '2026-12-11T00:00:00.000Z');
  assert.equal(built.pending_translation, doc.pending_translation);
  assert.deepEqual(lib.validateDoc(built), []);
  const bad = structuredClone(built);
  bad.items[0].cluster_id = 'n_ffffffffffffffff'; bad.items[1].cluster_size = 0;
  assert.ok(lib.validateDoc(bad).length >= 2, 'cluster_id must point to an existing item; cluster_size int >= 1');
});

test('D3/D4 collector wiring (static): uses clusterItems; workflow still adds news.json only; x_posts.json untouched', () => {
  const root = path.join(here, '..');
  const col = readFileSync(path.join(root, 'scripts', 'collect-news.mjs'), 'utf8');
  assert.match(col, /clusterItems/);
  assert.ok(!/x_posts/.test(col), 'collector must not read/write x_posts.json');
  const wf = readFileSync(path.join(root, '.github', 'workflows', 'collect-news.yml'), 'utf8');
  assert.match(wf, /git add news\.json/);
  assert.ok(!/x_posts/.test(wf));
});
