// Regression tests for review findings on scripts/collect-news.mjs. No network: fake fetch / fake curl.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { collect } from '../scripts/collect-news.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => readFileSync(path.join(here, '..', 'tests', 'fixtures', f), 'utf8');
const NOW = '2026-12-10T13:00:00.000Z';
const ELECTREK = 'https://electrek.co/guides/tesla/feed/';
const TESLARATI_FEED = 'https://www.teslarati.com/feed/';
// GRO-43: with --since, page 1 is the plain /rss (fresh); ?page=1 was served stale from CDN cache.
const NATA = /^https:\/\/www\.notateslaapp\.com\/rss(\?page=\d+)?$/;
const WP = /^https:\/\/www\.teslarati\.com\/wp-json\/wp\/v2\/posts\?/;

const resp = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => body });

// routes: (url) => [status, body] | Error
function fakeFetch(route) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    const r = route(url);
    if (r instanceof Error) throw r;
    return resp(r[0], r[1]);
  };
  return { fn, calls };
}

const okRoutes = (url) => {
  if (url === ELECTREK) return [200, fx('rss_electrek.xml')];
  if (NATA.test(url)) return [200, fx('rss_notateslaapp.xml')];
  if (url === TESLARATI_FEED) return [200, fx('rss_teslarati.xml')];
  if (WP.test(url)) return /page=1&/.test(url) ? [200, fx('wp_teslarati.json')] : [400, '{"code":"rest_post_invalid_page_number"}'];
  return [404, ''];
};

const noCurl = (cmd, args, opts, cb) => { const e = new Error('spawn curl ENOENT'); e.code = 'ENOENT'; cb(e, '', ''); };

function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'teslahub-collect-'));
  return { dir, out: path.join(dir, 'news.json'), done: () => rmSync(dir, { recursive: true, force: true }) };
}

async function run(argv, { route = okRoutes, execFileFn = noCurl, nowIso = NOW } = {}) {
  const f = fakeFetch(route);
  const logs = [];
  const code = await collect(argv, {
    fetchFn: f.fn, execFileFn, delayMs: 0, nowIso,
    log: (m) => logs.push(m), error: (m) => logs.push(m),
  });
  return { code, calls: f.calls, logs: logs.join('\n') };
}

const readDoc = (p) => JSON.parse(readFileSync(p, 'utf8'));

test('Electrek fetch 403 -> curl retry (arg array, no shell) succeeds -> status via:"curl"', async () => {
  const sb = sandbox();
  try {
    const seen = [];
    const curl = (cmd, args, opts, cb) => { seen.push({ cmd, args }); cb(null, fx('rss_electrek.xml'), ''); };
    const r = await run(['--out', sb.out], {
      route: (u) => (u === ELECTREK ? [403, 'Forbidden'] : okRoutes(u)), execFileFn: curl,
    });
    assert.equal(r.code, 0);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].cmd, 'curl');
    assert.ok(Array.isArray(seen[0].args) && seen[0].args.at(-1) === ELECTREK);
    const s = readDoc(sb.out).source_status.Electrek;
    assert.equal(s.ok, true); assert.equal(s.via, 'curl'); assert.equal(s.count, 3);
  } finally { sb.done(); }
});

test('Electrek 403 and curl missing -> source fails with the original HTTP 403', async () => {
  const sb = sandbox();
  try {
    const r = await run(['--out', sb.out], { route: (u) => (u === ELECTREK ? [403, 'Forbidden'] : okRoutes(u)) });
    assert.equal(r.code, 0);
    const s = readDoc(sb.out).source_status.Electrek;
    assert.equal(s.ok, false); assert.match(s.error, /^HTTP 403/); assert.equal(s.via, undefined);
  } finally { sb.done(); }
});

test('HTTP 200 with a non-feed body -> that source fails with "not a feed"', async () => {
  const sb = sandbox();
  try {
    const r = await run(['--out', sb.out], { route: (u) => (u === ELECTREK ? [200, '<html><body>Just a moment...</body></html>'] : okRoutes(u)) });
    assert.equal(r.code, 0);
    const s = readDoc(sb.out).source_status.Electrek;
    assert.equal(s.ok, false); assert.equal(s.error, 'not a feed');
  } finally { sb.done(); }
});

test('all sources fail (non-feed bodies) -> exit 1, existing file untouched', async () => {
  const sb = sandbox();
  try {
    assert.equal((await run(['--out', sb.out])).code, 0);
    const before = readFileSync(sb.out, 'utf8');
    const r = await run(['--out', sb.out], { route: () => [200, '<html>maintenance</html>'], nowIso: '2026-12-11T00:00:00.000Z' });
    assert.equal(r.code, 1);
    assert.equal(readFileSync(sb.out, 'utf8'), before);
  } finally { sb.done(); }
});

