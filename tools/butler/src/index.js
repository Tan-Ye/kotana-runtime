#!/usr/bin/env node
// butler CLI：通过 BehaviorCollector 查询接口取得事件，再做只读分析。
// 基础配置（采集器路径、报告输出目录）只能由调用方显式提供。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Butler } from './lib.js';
import { registeredKinds } from './kinds/index.js';
import { parseTimeArg, parseDateArg, startOfDay, formatDate, formatClock, formatClockSeconds } from './util/time.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const EXIT_USAGE = 2;
const EXIT_CONFIG = 3;
const EXIT_RUNTIME = 4;

const COMMANDS = {
  kinds: new Set(['collector', 'data-dir']),
  range: new Set(['from', 'to', 'date', 'app', 'all', 'json', 'save', 'collector', 'data-dir']),
  daily: new Set(['date', 'json', 'save', 'collector', 'data-dir']),
};

function saveReport(outDir, basename, text, data) {
  const dir = path.resolve(outDir);
  mkdirSync(dir, { recursive: true });
  const txtPath = path.join(dir, `${basename}.txt`);
  const jsonPath = path.join(dir, `${basename}.json`);
  writeFileSync(txtPath, text + '\n', 'utf8');
  writeFileSync(jsonPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  return { txtPath, jsonPath };
}

function reportSaveHint(saved) {
  console.error(`\n已保存:\n  ${saved.txtPath}\n  ${saved.jsonPath}`);
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0] ?? 'help';
  const args = parseArgs(argv.slice(1));

  if (command === 'help' || command === '--help' || command === '-h' || args.help !== undefined) {
    help();
    return;
  }
  if (!Object.hasOwn(COMMANDS, command)) {
    console.error(`未知命令: ${command}\n`);
    help();
    process.exitCode = EXIT_USAGE;
    return;
  }

  let window;
  try {
    assertArgs(command, args);
    if (command === 'range') window = rangeWindow(args);
    if (command === 'daily') window = dailyWindow(args);
  } catch (err) {
    console.error(err.message);
    process.exitCode = EXIT_USAGE;
    return;
  }

  try {
    const butler = new Butler({ collector: args.collector, dataDir: args['data-dir'] });
    if (command === 'kinds') {
      await cmdKinds(butler, args);
      return;
    }
    if (command === 'range') {
      await cmdRange(butler, args, window);
      return;
    }
    await cmdDaily(butler, args, window);
  } catch (err) {
    console.error(err.message);
    process.exitCode = err.code === 'BUTLER_CONFIG' ? EXIT_CONFIG : EXIT_RUNTIME;
  }
}

function assertArgs(command, args) {
  const allowed = COMMANDS[command];
  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) throw new Error(`未知参数: --${key}`);
  }
  for (const key of ['json', 'all']) {
    if (args[key] !== undefined && args[key] !== true) throw new Error(`--${key} 不接受取值`);
  }
  if (typeof args.collector !== 'string' || args.collector.trim() === '') {
    throw new Error('缺少 --collector：请显式提供 BehaviorCollector.exe 或 .dll 的绝对路径');
  }
  if (typeof args['data-dir'] !== 'string' || args['data-dir'].trim() === '') {
    throw new Error('缺少 --data-dir：请显式提供 BehaviorCollector 的绝对数据目录');
  }
  if (args.save !== undefined) {
    if (typeof args.save !== 'string' || args.save.trim() === '') {
      throw new Error('--save 需要显式输出目录：--save <dir>');
    }
    if (!path.isAbsolute(args.save.trim())) {
      throw new Error(`--save 必须是绝对路径：${args.save}`);
    }
  }
  for (const [key, label] of [['app', '应用名'], ['from', '时间'], ['to', '时间'], ['date', '日期']]) {
    if (args[key] !== undefined && typeof args[key] !== 'string') {
      throw new Error(`--${key} 需要${label}`);
    }
  }
}

function rangeWindow(args) {
  const nowMs = Date.now();
  const base = args.date ? parseDateArg(args.date) : startOfDay(new Date(nowMs)).getTime();
  const from = args.from ? parseTimeArg(args.from, new Date(base)) : base;
  const defaultEnd = args.date ? Math.min(nowMs, base + DAY_MS) : nowMs;
  let to = args.to ? parseTimeArg(args.to, new Date(base)) : defaultEnd;
  const isClockOnlyTo = typeof args.to === 'string' && /^\d{1,2}:\d{2}(?::\d{2})?$/.test(args.to.trim());
  if (to <= from && isClockOnlyTo) to += DAY_MS;
  if (to > nowMs) to = nowMs;
  if (to <= from) throw new Error('查询区间为空：终点必须晚于起点，请显式传 --to');
  return { from, to };
}

