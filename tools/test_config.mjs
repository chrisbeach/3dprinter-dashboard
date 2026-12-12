#!/usr/bin/env node
// Unit tests for web/config.js — plain node asserts:  node tools/test_config.mjs
import assert from 'node:assert/strict';
import { normaliseConfig, resolveConfig, loadConfig, DEFAULT_NAME, MOCK_SOURCE, MOCK_CONFIG } from '../web/config.js';

let n = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const params = (q) => new URLSearchParams(q);
const BASE = 'http://printer.local:8080/printer.html';
const DEFAULTS = { name: DEFAULT_NAME, plan: null, toolpath: null, power: null };
const FULL = {
  name: 'H2S · GARAGE', plan: 'http://plans.local/printer/plan', toolpath: 'http://plans.local/printer/toolpath',
  power: { prometheus: 'http://prom.local:9090', query: 'sum(plug_power_watts{plug="printer"})', ageQuery: 'time() - plug_last_update', label: 'PRINTER PLUG', unit: 'WATTS' },
};

test('normaliseConfig: nothing, junk or an empty object → the defaults', () => {
  for (const raw of [null, undefined, 'text', 42, [], {}, { name: '', plan: '', toolpath: '  ', power: null }]) assert.deepEqual(normaliseConfig(raw), DEFAULTS, JSON.stringify(raw));
});

test('normaliseConfig: every field given → kept, trimmed', () => {
  assert.deepEqual(normaliseConfig({ ...FULL, name: '  H2S · GARAGE ' }), FULL);
});

test('normaliseConfig: a field of the wrong type is its default; power needs prometheus and query', () => {
  assert.deepEqual(normaliseConfig({ name: 7, plan: {}, toolpath: ['x'] }), DEFAULTS);
  assert.equal(normaliseConfig({ power: { query: 'up' } }).power, null, 'no Prometheus');
  assert.equal(normaliseConfig({ power: { prometheus: 'http://p' } }).power, null, 'no query');
  assert.equal(normaliseConfig({ power: 'http://p' }).power, null);
  assert.deepEqual(normaliseConfig({ power: { prometheus: 'http://p', query: 'up', ageQuery: 5, label: '' } }).power,
    { prometheus: 'http://p', query: 'up', ageQuery: null, label: 'POWER', unit: 'WATTS' }, 'the optional fields default');
});

test('resolveConfig: the service beside the page — its feed and video (ws)', () => {
  const r = resolveConfig(normaliseConfig(FULL), params(''), BASE);
  assert.equal(r.mock, false);
  assert.equal(r.feed, 'http://printer.local:8080/printer/events');
  assert.equal(r.video, 'ws://printer.local:8080/printer/video');
  assert.deepEqual([r.name, r.plan, r.toolpath, r.power], [FULL.name, FULL.plan, FULL.toolpath, FULL.power]);
  const sub = resolveConfig(normaliseConfig(null), params(''), 'https://example.org/lab/printer.html?x=1');
  assert.equal(sub.feed, 'https://example.org/lab/printer/events', 'under a path: beside the page');
  assert.equal(sub.video, 'wss://example.org/lab/printer/video', 'https → wss');
});

test('resolveConfig: nothing configured → no plan, no toolpath, no power', () => {
  const r = resolveConfig(normaliseConfig(null), params(''), BASE);
  assert.deepEqual([r.name, r.plan, r.toolpath, r.power], [DEFAULT_NAME, null, null, null]);
});

test('resolveConfig: the address overrides the config', () => {
  const r = resolveConfig(normaliseConfig(FULL), params('printerfeed=http://dev.local:9000/printer/events&printervideo=ws://cam.local/v&printerplan=http://dev.local/plan&printertoolpath=http://dev.local/tp&prom=http://prom2.local'), BASE);
  assert.equal(r.feed, 'http://dev.local:9000/printer/events');
  assert.equal(r.video, 'ws://cam.local/v');
  assert.deepEqual([r.plan, r.toolpath, r.power.prometheus], ['http://dev.local/plan', 'http://dev.local/tp', 'http://prom2.local']);
  assert.equal(r.power.query, FULL.power.query);
  assert.equal(resolveConfig(normaliseConfig(null), params('printerplan=http://dev.local/plan'), BASE).plan, 'http://dev.local/plan', 'an override with nothing configured');
  assert.equal(resolveConfig(normaliseConfig(FULL), params('printeroverlay=0'), BASE).toolpath, null, 'the overlay off');
  assert.equal(resolveConfig(normaliseConfig(FULL), params('printerplan='), BASE).plan, null, 'an empty override: off');
  assert.equal(resolveConfig(normaliseConfig(FULL), params('printerfeed=http://dev.local:9000/printer/events'), BASE).video, 'ws://dev.local:9000/printer/video');
});

