# Changelog

## 1.0.0 — 2027-01-01
- PostHog-style event ingest (`/capture/`, `/batch/`, `/e/`) accepting JSON, form-encoded and base64 payloads, with optional project key.
- JSONL event store with uuid deduplication and corrupt-line tolerance.
- Queries: summary, daily/hourly timeseries, top property values, ordered funnels, daily cohort retention, sessions.
- Web dashboard, CLI (`serve`, `ingest`, `demo`, `stats`, `funnel`, `retention`, `report`) and MCP stdio server (5 tools).
- 20 automated tests, zero dependencies.
