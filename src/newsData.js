// News adapter for the app (plain ESM, no JSX/React) — tested by tests/app-news.test.mjs.
// 1st source: news-data branch JSON (teslahub-news/v1, collected by GitHub Actions).
// Fallback: Worker /news snapshot.

export const BRANCH_NEWS_URL = "https://raw.githubusercontent.com/daybridge2025-star/tesla-hub/news-data/news.json";
export const WORKER_NEWS_URL = "https://tesla-proxy.daybridge2025.workers.dev/news?days=30";
const BRANCH_SCHEMA = "teslahub-news/v1";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const KST_OFFSET_MS = 9 * 3600000;

/* 날짜 내림차순 → 임팩트 내림차순 (NewsTab은 이 정렬을 전제로 그룹을 만든다) */
const byDateImpact = (a, b) =>
  (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) || ((b.impact || 0) - (a.impact || 0));

/* news = shown cards. all = every item in the window (incl. hidden cluster members), used for
   dates / latestDate / breaking; cardOf maps such an item to the card that represents it. */
function finish(news, all = news, cardOf = (n) => n) {
  const sorted = [...news].sort(byDateImpact);
  const dates = [...new Set(all.map((n) => n.date).filter(Boolean))].sort().reverse();
  const latestDate = dates[0] || null;
  // breaking: impact 5 only, within latestDate and the day before, at most 3 (distinct cards)
  const breakFrom = latestDate ? shiftDate(latestDate, -1) : null;
  const breaking = [];
  if (breakFrom) {
    for (const n of [...all].sort(byDateImpact)) {
      if (breaking.length >= 3) break;
      if (n.impact !== 5 || !(n.date >= breakFrom)) continue;
      const c = cardOf(n);
      if (c && !breaking.includes(c)) breaking.push(c);
    }
  }
  return { news: sorted, breaking, dates, latestDate, total: sorted.length };
}

/* YYYY-MM-DD + n days (UTC calendar arithmetic, no timezone involved) */
function shiftDate(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * DAY_MS).toISOString().slice(0, 10);
}

function isValidDate(v) {
  return typeof v === "string" && DATE_RE.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z"));
}

/* branch item: id / title_en must be non-empty strings, date must be YYYY-MM-DD */
function isValidBranchItem(it) {
  return !!it && typeof it === "object"
    && typeof it.id === "string" && it.id.length > 0
    && typeof it.title_en === "string" && it.title_en.length > 0
    && isValidDate(it.date);
}

export const NEWS_WINDOW_DAYS = 30;

export function normalizeBranchDoc(doc) {
  const valid = (doc && Array.isArray(doc.items) ? doc.items : []).filter(isValidBranchItem);
  const latest = valid.reduce((m, it) => (it.date > m ? it.date : m), "");
  // keep only the last 30 days counted from the newest article date (latestDate - 29 .. latestDate)
  const from = latest ? shiftDate(latest, -(NEWS_WINDOW_DAYS - 1)) : "";
  const inWindow = valid.filter((it) => it.date >= from);
  // event clusters: group window items by cluster_id (or id). One card per group.
  const keyOf = (it) => (typeof it.cluster_id === "string" && it.cluster_id.length > 0 ? it.cluster_id : it.id);
  const groups = new Map();
  for (const it of inWindow) {
    const k = keyOf(it);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(it);
  }
  const cardByKey = new Map();
  for (const [k, g] of groups) {
    const ordered = [...g].sort(byDateId);
    // original representative if it is in the window, else the earliest member (date, then id)
    const rep = g.find((it) => it.id === k) || ordered[0];
    const members = [rep, ...ordered.filter((it) => it !== rep)];
    // sources are rebuilt from member records (the doc's sources field is not trusted)
    const sources = members
      .filter((it) => typeof it.url === "string" && it.url.startsWith("https://")
        && typeof it.source === "string" && it.source.length > 0)
      .map((it) => ({ id: it.id, source: it.source, url: it.url }));
    cardByKey.set(k, {
      id: rep.id,
      date: rep.date,
      source: rep.source,
      sourceUrl: rep.url,
      titleKo: rep.title_ko ?? rep.title_en,
      titleEn: rep.title_en,
      summaryKo: rep.summary_ko ?? rep.summary_en ?? "",
      category: rep.category,
      impact: rep.impact,
      sentiment: rep.sentiment,
      translated: rep.title_ko != null,
      publishedAt: rep.published_at ?? null,
      collectedAt: rep.collected_at ?? null,
      clusterSize: members.length,
      memberIds: members.map((it) => it.id),
      sources: sources.length >= 2 ? sources : [],
    });
  }
  return finish([...cardByKey.values()], inWindow, (it) => cardByKey.get(keyOf(it)));
}

