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

export function pairMatches(a, b) {
  if (a.source === b.source) return false;
  const na = numbers(a.title_en);
  const nb = numbers(b.title_en);
  if (na.size && nb.size && overlap(na, nb) === 0) return false;
  if (overlap(entities(a.title_en), entities(b.title_en)) < 1) return false;
  const ta = tokenize(a.title_en);
  const tb = tokenize(b.title_en);
  if (overlap(ta, tb) < 3) return false;
  const gap = Math.abs(dayNum(bestDate(a)) - dayNum(bestDate(b)));
  if (!(gap <= 2)) return false;
  const j = jaccard(ta, tb);
  return gap <= 1 ? j >= 0.30 : j >= 0.40;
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
  const order = list.map((it, idx) => ({ it, idx, d: bestDate(it) })).sort(processingOrder);
  const clusters = []; // each: array of entries in processing order
  for (const e of order) {
    const home = clusters.find((c) => c.every((m) => pairMatches(m.it, e.it)));
    if (home) home.push(e);
    else clusters.push([e]);
  }
  const out = new Array(list.length);
  for (const c of clusters) {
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
