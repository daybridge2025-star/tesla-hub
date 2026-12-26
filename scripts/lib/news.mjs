// TeslaHub news library: parse RSS / WordPress posts / legacy Worker snapshot items
// into the teslahub-news/v1 item schema, merge without touching translations,
// and build/validate the news.json document. Zero dependencies (Node 20+ built-ins).
import { createHash } from 'node:crypto';

export const SCHEMA = 'teslahub-news/v1';
export const CATEGORIES = ['FSD', '로보택시', '실적', 'Optimus', '에너지', '규제', '머스크발언', '주가', '기타'];
export const SENTIMENTS = ['bullish', 'bearish', 'neutral'];
export const ORIGINS = ['rss', 'worker-snapshot'];
const TRANSLATION_FIELDS = ['title_ko', 'summary_ko', 'translated_at', 'translated_by'];
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

// ---------- URL / id / date ----------

const ID_QUERY_KEYS = ['idxno', 'article_id', 'art_id', 'news_id', 'newsId', 'wr_id', 'no'];

export function canonicalUrl(raw) {
  const u = new URL(String(raw).trim());
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  const p = u.pathname.replace(/\/+$/, '');
  // Article-identifying query params (e.g. Korean CMS articleView.html?idxno=123) are kept so
  // distinct articles on the same path do not collapse to one id. Tracking params stay dropped.
  const ids = ID_QUERY_KEYS.filter((k) => u.searchParams.has(k))
    .map((k) => `${k}=${encodeURIComponent(u.searchParams.get(k))}`);
  return `https://${host}${p}${ids.length ? '?' + ids.join('&') : ''}`;
}

export function makeId(url) {
  return 'n_' + createHash('sha1').update(canonicalUrl(url)).digest('hex').slice(0, 16);
}

export function kstDate(iso) {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) throw new Error(`invalid date: ${iso}`);
  return new Date(t + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function toIsoUtc(value) {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// ---------- text cleanup ----------

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  ndash: '–', mdash: '—', laquo: '«', raquo: '»', middot: '·', bull: '•',
  copy: '©', reg: '®', trade: '™', deg: '°', euro: '€', pound: '£', yen: '¥',
};

export function decodeEntities(s) {
  return String(s).replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    const v = NAMED_ENTITIES[body.toLowerCase()];
    return v === undefined ? m : v;
  });
}

function stripCdata(s) {
  return String(s).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function collapse(s) {
  return s.replace(/\s+/g, ' ').trim();
}

export function cleanTitle(raw) {
  // Titles can contain encoded markup; decode, then drop any tags, then decode once more
  // for doubly-encoded entities (e.g. "&amp;#8217;").
  return collapse(decodeEntities(decodeEntities(stripCdata(raw)).replace(/<[^>]*>/g, ' ')));
}

export function cleanSummary(raw) {
  let s = stripCdata(raw);
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<p>\s*The post\b[\s\S]*?appeared first on[\s\S]*?<\/p>/gi, ' '); // WordPress footer
  s = s.replace(/<a\b[^>]*>\s*(Read More|more…|more&hellip;|Continue reading[^<]*)\s*<\/a>/gi, ' ');
  s = s.replace(/<\/(p|div|li|h\d)>/gi, ' ').replace(/<br\s*\/?>/gi, ' ');
  s = s.replace(/<[^>]*>/g, ' ');
  s = decodeEntities(s);
  s = s.replace(/\bRead More\b/gi, ' ').replace(/\[\s*(…|\.\.\.)\s*\]/g, ' ');
  s = s.replace(/The post .*? appeared first on .*?\.(\s|$)/gi, ' ');
  s = collapse(s);
  return firstSentences(s, 2, 300);
}

