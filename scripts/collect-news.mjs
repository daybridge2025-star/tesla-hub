#!/usr/bin/env node
// TeslaHub news collector (no paid API). Fetches RSS/WordPress sources, merges into news.json
// without touching translation fields, validates, writes atomically.
//
// Usage:
//   node scripts/collect-news.mjs --out <news.json> [--since YYYY-MM-DD]
//        [--seed-snapshot <worker /news snapshot.json>] [--max-pages N] [--prune-days N]
//
// Exit codes: 0 written, or no item changes (file untouched)
//             1 all sources failed (file untouched)
//             2 validateDoc errors on the new doc (file untouched)
//             3 bad arguments / unreadable or invalid existing file (file untouched)
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import {
  decodeEntities, parseFeed, parseWpPosts, fromSnapshotItem, mergeItems, buildDoc, validateDoc, kstDate,
} from './lib/news.mjs';
import { clusterItems } from './lib/cluster.mjs';
import {
  makeId, normalizeTitle,
} from './lib/news.mjs';
import {
  isTopicRelated, isBingKeep, isYahooKeep, isSpaceXRelated, resolveBingItems, dedupeBingItems, BING_QUERIES, bingUrl,
} from './lib/sources.mjs';

const UA = 'TeslaHubCollector/1.0 (+https://github.com/daybridge2025-star/tesla-hub)';
const ACCEPT = 'application/rss+xml, application/xml, application/json;q=0.9, */*;q=0.8';
const TIMEOUT_MS = 20_000;
const DELAY_MS = 1_000;
const DAY_MS = 86_400_000;

function parseArgs(argv) {
  const a = { out: null, since: null, seed: null, maxPages: 5, pruneDays: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`missing value for ${k}`);
      return x;
    };
    if (k === '--out') a.out = v();
    else if (k === '--since') a.since = v();
    else if (k === '--seed-snapshot') a.seed = v();
    else if (k === '--max-pages') a.maxPages = Number(v());
    else if (k === '--prune-days') a.pruneDays = Number(v());
    else throw new Error(`unknown argument: ${k}`);
  }
  if (!a.out) throw new Error('--out is required');
  if (a.since && !/^\d{4}-\d{2}-\d{2}$/.test(a.since)) throw new Error('--since must be YYYY-MM-DD');
  if (!Number.isInteger(a.maxPages) || a.maxPages < 1) throw new Error('--max-pages must be a positive integer');
  if (a.pruneDays !== null && !(Number.isInteger(a.pruneDays) && a.pruneDays > 0)) throw new Error('--prune-days must be a positive integer');
  return a;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e) => (e && e.name === 'TimeoutError' ? `timeout ${TIMEOUT_MS / 1000}s` : String((e && e.message) || e));
