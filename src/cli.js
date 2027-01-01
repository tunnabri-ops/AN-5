#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const core = require('./core');
const { createServer } = require('./server');

const args = process.argv.slice(2);
const cmd = args[0] || 'help';
function opt(name, fallback) {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const dataFile = opt('data', process.env.AN5_DATA || 'an5-events.jsonl');
const steps = (opt('steps', '') || '').split(',').map((s) => s.trim()).filter(Boolean);

function loadStore() { return new core.EventStore(dataFile); }

async function main() {
  if (cmd === 'serve') {
    const port = Number(opt('port', process.env.PORT || 8080));
    const host = opt('host', '127.0.0.1');
    const store = loadStore();
    const server = createServer({ store, projectKey: process.env.AN5_KEY || null });
    server.listen(port, host, () => {
      console.log(`AN-5 analytics on http://${host}:${port}  (data: ${dataFile}, ${store.events.length} events)`);
      console.log('Ingest: POST /capture/  ·  Dashboard: /  ·  API: /api/summary');
    });
  } else if (cmd === 'ingest') {
    const file = args[1];
    if (!file) { console.error('usage: an5 ingest <events.json|events.jsonl>'); process.exit(2); }
    const text = fs.readFileSync(file, 'utf8').trim();
    let events;
    if (text.startsWith('[')) events = core.extractEvents({ batch: JSON.parse(text) });
    else events = text.split('\n').filter(Boolean)
      .flatMap((line) => core.extractEvents(JSON.parse(line)));
    console.log(`ingested ${loadStore().add(events)} events into ${dataFile}`);
  } else if (cmd === 'demo') {
    console.log(`added ${loadStore().add(core.sampleEvents())} sample events to ${dataFile}`);
  } else if (cmd === 'stats') {
    const events = loadStore().events;
    console.log(JSON.stringify({ ...core.summary(events), sessions: core.sessions(events) }, null, 2));
  } else if (cmd === 'funnel') {
    if (steps.length < 2) { console.error('usage: an5 funnel --steps pageview,signup,purchase'); process.exit(2); }
    for (const f of core.funnel(loadStore().events, steps)) {
      console.log(`${f.step}. ${f.event.padEnd(24)} ${String(f.users).padStart(6)} users  ${f.conversionFromStart}% of start`);
    }
  } else if (cmd === 'retention') {
    for (const c of core.retention(loadStore().events, Number(opt('days', 7)))) {
      console.log(`${c.cohort}  size=${c.size}  ` + c.days.map((d) => `d${d.day}:${d.percent}%`).join(' '));
    }
  } else if (cmd === 'report') {
    const md = core.markdownReport(loadStore().events, steps);
    const out = opt('out', null);
    if (out) { fs.writeFileSync(out, md); console.log('wrote ' + out); } else process.stdout.write(md);
  } else if (cmd === 'mcp') {
    require('./mcp').run(dataFile);
  } else {
    console.log(`AN-5 — one-program self-hosted product analytics (zero dependencies)

Usage:
  an5 serve [--port 8080] [--host 127.0.0.1] [--data an5-events.jsonl]
  an5 ingest <events.json|events.jsonl> [--data file]
  an5 demo [--data file]              seed sample events
  an5 stats [--data file]
  an5 funnel --steps a,b,c [--data file]
  an5 retention [--days 7] [--data file]
  an5 report [--steps a,b] [--out report.md] [--data file]
  an5 mcp [--data file]               MCP stdio server for AI assistants

Env: AN5_DATA (data file), AN5_KEY (optional project key required on ingest), PORT`);
  }
}
main().catch((err) => { console.error(err.message); process.exit(1); });
