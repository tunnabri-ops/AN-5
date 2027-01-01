'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const core = require('../src/core');
const { createServer, parseCapture } = require('../src/server');

const ev = (event, id, ts, properties = {}) =>
  core.normalizeEvent({ event, distinct_id: id, properties, timestamp: ts });

test('normalizeEvent accepts PostHog-style payload and seconds timestamps', () => {
  const e = core.normalizeEvent({ event: '$pageview', distinct_id: 'u1', properties: { $pathname: '/' }, timestamp: 1700000000 });
  assert.equal(e.event, '$pageview');
  assert.equal(e.ts, 1700000000000);
  assert.ok(e.uuid);
});

test('normalizeEvent rejects missing event name', () => {
  assert.equal(core.normalizeEvent({ distinct_id: 'u1' }), null);
  assert.equal(core.normalizeEvent(null), null);
});

test('extractEvents handles batch, events and single shapes', () => {
  assert.equal(core.extractEvents({ batch: [{ event: 'a' }, { event: 'b' }] }).length, 2);
  assert.equal(core.extractEvents({ events: [{ event: 'a' }] }).length, 1);
  assert.equal(core.extractEvents({ event: 'a' }).length, 1);
  assert.equal(core.extractEvents({ batch: [{ nope: 1 }] }).length, 0);
});

test('store deduplicates by uuid and persists to JSONL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-'));
  const file = path.join(dir, 'events.jsonl');
  const store = new core.EventStore(file);
  const e = ev('signup', 'u1', 1700000000000);
  assert.equal(store.add([e]), 1);
  assert.equal(store.add([e]), 0);
  const reloaded = new core.EventStore(file);
  assert.equal(reloaded.events.length, 1);
  assert.equal(reloaded.events[0].event, 'signup');
});

test('store load skips corrupt lines', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'an5-'));
  const file = path.join(dir, 'events.jsonl');
  fs.writeFileSync(file, 'not json\n' + JSON.stringify(ev('a', 'u1', 1700000000000)) + '\n');
  assert.equal(new core.EventStore(file).events.length, 1);
});

test('summary counts users, types and top events', () => {
  const events = [ev('a', 'u1', 1e12), ev('a', 'u2', 1e12 + 1), ev('b', 'u1', 1e12 + 2)];
  const s = core.summary(events);
  assert.equal(s.totalEvents, 3);
  assert.equal(s.uniqueUsers, 2);
  assert.equal(s.topEvents[0].event, 'a');
});

test('timeseries buckets by day with unique users', () => {
  const day = 86400e3;
  const events = [ev('a', 'u1', day * 10), ev('a', 'u1', day * 10 + 1000), ev('a', 'u2', day * 11)];
  const ts = core.timeseries(events, 'day');
  assert.equal(ts.length, 2);
  assert.equal(ts[0].count, 2);
  assert.equal(ts[0].uniqueUsers, 1);
});

test('topValues ranks a property', () => {
  const events = [
    ev('$pageview', 'u1', 1e12, { $pathname: '/' }),
    ev('$pageview', 'u2', 1e12, { $pathname: '/' }),
    ev('$pageview', 'u3', 1e12, { $pathname: '/pricing' }),
  ];
  assert.deepEqual(core.topValues(events, '$pathname')[0], { value: '/', count: 2 });
});

test('funnel requires ordered completion', () => {
  const events = [
    ev('view', 'u1', 1e12), ev('signup', 'u1', 1e12 + 1), ev('pay', 'u1', 1e12 + 2),
    ev('view', 'u2', 1e12), ev('pay', 'u2', 1e12 + 1),
    ev('signup', 'u3', 1e12), ev('view', 'u3', 1e12 + 1),
  ].sort((a, b) => a.ts - b.ts);
  const f = core.funnel(events, ['view', 'signup', 'pay']);
  assert.deepEqual(f.map((x) => x.users), [3, 1, 1]);
  assert.equal(f[2].conversionFromStart, 33.3);
});

test('funnel rejects fewer than two steps', () => {
  assert.throws(() => core.funnel([], ['only']), /at least two/);
});