const keepSince = (since) => (it) => !since || it.date >= since;
const isFeed = (body) => /<(rss|channel|feed)\b/i.test(String(body || ''));
const dayBefore = (ymd) => new Date(Date.parse(`${ymd}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

// curl retry (argument array, no shell). Resolves { ok, body } or { ok:false, error }.
function curlGet(execFileFn, url) {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFileFn('curl',
        ['-sS', '-f', '-L', '--max-time', String(TIMEOUT_MS / 1000), '-A', UA, '-H', `Accept: ${ACCEPT}`, url],
        { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
        (err, stdout, stderr) => {
          if (err) resolve({ ok: false, error: err.code === 'ENOENT' ? 'curl not found' : String(stderr || err.message).trim() });
          else resolve({ ok: true, body: String(stdout) });
        });
    } catch (e) {
      resolve({ ok: false, error: errMsg(e) });
    }
    if (child && typeof child.on === 'function') child.on('error', () => {}); // reported via callback
  });
}

// Returns fetchText(url) -> { status, ok, body, via, curlError? }.
// Node fetch first; on HTTP 403 retry the same URL once with curl (some CDNs block undici's TLS fingerprint).
export function makeFetcher({ fetchFn = fetch, execFileFn = execFile, delayMs = DELAY_MS } = {}) {
  let lastRequest = 0;
  return async function fetchText(url) {
    const wait = lastRequest + delayMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    const res = await fetchFn(url, {
      headers: { 'User-Agent': UA, Accept: ACCEPT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: 'follow',
    });
    const body = await res.text();
    if (res.status !== 403) return { status: res.status, ok: res.ok, body, via: 'fetch' };
    const c = await curlGet(execFileFn, url);
    if (c.ok) return { status: 200, ok: true, body: c.body, via: 'curl' };
    return { status: 403, ok: false, body, via: 'fetch', curlError: c.error };
  };
}

const httpError = (r) => `HTTP ${r.status}${r.curlError ? ` (curl retry failed: ${r.curlError})` : ''}`;

// Fetch one RSS/Atom page: throws on HTTP error or a non-feed body.
async function getFeed(fetchText, url) {
  const r = await fetchText(url);
  if (!r.ok) throw new Error(httpError(r));
  if (!isFeed(r.body)) throw new Error('not a feed');
  return r;
}

// Each source returns { items, error, via } where error is set for partial failures (later pages).
const SOURCES = [
  {
    name: 'Electrek',
    async run({ fetchText, now, since }) {
      // Only page 1 is available (?paged= returns 403).
      const r = await getFeed(fetchText, 'https://electrek.co/guides/tesla/feed/');
      return { items: parseFeed(r.body, 'Electrek', now).filter(keepSince(since)), error: null, via: r.via };
    },
  },
  {
    name: 'Not a Tesla App',
    async run({ fetchText, now, since, maxPages }) {
      const pages = since ? maxPages : 1;
      const items = [];
      const seen = new Set();
      let via = 'fetch';
      for (let page = 1; page <= pages; page++) {
        let r;
        try {
          // With --since, ?page=1 has been observed served from a ~40h-old Cloudflare cache;
          // the plain /rss is fresh. Later pages still use ?page=N.
          const url = since && page === 1
            ? 'https://www.notateslaapp.com/rss'
            : `https://www.notateslaapp.com/rss?page=${page}`;
          r = await getFeed(fetchText, url);
        } catch (e) {
          if (page === 1) throw e;
          return { items, error: `page ${page}: ${errMsg(e)}`, via };
        }
        if (r.via === 'curl') via = 'curl';
        const parsed = parseFeed(r.body, 'Not a Tesla App', now);
        // ?page=N is effectively ignored by the site (same items repeat): stop when nothing new arrives.
        const fresh = parsed.filter((it) => !seen.has(it.id));
        if (!fresh.length) break;
        for (const it of fresh) seen.add(it.id);
        items.push(...fresh.filter(keepSince(since)));
        if (!since || fresh.some((it) => it.date < since)) break;
      }
      return { items, error: null, via };
    },
  },
  {
    name: 'Teslarati',
    async run({ fetchText, now, since, maxPages }) {
      if (!since) {
        const r = await getFeed(fetchText, 'https://www.teslarati.com/feed/');
        return { items: parseFeed(r.body, 'Teslarati', now), error: null, via: r.via };
      }
      // WP "after" is site-local time, so ask from the day before and cut on the KST day below.
      const after = dayBefore(since);
      const items = [];
      let via = 'fetch';
      for (let page = 1; page <= maxPages; page++) {
        const url = `https://www.teslarati.com/wp-json/wp/v2/posts?after=${after}T00:00:00&per_page=100&page=${page}`
          + '&_fields=id,date,date_gmt,link,title,excerpt';
        let r;
        try {
          r = await fetchText(url);
        } catch (e) {
          if (page === 1) throw e;
          return { items, error: `page ${page}: ${errMsg(e)}`, via };
        }
        if (r.status === 400 && page > 1) break; // past the last page
        if (!r.ok) {
          if (page === 1) throw new Error(httpError(r));
          return { items, error: `page ${page}: ${httpError(r)}`, via };
        }
        if (r.via === 'curl') via = 'curl';
        let arr;
        try {
          arr = JSON.parse(r.body);
        } catch {
          if (page === 1) throw new Error('page 1: invalid JSON');
          return { items, error: `page ${page}: invalid JSON (earlier pages kept)`, via };
        }
        if (!Array.isArray(arr) || arr.length === 0) break;
        items.push(...parseWpPosts(arr, 'Teslarati', now).filter(keepSince(since)));
      }
      return { items, error: null, via };
    },
  },
  // ---- GRO-43 additional sources ----
  {
    name: 'Bundeskartellamt',
    async run({ fetchText, now, since }) {
      const r = await getFeed(fetchText, 'https://www.bundeskartellamt.de/DE/Service/RSS/_documents/rssnewsfeed.xml');
      const items = parseFeed(r.body, 'Bundeskartellamt', now).filter(keepSince(since)).filter(isTopicRelated);
      return { items, error: null, via: r.via };
    },
  },
  {
    name: 'Teslamag',
    async run({ fetchText, now, since }) {
      const r = await getFeed(fetchText, 'https://teslamag.de/feed');
      const items = parseFeed(r.body, 'Teslamag', now).filter(keepSince(since)).filter(isTopicRelated);
      return { items, error: null, via: r.via };
    },
  },
  {
    name: 'Yahoo Finance',
    async run({ fetchText, now, since }) {
      const r = await getFeed(fetchText, 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=TSLA&region=US&lang=en-US');
      const items = parseFeed(r.body, 'Yahoo Finance', now).filter(keepSince(since)).filter(isYahooKeep);
      return { items, error: null, via: r.via };
    },
  },
  {
    name: 'Spaceflight Now',
    async run({ fetchText, now, since }) {
      const r = await getFeed(fetchText, 'https://spaceflightnow.com/feed/');
      const items = parseFeed(r.body, 'Spaceflight Now', now).filter(keepSince(since)).filter(isSpaceXRelated);
      return { items, error: null, via: r.via };
    },
  },
  {
    name: 'Bing News',
    async run({ fetchText, now, since }) {
      const items = [];
      const errors = [];
      let okCount = 0;
      let via = 'fetch';
      for (const query of BING_QUERIES) {
        try {
          const r = await getFeed(fetchText, bingUrl(query));
          if (r.via === 'curl') via = 'curl';
          const parsed = parseBingFeed(r.body, now);
          okCount++;
          items.push(...parsed);
        } catch (e) {
          errors.push(`${query.q}: ${errMsg(e)}`);
        }
      }
      if (okCount === 0) throw new Error(errors.join('; ') || 'all Bing queries failed');
      // Resolve redirects first, then date/relevance filters, then dedupe, so an old or
      // off-topic copy cannot displace a newer relevant article with the same title.
      const cleaned = dedupeBingItems(
        resolveBingItems(items, { makeId }).filter(keepSince(since)).filter(isBingKeep),
        { normalizeTitle },
      );
      return { items: cleaned, error: errors.length ? errors.join('; ') : null, via };
    },
  },
];

