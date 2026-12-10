// Event clustering for teslahub-news/v1 items (pure ESM, zero dependencies).
// Groups articles from different sources that report the same event, using title tokens,
// numbers, named entities and the publication date. Items are never removed or edited:
// only cluster_id / cluster_size (and sources on multi-item representatives) are added.

const STOPWORDS = new Set((
  'a an the of to in on at for and or with by from as is are was were be been its it this that after before '
  + 'over into than up down new news says say said report reports reported will has have had more amid about '
  + 'just how why what which who their his her you your we our us but not no'
).split(' '));

const ENTITY_RE = /\b(spacex|xai|grok|optimus|cybercab|cybertruck|fsd|roadster|robovan|megapack|powerwall|semi|starlink|starship|nhtsa|california|china|europe|eu|india|miami|austin|texas|germany|canada|korea|japan|uber|waymo|rivian|openai|apple|google|emag|4680|v15|v14|holiday|merger|robotaxi|supercharger|ai4\.?5|hw3|hw4|italy|france|netherlands|recall)\b/g;
const NUMBER_RE = /\$?\d[\d.,]*/g;
const KST_OFFSET_MS = 9 * 3600000;
const DAY_MS = 86400000;

export function tokenize(title) {
  const s = String(title || '').toLowerCase().replace(/[’'`]/g, '').replace(/[^a-z0-9가-힣$%]+/g, ' ');
  return new Set(s.split(' ').filter((w) => w.length >= 2 && !STOPWORDS.has(w)));
}

export function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function numbers(title) {
  const m = String(title || '').toLowerCase().match(NUMBER_RE) || [];
  return new Set(m.map((x) => x.replace(/^[.,]+|[.,]+$/g, '')).filter(Boolean));
}

function entities(title) {
  const s = String(title || '').toLowerCase().replace(/’/g, "'");
  return new Set(s.match(ENTITY_RE) || []);
}

const overlap = (a, b) => { let n = 0; for (const x of a) if (b.has(x)) n++; return n; };

export function bestDate(item) {
  if (item.published_at) {
    const t = new Date(item.published_at).getTime();
    if (!Number.isNaN(t)) return new Date(t + KST_OFFSET_MS).toISOString().slice(0, 10);
  }
  const m = typeof item.url === 'string' ? item.url.match(/\/(20\d\d)\/(\d\d)\/(\d\d)\//) : null;
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  return item.date;
}

const dayNum = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / DAY_MS;

// Per-item features used by the matcher (computed once per item in clusterItems).
function features(item) {
  return {
    source: item.source,
    nums: numbers(item.title_en),
    ents: entities(item.title_en),
    toks: tokenize(item.title_en),
    day: dayNum(bestDate(item)),
  };
}

function featuresMatch(a, b) {
  if (a.source === b.source) return false;
  if (a.nums.size && b.nums.size && overlap(a.nums, b.nums) === 0) return false;
  if (overlap(a.ents, b.ents) < 1) return false;
  if (overlap(a.toks, b.toks) < 3) return false;
  const gap = Math.abs(a.day - b.day);
  if (!(gap <= 2)) return false;
  const j = jaccard(a.toks, b.toks);
  return gap <= 1 ? j >= 0.30 : j >= 0.40;
}

export function pairMatches(a, b) {
  return featuresMatch(features(a), features(b));
}

function processingOrder(a, b) {
  const da = a.d, db = b.d;
  if (da !== db) return da < db ? -1 : 1;
  const pa = a.it.published_at || null, pb = b.it.published_at || null;
  if (pa !== pb) {
    if (pa === null) return 1;
    if (pb === null) return -1;
    return pa < pb ? -1 : 1;
  }
  return a.it.id < b.it.id ? -1 : a.it.id > b.it.id ? 1 : 0;
}

export function clusterItems(items) {
  const list = Array.isArray(items) ? items : [];
  const order = list.map((it, idx) => ({ it, idx, d: bestDate(it), f: features(it) })).sort(processingOrder);
  order.forEach((e, pos) => { e.pos = pos; });
  // A member farther than 2 days from e can never match it, so such clusters are skipped early.
  const fits = (c, e) => c.every((m) => Math.abs(m.f.day - e.f.day) <= 2) && c.every((m) => featuresMatch(m.f, e.f));

  // 1) Seed: previous groups (same input cluster_id) with >= 2 members that still all match pairwise.
  const prevGroups = new Map();
  for (const e of order) {
    const cid = e.it.cluster_id;
    if (typeof cid !== 'string') continue;
    if (!prevGroups.has(cid)) prevGroups.set(cid, []);
    prevGroups.get(cid).push(e); // processing order, so g[0] is the group's first member
  }
  const clusters = []; // creation order; seeds first (by their first member's processing position)
  const placed = new Set();
  const seeds = [...prevGroups.values()]
    .filter((g) => g.length >= 2 && g.every((a, i) => g.slice(i + 1).every((b) => featuresMatch(a.f, b.f))))
    .sort((a, b) => a[0].pos - b[0].pos);
  for (const g of seeds) {
    clusters.push([...g]);
    for (const e of g) placed.add(e);
  }

  // 2) Remaining items in processing order: first complete-link cluster (creation order), else a new one.
  for (const e of order) {
    if (placed.has(e)) continue;
    const home = clusters.find((c) => fits(c, e));
    if (home) home.push(e);
    else clusters.push([e]);
  }

  const out = new Array(list.length);
  for (const cl of clusters) {
    const c = cl.sort((a, b) => a.pos - b.pos); // members in processing order (representative rule below)
    const ids = new Set(c.map((m) => m.it.id));
    const prev = c.find((m) => typeof m.it.cluster_id === 'string' && ids.has(m.it.cluster_id));
    const repId = prev ? prev.it.cluster_id : c[0].it.id;
    const rep = c.find((m) => m.it.id === repId);
    const members = [rep, ...c.filter((m) => m !== rep)];
    for (const m of c) {
      const { cluster_id: _cid, cluster_size: _cs, sources: _src, ...rest } = m.it;
      const o = { ...rest, cluster_id: repId, cluster_size: c.length };
      if (m === rep && c.length >= 2) o.sources = members.map((x) => ({ id: x.it.id, source: x.it.source, url: x.it.url }));
      out[m.idx] = o;
    }
  }
  return out;
}
