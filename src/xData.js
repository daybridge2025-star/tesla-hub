// X posts adapter for the app (plain ESM, no JSX/React) — tested by tests/x-posts.test.mjs.
// Source: news-data branch x_posts.json (teslahub-x/v1). Failures never throw: the X blocks just stay hidden.

export const X_POSTS_URL = "https://raw.githubusercontent.com/daybridge2025-star/tesla-hub/news-data/x_posts.json";
export const X_HANDLES = ["SawyerMerritt", "Tesla", "robotaxi", "elonmusk", "SpaceX"];
const X_SCHEMA = "teslahub-x/v1";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WINDOW_DAYS = 30;
const MAX_TEXT = 200;
const MAX_RELATED = 3;
const EMPTY = () => ({ posts: [], ok: false });

function shiftDate(dateStr, n) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + n * 86400000).toISOString().slice(0, 10);
}

function isValidPost(p) {
  if (!p || typeof p !== "object") return false;
  const { post_id: pid, handle } = p;
  return typeof pid === "string" && /^\d+$/.test(pid)
    && p.id === "x_" + pid
    && X_HANDLES.includes(handle)
    && p.url === "https://x.com/" + handle + "/status/" + pid
    && typeof p.text_ko === "string" && p.text_ko.trim().length > 0 && p.text_ko.length <= MAX_TEXT
    && typeof p.date === "string" && DATE_RE.test(p.date) && !Number.isNaN(Date.parse(p.date + "T00:00:00Z"))
    && typeof p.posted_at === "string" && !Number.isNaN(Date.parse(p.posted_at));
}

export function normalizeXDoc(doc) {
  if (!doc || typeof doc !== "object" || doc.schema !== X_SCHEMA || !Array.isArray(doc.posts)) return EMPTY();
  const valid = doc.posts.filter(isValidPost);
  if (!valid.length) return EMPTY();
  const latest = valid.reduce((m, p) => (p.date > m ? p.date : m), "");
  const from = shiftDate(latest, -(WINDOW_DAYS - 1));
  const seen = new Set();
  const posts = [];
  for (const p of valid) {
    if (p.date < from || seen.has(p.id)) continue;
    seen.add(p.id);
    posts.push({
      id: p.id,
      postId: p.post_id,
      handle: p.handle,
      postedAt: p.posted_at,
      date: p.date,
      url: p.url,
      textKo: p.text_ko,
      relatedIds: Array.isArray(p.related_article_ids)
        ? p.related_article_ids.filter((x) => typeof x === "string" && x).slice(0, MAX_RELATED)
        : [],
    });
  }
  posts.sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
  return posts.length ? { posts, ok: true } : EMPTY();
}

export async function loadXPosts(fetchFn = fetch) {
  try {
    const res = await fetchFn(X_POSTS_URL);
    if (!res || !res.ok) return EMPTY();
    return normalizeXDoc(await res.json());
  } catch {
    return EMPTY();
  }
}

/* 기사별 X 반응: 기사 id 또는 같은 클러스터 멤버 id 를 related 로 가진 게시물, 최신순 최대 max 개 */
export function attachXReactions(news, posts, max = 3) {
  const list = Array.isArray(posts) ? posts : [];
  return (Array.isArray(news) ? news : []).map((n) => {
    const ids = new Set(Array.isArray(n.memberIds) ? n.memberIds : [n.id]);
    const hits = list
      .filter((p) => Array.isArray(p.relatedIds) && p.relatedIds.some((r) => ids.has(r)))
      .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
    return { ...n, xReactions: hits.slice(0, max), xMore: Math.max(0, hits.length - max) };
  });
}
