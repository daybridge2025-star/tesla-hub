// GRO-43 acceptance tests (written BEFORE implementation): NATA cache fix, 5 new sources,
// Bing apiclick unwrap, keyword filters, schema compatibility, cron x4. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { collect } from '../scripts/collect-news.mjs';
import * as lib from '../scripts/lib/news.mjs';
import * as src from '../scripts/lib/sources.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const fx = (f) => readFileSync(path.join(root, 'tests', 'fixtures', f), 'utf8');
const NOW = '2026-12-26T08:00:00.000Z';
const CATS = ['FSD', '로보택시', '실적', 'Optimus', '에너지', '규제', '머스크발언', '주가', '기타'];

const rss = (items) => `<?xml version="1.0"?><rss version="2.0" xmlns:News="https://www.bing.com/news"><channel><title>t</title>${items.join('')}</channel></rss>`;
const item = ({ title, link, date = 'Wed, 23 Dec 2026 10:00:00 +0000', desc = '', source = '' }) =>
  `<item><title>${title}</title><link>${link}</link><pubDate>${date}</pubDate><description>${desc}</description>${source ? `<News:Source>${source}</News:Source>` : ''}</item>`;
const bingLink = (url) => `http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=abc&amp;url=${encodeURIComponent(url)}&amp;c=1&amp;mkt=en-us`;

const NATA_PLAIN = 'https://www.notateslaapp.com/rss';
const NATA_PAGE = /^https:\/\/www\.notateslaapp\.com\/rss\?page=(\d+)$/;

const FEEDS = {
  bk: rss([
    item({ title: 'Tesla darf Teile der EMAG-Gruppe erwerben', link: 'https://www.bundeskartellamt.de/SharedDocs/Meldung/DE/Pressemitteilungen/2026/12_23_2026_Tesla_EMAG.html' }),
    item({ title: 'GWB-Novelle tritt am 24.12.2026 Kraft', link: 'https://www.bundeskartellamt.de/SharedDocs/Meldung/DE/AktuelleMeldungen/2026/12_23_gwb.html' }),
    item({ title: 'REWE nimmt Anmeldung der Übernahme von 36 Feneberg-Märkten zurück', link: 'https://www.bundeskartellamt.de/x/rewe.html' }),
  ]),
  tm: rss([
    item({ title: 'Aktuell: Tesla darf Teile von Emag übernehmen, Musk will in Deutschland noch mehr einkaufen', link: 'https://teslamag.de/news/tesla-emag-1', date: 'Wed, 23 Dec 2026 13:02:00 +0000' }),
  ]),
  yf: rss([
    item({ title: 'Giga Texas Chip Plant Wins $40M Grant for $8B Expansion', link: 'https://finance.yahoo.com/news/giga-texas-chip-plant.html', desc: 'Tesla chip plant expansion.' }),
    item({ title: '$10,000 In A Savings Account Earned Just $37 In 2026. It Still Beat Bitcoin, Gold And Several Big Tech Stocks.', link: 'https://finance.yahoo.com/news/savings.html', desc: 'Tesla is mentioned in passing.' }),
    item({ title: 'Vanguard\'s Tech ETF Leaves Out 4 "Magnificent Seven" Stocks. Here\'s the Fund I\'d Pair With It in 2027.', link: 'https://finance.yahoo.com/news/etf.html', desc: 'Includes Tesla.' }),
    item({ title: 'Lucid sends a 35,000-car message to rivals', link: 'https://finance.yahoo.com/news/lucid.html', desc: 'Lucid news only.' }),
  ]),
  sfn: rss([
    item({ title: 'Double catch: historic milestone for SpaceX’s revolutionary Starship launcher', link: 'https://spaceflightnow.com/2026/12/22/double-catch/' }),
    item({ title: 'Stuck coolant line connector throws wrench into spacewalk timeline', link: 'https://spaceflightnow.com/2026/12/24/spacewalk/' }),
  ]),
  bingEmag: rss([
    item({ title: 'Tesla purchase of German engineering firm Emag given green light', link: bingLink('https://www.dpa.com/en/tesla-emag-green-light'), date: 'Wed, 23 Dec 2026 03:18:00 GMT', source: 'DPA International' }),
    item({ title: 'Tesla purchase of German engineering firm Emag given green light', link: bingLink('https://www.msn.com/en-us/money/news/tesla-emag/ar-AA1'), date: 'Wed, 23 Dec 2026 03:30:00 GMT', source: 'DPA International on MSN' }),
    item({ title: 'Old Tesla EMAG filing story from November', link: bingLink('https://finance.yahoo.com/technology/articles/tesla-files-acquire-emag.html'), date: 'Fri, 27 Nov 2026 09:33:00 GMT', source: 'Yahoo Finance' }),
    item({ title: 'Insecure link story about Tesla acquisition', link: bingLink('http://example.com/tesla-acquisition-http'), date: 'Thu, 24 Dec 2026 03:30:00 GMT', source: 'Example' }),
  ]),
  bingKo: rss([
    item({ title: '모건스탠리 리포트: 2035년 로보택시 1대당 이익률 40% 전망', link: bingLink('https://www.techflowpost.com/ko-KR/newsletter/151110/morgan-stanley-2027-robotics-yearbook-vol3-physical-ai'), date: 'Thu, 24 Dec 2026 03:06:00 GMT', source: 'techflowpost' }),
    item({ title: '오늘 날씨와  unrelated 기사', link: bingLink('https://example.kr/weather'), date: 'Thu, 24 Dec 2026 03:06:00 GMT', source: 'x' }),
  ]),
  bingGeneric: rss([
    item({ title: 'Tesla faces NHTSA safety probe over Cybercab', link: bingLink('https://example.com/tesla-nhtsa-probe'), date: 'Thu, 24 Dec 2026 01:00:00 GMT', source: 'Example' }),
  ]),
};

