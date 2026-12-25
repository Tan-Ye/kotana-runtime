import { copyFileSync, existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const CLI = fileURLToPath(new URL('../src/index.js', import.meta.url));

/**
 * 用 node 本身充当假采集器：把 query/stats 两个无扩展名脚本放进临时目录，
 * CLI 以该目录为 cwd 启动，于是 `node query ...` / `node stats ...` 会命中这两个脚本。
 */
async function withFakeCollector(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'butler-cli-test-'));
  await writeFile(path.join(dir, 'query'), `
    const args = process.argv.slice(2);
    if (process.env.FAKE_COLLECTOR_MODE === 'fail') {
      console.error('fixture failure');
      process.exit(7);
    }
    if (process.env.FAKE_COLLECTOR_MODE === 'invalid') {
      process.stdout.write('not-json\\n');
      process.exit(0);
    }
    const at = (flag) => args[args.indexOf(flag) + 1];
    const from = Number(at('--from-ms') ?? 0);
    console.log(JSON.stringify({
      ts: from + 1000,
      kind: 'window.foreground',
      source: 'window',
      pid: 1,
      hwnd: 1,
      app: 'code.exe',
      title: 'cli fixture',
      url: null,
      session: 1,
      data: {},
    }));
  `, 'utf8');
  await writeFile(path.join(dir, 'stats'), `
    if (process.env.FAKE_COLLECTOR_MODE === 'fail') {
      console.error('fixture failure');
      process.exit(7);
    }
    if (process.env.FAKE_COLLECTOR_MODE === 'bad-stats') {
      console.log(JSON.stringify({ total: 1 }));
      process.exit(0);
    }
    console.log(JSON.stringify({
      total: 1,
      minTs: 1,
      maxTs: 2,
      kinds: [{ kind: 'window.foreground', count: 1 }],
    }));
  `, 'utf8');

  let collector = process.execPath;
  if (existsSync(path.join(path.dirname(collector), 'node.dll'))) {
    const copy = path.join(dir, 'fake-collector.exe');
    copyFileSync(collector, copy);
    collector = copy;
  }

  try {
    return await fn({ dir, collector });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function runCli(args, { cwd, env, dataDir, appendDataDir = true } = {}) {
  const effectiveDataDir = dataDir ?? path.join(cwd ?? process.cwd(), 'data');
  const fullArgs = appendDataDir ? [...args, '--data-dir', effectiveDataDir] : args;
  return spawnSync(process.execPath, [CLI, ...fullArgs], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, ...env },
  });
}

test('kinds uses the explicit collector and prints stats', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    const result = runCli(['kinds', '--collector', collector], { cwd: dir });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /事件总数: 1/);
    assert.match(result.stdout, /window\.foreground/);
    assert.equal(result.stderr.trim(), '');
  });
});

test('range --json writes only JSON to stdout', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    const result = runCli([
      'range', '--date', '2020-01-02', '--from', '12:00', '--to', '13:00',
      '--json', '--collector', collector,
    ], { cwd: dir });
    assert.equal(result.status, 0, result.stderr);
    const value = JSON.parse(result.stdout);
    assert.equal(value.schemaVersion, 1);
    assert.equal(value.spanMs, 3_600_000);
    assert.equal(value.appList[0].apps[0], 'code.exe');
    assert.equal(result.stderr.trim(), '');
  });
});

test('daily --save writes reports only under the explicit directory', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    const outDir = path.join(dir, 'reports');
    const result = runCli([
      'daily', '--date', '2020-01-02', '--save', outDir, '--collector', collector,
    ], { cwd: dir });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /日报/);
    assert.match(result.stderr, /已保存/);

    const txt = await readFile(path.join(outDir, 'daily-2020-01-02.txt'), 'utf8');
    const json = JSON.parse(await readFile(path.join(outDir, 'daily-2020-01-02.json'), 'utf8'));
    assert.match(txt, /日报/);
    assert.equal(json.schemaVersion, 1);
  });
});

test('daily --json --save keeps stdout parseable', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    const outDir = path.join(dir, 'out');
    const result = runCli([
      'daily', '--date', '2020-01-02', '--json', '--save', outDir, '--collector', collector,
    ], { cwd: dir });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).schemaVersion, 1);
    assert.match(result.stderr, /已保存/);
    assert.equal(existsSync(path.join(outDir, 'daily-2020-01-02.json')), true);
  });
});

test('missing collector exits 2 even when BUTLER_COLLECTOR is set', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    const result = runCli(['daily', '--date', '2020-01-02'], {
      cwd: dir,
      env: { BUTLER_COLLECTOR: collector },
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--collector/);
  });
});

test('missing data dir exits 2 even with a valid collector', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    const result = runCli(['kinds', '--collector', collector], {
      cwd: dir,
      appendDataDir: false,
    });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--data-dir/);
  });
});

test('relative or missing collector exits 3', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    let result = runCli(['kinds', '--collector', 'node.exe'], { cwd: dir });
    assert.equal(result.status, 3);
    assert.match(result.stderr, /绝对路径/);

    result = runCli(['kinds', '--collector', path.join(dir, 'missing.exe')], { cwd: dir });
    assert.equal(result.status, 3);
    assert.match(result.stderr, /找不到采集器/);

    result = runCli(['kinds', '--collector', collector, '--data-dir', 'relative'], {
      cwd: dir,
      appendDataDir: false,
    });
    assert.equal(result.status, 3);
    assert.match(result.stderr, /数据目录必须是绝对路径/);
  });
});

test('collector failures exit 4', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    let result = runCli(['kinds', '--collector', collector], {
      cwd: dir,
      env: { FAKE_COLLECTOR_MODE: 'fail' },
    });
    assert.equal(result.status, 4);
    assert.match(result.stderr, /退出码 7/);
    assert.match(result.stderr, /fixture failure/);

    result = runCli(['daily', '--date', '2020-01-02', '--collector', collector], {
      cwd: dir,
      env: { FAKE_COLLECTOR_MODE: 'invalid' },
    });
    assert.equal(result.status, 4);
    assert.match(result.stderr, /不是有效 JSON/);

    result = runCli(['kinds', '--collector', collector], {
      cwd: dir,
      env: { FAKE_COLLECTOR_MODE: 'bad-stats' },
    });
    assert.equal(result.status, 4);
    assert.match(result.stderr, /stats 响应无效/);
  });
});

test('argument errors exit 2', async () => {
  await withFakeCollector(async ({ dir, collector }) => {
    let result = runCli(['kinds', '--wat', '--collector', collector], { cwd: dir });
    assert.equal(result.status, 2);

    result = runCli(['daily', '--save', '--collector', collector], { cwd: dir });
    assert.equal(result.status, 2);

    result = runCli(['range', '--from', 'nope', '--collector', collector], { cwd: dir });
    assert.equal(result.status, 2);

    result = runCli(['daily', '--date', '2999-01-01', '--collector', collector], { cwd: dir });
    assert.equal(result.status, 2);

    result = runCli([
      'range', '--date', '2999-01-01', '--from', '23:30', '--to', '22:00',
      '--collector', collector,
    ], { cwd: dir });
    assert.equal(result.status, 2);
  });
});

test('help does not require a collector', async () => {
  await withFakeCollector(async ({ dir }) => {
    const result = runCli(['help'], { cwd: dir });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /--collector <path>/);
    assert.doesNotMatch(result.stdout, /BUTLER_COLLECTOR/);
  });
});
