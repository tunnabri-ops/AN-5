# AN-5 — one-program self-hosted product analytics

Run your own product analytics as a single Node.js program: event ingest,
funnels, retention, sessions and a dashboard, with **zero dependencies** and
no database to install. Events are stored in one append-only JSONL file you
own.

Inspired by [ogentoai/bloodstat](https://github.com/ogentoai/bloodstat), the
one-program PostHog alternative trending on GitHub. AN-5 is an original,
independent implementation.

## Quick start

Requires Node.js 18+.

```bash
git clone https://github.com/tunnabri-ops/AN-5.git
cd AN-5
node src/cli.js demo          # seed sample events
node src/cli.js serve         # http://127.0.0.1:8080
```

Open the dashboard, or send real events:

```bash
curl -X POST http://127.0.0.1:8080/capture/ \
  -H 'content-type: application/json' \
  -d '{"event":"$pageview","distinct_id":"user-1","properties":{"$pathname":"/pricing"}}'
```

Payloads follow the shape common analytics SDKs already send
(`event`, `distinct_id`, `properties`, optional `timestamp`/`uuid`), so
pointing an existing PostHog-style client at AN-5 is usually a host change.
`/capture/`, `/batch/` and `/e/` accept JSON, form-encoded `data=`, and
base64 bodies.

## What it does

- **Ingest** — single and batch events, deduplicated by `uuid`, appended to a
  JSONL file; corrupt lines are skipped on load, never fatal.
- **Dashboard** — totals, unique users, sessions, events per day, top events,
  top pages, an interactive funnel and recent events.
- **Funnels** — ordered conversion: a user reaches a step only after
  completing every earlier step in time order.
- **Retention** — daily cohorts with day-N return percentages.
- **Sessions** — split on a 30-minute inactivity gap, with average events and
  duration per session.
- **Breakdowns** — top values of any event property (`$pathname`, `plan`, …).
- **CLI** — `serve`, `ingest`, `demo`, `stats`, `funnel`, `retention`,
  `report` (Markdown export).
- **MCP server** — five read-only tools (`analytics_summary`,
  `analytics_funnel`, `analytics_retention`, `analytics_top`,
  `analytics_timeseries`) so an AI assistant can query your analytics.

## API

| Endpoint | Description |
|---|---|
| `POST /capture/` · `POST /batch/` · `POST /e/` | Ingest events |
| `GET /api/summary` | Totals, unique users, top events, sessions |
| `GET /api/timeseries?bucket=day\|hour` | Event counts over time |
| `GET /api/top?property=$pathname` | Top values of a property |
| `GET /api/funnel?steps=$pageview,signup,purchase` | Ordered funnel |
| `GET /api/retention?days=7` | Daily cohort retention |
| `GET /api/events?limit=100` | Most recent events |
| `GET /api/report?steps=a,b` | Markdown report |
| `GET /health` | Liveness + stored event count |

Query endpoints accept `from`/`to` (ISO dates) and `event` filters.

## Configuration

| Variable | Meaning |
|---|---|
| `AN5_DATA` | Event file path (default `an5-events.jsonl`) |
| `AN5_KEY` | Optional project key; when set, ingest requires a matching `api_key` |
| `PORT` | Listen port (default `8080`, bound to `127.0.0.1` unless `--host` is given) |

## Honest limits

- Single process, in-memory queries over one JSONL file. Comfortable for
  small products and side projects (hundreds of thousands of events); it is
  not a clustered analytics warehouse and has no sharding or replication.
- No user accounts or dashboard login — put it behind your own reverse proxy
  / VPN if you expose it beyond localhost. `AN5_KEY` protects ingest only.
- No session replay, feature flags, experiments or person-profile merging;
  `distinct_id` is taken as given.
- Timestamps use UTC days for cohorts and buckets.

## Development

```bash
npm test   # 20 tests, node:test, no dependencies to install
```

## License

MIT — see [LICENSE](LICENSE).
