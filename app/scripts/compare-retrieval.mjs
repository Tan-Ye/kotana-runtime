#!/usr/bin/env node
/**
 * 直接调用真实 `persistent-memory` 检索器与独立工具 `retrieval-evaluator`
 * 对比「主题词排序」「嵌入排序」「混合排序」的表现。
 *
 * 用法（任意目录）：
 *   node app/scripts/compare-retrieval.mjs [--json] [--out <路径>]
 *   KOTANA_EMBEDDING_API_KEY=sk-xxx node app/scripts/compare-retrieval.mjs
 *
 * 没有 API Key 时只运行真实 TopicMemoryRanker 并提示如何补上密钥。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { RetrievalEvaluator } from "../../tools/retrieval-evaluator/src/index.ts";
import {
  EmbeddingMemoryRanker,
  HybridMemoryRanker,
  MemoryRetriever,
  TopicMemoryRanker,
  createMemory,
} from "../../packages/persistent-memory/dist/index.js";
import { SiliconFlowEmbeddingProvider } from "../../packages/persistent-memory/dist/adapters.js";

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

function readFlag(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  const value = process.argv[index + 1];
  return value && !value.startsWith("--") ? value : undefined;
}

/** 构造内存只读记忆存储（适配真实 MemoryRetriever）。 */
function createStaticMemoryStore(items) {
  return {
    async create() {},
    async get(id) {
      return items.find((item) => item.id === id) ?? null;
    },
    async save() {},
    async list(options) {
      return items.filter(
        (item) => options?.status === undefined || item.status === options.status,
      );
    },
    async delete() {
      return false;
    },
    async search() {
      return items;
    },
  };
}

/** 把真实 MemoryRetriever 适配为 retrieval-evaluator 的 RetrievalStrategy。 */
function toStrategy(name, retriever) {
  return {
    name,
    retrieve: async (query, _corpus, { k }) => {
      const result = await retriever.retrieve({
        text: query.query,
        limit: k,
        recentOnMiss: false,
      });
      if (result.degraded) {
        throw new Error(
          result.degradationReason ?? `${name} 不可用，已触发回退（不以回退结果冒充该策略）`,
        );
      }
      return result.memories.map((entry) => ({
        id: entry.memory.id,
        score: entry.score,
      }));
    },
  };
}

const BASE_TIME = "2026-12-01T09:00:00.000Z";
const dataset = {
  name: "kotana-retrieval-compare",
  documents: [
    { id: "m1", text: "每周五要把这周的开发进展整理成周报发给团队" },
    { id: "m2", text: "写周报时先列完成项，再写风险和下周计划" },
    { id: "m3", text: "团队周报模板放在共享文档里，标题格式统一" },
    { id: "m4", text: "服务器日志每天凌晨轮转，保留 14 天" },
    { id: "m5", text: "调试时先看错误日志，再看调用栈" },
  ],
  queries: [
    {
      id: "q1",
      query: "帮我把这周的开发日志汇总一下",
      expectedIds: ["m1", "m2", "m3"],
      forbiddenIds: ["m4", "m5"],
      note: "语义上要的是周报，字面上只出现了日志。",
    },
  ],
};

async function main() {
  const jsonMode = process.argv.includes("--json");
  const outPath = readFlag("--out");
  const baseUrl =
    readSetting("KOTANA_EMBEDDING_BASE_URL") || "https://api.siliconflow.cn/v1";
  const model = readSetting("KOTANA_EMBEDDING_MODEL") || "BAAI/bge-m3";
  const apiKey = readSetting("KOTANA_EMBEDDING_API_KEY");

  const memories = dataset.documents.map((doc) =>
    createMemory({
      id: doc.id,
      type: "note",
      content: doc.text,
      createdAt: BASE_TIME,
    }),
  );
  const store = createStaticMemoryStore(memories);
  const topicRanker = new TopicMemoryRanker({ now: () => BASE_TIME });
  const topicRetriever = new MemoryRetriever({
    memoryStore: store,
    ranker: topicRanker,
    now: () => BASE_TIME,
  });

  const strategies = [toStrategy("topic-ranker", topicRetriever)];

  if (apiKey) {
    const embedding = new SiliconFlowEmbeddingProvider({
      apiKey,
      baseUrl,
      model,
    });
    const semanticRanker = new EmbeddingMemoryRanker({
      embedding,
      minScore: 0.05,
      now: () => BASE_TIME,
    });
    const semanticRetriever = new MemoryRetriever({
      memoryStore: store,
      ranker: semanticRanker,
      now: () => BASE_TIME,
    });
    const hybridRanker = new HybridMemoryRanker({
      semanticRanker,
      lexicalRanker: topicRanker,
      now: () => BASE_TIME,
    });
    const hybridRetriever = new MemoryRetriever({
      memoryStore: store,
      ranker: hybridRanker,
      now: () => BASE_TIME,
    });
    strategies.push(toStrategy(`embedding:${model}`, semanticRetriever));
    strategies.push(toStrategy(`hybrid:${model}`, hybridRetriever));
  }

  const evaluator = new RetrievalEvaluator({ ks: [1, 3, 5] });
  const report = await evaluator.evaluate(dataset, strategies, {
    label: apiKey ? "topic-vs-embedding" : "topic-only",
    baselineStrategy: "topic-ranker",
  });

  if (outPath) {
    const absOut = resolve(outPath);
    mkdirSync(dirname(absOut), { recursive: true });
    writeFileSync(absOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(evaluator.formatReport(report));
  if (!apiKey) {
    console.log(
      "\n未找到 KOTANA_EMBEDDING_API_KEY，跳过嵌入/混合排序。\n" +
        "设置该变量（或在 .env 里补上）后重跑，即可同集对比真实语义检索。",
    );
  }
}

main().catch((error) => {
  console.error(
    `对比脚本执行失败：${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
