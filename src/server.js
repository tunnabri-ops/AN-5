'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const core = require('./core');

function send(res, status, body, type = 'application/json') {
  const data = type === 'application/json' ? JSON.stringify(body) : String(body);
  res.writeHead(status, {
    'content-type': type + '; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  });
  res.end(data);
}

function readBody(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) reject(new Error('body too large')); else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** SDKs variously send JSON, form-encoded `data=`, or base64 JSON. Accept all three. */
function parseCapture(text, contentType) {
  if (!text) return null;
  if (contentType && contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(text);
    const data = params.get('data');
    if (data) return parseCapture(data, 'application/json');
    return null;
  }
  try { return JSON.parse(text); } catch { /* fall through to base64 */ }
  try { return JSON.parse(Buffer.from(text, 'base64').toString('utf8')); } catch { return null; }
}

function createServer({ store, projectKey = null } = {}) {
  const dashboard = path.join(__dirname, '..', 'public', 'index.html');
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const p = url.pathname.replace(/\/+$/, '') || '/';
      if (req.method === 'OPTIONS') return send(res, 204, '');
      if (p === '/' && req.method === 'GET') {
        return send(res, 200, fs.readFileSync(dashboard, 'utf8'), 'text/html');
      }
      if (p === '/health') return send(res, 200, { ok: true, events: store.events.length });

      if (['/capture', '/batch', '/e', '/i/v0/e'].includes(p)) {
        let body = null;
        if (req.method === 'GET') body = parseCapture(url.searchParams.get('data') || '', 'application/json');
        else body = parseCapture(await readBody(req), req.headers['content-type']);
        if (!body) return send(res, 400, { status: 0, error: 'unparseable body' });
        if (projectKey) {
          const key = body.api_key || body.token || (body.batch && body.batch[0] && body.batch[0].api_key);
          if (key !== projectKey) return send(res, 401, { status: 0, error: 'invalid project key' });
        }
        const accepted = store.add(core.extractEvents(body));
        return send(res, 200, { status: 1, accepted });
      }

      if (p.startsWith('/api/')) {
        const from = url.searchParams.get('from') ? Date.parse(url.searchParams.get('from')) : null;
        const to = url.searchParams.get('to') ? Date.parse(url.searchParams.get('to')) : null;
        const events = store.query({ from, to, event: url.searchParams.get('event') || undefined });
        if (p === '/api/summary') return send(res, 200, { ...core.summary(events), sessions: core.sessions(events) });
        if (p === '/api/timeseries') return send(res, 200, core.timeseries(events, url.searchParams.get('bucket') || 'day'));
        if (p === '/api/top') return send(res, 200, core.topValues(events, url.searchParams.get('property') || '$pathname', Number(url.searchParams.get('limit') || 10)));
        if (p === '/api/funnel') {
          const steps = (url.searchParams.get('steps') || '').split(',').map((s) => s.trim()).filter(Boolean);
          if (steps.length < 2) return send(res, 400, { error: 'steps=a,b required' });
          return send(res, 200, core.funnel(events, steps));
        }
        if (p === '/api/retention') return send(res, 200, core.retention(events, Number(url.searchParams.get('days') || 7)));
        if (p === '/api/events') {
          const limit = Math.min(Number(url.searchParams.get('limit') || 100), 1000);
          return send(res, 200, events.slice(-limit).reverse());
        }
        if (p === '/api/report') {
          const steps = (url.searchParams.get('steps') || '').split(',').map((s) => s.trim()).filter(Boolean);
          return send(res, 200, core.markdownReport(events, steps), 'text/markdown');
        }
        if (p === '/api/demo' && req.method === 'POST') {
          return send(res, 200, { accepted: store.add(core.sampleEvents()) });
        }
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 500, { error: String(err && err.message || err) });
    }
  });
}

module.exports = { createServer, parseCapture };
