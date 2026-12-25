// BehaviorCollector 查询客户端：butler 不直接打开数据库，只消费采集器提供的稳定事件接口。
import { existsSync, statSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

/** 异步执行采集器命令；同步 spawnSync 会阻塞宿主事件循环。 */
const execFileAsync = promisify(execFile);

/**
 * 把调用方显式提供的采集器路径解析成可执行命令。
 * 不读取环境变量、不按安装目录或兄弟仓库推断默认值。
 * @param {string} collector BehaviorCollector.exe 或 .dll 的绝对路径
 * @returns {{ file: string, args: string[], display: string }}
 */
export function resolveCollectorCommand(collector) {
  if (typeof collector !== 'string' || collector.trim() === '') {
    throw configError('缺少采集器路径：请显式传入 options.collector（BehaviorCollector.exe 或 .dll 的绝对路径）');
  }
  if (!path.isAbsolute(collector)) {
    throw configError(`采集器路径必须是绝对路径：${collector}`);
  }

  let info;
  try {
    info = statSync(collector);
  } catch {
    throw configError(`找不到采集器：${collector}`);
  }
  if (!info.isFile()) {
    throw configError(`采集器路径不是文件：${collector}`);
  }
  return toCollectorCommand(collector);
}

function configError(message) {
  const error = new Error(message);
  error.code = 'BUTLER_CONFIG';
  return error;
}

function toCollectorCommand(candidate) {
  if (candidate.toLowerCase().endsWith('.dll')) {
    return { file: 'dotnet', args: [candidate], display: `dotnet ${candidate}` };
  }

  // Windows WinExe 被重定向 stdout 时可能不暴露控制台句柄；
  // 构建输出旁边有 dll 时优先经 dotnet 启动同一程序集，仍保持 exe 路径兼容。
  if (candidate.toLowerCase().endsWith('.exe')) {
    const siblingDll = candidate.slice(0, -4) + '.dll';
    if (existsSync(siblingDll)) {
      return {
        file: 'dotnet',
        args: [siblingDll],
        display: `dotnet ${siblingDll} (from ${candidate})`,
      };
    }
  }

  return { file: candidate, args: [], display: candidate };
}

export function resolveDataDir(dataDir) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw configError('缺少数据目录：请显式传入 options.dataDir（BehaviorCollector 的绝对数据目录）');
  }
  if (!path.isAbsolute(dataDir)) {
    throw configError(`数据目录必须是绝对路径：${dataDir}`);
  }
  return path.normalize(dataDir);
}

function resolveCommand({ collector = null, command = null } = {}) {
  if (command !== null && command !== undefined) {
    if (typeof command !== 'object' || typeof command.file !== 'string' || command.file === '' || !Array.isArray(command.args)) {
      throw new Error('command 必须是 { file: string, args: string[] }');
    }
    return {
      file: command.file,
      args: command.args,
      display: command.display ?? command.file,
    };
  }
  return resolveCollectorCommand(collector);
}

/** 查询 [from, to) 的统一事件流。数据库版本、表名和迁移细节全部由采集器隐藏。 */
export async function queryEvents(from, to, { collector = null, command = null, dataDir = null, kinds = null, app = null } = {}) {
  assertRange(from, to);
  const resolved = resolveCommand({ collector, command });
  const resolvedDataDir = resolveDataDir(dataDir);
  const args = [
    ...resolved.args,
    'query',
    '--data-dir', resolvedDataDir,
    '--from-ms', String(from),
    '--to-ms', String(to),
    '--format', 'jsonl',
  ];
  if (Array.isArray(kinds)) {
    for (const kind of kinds) {
      if (typeof kind === 'string' && kind.trim() !== '') args.push('--kind', kind);
    }
  }
  if (typeof app === 'string' && app.trim() !== '') args.push('--app', app);

  const stdout = await runCollector(resolved, args, 'query', 128 * 1024 * 1024);
  return parseJsonl(stdout);
}