function route(u) {
  if (u === 'https://electrek.co/guides/tesla/feed/') return [200, fx('rss_electrek.xml')];
  if (u === NATA_PLAIN || NATA_PAGE.test(u)) return [200, fx('rss_notateslaapp.xml')];
  if (u === 'https://www.teslarati.com/feed/') return [200, fx('rss_teslarati.xml')];
  if (/^https:\/\/www\.teslarati\.com\/wp-json\/wp\/v2\/posts\?/.test(u)) return /page=1&/.test(u) ? [200, fx('wp_teslarati.json')] : [400, '{}'];
  if (u.startsWith('https://www.bundeskartellamt.de/')) return [200, FEEDS.bk];
  if (u.startsWith('https://teslamag.de/feed')) return [200, FEEDS.tm];
  if (u.startsWith('https://feeds.finance.yahoo.com/')) return [200, FEEDS.yf];
  if (u.startsWith('https://spaceflightnow.com/feed')) return [200, FEEDS.sfn];
  if (u.startsWith('https://www.bing.com/news/search?')) {
    const q = new URL(u).searchParams.get('q') || '';
    if (/EMAG/i.test(q) && !/모건/.test(q)) return [200, FEEDS.bingEmag];
    if (/모건스탠리/.test(q)) return [200, FEEDS.bingKo];
    return [200, FEEDS.bingGeneric];
  }
  return [404, ''];
}

async function run(argv, rt = route) {
  const calls = [];
  const dir = mkdtempSync(path.join(tmpdir(), 'gro43-'));
  const out = path.join(dir, 'news.json');
  const logs = [];
  const code = await collect([...argv.slice(0, 0), '--out', out, ...argv], {
    fetchFn: async (u) => { calls.push(u); const [s, b] = rt(u); return { status: s, ok: s < 300, text: async () => b }; },
    execFileFn: (c, a, o, cb) => { const e = new Error('ENOENT'); e.code = 'ENOENT'; cb(e, '', ''); },
    delayMs: 0, nowIso: NOW, log: (m) => logs.push(m), error: (m) => logs.push(m),
  });
  let doc = null;
  try { doc = JSON.parse(readFileSync(out, 'utf8')); } catch {}
  rmSync(dir, { recursive: true, force: true });
  return { code, calls, doc, logs: logs.join('\n') };
}