function firstSentences(text, n, max) {
  if (!text) return '';
  // Sentence end = terminal punctuation followed by whitespace (so "1.4 GWh" / "v15.1" stay intact).
  const parts = text.split(/(?<=[.!?…]["'’”)]*)\s+/);
  let out = '';
  for (const part of parts.slice(0, n)) {
    const next = collapse(out + ' ' + part);
    if (next.length > max) break;
    out = next;
  }
  if (!out) out = text.length > max ? text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : text;
  return out.length > max ? out.slice(0, max - 1) + '…' : out;
}

export function normalizeTitle(t) {
  return collapse(String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ''));
}

// ---------- classification (rule based, no LLM) ----------

const CATEGORY_RULES = [
  ['로보택시', /\b(robo-?taxis?|cybercab|ride-?hail(ing)?|driverless|unsupervised)\b/i],
  ['FSD', /\b(fsd|full self-driving|self-driving|autopilot|reality view|assisted driving)\b/i],
  ['실적', /\b(earnings|quarterly|q[1-4]\b|deliver(y|ies)|revenue|profit|margin|guidance|capex|10-q|10-k)\b/i],
  ['Optimus', /\b(optimus|humanoid)\b/i],
  ['에너지', /\b(megapacks?|powerwalls?|megablock|energy storage|grid battery|solar|supercharg(er|ers|ing)|virtual power plant)\b/i],
  ['규제', /\b(nhtsa|recalls?|regulat\w*|investigat\w*|probe|lawsuit|sued|court|dmv|ftc|sec\b|approv\w*|ban(ned)?|tariffs?|congress|senate)\b/i],
  ['머스크발언', /\b(musk (says|said|claims|reveals|confirms|teases|predicts)|elon musk:|musk on\b|tweet|posted on x)\b/i],
  ['주가', /\b(tsla stock|stock|shares|price target|analyst|investors?|market cap|wall street|valuation)\b/i],
];

const BEARISH = /\b(recalls?|investigat\w*|probe|lawsuit|sued|crash(es|ed)?|declin\w*|drops?|falls?|plunge\w*|slump\w*|delay\w*|cuts?|layoffs?|exits?|resign\w*|downgrade\w*|miss(es|ed)?|ban(ned)?|halt\w*|fine[ds]?)\b/i;
const BULLISH = /\b(record|approv\w*|expand\w*|launch\w*|beats?|surg\w*|soar\w*|upgrade\w*|wins?|milestone|rolls? out|rolling out|begins|ramp\w*)\b/i;
const HIGH_IMPACT = /\b(earnings|deliver(y|ies)|recall|nhtsa|investigation|merger|acquisition|guidance|robotaxi expan\w*)\b/i;
const LOW_IMPACT = /\b(rumou?r|leak\w*|spotted|easter egg|wrap|accessor(y|ies)|giveaway)\b/i;

export function classify(title, summary) {
  const text = `${title || ''} ${summary || ''}`;
  const head = String(title || '');
  let category = '기타';
  for (const [cat, re] of CATEGORY_RULES) {
    if (re.test(head)) { category = cat; break; }
  }
  if (category === '기타') {
    for (const [cat, re] of CATEGORY_RULES) {
      if (re.test(text)) { category = cat; break; }
    }
  }
  let impact = 3;
  if (HIGH_IMPACT.test(text)) impact = 4;
  else if (LOW_IMPACT.test(text)) impact = 2;
  const bear = BEARISH.test(head);
  const bull = BULLISH.test(head);
  const sentiment = bear && !bull ? 'bearish' : bull && !bear ? 'bullish' : 'neutral';
  return { category, impact, sentiment };
}

// ---------- item construction ----------

function rssItem({ source, url, title, summaryRaw, publishedIso, nowIso }) {
  const title_en = cleanTitle(title);
  const summary_en = cleanSummary(summaryRaw || '');
  const c = classify(title_en, summary_en);
  return {
    id: makeId(url),
    source,
    url: url.trim(),
    published_at: publishedIso,
    date: kstDate(publishedIso),
    date_basis: 'published',
    collected_at: nowIso,
    title_en,
    summary_en,
    title_ko: null,
    summary_ko: null,
    translated_at: null,
    translated_by: null,
    category: c.category,
    impact: c.impact,
    sentiment: c.sentiment,
    origin: 'rss',
  };
}

function tagText(block, tag) {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i');
  const m = block.match(re);
  return m ? stripCdata(m[1]).trim() : '';
}

function isHttpsUrl(u) {
  try { return new URL(u).protocol === 'https:'; } catch { return false; }
}

export function parseFeed(xml, source, nowIso) {
  const out = [];
  const blocks = String(xml).match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  for (const block of blocks) {
    let url = decodeEntities(tagText(block, 'link'));
    if (!url) {
      const g = tagText(block, 'guid');
      if (/^https?:\/\//.test(g)) url = decodeEntities(g);
    }
    url = url.replace(/^http:\/\//i, 'https://');
    const title = tagText(block, 'title');
    const publishedIso = toIsoUtc(tagText(block, 'pubDate') || tagText(block, 'dc:date'));
    if (!url || !isHttpsUrl(url) || !title || !publishedIso) continue;
    const summaryRaw = tagText(block, 'description') || tagText(block, 'content:encoded');
    const it = rssItem({ source, url, title, summaryRaw, publishedIso, nowIso });
    if (it.title_en.length > 3) out.push(it);
  }
  return out;
}

export function parseWpPosts(arr, source, nowIso) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const p of arr) {
    if (!p || typeof p !== 'object') continue;
    let url = typeof p.link === 'string' ? p.link.replace(/^http:\/\//i, 'https://') : '';
    const gmt = typeof p.date_gmt === 'string' ? p.date_gmt : '';
    const publishedIso = gmt ? toIsoUtc(/[zZ]|[+-]\d{2}:?\d{2}$/.test(gmt) ? gmt : gmt + 'Z') : null;
    const title = p.title && typeof p.title === 'object' ? p.title.rendered : p.title;
    const excerpt = p.excerpt && typeof p.excerpt === 'object' ? p.excerpt.rendered : p.excerpt;
    if (!url || !isHttpsUrl(url) || !title || !publishedIso) continue;
    const it = rssItem({ source, url, title, summaryRaw: excerpt || '', publishedIso, nowIso });
    if (it.title_en.length > 3) out.push(it);
  }
  return out;
}

export function fromSnapshotItem(kv) {
  const url = String(kv.sourceUrl || kv.url || '').trim();
  const title_en = cleanTitle(kv.titleEn || kv.title || '');
  const summary_en = kv.summaryEn ? cleanSummary(kv.summaryEn) : '';
  const c = classify(title_en, summary_en);
  const impact = Number.isInteger(kv.impact) && kv.impact >= 1 && kv.impact <= 5 ? kv.impact : c.impact;
  return {
    id: makeId(url),
    source: kv.source || 'unknown',
    url,
    published_at: null,
    date: kv.date,
    date_basis: 'collected',
    collected_at: kv.collectedAt,
    title_en,
    summary_en,
    title_ko: kv.titleKo ?? null,
    summary_ko: kv.summaryKo ?? null,
    translated_at: kv.titleKo ? (kv.collectedAt ?? null) : null,
    translated_by: kv.titleKo ? 'legacy-claude-routine' : null,
    category: CATEGORIES.includes(kv.category) ? kv.category : c.category,
    impact,
    sentiment: SENTIMENTS.includes(kv.sentiment) ? kv.sentiment : c.sentiment,
    origin: 'worker-snapshot',
    legacy_id: kv.id,
  };
}

// ---------- merge / document ----------

function compareItems(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const pa = a.published_at || '';
  const pb = b.published_at || '';
  if (pa !== pb) return pa < pb ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Merge incoming items into existing ones. Existing items always win (translations are
 * never overwritten). Duplicates = same id OR same normalized title. Idempotent.
 * opts.maxAgeDays (default: off) drops items whose date is older than now - N days.
 */
export function mergeItems(existing, incoming, nowIso, opts = {}) {
  const byId = new Map();
  const titles = new Set();
  const out = [];
  const add = (it) => {
    if (!it || !it.id) return false;
    const nt = normalizeTitle(it.title_en);
    if (byId.has(it.id) || (nt && titles.has(nt))) return false;
    byId.set(it.id, it);
    if (nt) titles.add(nt);
    out.push(it);
    return true;
  };
  for (const it of existing || []) add(it);
  for (const it of incoming || []) add(it);

  let result = out;
  const days = opts.maxAgeDays;
  if (Number.isFinite(days) && days > 0) {
    const cutoff = kstDate(new Date(new Date(nowIso).getTime() - days * 86400000).toISOString());
    result = out.filter((it) => it.date >= cutoff);
  }
  return result.slice().sort(compareItems);
}

export function buildDoc(items, sourceStatus, nowIso) {
  const list = Array.isArray(items) ? items : [];
  const latest = list.reduce((m, it) => (it.date && (!m || it.date > m) ? it.date : m), null);
  return {
    schema: SCHEMA,
    generated_at: nowIso,
    latest_date: latest,
    total: list.length,
    pending_translation: list.filter((it) => it.title_ko === null).length,
    source_status: sourceStatus || {},
    items: list,
  };
}

export function pendingTranslation(doc) {
  return (doc && Array.isArray(doc.items) ? doc.items : []).filter((it) => it.title_ko === null);
}

export function validateDoc(doc) {
  const errs = [];
  if (!doc || typeof doc !== 'object') return ['doc is not an object'];
  if (doc.schema !== SCHEMA) errs.push(`schema must be ${SCHEMA}`);
  if (!ISO_RE.test(doc.generated_at || '')) errs.push('generated_at must be ISO UTC');
  if (!Array.isArray(doc.items)) return [...errs, 'items must be an array'];
  if (doc.total !== doc.items.length) errs.push(`total ${doc.total} != items.length ${doc.items.length}`);
  const pending = doc.items.filter((it) => it && it.title_ko === null).length;
  if (doc.pending_translation !== pending) errs.push(`pending_translation ${doc.pending_translation} != ${pending}`);
  if (doc.items.length && doc.latest_date !== doc.items.reduce((m, it) => (it && it.date > m ? it.date : m), '')) {
    errs.push('latest_date is not the max item date');
  }
  if (!doc.source_status || typeof doc.source_status !== 'object') errs.push('source_status must be an object');
  const seen = new Set();
  doc.items.forEach((it, i) => {
    const p = `items[${i}]`;
    if (!it || typeof it !== 'object') { errs.push(`${p} not an object`); return; }
    if (!/^n_[0-9a-f]{16}$/.test(it.id || '')) errs.push(`${p}.id invalid`);
    else if (seen.has(it.id)) errs.push(`${p}.id duplicate ${it.id}`);
    else seen.add(it.id);
    if (typeof it.source !== 'string' || !it.source) errs.push(`${p}.source missing`);
    if (typeof it.url !== 'string' || !/^https:\/\//.test(it.url)) errs.push(`${p}.url must be https`);
    if (typeof it.title_en !== 'string' || !it.title_en) errs.push(`${p}.title_en missing`);
    if (typeof it.summary_en !== 'string' || it.summary_en.length > 300) errs.push(`${p}.summary_en invalid`);
    if (!DAY_RE.test(it.date || '')) errs.push(`${p}.date invalid`);
    if (!ISO_RE.test(it.collected_at || '')) errs.push(`${p}.collected_at invalid`);
    if (!ORIGINS.includes(it.origin)) errs.push(`${p}.origin invalid`);
    if (it.origin === 'rss') {
      if (!ISO_RE.test(it.published_at || '')) errs.push(`${p}.published_at invalid`);
      if (it.date_basis !== 'published') errs.push(`${p}.date_basis must be published`);
    } else if (it.date_basis !== 'collected') errs.push(`${p}.date_basis must be collected`);
    if (!CATEGORIES.includes(it.category)) errs.push(`${p}.category invalid`);
    if (!Number.isInteger(it.impact) || it.impact < 1 || it.impact > 5) errs.push(`${p}.impact must be int 1-5`);
    if (!SENTIMENTS.includes(it.sentiment)) errs.push(`${p}.sentiment invalid`);
    for (const k of TRANSLATION_FIELDS) if (!(k in it)) errs.push(`${p}.${k} missing`);
  });
  // optional event-cluster fields (scripts/lib/cluster.mjs)
  const allIds = new Set(doc.items.map((it) => it && it.id));
  doc.items.forEach((it, i) => {
    if (!it || typeof it !== 'object') return;
    const p = `items[${i}]`;
    if (it.cluster_size !== undefined && !(Number.isInteger(it.cluster_size) && it.cluster_size >= 1)) {
      errs.push(`${p}.cluster_size must be int >= 1`);
    }
    if (it.cluster_id !== undefined && !(typeof it.cluster_id === 'string' && allIds.has(it.cluster_id))) {
      errs.push(`${p}.cluster_id must be an existing item id`);
    }
  });
  return errs;
}
