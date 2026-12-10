"""Phase 2 static acceptance checks (written before implementation by Grok_개발). DO NOT EDIT."""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
app = (root / "src" / "App.jsx").read_text(encoding="utf-8")
fails = []
def must(pat, why, text=app):
    if not re.search(pat, text): fails.append("MISSING: " + why)
def must_not(pat, why, text=app):
    if re.search(pat, text): fails.append("FOUND (should be gone): " + why)
must(r"from\s+[\"']\./xData(\.js)?[\"']", "imports ./xData")
must(r"\bloadXPosts\b", "uses loadXPosts")
must(r"\battachXReactions\b", "uses attachXReactions")
must(r"\bsourcesLabel\b", "uses sourcesLabel ('Electrek 외 N곳')")
must(r"X 반응", "'X 반응' block on article cards")
must(r"아카이브", "manual posts kept as collapsed '아카이브'")
must(r"const BASE_POSTS = \[", "BASE_POSTS kept")
m = re.search(r"const BASE_POSTS = \[(.*?)\r?\n\];", app, re.S)
if not m or len(re.findall(r"\bid\s*:", m.group(1))) != 30: fails.append("BASE_POSTS must still have 30 manual posts")
must_not(r"keys\s*=\s*\[[^\]]*[\"']tsla:posts[\"']", "tsla:posts in localStorage load keys (overrode collected data)")
must_not(r"setPosts\(\s*JSON\.parse", "setPosts(JSON.parse(...)) from localStorage")
must(r"\n\s*🔴 오늘의 긴급 뉴스\r?\n", "'🔴 오늘의 긴급 뉴스' banner untouched")
for f in ["scripts/collect-news.mjs", ".github/workflows/collect-news.yml", "scripts/lib/news.mjs"]:
    must_not(r"x_posts", f + " must not reference x_posts", (root / f).read_text(encoding="utf-8"))
# fixtures must stay test-only (never shipped in public/ or src/)
for d in ["public", "src"]:
    p = root / d
    if p.is_dir():
        for f in p.rglob("*"):
            if f.is_file() and f.suffix in (".json", ".js", ".jsx") and "2000000000000000001" in f.read_text(encoding="utf-8", errors="ignore"):
                fails.append("X test fixture leaked into " + str(f.relative_to(root)))
if fails:
    print("APP PHASE2 STATIC: FAIL"); [print(" -", f) for f in fails]; sys.exit(1)
print("APP PHASE2 STATIC: OK")