test('NATA: with --since page 1 is the plain /rss (no ?page), later pages use ?page=N', async () => {
  const r = await run(['--since', '2026-12-01', '--max-pages', '5']);
  const nata = r.calls.filter((u) => u.startsWith('https://www.notateslaapp.com/rss'));
  assert.equal(nata[0], NATA_PLAIN);
  assert.ok(!nata.includes('https://www.notateslaapp.com/rss?page=1'), 'stale ?page=1 must not be requested');
  assert.ok(nata.length >= 2 && NATA_PAGE.test(nata[1]), 'second request uses ?page=N');
});

test('NATA: without --since keeps the previous single request behaviour', async () => {
  const r = await run([]);
  const nata = r.calls.filter((u) => u.startsWith('https://www.notateslaapp.com/rss'));
  assert.equal(nata.length, 1);
});

test('Bing unwrap: apiclick url param extracted, http upgraded to https, non-bing unchanged', () => {
  assert.equal(src.unwrapBingLink('http://www.bing.com/news/apiclick.aspx?ref=FexRss&url=https%3a%2f%2f247wallst.com%2fa%2fb%2f&c=1'), 'https://247wallst.com/a/b/');
  assert.equal(src.unwrapBingLink('https://www.bing.com/news/apiclick.aspx?url=http%3a%2f%2fexample.com%2fx'), 'https://example.com/x');
  assert.equal(src.unwrapBingLink('https://electrek.co/a'), 'https://electrek.co/a');
  assert.equal(src.unwrapBingLink('http://www.bing.com/news/apiclick.aspx?ref=x'), null);
});

test('Bing unwrap: distinct articles get distinct ids (no apiclick path collision)', async () => {
  const r = await run(['--since', '2026-12-23']);
  const bing = r.doc.items.filter((it) => /dpa\.com|example\.com\/tesla-nhtsa|techflowpost/.test(it.url));
  assert.ok(bing.length >= 3, 'bing items stored with publisher URLs: ' + bing.length);
  assert.equal(new Set(bing.map((it) => it.id)).size, bing.length);
  assert.ok(r.doc.items.every((it) => !/bing\.com/.test(it.url)), 'no bing redirect URLs stored');
});

