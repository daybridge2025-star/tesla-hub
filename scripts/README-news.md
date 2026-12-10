# 뉴스 수집기 (news.json)

유료 LLM API 없이 RSS 3종(Electrek, Not a Tesla App, Teslarati)을 모아 `news.json`을 만듭니다.

## 데이터 위치

- `news-data` 브랜치의 `news.json` 한 파일입니다(main 브랜치에는 데이터를 커밋하지 않습니다).
- `.github/workflows/collect-news.yml`이 매일 09:00·16:00(KST)에 수집기를 실행하고, 변경이 있으면 `news-data`에 커밋합니다.

## 실행법

```bash
node scripts/collect-news.mjs --out data/news.json
node scripts/collect-news.mjs --out data/news.json --since 2026-11-01 --max-pages 5
node scripts/collect-news.mjs --out data/news.json --seed-snapshot worker_news.json   # Worker /news 스냅샷 이관
```

- `--since`: published_at의 KST 날짜가 이 날짜 이상인 RSS 항목만 추가합니다. 지정하면 Not a Tesla App은 여러 페이지를, Teslarati는 WordPress API를 사용합니다.
- `--prune-days N`: N일보다 오래된 항목을 정리합니다(기본은 정리하지 않음).
- 종료 코드
  - 0: 저장했거나, 항목 변화가 없어 파일을 그대로 두었습니다("no item changes" 출력).
  - 1: 모든 소스가 실패했습니다(파일 유지).
  - 2: 새로 만든 문서가 검증(validateDoc)을 통과하지 못했습니다(파일 유지).
  - 3: 인자 오류이거나, 기존 `--out` 파일을 읽을 수 없거나 검증에 실패했습니다(번역을 보존하기 위해 병합하지 않고 파일 유지).

## 수집 동작

- **변화 없음**: 항목의 id 집합과 각 항목의 내용이 기존 파일과 같으면 파일을 다시 쓰지 않습니다. `source_status`나 `generated_at`만 바뀌는 경우에도 쓰지 않으므로, 워크플로가 매번 커밋하지 않습니다.
- **피드 검증**: HTTP 200이어도 본문에 `<rss`, `<channel`, `<feed`가 없으면 그 소스를 실패("not a feed")로 처리합니다.
- **curl 폴백**: Node fetch가 HTTP 403을 받으면 같은 URL을 `curl`로 한 번 다시 요청합니다(셸을 거치지 않고 인자 배열로 실행). Electrek은 Node fetch에는 403을, 같은 UA의 curl에는 200을 주는 것이 관찰되었습니다(TLS 지문 차단으로 추정). 성공하면 `source_status`에 `via: "curl"`이 붙고, curl이 없거나 실패하면 원래의 `HTTP 403`을 기록합니다.
- **Not a Tesla App**: `?page=N`이 사실상 무시되어 같은 항목이 반복되므로, 새 id를 하나도 주지 않는 페이지를 만나면 즉시 멈춥니다.
- **Teslarati (`--since`)**: WordPress `after`는 사이트 현지 시각 기준이라 KST 첫날 일부가 빠질 수 있습니다. 그래서 `after`에는 since 하루 전 날짜를 보내고, 받은 항목을 KST 날짜로 다시 잘라 냅니다. 뒷페이지 JSON이 잘못되면 앞 페이지에서 받은 항목은 유지하고 `source_status.error`에 기록합니다.
- 테스트: `python -I run_tests.py` (fixture만 사용하며 네트워크에 접속하지 않습니다).

## 스키마 (`teslahub-news/v1`)

```
{ schema, generated_at, latest_date, total, pending_translation, source_status{소스: {ok,count,error,fetched_at}}, items[] }
```

items[]의 각 항목은 다음 필드를 가집니다.

| 필드 | 설명 |
|---|---|
| id | `n_` + sha1(canonicalUrl) 앞 16자 |
| source, url | 출처 이름, 기사 URL |
| published_at | 발행 시각(ISO UTC). 스냅샷 항목은 null |
| date, date_basis | RSS는 published_at의 KST 날짜("published"), 스냅샷은 원래 KV 날짜("collected") |
| collected_at | 수집 시각(ISO UTC) |
| title_en, summary_en | 원문 제목, HTML을 제거한 요약(첫 1~2문장, 300자 이하) |
| title_ko, summary_ko, translated_at, translated_by | 번역 필드. 수집기는 null로 만듭니다 |
| category | FSD·로보택시·실적·Optimus·에너지·규제·머스크발언·주가·기타 (키워드 규칙) |
| impact, sentiment | 1~5 정수(기본 3), bullish·bearish·neutral(기본 neutral) |
| origin | "rss" 또는 "worker-snapshot" (스냅샷 항목은 `legacy_id`도 가짐) |

## 번역 필드 규칙

- 번역 루틴은 `title_ko`가 null인 항목(`pending_translation`)을 찾아 `title_ko`, `summary_ko`, `translated_at`, `translated_by`를 채웁니다.
- 수집기는 같은 기사(같은 id 또는 정규화한 제목이 같은 항목)를 다시 받아도 **기존 항목을 그대로 유지하며 번역 필드를 덮어쓰지 않습니다**.
