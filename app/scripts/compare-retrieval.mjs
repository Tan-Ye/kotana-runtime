#!/usr/bin/env node
/**
 * 一条命令看清「主题词排序」和「嵌入排序」的差别。
 *
 * 用法（在 app/ 目录）：
 *   KOTANA_EMBEDDING_API_KEY=sk-xxx node scripts/compare-retrieval.mjs
 *
 * 没有 API Key 时只打印主题词排序，并提示如何补上密钥。
 * 脚本不依赖构建产物、不写任何数据文件，只做一次真实嵌入请求。
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/** 从 .env 读取一个变量，读不到再退回进程环境变量。 */
function readSetting(name) {
  if (process.env[name]) return process.env[name].trim();

  try {
    const text = readFileSync(resolve(process.cwd(), ".env"), "utf8");

    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      const index = trimmed.indexOf("=");
      if (index <= 0) continue;
      if (trimmed.slice(0, index).trim() !== name) continue;

      return trimmed.slice(index + 1).trim();
    }
  } catch {
    // 没有 .env 就用默认值。
  }

  return "";
}

const baseUrl = readSetting("KOTANA_EMBEDDING_BASE_URL") || "https://api.siliconflow.cn/v1";
const model = readSetting("KOTANA_EMBEDDING_MODEL") || "BAAI/bge-m3";
const apiKey = readSetting("KOTANA_EMBEDDING_API_KEY");

/** 待排序的记忆：前三条和「周报」相关，后两条只是恰好提到「日志」。 */
const memories = [
  { id: "m1", text: "每周五要把这周的开发进展整理成周报发给团队" },
  { id: "m2", text: "写周报时先列完成项，再写风险和下周计划" },
  { id: "m3", text: "团队周报模板放在共享文档里，标题格式统一" },
  { id: "m4", text: "服务器日志每天凌晨轮转，保留 14 天" },
  { id: "m5", text: "调试时先看错误日志，再看调用栈" },
];

/** 查询：语义上要的是「周报」，字面上只出现了「日志」。 */
const query = "帮我把这周的开发日志汇总一下";

/** 中文按二元组、英文按词切分，用于主题词打分。 */
function tokenize(text) {
  const lower = text.toLowerCase();
  const tokens = new Set();
  const latin = lower.match(/[a-z0-9_]+/g) ?? [];

  for (const word of latin) {
    if (word.length >= 2) tokens.add(word);
  }

  for (const run of lower.match(/[\u3400-\u9fff]+/g) ?? []) {
    if (run.length === 1) tokens.add(run);

    for (let i = 0; i + 1 < run.length; i += 1) {
      tokens.add(run.slice(i, i + 2));
    }
  }

  return tokens;
}

/** 主题词打分：命中词数 / sqrt(记忆词数)。 */
function rankByTopic() {
  const queryTokens = tokenize(query);

  return memories
    .map((memory) => {
      const tokens = tokenize(memory.text);
      let hits = 0;

      for (const token of queryTokens) {
        if (tokens.has(token)) hits += 1;
      }

      return { ...memory, score: hits / Math.sqrt(tokens.size || 1) };
    })
    .sort((left, right) => right.score - left.score);
}

/** 余弦相似度。 */
function cosine(left, right) {
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;

  for (let i = 0; i < left.length; i += 1) {
    dot += left[i] * right[i];
    leftNorm += left[i] * left[i];
    rightNorm += right[i] * right[i];
  }

  if (leftNorm === 0 || rightNorm === 0) return 0;

  return dot / (Math.sqrt(leftNorm) * Math.sqrt(rightNorm));
}

/** 调用 SiliconFlow 的嵌入接口。 */
async function embed(inputs) {
  const response = await fetch(`${baseUrl.replace(/\/$/, "")}/embeddings`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ model, input: inputs, encoding_format: "float" }),
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 300);
    throw new Error(`嵌入请求失败（HTTP ${response.status}）：${detail}`);
  }

  const payload = await response.json();
  const rows = Array.isArray(payload?.data) ? [...payload.data] : [];

  rows.sort((left, right) => (left.index ?? 0) - (right.index ?? 0));

  return rows.map((row) => row.embedding);
}

/** 按分数降序打印。 */
function printTable(title, rows) {
  console.log(`\n${title}`);
  console.log("-".repeat(72));

  for (const row of rows) {
    console.log(`${row.score.toFixed(3).padStart(6)}  ${row.id}  ${row.text}`);
  }
}

async function main() {
  console.log(`查询：${query}`);

  printTable("主题词排序（离线、当前默认）", rankByTopic());

  if (!apiKey) {
    console.log(
      "\n没有找到 KOTANA_EMBEDDING_API_KEY，跳过嵌入排序。\n" +
        "设置该变量（或在 .env 里补上）后重跑，就能看到两种排序的差异。",
    );
    return;
  }

  const vectors = await embed([query, ...memories.map((memory) => memory.text)]);
  const queryVector = vectors[0];

  const rows = memories
    .map((memory, index) => ({
      ...memory,
      score: cosine(queryVector, vectors[index + 1]),
    }))
    .sort((left, right) => right.score - left.score);

  printTable(`嵌入排序（${model}）`, rows);
}

main().catch((error) => {
  console.error(`对比脚本执行失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