test('Bing: MSN duplicate of the same title is dropped, old items before --since dropped, http publisher upgraded', async () => {
  const r = await run(['--since', '2026-12-23']);
  const emag = r.doc.items.filter((it) => it.title_en === 'Tesla purchase of German engineering firm Emag given green light');
  assert.equal(emag.length, 1);
  assert.match(emag[0].url, /^https:\/\/www\.dpa\.com\//);
  assert.equal(emag[0].source, 'DPA International');
  assert.ok(!r.doc.items.some((it) => /Old Tesla EMAG filing/.test(it.title_en)), 'before since dropped');
  const up = r.doc.items.find((it) => /tesla-acquisition-http/.test(it.url));
  assert.ok(up && up.url.startsWith('https://example.com/'), 'http publisher URL upgraded');
});

test('Bing: Korean query result about Morgan Stanley kept, unrelated Korean item dropped; queries include English and Korean', async () => {
  const r = await run(['--since', '2026-12-23']);
  assert.ok(r.doc.items.some((it) => /techflowpost/.test(it.url)), 'Korean MS report kept');
  assert.ok(!r.doc.items.some((it) => /example\.kr\/weather/.test(it.url)), 'unrelated dropped');
  const qs = r.calls.filter((u) => u.startsWith('https://www.bing.com/news/search?')).map((u) => new URL(u).searchParams.get('q'));
  assert.ok(qs.length >= 3 && qs.length <= 8, 'bounded number of queries: ' + qs.length);
  assert.ok(qs.some((q) => /[가-힣]/.test(q)), 'has Korean query');
  assert.ok(qs.some((q) => !/[가-힣]/.test(q)), 'has English query');
  assert.ok(r.calls.filter((u) => u.startsWith('https://www.bing.com/news/search?')).every((u) => /format=rss/.test(u)));
});

test('Bundeskartellamt: only Tesla/SpaceX items kept', async () => {
  const r = await run(['--since', '2026-12-23']);
  const bk = r.doc.items.filter((it) => /bundeskartellamt/.test(it.url));
  assert.equal(bk.length, 1);
  assert.match(bk[0].title_en, /EMAG/);
  assert.equal(bk[0].source, 'Bundeskartellamt');
});

test('Spaceflight Now: only SpaceX items kept', async () => {
  const r = await run(['--since', '2026-12-23']);
  const s = r.doc.items.filter((it) => /spaceflightnow/.test(it.url));
  assert.equal(s.length, 1);
  assert.match(s[0].title_en, /SpaceX/);
});

test('Yahoo Finance TSLA: unrelated and obvious noise dropped, related kept', async () => {
  const r = await run(['--since', '2026-12-23']);
  const y = r.doc.items.filter((it) => /finance\.yahoo\.com\/news/.test(it.url)).map((it) => it.title_en);
  assert.deepEqual(y, ['Giga Texas Chip Plant Wins $40M Grant for $8B Expansion']);
});

test('teslamag.de items collected', async () => {
  const r = await run(['--since', '2026-12-23']);
  assert.ok(r.doc.items.some((it) => /teslamag\.de/.test(it.url) && it.source === 'Teslamag'));
});

test('schema compatibility: v1 keys, origin rss, https urls, allowed categories, null translation fields', async () => {
  const r = await run(['--since', '2026-12-23']);
  assert.equal(r.code, 0, r.logs);
  assert.deepEqual(lib.validateDoc(r.doc), []);
  assert.deepEqual(Object.keys(r.doc), ['schema', 'generated_at', 'latest_date', 'total', 'pending_translation', 'source_status', 'items']);
  for (const it of r.doc.items) {
    assert.equal(it.origin, 'rss');
    assert.match(it.url, /^https:\/\//);
    assert.ok(CATS.includes(it.category));
    assert.equal(it.title_ko, null);
  }
  for (const name of ['Bundeskartellamt', 'Teslamag', 'Yahoo Finance', 'Spaceflight Now', 'Bing News']) {
    assert.ok(name in r.doc.source_status, 'source_status has ' + name);
    assert.equal(r.doc.source_status[name].ok, true, name + ' ok');
  }
});

test('one new source failing does not fail the run and is recorded', async () => {
  const r = await run(['--since', '2026-12-23'], (u) => (u.startsWith('https://www.bundeskartellamt.de/') ? [503, ''] : route(u)));
  assert.equal(r.code, 0);
  assert.equal(r.doc.source_status.Bundeskartellamt.ok, false);
  assert.match(r.doc.source_status.Bundeskartellamt.error, /503/);
});

test('existing translations are not overwritten by new sources', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gro43-tr-'));
  try {
    const out = path.join(dir, 'news.json');
    const calls = [];
    const deps = {
      fetchFn: async (u) => { calls.push(u); const [st, b] = route(u); return { status: st, ok: st < 300, text: async () => b }; },
      execFileFn: (c, a, o, cb) => { const e = new Error('ENOENT'); e.code = 'ENOENT'; cb(e, '', ''); },
      delayMs: 0, nowIso: NOW, log: () => {}, error: () => {},
    };
    assert.equal(await collect(['--out', out, '--since', '2026-12-23'], deps), 0);
    const d = JSON.parse(readFileSync(out, 'utf8'));
    assert.ok(d.items.length > 5);
    d.items.forEach((it, i) => {
      it.title_ko = '번역 ' + i; it.summary_ko = '요약 ' + i;
      it.translated_at = '2026-12-26T01:00:00Z'; it.translated_by = 'grok-routine';
    });
    d.pending_translation = 0;
    const { writeFileSync } = await import('node:fs');
    writeFileSync(out, JSON.stringify(d, null, 2) + '\n');
    const before = new Map(d.items.map((it) => [it.id, it]));
    assert.equal(await collect(['--out', out, '--since', '2026-12-23'], { ...deps, nowIso: '2026-12-26T14:00:00.000Z' }), 0);
    const after = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(after.items.length, d.items.length);
    for (const it of after.items) {
      const b = before.get(it.id);
      assert.ok(b, 'existing id kept ' + it.id);
      for (const k of ['title_ko', 'summary_ko', 'translated_at', 'translated_by']) assert.equal(it[k], b[k], k);
    }
    assert.equal(after.pending_translation, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('article-identifying query params keep distinct ids; tracking params still ignored', () => {
  const a = lib.makeId('https://www.irobotnews.com/news/articleView.html?idxno=50280');
  const b = lib.makeId('https://www.irobotnews.com/news/articleView.html?idxno=50281');
  assert.notEqual(a, b);
  assert.equal(lib.canonicalUrl('https://electrek.co/a/?utm_source=rss'), 'https://electrek.co/a');
});

test('Bing unwrap rejects URLs with embedded credentials', () => {
  assert.equal(src.unwrapBingLink('https://www.bing.com/news/apiclick.aspx?url=' + encodeURIComponent('https://trusted.com@evil.com/x')), null);
});

test('Yahoo noise filter keeps business news like "Tesla to sell batteries"', () => {
  assert.equal(src.isYahooKeep({ title_en: 'Tesla to sell batteries in Europe', summary_en: '' }), true);
  assert.equal(src.isYahooKeep({ title_en: '1 Magnificent Seven Stock to Buy Ahead of 2027, and 1 to Sell', summary_en: 'Tesla' }), false);
});

test('Bing dedupe happens after date filter: old same-title copy does not displace newer one', () => {
  const mk = (url, date) => ({ id: lib.makeId(url), url, title_en: 'Tesla EMAG deal approved', date, source: 'Bing News' });
  const resolved = src.resolveBingItems([
    mk('https://www.bing.com/news/apiclick.aspx?url=' + encodeURIComponent('https://old.example/a'), '2026-11-01'),
    mk('https://www.bing.com/news/apiclick.aspx?url=' + encodeURIComponent('https://new.example/b'), '2026-12-24'),
  ], { makeId: lib.makeId });
  const kept = src.dedupeBingItems(resolved.filter((it) => it.date >= '2026-12-23'), { normalizeTitle: lib.normalizeTitle });
  assert.equal(kept.length, 1);
  assert.match(kept[0].url, /new\.example/);
});

test('Bing partial query failure is recorded; all queries failing marks source failed', async () => {
  let n = 0;
  const partial = await run(['--since', '2026-12-23'], (u) => {
    if (u.startsWith('https://www.bing.com/news/search?') && n++ === 0) return [500, ''];
    return route(u);
  });
  assert.equal(partial.code, 0);
  assert.equal(partial.doc.source_status['Bing News'].ok, true);
  assert.match(partial.doc.source_status['Bing News'].error, /500/);
  const all = await run(['--since', '2026-12-23'], (u) => (u.startsWith('https://www.bing.com/news/search?') ? [500, ''] : route(u)));
  assert.equal(all.code, 0);
  assert.equal(all.doc.source_status['Bing News'].ok, false);
});

test('workflow cron runs 4 times a day at 09/16/22/03 KST', () => {
  const yml = readFileSync(path.join(root, '.github', 'workflows', 'collect-news.yml'), 'utf8');
  const m = yml.match(/cron:\s*"([^"]+)"/);
  assert.ok(m);
  const [min, hours] = m[1].split(/\s+/);
  assert.equal(min, '0');
  const kst = hours.split(',').map((h) => (Number(h) + 9) % 24).sort((a, b) => a - b);
  assert.deepEqual(kst, [3, 9, 16, 22]);
});
