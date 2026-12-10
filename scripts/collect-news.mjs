#!/usr/bin/env node
// TeslaHub news collector (no paid API). Fetches 3 RSS/WordPress sources, merges into news.json
// without touching translation fields, validates, writes atomically.
//
// Usage:
//   node scripts/collect-news.mjs --out <news.json> [--since YYYY-MM-DD]
//        [--seed-snapshot <worker /news snapshot.json>] [--max-pages N] [--prune-days N]
//
// Exit codes: 0 written (>=1 source ok) | 1 all sources failed (file untouched)
//             2 validateDoc errors (file untouched) | 3 bad arguments / unreadable existing file
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  parseFeed, parseWpPosts, fromSnapshotItem, mergeItems, buildDoc, validateDoc, kstDate,
} from './lib/news.mjs';

const UA = 'TeslaHubCollector/1.0 (+https://github.com/daybridge2025-star/tesla-hub)';
const TIMEOUT_MS = 20_000;
const DELAY_MS = 1_000;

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
let lastRequest = 0;

async function fetchText(url) {
  const wait = lastRequest + DELAY_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequest = Date.now();
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'application/rss+xml, application/xml, application/json;q=0.9, */*;q=0.8' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'follow',
  });
  const body = await res.text();
  return { status: res.status, ok: res.ok, body };
}

const errMsg = (e) => (e && e.name === 'TimeoutError' ? `timeout ${TIMEOUT_MS / 1000}s` : String((e && e.message) || e));
const keepSince = (since) => (it) => !since || it.date >= since;

// Each source returns { items, error } where error is set for partial failures (later pages).
const SOURCES = [
  {
    name: 'Electrek',
    async run({ now, since }) {
      // Only page 1 is available (?paged= returns 403).
      const r = await fetchText('https://electrek.co/guides/tesla/feed/');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { items: parseFeed(r.body, 'Electrek', now).filter(keepSince(since)), error: null };
    },
  },
  {
    name: 'Not a Tesla App',
    async run({ now, since, maxPages }) {
      const pages = since ? maxPages : 1;
      const items = [];
      for (let page = 1; page <= pages; page++) {
        let r;
        try {
          r = await fetchText(`https://www.notateslaapp.com/rss?page=${page}`);
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
        } catch (e) {
          if (page === 1) throw e;
          return { items, error: `page ${page}: ${errMsg(e)}` };
        }
        const parsed = parseFeed(r.body, 'Not a Tesla App', now);
        if (!parsed.length) break;
        items.push(...parsed.filter(keepSince(since)));
        if (!since || parsed.some((it) => it.date < since)) break;
      }
      return { items, error: null };
    },
  },
  {
    name: 'Teslarati',
    async run({ now, since, maxPages }) {
      if (!since) {
        const r = await fetchText('https://www.teslarati.com/feed/');
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return { items: parseFeed(r.body, 'Teslarati', now), error: null };
      }
      const items = [];
      for (let page = 1; page <= maxPages; page++) {
        const url = `https://www.teslarati.com/wp-json/wp/v2/posts?after=${since}T00:00:00&per_page=100&page=${page}`
          + '&_fields=id,date,date_gmt,link,title,excerpt';
        let r;
        try {
          r = await fetchText(url);
        } catch (e) {
          if (page === 1) throw e;
          return { items, error: `page ${page}: ${errMsg(e)}` };
        }
        if (r.status === 400 && page > 1) break; // past the last page
        if (!r.ok) {
          if (page === 1) throw new Error(`HTTP ${r.status}`);
          return { items, error: `page ${page}: HTTP ${r.status}` };
        }
        let arr;
        try { arr = JSON.parse(r.body); } catch { throw new Error(`page ${page}: invalid JSON`); }
        if (!Array.isArray(arr) || arr.length === 0) break;
        // WP "after" is site-local time; re-filter on the KST day of the UTC timestamp.
        items.push(...parseWpPosts(arr, 'Teslarati', now).filter(keepSince(since)));
      }
      return { items, error: null };
    },
  },
];

function readExisting(file) {
  if (!existsSync(file)) return [];
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  if (!doc || !Array.isArray(doc.items)) throw new Error(`${file}: no items[] array`);
  return doc.items;
}

function readSnapshot(file) {
  const j = JSON.parse(readFileSync(file, 'utf8'));
  const arr = (j && j.response && Array.isArray(j.response.news) && j.response.news) || (Array.isArray(j && j.news) && j.news);
  if (!arr) throw new Error(`${file}: neither response.news nor news array found`);
  return arr.filter((n) => n && n.sourceUrl).map(fromSnapshotItem);
}

async function main() {
  let args, existing, seed = [];
  try {
    args = parseArgs(process.argv.slice(2));
    existing = readExisting(args.out);
    if (args.seed) seed = readSnapshot(args.seed);
  } catch (e) {
    console.error(`error: ${errMsg(e)}`);
    return 3;
  }

  const now = new Date().toISOString();
  const status = {};
  const fetched = {};
  for (const src of SOURCES) {
    try {
      const { items, error } = await src.run({ now, since: args.since, maxPages: args.maxPages });
      fetched[src.name] = items;
      status[src.name] = { ok: true, count: items.length, error, fetched_at: new Date().toISOString() };
    } catch (e) {
      fetched[src.name] = [];
      status[src.name] = { ok: false, count: 0, error: errMsg(e), fetched_at: new Date().toISOString() };
    }
  }

  if (!Object.values(status).some((s) => s.ok)) {
    console.error('all sources failed; existing file left untouched');
    for (const [k, s] of Object.entries(status)) console.error(`  ${k}: ${s.error}`);
    return 1;
  }

  const opts = args.pruneDays ? { maxAgeDays: args.pruneDays } : {};
  let merged = mergeItems(existing, seed, now);
  const before = new Set(merged.map((x) => x.id));
  const seedNew = merged.length - existing.length;
  const newBySource = {};
  for (const src of SOURCES) {
    const next = mergeItems(merged, fetched[src.name], now);
    newBySource[src.name] = next.length - merged.length;
    merged = next;
  }
  merged = mergeItems(merged, [], now, opts);

  const doc = buildDoc(merged, status, now);
  const errs = validateDoc(doc);
  if (errs.length) {
    console.error(`validateDoc: ${errs.length} error(s); file not written`);
    for (const e of errs.slice(0, 20)) console.error(`  - ${e}`);
    return 2;
  }

  mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  const tmp = `${args.out}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  renameSync(tmp, args.out);

  const dates = merged.map((x) => x.date).sort();
  const added = merged.filter((x) => !before.has(x.id)).length;
  console.log(`news.json written: ${args.out}`);
  console.log(`  generated_at ${now} (KST ${kstDate(now)})${args.since ? `, since ${args.since}` : ''}`);
  for (const src of SOURCES) {
    const s = status[src.name];
    console.log(`  ${src.name}: ${s.ok ? 'ok' : 'FAIL'} fetched=${s.count} new=${newBySource[src.name]}${s.error ? ` error=${s.error}` : ''}`);
  }
  if (args.seed) console.log(`  seed snapshot: new=${seedNew}`);
  console.log(`  total=${doc.total} new_from_sources=${added} pending_translation=${doc.pending_translation}`);
  console.log(`  date range: ${dates[0] ?? '-'} .. ${dates[dates.length - 1] ?? '-'}`);
  return 0;
}

main().then((code) => process.exit(code), (e) => { console.error(e); process.exit(1); });