/** 读取采集器提供的统计接口，供 butler 的 kinds 诊断使用。 */
export async function collectorStats({ collector = null, command = null, dataDir = null } = {}) {
  const resolved = resolveCommand({ collector, command });
  const resolvedDataDir = resolveDataDir(dataDir);
  const stdout = await runCollector(resolved, [
    ...resolved.args,
    'stats',
    '--data-dir', resolvedDataDir,
    '--format', 'json',
  ], 'stats', 16 * 1024 * 1024);

  const text = String(stdout ?? '').trim();
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`BehaviorCollector stats 返回了无效 JSON：${error.message}`);
  }
  if (!isCollectorStats(value)) {
    throw new Error('BehaviorCollector stats 响应无效：缺少 total/minTs/maxTs/kinds 或类型不符');
  }
  return value;
}

function isCollectorStats(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!Number.isFinite(value.total) || value.total < 0) return false;
  if (!(value.minTs === null || Number.isFinite(value.minTs))) return false;
  if (!(value.maxTs === null || Number.isFinite(value.maxTs))) return false;
  if (!Array.isArray(value.kinds)) return false;
  return value.kinds.every(
    (item) => item && typeof item.kind === 'string' && Number.isFinite(item.count),
  );
}

/**
 * 异步执行一次采集器命令，返回 stdout。
 *
 * 用 execFile 而不是 spawnSync：butler 会被常驻宿主嵌入，同步等待最长 30 秒
 * 会冻住宿主的事件循环，把同一进程里的其它请求一起拖住。
 */
async function runCollector(resolved, args, label, maxBuffer) {
  try {
    const { stdout } = await execFileAsync(resolved.file, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
      maxBuffer,
    });
    return String(stdout ?? '');
  } catch (error) {
    if (error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new Error(`BehaviorCollector ${label} 输出超过缓冲区上限（${maxBuffer} 字节），请缩小查询时间范围`);
    }
    if (error && error.killed) {
      throw new Error(`调用 BehaviorCollector 超时（${resolved.display}）`);
    }
    if (error && typeof error.code === 'number') {
      const detail = String(error.stderr ?? '').trim();
      throw new Error(`BehaviorCollector ${label} 失败（退出码 ${error.code}）${detail ? `：${detail}` : ''}`);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`调用 BehaviorCollector 失败（${resolved.display}）：${message}`);
  }
}

function parseJsonl(text) {
  const events = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === '') continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch (error) {
      throw new Error(`BehaviorCollector query 第 ${index + 1} 行不是有效 JSON：${error.message}`);
    }
    try {
      events.push(normalizeEvent(row));
    } catch (error) {
      throw new Error(`BehaviorCollector query 第 ${index + 1} 行无效：${error.message}`);
    }
  }
  return events;
}

function normalizeEvent(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    throw new Error('BehaviorCollector query 返回了非对象事件');
  }
  if (typeof row.ts !== 'number' || !Number.isFinite(row.ts) || typeof row.kind !== 'string' || row.kind === '') {
    throw new Error('BehaviorCollector query 事件缺少有效 ts/kind');
  }
  for (const field of ['app', 'title', 'url', 'source']) {
    if (row[field] !== undefined && row[field] !== null && typeof row[field] !== 'string') {
      throw new Error(`BehaviorCollector query 事件字段 ${field} 类型无效`);
    }
  }
  if (
    row.session !== undefined &&
    row.session !== null &&
    typeof row.session !== 'string' &&
    !(typeof row.session === 'number' && Number.isFinite(row.session))
  ) {
    throw new Error('BehaviorCollector query 事件字段 session 类型无效');
  }
  return {
    ts: row.ts,
    kind: row.kind,
    source: row.source ?? null,
    pid: row.pid ?? null,
    hwnd: row.hwnd ?? null,
    app: row.app ?? null,
    title: row.title ?? null,
    url: row.url ?? null,
    session: row.session ?? null,
    data: parseData(row.data),
  };
}

function parseData(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function assertRange(from, to) {
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from) {
    throw new Error('查询区间必须是安全整数，且 to > from');
  }
}