test('resolveConfig under the mock: no service; what is configured, the mock answers', () => {
  const m = resolveConfig(normaliseConfig(MOCK_CONFIG), params('mock=1'), BASE);
  assert.deepEqual([m.mock, m.feed, m.video, m.plan, m.toolpath, m.power.prometheus], [true, null, null, MOCK_SOURCE, MOCK_SOURCE, MOCK_SOURCE]);
  const bare = resolveConfig(normaliseConfig(null), params('mock=1'), BASE);
  assert.deepEqual([bare.plan, bare.toolpath, bare.power], [null, null, null], 'a config without them: none, even in the mock');
  const full = resolveConfig(normaliseConfig(FULL), params('mock=1'), BASE);
  assert.deepEqual([full.plan, full.toolpath, full.power.prometheus, full.power.label], [MOCK_SOURCE, MOCK_SOURCE, MOCK_SOURCE, 'PRINTER PLUG']);
  assert.equal(resolveConfig(normaliseConfig(FULL), params('mock=1&printerplan=http://dev.local/plan'), BASE).plan, 'http://dev.local/plan', 'a named plan is asked even so');
  const dev = resolveConfig(normaliseConfig(FULL), params('mock=1&printerfeed=http://dev.local/printer/events'), BASE);
  assert.deepEqual([dev.mock, dev.plan, dev.power.prometheus], [false, FULL.plan, MOCK_SOURCE], 'a real feed: the real plan, the mock\'s power');
});

const answer = (status, body) => async () => ({ ok: status === 200, status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) });

test('loadConfig: config.json beside the page; a 404, a network error or bad JSON → the defaults', async () => {
  let asked = null;
  const ok = async (url) => { asked = String(url); return answer(200, FULL)(); };
  assert.deepEqual(await loadConfig(params(''), BASE, ok), FULL);
  assert.equal(asked, 'http://printer.local:8080/config.json');
  assert.deepEqual(await loadConfig(params(''), BASE, answer(404, '<html>')), DEFAULTS);
  assert.deepEqual(await loadConfig(params(''), BASE, async () => { throw new TypeError('fetch failed'); }), DEFAULTS);
  assert.deepEqual(await loadConfig(params(''), BASE, answer(200, '{"name": ')), DEFAULTS, 'bad JSON');
  assert.deepEqual(await loadConfig(params(''), BASE, answer(200, '[1, 2]')), DEFAULTS, 'JSON, but not an object');
});

test('loadConfig: the mock\'s own unless ?config= names one', async () => {
  const never = async () => { throw new Error('not asked'); };
  assert.deepEqual(await loadConfig(params('mock=1'), BASE, never), normaliseConfig(MOCK_CONFIG));
  let asked = null;
  await loadConfig(params('mock=1&config=missing.json'), BASE, async (url) => { asked = String(url); return answer(404, '')(); });
  assert.equal(asked, 'http://printer.local:8080/missing.json');
  await loadConfig(params('mock=1&printerfeed=http://dev.local/printer/events'), BASE, async (url) => { asked = String(url); return answer(404, '')(); });
  assert.equal(asked, 'http://printer.local:8080/config.json', 'a real feed: the real config');
  const inline = `data:application/json,${encodeURIComponent(JSON.stringify({ name: 'X', power: FULL.power }))}`;
  assert.deepEqual(await loadConfig(params(`mock=1&config=${encodeURIComponent(inline)}`), BASE), { name: 'X', plan: null, toolpath: null, power: FULL.power }, 'a data: URL, fetched for real');
});

for (const [name, fn] of tests) { await fn(); n++; console.log('ok', name); }
console.log(`${n} config tests passed`);
