---
name: an-5-analytics
description: Query self-hosted product analytics (summary, funnel, retention, top pages) from a local AN-5 event store over MCP.
---

# AN-5 Analytics

Run `node src/cli.js mcp --data an5-events.jsonl` as an MCP stdio server.
Tools: `analytics_summary`, `analytics_funnel` (steps as comma-separated event
names), `analytics_retention`, `analytics_top` (property, default `$pathname`),
`analytics_timeseries` (bucket `day` or `hour`). All tools are read-only.
