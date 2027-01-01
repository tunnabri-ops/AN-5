'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

/** Normalise one incoming event (PostHog-style payloads accepted). Returns null when invalid. */
function normalizeEvent(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const event = String(raw.event || raw.name || '').trim();
  if (!event || event.length > 200) return null;
  const distinctId = String(raw.distinct_id || raw.distinctId || raw.user_id || 'anonymous').slice(0, 200);
  const properties = (raw.properties && typeof raw.properties === 'object' && !Array.isArray(raw.properties))
    ? { ...raw.properties } : {};
  let ts = now;
  if (raw.timestamp != null) {
    const parsed = typeof raw.timestamp === 'number' ? raw.timestamp : Date.parse(raw.timestamp);
    if (Number.isFinite(parsed) && parsed > 0) ts = parsed < 1e12 ? parsed * 1000 : parsed;
  }
  return {
    uuid: typeof raw.uuid === 'string' && raw.uuid ? raw.uuid : crypto.randomUUID(),
    event,
    distinct_id: distinctId,
    properties,
    timestamp: new Date(ts).toISOString(),
    ts,
  };
}

/** Extract events from a capture/batch body in the shapes common SDKs send. */
function extractEvents(body, now = Date.now()) {
  if (!body || typeof body !== 'object') return [];
  const list = Array.isArray(body.batch) ? body.batch
    : Array.isArray(body.events) ? body.events
    : [body];
  return list.map((e) => normalizeEvent(e, now)).filter(Boolean);
}

class EventStore {
  constructor(file) {
    this.file = file || null;
    this.events = [];
    this.seen = new Set();
    if (this.file && fs.existsSync(this.file)) this.load();
  }
  load() {
    const text = fs.readFileSync(this.file, 'utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line);
        if (e && e.event && !this.seen.has(e.uuid)) {
          e.ts = e.ts || Date.parse(e.timestamp);
          this.events.push(e); this.seen.add(e.uuid);
        }
      } catch { /* skip corrupt line, keep the rest */ }
    }
    this.events.sort((a, b) => a.ts - b.ts);
    return this.events.length;
  }
  add(events) {
    const fresh = [];
    for (const e of events) {
      if (this.seen.has(e.uuid)) continue;
      this.seen.add(e.uuid); this.events.push(e); fresh.push(e);
    }
    if (fresh.length) {
      this.events.sort((a, b) => a.ts - b.ts);
      if (this.file) {
        fs.mkdirSync(path.dirname(path.resolve(this.file)), { recursive: true });
        fs.appendFileSync(this.file, fresh.map((e) => JSON.stringify(e)).join('\n') + '\n');
      }
    }
    return fresh.length;
  }
  query({ from, to, event, distinctId } = {}) {
    return this.events.filter((e) =>
      (from == null || e.ts >= from) && (to == null || e.ts <= to) &&
      (!event || e.event === event) && (!distinctId || e.distinct_id === distinctId));
  }
}

function dayKey(ts) { return new Date(ts).toISOString().slice(0, 10); }

function summary(events) {
  const users = new Set(events.map((e) => e.distinct_id));
  const byEvent = new Map();
  for (const e of events) byEvent.set(e.event, (byEvent.get(e.event) || 0) + 1);
  return {
    totalEvents: events.length,
    uniqueUsers: users.size,
    eventTypes: byEvent.size,
    firstEvent: events.length ? events[0].timestamp : null,
    lastEvent: events.length ? events[events.length - 1].timestamp : null,
    topEvents: [...byEvent.entries()].map(([event, count]) => ({ event, count }))
      .sort((a, b) => b.count - a.count),
  };
}

function timeseries(events, bucket = 'day') {
  const size = bucket === 'hour' ? 3600e3 : 86400e3;
  const map = new Map();
  for (const e of events) {
    const start = Math.floor(e.ts / size) * size;
    if (!map.has(start)) map.set(start, { start: new Date(start).toISOString(), count: 0, users: new Set() });
    const b = map.get(start); b.count += 1; b.users.add(e.distinct_id);
  }
  return [...map.values()].sort((a, b) => a.start.localeCompare(b.start))
    .map((b) => ({ start: b.start, count: b.count, uniqueUsers: b.users.size }));
}

function topValues(events, property, limit = 10) {
  const map = new Map();
  for (const e of events) {
    const v = e.properties ? e.properties[property] : undefined;
    if (v == null || v === '') continue;
    const key = String(v);
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()].map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count).slice(0, limit);
}

/** Ordered funnel: a user reaches step i only after completing every earlier step in time order. */
function funnel(events, steps) {
  if (!Array.isArray(steps) || steps.length < 2) throw new Error('funnel needs at least two steps');
  const byUser = new Map();
  for (const e of events) {
    if (!byUser.has(e.distinct_id)) byUser.set(e.distinct_id, []);
    byUser.get(e.distinct_id).push(e);
  }
  const reached = steps.map(() => 0);
  for (const list of byUser.values()) {
    let step = 0;
    for (const e of list) {
      if (step < steps.length && e.event === steps[step]) { reached[step] += 1; step += 1; }
    }
  }
  return steps.map((event, i) => ({
    step: i + 1, event, users: reached[i],
    conversionFromStart: reached[0] ? +(100 * reached[i] / reached[0]).toFixed(1) : 0,
    conversionFromPrevious: i === 0 ? 100 : (reached[i - 1] ? +(100 * reached[i] / reached[i - 1]).toFixed(1) : 0),
  }));
}

