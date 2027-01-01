'use strict';
const core = require('./core');

const TOOLS = [
  { name: 'analytics_summary', description: 'Totals, unique users, top events and sessions', inputSchema: { type: 'object', properties: {} } },
  { name: 'analytics_funnel', description: 'Ordered funnel conversion for comma-separated steps', inputSchema: { type: 'object', properties: { steps: { type: 'string' } }, required: ['steps'] } },
  { name: 'analytics_retention', description: 'Daily cohort retention', inputSchema: { type: 'object', properties: { days: { type: 'number' } } } },
  { name: 'analytics_top', description: 'Top values of an event property, e.g. $pathname', inputSchema: { type: 'object', properties: { property: { type: 'string' } } } },
  { name: 'analytics_timeseries', description: 'Event counts per day or hour', inputSchema: { type: 'object', properties: { bucket: { type: 'string', enum: ['day', 'hour'] } } } },
];

function run(dataFile) {
  process.stdout.on('error', () => process.exit(0));
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) handle(line);
    }
  });
  function reply(id, result) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  }
  function handle(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    if (method === 'initialize') {
      return reply(id, {
        protocolVersion: '2024-11-05', capabilities: { tools: {} },
        serverInfo: { name: 'an-5', version: '1.0.0' },
      });
    }
    if (method === 'tools/list') return reply(id, { tools: TOOLS });
    if (method === 'tools/call') {
      const store = new core.EventStore(dataFile);
      const a = params.arguments || {};
      let out;
      try {
        if (params.name === 'analytics_summary') out = { ...core.summary(store.events), sessions: core.sessions(store.events) };
        else if (params.name === 'analytics_funnel') out = core.funnel(store.events, String(a.steps || '').split(',').map((s) => s.trim()).filter(Boolean));
        else if (params.name === 'analytics_retention') out = core.retention(store.events, Number(a.days || 7));
        else if (params.name === 'analytics_top') out = core.topValues(store.events, a.property || '$pathname');
        else if (params.name === 'analytics_timeseries') out = core.timeseries(store.events, a.bucket || 'day');
        else out = { error: 'unknown tool' };
      } catch (err) { out = { error: String(err.message || err) }; }
      return reply(id, { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] });
    }
    if (id != null) reply(id, {});
  }
}

module.exports = { run, TOOLS };