function dailyWindow(args) {
  const start = parseDateArg(args.date);
  const from = start;
  const to = Math.min(Date.now(), start + DAY_MS);
  if (to <= from) throw new Error(`这一天还没开始: ${formatDate(start)}`);
  return { start, from, to };
}

async function cmdRange(butler, args, { from, to }) {
  const events = await butler.queryEvents(from, to);
  const timeline = butler.buildTimeline(events, { from, to });
  const appFilter = typeof args.app === 'string' ? args.app : null;
  const result = butler.analyzeRange(timeline, { appFilter });
  const text = butler.formatRange(result, { appFilter, showAll: args.all === true });

  if (args.json !== undefined) console.log(JSON.stringify(result, null, 2));
  else console.log(text);

  if (args.save !== undefined) {
    const baseName = `range-${formatDate(from)}-${formatClockSeconds(from).replaceAll(':', '')}-${formatClockSeconds(to).replaceAll(':', '')}`;
    reportSaveHint(saveReport(args.save, baseName, text, result));
  }
}

async function cmdDaily(butler, args, { start, from, to }) {
  const events = await butler.queryEvents(from, to);
  const timeline = butler.buildTimeline(events, { from, to });
  const result = butler.analyzeDaily(timeline);
  const text = butler.formatDaily(result, { dateMs: start });

  if (args.json !== undefined) console.log(JSON.stringify(result, null, 2));
  else console.log(text);

  if (args.save !== undefined) {
    reportSaveHint(saveReport(args.save, `daily-${formatDate(start)}`, text, result));
  }
}

async function cmdKinds(butler, args) {
  const stats = await butler.collectorStats();
  console.log(`采集器: ${args.collector}`);
  console.log(`事件总数: ${stats.total}` + (stats.minTs !== null ? `，范围 ${formatClock(stats.minTs)} 起` : '') + '\n');

  const registered = new Set(registeredKinds());
  console.log(`已注册的 kind（${registered.size} 个，分析器认识）:`);
  for (const kind of [...registered].sort()) console.log(`  ${kind}`);

  console.log('\n采集器提供的 kind:');
  for (const { kind, count } of stats.kinds) {
    const mark = registered.has(kind) ? '' : '  (未注册，跳过)';
    console.log(`  ${kind.padEnd(20)} ${String(count).padStart(6)}${mark}`);
  }
}

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item.startsWith('--')) continue;
    const eq = item.indexOf('=');
    if (eq > 0) {
      out[item.slice(2, eq)] = item.slice(eq + 1);
      continue;
    }
    const key = item.slice(2);
    const next = list[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

function help() {
  console.log(`butler —— 个人时间线分析器（通过 BehaviorCollector 查询接口取数）

用法:
  node src/index.js kinds  --collector <绝对路径> --data-dir <绝对路径>
  node src/index.js range  --collector <绝对路径> --data-dir <绝对路径> [--from 22:30] [--to 23:30] [--date 2026-11-26] [--app chrome] [--all] [--json] [--save <目录>]
  node src/index.js daily  --collector <绝对路径> --data-dir <绝对路径> [--date 2026-11-26] [--json] [--save <目录>]

基础配置:
  --collector <path>  必填；BehaviorCollector.exe 或 .dll 的绝对路径
                      不读环境变量，不自动发现默认路径
  --data-dir <path>   必填；BehaviorCollector 的绝对数据目录（含 events.db）
                      不读环境变量，不从 cwd 或 config.json 推断

输出:
  --json              只把机器可读 JSON 写到 stdout；诊断仍走 stderr
  --save <dir>        显式指定报告输出目录，写入 <dir>/<name>.txt 与 .json
                      不提供默认目录

数据来源:
  BehaviorCollector query 使用 [from-ms, to-ms) 返回 JSONL 事件流。
  BehaviorCollector stats 提供 kinds 诊断统计。

退出码:
  0 成功；2 参数错误；3 采集器配置错误；4 运行期错误
`);
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = EXIT_RUNTIME;
}