test('retention cohorts track returning users', () => {
  const day = 86400e3; const base = Date.parse('2026-01-01T10:00:00Z');
  const events = [
    ev('a', 'u1', base), ev('a', 'u2', base),
    ev('a', 'u1', base + day), ev('a', 'u1', base + 2 * day),
  ];
  const r = core.retention(events, 2);
  assert.equal(r[0].cohort, '2026-01-01');
  assert.equal(r[0].size, 2);
  assert.equal(r[0].days[1].percent, 50);
  assert.equal(r[0].days[2].percent, 50);
});

test('sessions split on a 30 minute gap', () => {
  const events = [ev('a', 'u1', 1e12), ev('b', 'u1', 1e12 + 10 * 60e3), ev('c', 'u1', 1e12 + 90 * 60e3)];
  const s = core.sessions(events);
  assert.equal(s.sessions, 2);
  assert.equal(s.avgEventsPerSession, 1.5);
});

test('markdown report includes totals, pages and funnel', () => {
  const events = [ev('$pageview', 'u1', 1e12, { $pathname: '/' }), ev('pay', 'u1', 1e12 + 1)];
  const md = core.markdownReport(events, ['$pageview', 'pay']);
  assert.match(md, /Total events: 2/);
  assert.match(md, /Top pages/);
  assert.match(md, /## Funnel/);
});

test('sample events are deterministic in shape and sorted', () => {
  const events = core.sampleEvents(1700000000000);
  assert.ok(events.length > 50);
  assert.ok(events.every((e, i) => i === 0 || events[i - 1].ts <= e.ts));
});

test('parseCapture accepts JSON, form data and base64', () => {
  assert.equal(parseCapture('{"event":"a"}', 'application/json').event, 'a');
  const form = 'data=' + encodeURIComponent('{"event":"b"}');
  assert.equal(parseCapture(form, 'application/x-www-form-urlencoded').event, 'b');
  const b64 = Buffer.from('{"event":"c"}').toString('base64');
  assert.equal(parseCapture(b64, 'text/plain').event, 'c');
  assert.equal(parseCapture('!!!', 'text/plain'), null);
});

async function withServer(fn, opts = {}) {
  const store = new core.EventStore(null);
  const server = createServer({ store, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base, store); } finally { server.close(); }
}

test('server ingests capture and batch, then answers summary', async () => {
  await withServer(async (base) => {
    let r = await fetch(base + '/capture/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: '$pageview', distinct_id: 'u1', properties: { $pathname: '/' } }),
    });
    assert.equal((await r.json()).accepted, 1);
    r = await fetch(base + '/batch/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ batch: [{ event: 'signup', distinct_id: 'u1' }, { event: 'pay', distinct_id: 'u1' }] }),
    });
    assert.equal((await r.json()).accepted, 2);
    const s = await (await fetch(base + '/api/summary')).json();
    assert.equal(s.totalEvents, 3);
    const f = await (await fetch(base + '/api/funnel?steps=$pageview,signup,pay')).json();
    assert.equal(f[2].users, 1);
  });
});

test('server enforces project key when configured', async () => {
  await withServer(async (base) => {
    const bad = await fetch(base + '/capture/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'a', api_key: 'wrong' }),
    });
    assert.equal(bad.status, 401);
    const good = await fetch(base + '/capture/', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'a', api_key: 'secret-key' }),
    });
    assert.equal(good.status, 200);
  }, { projectKey: 'secret-key' });
});

test('server serves dashboard and health, 404s unknown paths', async () => {
  await withServer(async (base) => {
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /AN-5 Analytics/);
    assert.equal((await (await fetch(base + '/health')).json()).ok, true);
    assert.equal((await fetch(base + '/nope')).status, 404);
  });
});

test('demo endpoint seeds sample data once per unique uuid set', async () => {
  await withServer(async (base) => {
    const r = await fetch(base + '/api/demo', { method: 'POST' });
    assert.ok((await r.json()).accepted > 50);
    const s = await (await fetch(base + '/api/summary')).json();
    assert.equal(s.uniqueUsers, 40);
  });
});

test('query filters by event and time range', () => {
  const store = new core.EventStore(null);
  store.add([ev('a', 'u1', 1e12), ev('b', 'u1', 1e12 + 1000), ev('a', 'u2', 1e12 + 2000)]);
  assert.equal(store.query({ event: 'a' }).length, 2);
  assert.equal(store.query({ from: 1e12 + 1500 }).length, 1);
  assert.equal(store.query({ distinctId: 'u2' }).length, 1);
});