// Parse Bing RSS items together with their <News:Source> publisher (" on MSN" suffix dropped).
function parseBingFeed(xml, nowIso) {
  const out = [];
  const blocks = String(xml).match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  for (const block of blocks) {
    const [it] = parseFeed(block, 'Bing News', nowIso);
    if (!it) continue;
    const m = block.match(/<News:Source>([\s\S]*?)<\/News:Source>/i);
    const src = m ? decodeEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/\s+on MSN$/i, '').trim() : '';
    out.push(src ? { ...it, source: src } : it);
  }
  return out;
}

function readExisting(file) {
  if (!existsSync(file)) return null;
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  if (!doc || !Array.isArray(doc.items)) throw new Error(`${file}: no items[] array`);
  // Derived cluster fields are recomputed by clusterItems below, so a stale/broken cluster_id,
  // cluster_size or sources must not block the run. Core and translation fields are still validated.
  const core = {
    ...doc,
    items: doc.items.map((it) => {
      if (!it || typeof it !== 'object') return it;
      const { cluster_id: _cid, cluster_size: _cs, sources: _src, ...rest } = it;
      return rest;
    }),
  };
  const errs = validateDoc(core);
  if (errs.length) {
    throw new Error(`${file}: existing file fails validateDoc (${errs.length} error(s)), not merging: ${errs.slice(0, 5).join('; ')}`);
  }
  return doc.items;
}