function byDateId(a, b) {
  return (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function normalizeWorkerResponse(data) {
  const items = data && Array.isArray(data.news) ? data.news : [];
  return finish(items.filter((n) => n && isValidDate(n.date)).map((n) => ({
    id: n.id,
    date: n.date,
    source: n.source,
    sourceUrl: n.sourceUrl,
    titleKo: n.titleKo ?? n.titleEn,
    titleEn: n.titleEn,
    summaryKo: n.summaryKo ?? "",
    category: n.category,
    impact: n.impact,
    sentiment: n.sentiment,
    translated: true,
    publishedAt: null,
    collectedAt: n.collectedAt ?? null,
    clusterSize: 1,
    memberIds: [n.id],
    sources: [],
  })));
}

/* 카드 출처 표기: 여러 매체가 같은 사건을 보도했으면 "Electrek 외 2곳" */
export function sourcesLabel(n) {
  const s = n && Array.isArray(n.sources) ? n.sources : [];
  return s.length >= 2 ? s[0].source + " 외 " + (s.length - 1) + "곳" : n && n.source;
}

/* KST 달력일 기준 경과 일수. 날짜 형식이 YYYY-MM-DD가 아니면 null */
export function daysAgo(dateStr, now = new Date()) {
  if (typeof dateStr !== "string" || !DATE_RE.test(dateStr)) return null;
  const [y, m, d] = dateStr.split("-").map(Number);
  const target = Date.UTC(y, m - 1, d);
  if (Number.isNaN(target)) return null;
  const k = new Date(now.getTime() + KST_OFFSET_MS);
  const today = Date.UTC(k.getUTCFullYear(), k.getUTCMonth(), k.getUTCDate());
  return Math.round((today - target) / DAY_MS);
}

function agoText(n) {
  return n === 0 ? "오늘" : n + "일 전";
}

export function freshnessLabel(latestDate, now = new Date()) {
  const n = daysAgo(latestDate, now);
  if (n === null) return "최신 기사 없음";
  return "최신 기사 " + agoText(n) + " (" + latestDate + ")";
}

/* "YYYY-MM-DD (N일 전)". 날짜가 아니면 null (호출부에서 표시 생략) */
export function agoLabel(dateStr, now = new Date()) {
  const n = daysAgo(dateStr, now);
  if (n === null) return null;
  return dateStr + " (" + agoText(n) + ")";
}

async function fetchJson(fetchFn, url) {
  const res = await fetchFn(url);
  if (!res || !res.ok) throw new Error("HTTP " + (res ? res.status : "?") + " " + url);
  return res.json();
}

/* 브랜치 JSON 우선, 실패·무효·빈 경우 Worker 폴백. 둘 다 실패하면 throw */
export async function loadNews(fetchFn = fetch) {
  let branchErr;
  try {
    const doc = await fetchJson(fetchFn, BRANCH_NEWS_URL);
    if (!doc || doc.schema !== BRANCH_SCHEMA) throw new Error("invalid schema");
    if (!Array.isArray(doc.items) || doc.items.length === 0) throw new Error("empty items");
    const r = normalizeBranchDoc(doc);
    if (r.total === 0) throw new Error("no valid items");
    return { ...r, via: "branch" };
  } catch (e) {
    branchErr = e;
  }
  try {
    const data = await fetchJson(fetchFn, WORKER_NEWS_URL);
    return { ...normalizeWorkerResponse(data), via: "worker" };
  } catch (e) {
    throw new Error("뉴스 로드 실패 (branch: " + (branchErr && branchErr.message) + " / worker: " + e.message + ")");
  }
}
