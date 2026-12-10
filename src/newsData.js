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
function finish(news) {
  const sorted = [...news].sort((a, b) =>
    (a.date < b.date ? 1 : a.date > b.date ? -1 : 0) || ((b.impact || 0) - (a.impact || 0)));
  const dates = [...new Set(sorted.map((n) => n.date).filter(Boolean))].sort().reverse();
  return {
    news: sorted,
    breaking: sorted.filter((n) => n.impact === 5).slice(0, 3),
    dates,
    latestDate: dates[0] || null,
    total: sorted.length,
  };
}

export function normalizeBranchDoc(doc) {
  const items = doc && Array.isArray(doc.items) ? doc.items : [];
  return finish(items.filter(Boolean).map((it) => ({
    id: it.id,
    date: it.date,
    source: it.source,
    sourceUrl: it.url,
    titleKo: it.title_ko ?? it.title_en,
    titleEn: it.title_en,
    summaryKo: it.summary_ko ?? it.summary_en ?? "",
    category: it.category,
    impact: it.impact,
    sentiment: it.sentiment,
    translated: it.title_ko != null,
    collectedAt: it.collected_at ?? null,
  })));
}

export function normalizeWorkerResponse(data) {
  const items = data && Array.isArray(data.news) ? data.news : [];
  return finish(items.filter(Boolean).map((n) => ({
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
    collectedAt: n.collectedAt ?? null,
  })));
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
    return { ...normalizeBranchDoc(doc), via: "branch" };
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
