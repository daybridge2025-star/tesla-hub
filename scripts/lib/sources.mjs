// GRO-43: helpers for the additional news sources (keyword filters, Bing redirect unwrap,
// MSN duplicate removal). Zero dependencies.

// Tesla / SpaceX topic (English, German, Korean).
export const TOPIC_RE = /tesla|spacex|space x|starship|starlink|cybercab|optimus|\btsla\b|테슬라|스페이스\s?x|스타십|스타링크|사이버캡|옵티머스/i;
// Bing queries are already targeted; also keep analyst / regulator / robotaxi coverage that does not name Tesla.
export const BING_TOPIC_RE = /morgan stanley|goldman|jpmorgan|nhtsa|bundeskartellamt|kartellamt|robotaxi|robo-taxi|모건스탠리|골드만|로보택시|연방카르텔청|카르텔청|엔비디아/i;
export const SPACEX_RE = /spacex|space x|starship|starlink|스페이스\s?x|스타십|스타링크/i;

// Obvious Yahoo Finance noise: listicles / personal-finance / fund promos.
export const YAHOO_NOISE_RE = /(\bsavings account\b|\betfs?\b|magnificent seven|here'?s the fund|stocks? to buy|stock to sell|\bto sell\b(?=.*\b(stock|shares)\b)|what \$\d[\d,]* (invested|in)|could be worth|if you('d| had) (bought|invested)|\bretire(es|ment)?\b)/i;

const text = (it) => `${it.title_en || ''} ${it.summary_en || ''}`;

export function isTopicRelated(it) {
  return TOPIC_RE.test(text(it));
}

export function isBingKeep(it) {
  return isTopicRelated(it) || BING_TOPIC_RE.test(text(it));
}

export function isYahooKeep(it) {
  // Yahoo's TSLA feed is ticker-scoped: topic in title or summary, and drop noise titles.
  return isTopicRelated(it) && !YAHOO_NOISE_RE.test(it.title_en || '');
}

export function isSpaceXRelated(it) {
  return SPACEX_RE.test(text(it));
}

function httpsify(raw) {
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol === 'http:') u.protocol = 'https:';
    if (u.username || u.password) return null; // reject deceptive https://trusted@evil/ links
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Bing News RSS links are redirects: http://www.bing.com/news/apiclick.aspx?...&url=<publisher>&...
 * Return the publisher URL as https, or null if it cannot be resolved.
 * Non-Bing links are returned https-normalized.
 */
export function unwrapBingLink(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if ((host === 'bing.com' || host.endsWith('.bing.com')) && /apiclick\.aspx$/i.test(u.pathname)) {
    const target = u.searchParams.get('url');
    if (!target) return null;
    return httpsify(target);
  }
  return httpsify(u.toString());
}

export function isMsnUrl(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === 'msn.com' || h.endsWith('.msn.com');
  } catch { return false; }
}

/**
 * Resolve Bing redirect URLs (recomputing id) and drop unresolvable ones.
 * dedupeBingItems drops MSN-hosted copies and repeated ids/titles.
 * deps: { makeId, normalizeTitle }
 */
export function resolveBingItems(items, { makeId }) {
  const resolved = [];
  for (const it of items) {
    const url = unwrapBingLink(it.url);
    if (!url) continue;
    resolved.push({ ...it, url, id: makeId(url) });
  }
  return resolved;
}

export function dedupeBingItems(resolved, { normalizeTitle }) {
  // MSN items are syndicated copies whose titles/languages differ from the original, so exact-title
  // matching misses them. Drop MSN-hosted copies; the original outlets are covered by the other sources.
  const seen = new Set();
  return resolved.filter((it) => {
    if (isMsnUrl(it.url)) return false;
    const key = normalizeTitle(it.title_en);
    if (seen.has(it.id) || (key && seen.has(key))) return false;
    seen.add(it.id);
    if (key) seen.add(key);
    return true;
  });
}

// Curated Bing News queries: Wall Street research, regulators, M&A / supply chain / manufacturing.
// English + Korean. Kept short to limit noise and request count.
export const BING_QUERIES = [
  // Bing News RSS returns an empty channel for OR queries, so each query is a simple phrase.
  { q: 'Tesla EMAG', mkt: null },
  { q: 'Tesla Bundeskartellamt', mkt: null },
  { q: 'Tesla NHTSA', mkt: null },
  { q: 'Tesla Morgan Stanley', mkt: null },
  { q: 'SpaceX FAA', mkt: null },
  { q: '테슬라 인수', mkt: 'ko-KR' },
  { q: '모건스탠리 로보택시', mkt: 'ko-KR' },
];

export function bingUrl({ q, mkt }) {
  const base = `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss`;
  return mkt ? `${base}&setmkt=${mkt}` : base;
}
