import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { queryEvents, collectorStats, resolveCollectorCommand } from '../src/collector-client.js';

const DATA_DIR = path.join(os.tmpdir(), 'butler-collector-test-data');

async function withFixture(output, fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'butler-collector-test-'));
  const script = path.join(dir, 'fake-collector.mjs');
  const record = path.join(dir, 'args.json');
  await writeFile(script, `
    import { writeFileSync } from 'node:fs';
    const [record, ...args] = process.argv.slice(2);
    writeFileSync(record, JSON.stringify(args));
    if (args[0] === 'fail') {
      console.error('fixture failure');
      process.exit(7);
    }
    if (args[0] === 'invalid') {
      process.stdout.write('not-json\\n');
      process.exit(0);
    }
    if (args[0] === 'empty') process.exit(0);
    if (args[0] === 'stats') {
      process.stdout.write(JSON.stringify({ total: 1, minTs: 10, maxTs: 10, kinds: [{ kind: 'input.click', count: 1 }] }));
      process.exit(0);
    }
    if (args[0] === 'stats-invalid') {
      process.stdout.write(JSON.stringify({ total: 1 }));
      process.exit(0);
    }
    process.stdout.write(${JSON.stringify(output)});
  `, 'utf8');
  try {
    return await fn({
      command: { file: process.execPath, args: ['--', script, record], display: 'fake collector' },
      record,
      script,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('queryEvents parses JSONL and normalizes event fields', async () => {
  await withFixture([
    JSON.stringify({ ts: 100, kind: 'window.foreground', source: 'window', app: 'code.exe', data: { title: 'x' } }),
    JSON.stringify({ ts: 101, kind: 'input.click', data: null }),
    JSON.stringify({ ts: 102, kind: 'input.wheel', data: ['invalid'] }),
  ].join('\n') + '\n', async ({ command }) => {
    const events = await queryEvents(100, 200, { command, dataDir: DATA_DIR });
    assert.deepEqual(events, [
      {
        ts: 100,
        kind: 'window.foreground',
        source: 'window',
        pid: null,
        hwnd: null,
        app: 'code.exe',
        title: null,
        url: null,
        session: null,
        data: { title: 'x' },
      },
      {
        ts: 101,
        kind: 'input.click',
        source: null,
        pid: null,
        hwnd: null,
        app: null,
        title: null,
        url: null,
        session: null,
        data: {},
      },
      {
        ts: 102,
        kind: 'input.wheel',
        source: null,
        pid: null,
        hwnd: null,
        app: null,
        title: null,
        url: null,
        session: null,
        data: {},
      },
    ]);
  });
});

test('queryEvents passes half-open range and filters to the collector', async () => {
  await withFixture('', async ({ command, record }) => {
    await queryEvents(123, 456, { command, dataDir: DATA_DIR, kinds: ['input.click', ' ', 'browser.nav'], app: 'chrome.exe' });
    const args = JSON.parse(await readFile(record, 'utf8'));
    assert.deepEqual(args, [
      'query',
      '--data-dir', path.normalize(DATA_DIR),
      '--from-ms', '123',
      '--to-ms', '456',
      '--format', 'jsonl',
      '--kind', 'input.click',
      '--kind', 'browser.nav',
      '--app', 'chrome.exe',
    ]);
  });
});

test('queryEvents rejects invalid JSON and non-zero collector exit', async () => {
  await withFixture('', async ({ command }) => {
    await assert.rejects(
      queryEvents(1, 2, { command: { ...command, args: [...command.args, 'invalid'] }, dataDir: DATA_DIR }),
      /不是有效 JSON/,
    );
  });
  await withFixture('', async ({ command }) => {
    await assert.rejects(
      queryEvents(1, 2, { command: { ...command, args: [...command.args, 'fail'] }, dataDir: DATA_DIR }),
      /退出码 7.*fixture failure/s,
    );
  });
});
test('queryEvents returns an empty array for an empty response', async () => {
  await withFixture('', async ({ command }) => {
    const events = await queryEvents(1, 2, { command: { ...command, args: [...command.args, 'empty'] }, dataDir: DATA_DIR });
    assert.deepEqual(events, []);
  });
});

test('collectorStats parses the collector-owned statistics response', async () => {
  await withFixture('', async ({ command }) => {
    const stats = await collectorStats({ command, dataDir: DATA_DIR });
    assert.deepEqual(stats, {
      total: 1,
      minTs: 10,
      maxTs: 10,
      kinds: [{ kind: 'input.click', count: 1 }],
    });
  });
});
test('queryEvents validates the requested range', async () => {
  await assert.rejects(queryEvents(2, 2, { command: { file: process.execPath, args: [], display: 'fake' } }), /to > from/);
  await assert.rejects(queryEvents(0.5, 2, { command: { file: process.execPath, args: [], display: 'fake' } }), /安全整数/);
});

test('resolveCollectorCommand requires an explicit absolute existing file', () => {
  assert.throws(
    () => resolveCollectorCommand(),
    (err) => err.code === 'BUTLER_CONFIG' && /缺少采集器路径/.test(err.message),
  );
  assert.throws(() => resolveCollectorCommand('BehaviorCollector.exe'), /绝对路径/);
  const missing = path.join(os.tmpdir(), `butler-missing-${process.pid}-${Date.now()}.exe`);
  assert.throws(() => resolveCollectorCommand(missing), /找不到采集器/);
});

test('resolveCollectorCommand ignores BUTLER_COLLECTOR and accepts an explicit file', async () => {
  const previous = process.env.BUTLER_COLLECTOR;
  process.env.BUTLER_COLLECTOR = path.join(os.tmpdir(), 'from-env.exe');
  try {
    assert.throws(() => resolveCollectorCommand(), /缺少采集器路径/);
    await withFixture('', async ({ script }) => {
      const command = resolveCollectorCommand(script);
      assert.equal(command.file, script);
      assert.deepEqual(command.args, []);
    });
  } finally {
    if (previous === undefined) delete process.env.BUTLER_COLLECTOR;
    else process.env.BUTLER_COLLECTOR = previous;
  }
});

test('resolveCollectorCommand maps dll and exe paths to the dotnet launcher', async () => {
  await withFixture('', async ({ script }) => {
    const dir = path.dirname(script);
    const dll = path.join(dir, 'fake.dll');
    await writeFile(dll, '');
    assert.deepEqual(resolveCollectorCommand(dll), { file: 'dotnet', args: [dll], display: `dotnet ${dll}` });

    const exe = path.join(dir, 'fake.exe');
    await writeFile(exe, '');
    assert.deepEqual(resolveCollectorCommand(exe), {
      file: 'dotnet',
      args: [dll],
      display: `dotnet ${dll} (from ${exe})`,
    });
    assert.throws(() => resolveCollectorCommand(dir), /不是文件/);
  });
});

test('queryEvents and collectorStats fail without an explicit collector', async () => {
  await assert.rejects(queryEvents(1, 2, {}), /缺少采集器路径/);
  await assert.rejects(queryEvents(1, 2, { collector: 'BehaviorCollector.exe' }), /绝对路径/);
  await assert.rejects(collectorStats({}), /缺少采集器路径/);
});

test('queryEvents and collectorStats fail without an explicit data dir', async () => {
  const command = { file: process.execPath, args: [], display: 'fake' };
  await assert.rejects(queryEvents(1, 2, { command }), /缺少数据目录/);
  await assert.rejects(queryEvents(1, 2, { command, dataDir: 'relative' }), /绝对路径/);
  await assert.rejects(collectorStats({ command }), /缺少数据目录/);
});

test('collectorStats rejects a malformed stats response', async () => {
  await withFixture('', async ({ command }) => {
    await assert.rejects(
      collectorStats({ command: { ...command, args: [...command.args, 'stats-invalid'] }, dataDir: DATA_DIR }),
      /stats 响应无效/,
    );
  });
});
