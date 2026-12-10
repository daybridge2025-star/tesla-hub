"""Static acceptance checks on src/App.jsx (written before implementation). DO NOT EDIT."""
import re, sys, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
app = (root / "src" / "App.jsx").read_text(encoding="utf-8")
fails = []
def must_not(pat, why):
    if re.search(pat, app): fails.append("FOUND (should be gone): " + why)
def must(pat, why):
    if not re.search(pat, app): fails.append("MISSING: " + why)
must_not(r"callClaude", "callClaude")
must_not(r"api\.anthropic|claude-sonnet|anthropic-version", "Anthropic references")
must_not(r"\bupdate(Fsd|Earnings|XPost|Ownership|All)\b", "AI update handlers")
must_not(r"\bAIBtn\b", "AIBtn component")
must_not(r"AI 업데이트", "'AI 업데이트' UI text / log")
must_not(r"서버 응답", "'서버 응답' label")
must_not(r"[\"']오늘 [\"']\s*\+", "'오늘 '+date label for newest news date")
must_not(r"workers\.dev[\"']\s*;?\s*\n\s*const res = await fetch\(apiUrl", "POST to Worker root")
must_not(r"fetch\([\"']https://tesla-proxy\.daybridge2025\.workers\.dev[\"']\s*,", "fetch to Worker root")
must(r"from\s+[\"']\./newsData(\.js)?[\"']", "imports ./newsData")
must(r"\bloadNews\b", "uses loadNews (branch first, Worker fallback)")
must(r"\bfreshnessLabel\b", "uses freshnessLabel for '최신 기사 N일 전(날짜)'")
must(r"최근 ", "'최근 MM-DD' label for most recent date")
must(r"\bagoLabel\b", "uses agoLabel for last-data date on former AI sections")
# untouched working parts
for keep in ["/stock", "/edgar", "/robotaxi", "/count"]:
    must(re.escape(keep), "still uses Worker " + keep)
if fails:
    print("APP STATIC: FAIL"); [print(" -", f) for f in fails]; sys.exit(1)
print("APP STATIC: OK")