test('existing --out that fails validateDoc -> exit 3, file untouched, no fetch', async () => {
  const sb = sandbox();
  try {
    const bad = JSON.stringify({ schema: 'teslahub-news/v1', items: [{ id: 'x', title_ko: '번역 보존' }] });
    writeFileSync(sb.out, bad, 'utf8');
    const r = await run(['--out', sb.out]);
    assert.equal(r.code, 3);
    assert.equal(readFileSync(sb.out, 'utf8'), bad);
    assert.equal(r.calls.length, 0);
  } finally { sb.done(); }
});

test('second run with identical items -> "no item changes", exit 0, file bytes unchanged', async () => {
  const sb = sandbox();
  try {
    assert.equal((await run(['--out', sb.out])).code, 0);
    const before = readFileSync(sb.out, 'utf8');
    // different time and a source failing (source_status change only) must not rewrite the file
    const r = await run(['--out', sb.out], {
      nowIso: '2026-12-10T20:00:00.000Z',
      route: (u) => (u === TESLARATI_FEED ? [500, ''] : okRoutes(u)),
    });
    assert.equal(r.code, 0);
    assert.match(r.logs, /no item changes/);
    assert.equal(readFileSync(sb.out, 'utf8'), before);
  } finally { sb.done(); }
});

test('translated file + same fetched items -> not rewritten, translation kept', async () => {
  const sb = sandbox();
  try {
    assert.equal((await run(['--out', sb.out])).code, 0);
    const d = readDoc(sb.out);
    d.items[0].title_ko = '번역됨'; d.items[0].summary_ko = '요약'; d.items[0].translated_at = NOW; d.items[0].translated_by = 't';
    d.pending_translation -= 1;
    writeFileSync(sb.out, JSON.stringify(d), 'utf8');
    // same items as on disk -> no rewrite (translation kept as is)
    const r = await run(['--out', sb.out]);
    assert.match(r.logs, /no item changes/);
    assert.equal(readDoc(sb.out).items[0].title_ko, '번역됨');
  } finally { sb.done(); }
});

test('Not a Tesla App: ?page=N repeating the same items stops right after the first repeat', async () => {
  const sb = sandbox();
  try {
    const r = await run(['--out', sb.out, '--since', '2026-12-01', '--max-pages', '5']);
    assert.equal(r.code, 0);
    assert.equal(r.calls.filter((u) => NATA.test(u)).length, 2);
    assert.equal(readDoc(sb.out).source_status['Not a Tesla App'].count, 3);
  } finally { sb.done(); }
});

test('Teslarati --since asks WP for after=<since-1 day> and keeps only KST dates >= since', async () => {
  const sb = sandbox();
  try {
    const r = await run(['--out', sb.out, '--since', '2026-12-10', '--max-pages', '3']);
    assert.equal(r.code, 0);
    const wp = r.calls.filter((u) => WP.test(u));
    assert.match(wp[0], /after=2026-12-09T00:00:00&/);
    const d = readDoc(sb.out);
    assert.ok(d.items.every((it) => it.date >= '2026-12-10'));
    assert.equal(d.source_status.Teslarati.count, 3);
    // month boundary
    const r2 = await run(['--out', path.join(sb.dir, 'b.json'), '--since', '2026-12-01']);
    assert.match(r2.calls.find((u) => WP.test(u)), /after=2026-11-30T00:00:00&/);
  } finally { sb.done(); }
});

test('Teslarati WP: invalid JSON on a later page keeps earlier pages and notes it in status', async () => {
  const sb = sandbox();
  try {
    const route = (u) => (WP.test(u) ? (/page=1&/.test(u) ? [200, fx('wp_teslarati.json')] : [200, '{"truncated']) : okRoutes(u));
    const r = await run(['--out', sb.out, '--since', '2026-12-10'], { route });
    assert.equal(r.code, 0);
    const s = readDoc(sb.out).source_status.Teslarati;
    assert.equal(s.ok, true); assert.equal(s.count, 3); assert.match(s.error, /page 2: invalid JSON/);
  } finally { sb.done(); }
});

test('CLI entry still runs main when executed directly (no args -> exit 3, no network)', () => {
  const r = spawnSync(process.execPath, [path.join(here, '..', 'scripts', 'collect-news.mjs')], { encoding: 'utf8' });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /--out is required/);
});

test('missing --out -> exit 3 (no file created)', async () => {
  const r = await run([]);
  assert.equal(r.code, 3);
  assert.equal(existsSync(path.join(here, 'news.json')), false);
});