function readSnapshot(file) {
  const j = JSON.parse(readFileSync(file, 'utf8'));
  const arr = (j && j.response && Array.isArray(j.response.news) && j.response.news) || (Array.isArray(j && j.news) && j.news);
  if (!arr) throw new Error(`${file}: neither response.news nor news array found`);
  return arr.filter((n) => n && n.sourceUrl).map(fromSnapshotItem);
}

// Key-order independent serialization, so a translator rewriting keys in another order is not a change.
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

function sameItems(a, b) {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((it) => [it.id, stable(it)]));
  if (m.size !== a.length) return false;
  return b.every((it) => m.get(it.id) === stable(it));
}

/**
 * Run the collector. deps (for tests): fetchFn, execFileFn, delayMs, nowIso, log, error.
 * Returns the exit code.
 */
export async function collect(argv, deps = {}) {
  const log = deps.log || console.log;
  const error = deps.error || console.error;
  const fetchText = makeFetcher(deps);
  let args, existing, seed = [];
  try {
    args = parseArgs(argv);
    existing = readExisting(args.out);
    if (args.seed) seed = readSnapshot(args.seed);
  } catch (e) {
    error(`error: ${errMsg(e)}`);
    return 3;
  }

  const now = deps.nowIso || new Date().toISOString();
  const status = {};
  const fetched = {};
  for (const src of SOURCES) {
    try {
      const { items, error: partial, via } = await src.run({ fetchText, now, since: args.since, maxPages: args.maxPages });
      fetched[src.name] = items;
      status[src.name] = { ok: true, count: items.length, error: partial, fetched_at: new Date().toISOString() };
      if (via === 'curl') status[src.name].via = 'curl';
    } catch (e) {
      fetched[src.name] = [];
      status[src.name] = { ok: false, count: 0, error: errMsg(e), fetched_at: new Date().toISOString() };
    }
  }

  if (!Object.values(status).some((s) => s.ok)) {
    error('all sources failed; existing file left untouched');
    for (const [k, s] of Object.entries(status)) error(`  ${k}: ${s.error}`);
    return 1;
  }

  const base = existing || [];
  const opts = args.pruneDays ? { maxAgeDays: args.pruneDays } : {};
  let merged = mergeItems(base, seed, now);
  const before = new Set(merged.map((x) => x.id));
  const seedNew = merged.length - base.length;
  const newBySource = {};
  for (const src of SOURCES) {
    const next = mergeItems(merged, fetched[src.name], now);
    newBySource[src.name] = next.length - merged.length;
    merged = next;
  }
  merged = mergeItems(merged, [], now, opts);
  merged = clusterItems(merged);

  const summary = () => {
    for (const src of SOURCES) {
      const s = status[src.name];
      log(`  ${src.name}: ${s.ok ? 'ok' : 'FAIL'}${s.via ? ` via=${s.via}` : ''} fetched=${s.count} new=${newBySource[src.name]}${s.error ? ` error=${s.error}` : ''}`);
    }
  };

  if (existing && sameItems(existing, merged)) {
    log(`no item changes; ${args.out} left untouched`);
    summary();
    return 0;
  }

  const doc = buildDoc(merged, status, now);
  const errs = validateDoc(doc);
  if (errs.length) {
    error(`validateDoc: ${errs.length} error(s); file not written`);
    for (const e of errs.slice(0, 20)) error(`  - ${e}`);
    return 2;
  }

  mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  const tmp = `${args.out}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  renameSync(tmp, args.out);

  const dates = merged.map((x) => x.date).sort();
  const added = merged.filter((x) => !before.has(x.id)).length;
  log(`news.json written: ${args.out}`);
  log(`  generated_at ${now} (KST ${kstDate(now)})${args.since ? `, since ${args.since}` : ''}`);
  summary();
  if (args.seed) log(`  seed snapshot: new=${seedNew}`);
  log(`  total=${doc.total} new_from_sources=${added} pending_translation=${doc.pending_translation}`);
  log(`  date range: ${dates[0] ?? '-'} .. ${dates[dates.length - 1] ?? '-'}`);
  return 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  collect(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
}