/** Daily cohort retention: for each first-seen day, share of users active again N days later. */
function retention(events, maxDays = 7) {
  const firstDay = new Map(); const activeDays = new Map();
  for (const e of events) {
    const d = dayKey(e.ts);
    if (!firstDay.has(e.distinct_id) || d < firstDay.get(e.distinct_id)) firstDay.set(e.distinct_id, d);
    if (!activeDays.has(e.distinct_id)) activeDays.set(e.distinct_id, new Set());
    activeDays.get(e.distinct_id).add(d);
  }
  const cohorts = new Map();
  for (const [user, day] of firstDay) {
    if (!cohorts.has(day)) cohorts.set(day, []);
    cohorts.get(day).push(user);
  }
  return [...cohorts.entries()].sort().map(([day, users]) => {
    const base = Date.parse(day + 'T00:00:00Z');
    const days = [];
    for (let n = 0; n <= maxDays; n++) {
      const target = dayKey(base + n * 86400e3);
      const back = users.filter((u) => activeDays.get(u).has(target)).length;
      days.push({ day: n, users: back, percent: +(100 * back / users.length).toFixed(1) });
    }
    return { cohort: day, size: users.length, days };
  });
}

/** Sessions per user: a gap longer than gapMinutes starts a new session. */
function sessions(events, gapMinutes = 30) {
  const byUser = new Map();
  for (const e of events) {
    if (!byUser.has(e.distinct_id)) byUser.set(e.distinct_id, []);
    byUser.get(e.distinct_id).push(e);
  }
  let total = 0; let totalEvents = 0; let totalDurationMs = 0;
  for (const list of byUser.values()) {
    let start = null; let prev = null;
    for (const e of list) {
      if (prev == null || e.ts - prev > gapMinutes * 60e3) {
        if (start != null) totalDurationMs += prev - start;
        total += 1; start = e.ts;
      }
      prev = e.ts; totalEvents += 1;
    }
    if (start != null) totalDurationMs += prev - start;
  }
  return {
    sessions: total,
    avgEventsPerSession: total ? +(totalEvents / total).toFixed(2) : 0,
    avgDurationMinutes: total ? +(totalDurationMs / total / 60e3).toFixed(2) : 0,
  };
}

function markdownReport(events, steps) {
  const s = summary(events);
  const lines = [
    '# Analytics report', '',
    `- Total events: ${s.totalEvents}`,
    `- Unique users: ${s.uniqueUsers}`,
    `- Event types: ${s.eventTypes}`,
    `- Range: ${s.firstEvent || '—'} → ${s.lastEvent || '—'}`, '',
    '## Top events', '',
    '| Event | Count |', '|---|---:|',
    ...s.topEvents.slice(0, 15).map((t) => `| ${t.event} | ${t.count} |`),
  ];
  const pages = topValues(events, '$pathname');
  if (pages.length) {
    lines.push('', '## Top pages', '', '| Page | Views |', '|---|---:|',
      ...pages.map((p) => `| ${p.value} | ${p.count} |`));
  }
  if (steps && steps.length >= 2) {
    lines.push('', '## Funnel', '', '| Step | Event | Users | From start |', '|---:|---|---:|---:|',
      ...funnel(events, steps).map((f) => `| ${f.step} | ${f.event} | ${f.users} | ${f.conversionFromStart}% |`));
  }
  return lines.join('\n') + '\n';
}

/** Deterministic sample data so a fresh install shows a working dashboard. */
function sampleEvents(now = Date.now()) {
  const out = [];
  const pages = ['/', '/pricing', '/features', '/docs', '/blog'];
  for (let u = 0; u < 40; u++) {
    const id = 'user-' + (u + 1);
    const base = now - (u % 7) * 86400e3 - u * 3600e3;
    const push = (event, offsetMin, properties = {}) => out.push(normalizeEvent(
      { event, distinct_id: id, properties, timestamp: base + offsetMin * 60e3 }, now));
    push('$pageview', 0, { $pathname: pages[u % pages.length] });
    if (u % 2 === 0) push('signup_started', 2);
    if (u % 3 === 0) push('signup_completed', 5);
    if (u % 5 === 0) push('purchase', 12, { amount: 9 + (u % 4) * 10 });
    if (u % 4 === 0) push('$pageview', 1440, { $pathname: pages[(u + 1) % pages.length] });
  }
  return out.filter(Boolean).sort((a, b) => a.ts - b.ts);
}

module.exports = {
  normalizeEvent, extractEvents, EventStore, summary, timeseries,
  topValues, funnel, retention, sessions, markdownReport, sampleEvents,
};
