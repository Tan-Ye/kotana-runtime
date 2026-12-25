import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import * as lib from '../src/lib.js';

const fakeCollector = process.execPath;
const dataDir = os.tmpdir();

test('the module exposes only the Butler class', () => {
  assert.deepEqual(Object.keys(lib), ['Butler']);
  assert.equal(typeof lib.Butler, 'function');
  for (const name of [
    'queryEvents',
    'collectorStats',
    'buildTimeline',
    'analyzeRange',
    'analyzeDaily',
    'formatRange',
    'formatDaily',
  ]) {
    assert.equal(lib[name], undefined, name);
    assert.equal(lib.Butler[name], undefined, `static ${name}`);
  }
});

test('the constructor validates and stores the collector', () => {
  assert.throws(() => new lib.Butler(), /缺少采集器路径/);
  assert.throws(() => new lib.Butler({}), /缺少采集器路径/);
  assert.throws(() => new lib.Butler({ collector: 'relative.exe' }), /绝对路径/);

  const missing = path.join(os.tmpdir(), `butler-no-such-collector-${process.pid}.exe`);
  assert.throws(() => new lib.Butler({ collector: missing }), /找不到采集器/);

  assert.throws(() => new lib.Butler({ collector: fakeCollector }), /缺少数据目录/);

  const butler = new lib.Butler({ collector: fakeCollector, dataDir });
  assert.ok(butler instanceof lib.Butler);
  assert.equal(typeof butler.queryEvents, 'function');
  assert.equal(typeof butler.collectorStats, 'function');
});

test('instance analysis API works without spawning the collector', () => {
  const butler = new lib.Butler({ collector: fakeCollector, dataDir });
  const timeline = butler.buildTimeline([], { from: 1_000, to: 2_000 });
  const range = butler.analyzeRange(timeline);
  const daily = butler.analyzeDaily(timeline);

  assert.equal(timeline.schemaVersion, 1);
  assert.equal(range.schemaVersion, 1);
  assert.equal(range.spanMs, 1_000);
  assert.equal(typeof butler.formatRange(range), 'string');
  assert.equal(typeof butler.formatDaily(daily, { dateMs: 1_000 }), 'string');
  assert.doesNotMatch(butler.formatRange(range), /undefined/);
});

test('timeline and analysis results carry schemaVersion 1', () => {
  const butler = new lib.Butler({ collector: fakeCollector, dataDir });
  const timeline = butler.buildTimeline([], { from: 1_000, to: 2_000 });
  assert.equal(timeline.schemaVersion, 1);

  const range = butler.analyzeRange(timeline);
  assert.equal(range.schemaVersion, 1);
  assert.equal(range.spanMs, 1_000);

  const daily = butler.analyzeDaily(timeline);
  assert.equal(daily.schemaVersion, 1);
  assert.equal(daily.spanMs, 1_000);
  assert.equal(typeof butler.formatDaily(daily), 'string');
});
