# news-data (data-only branch)

- `news.json` — Tesla Hub news feed, schema `teslahub-news/v1` (see `scripts/README-news.md` on the code branch).
  Written by the collector (GitHub Actions cron, after main approval) and by the Korean translation routine
  (fills only `title_ko`, `summary_ko`, `translated_at`, `translated_by` for items where `title_ko` is null).
- `snapshots/worker-news-20261210.json` — read-only snapshot of the old Worker `GET /news?days=30`
  (taken 2026-12-10 22:31 KST, 107 items, 2026-11-11..2026-11-27) before KV 30-day expiry. Do not edit.

Initial content: snapshot (107, Korean kept) + RSS backfill from 2026-11-23 (Electrek 22, Not a Tesla App 53, Teslarati 41).
