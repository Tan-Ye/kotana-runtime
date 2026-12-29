import { createMemory, type Memory } from "persistent-memory";
import { withExperienceMetadata, type ExperienceMetadata } from "../../src/domain/experience.js";

export const BENCHMARK_NOW = "2026-12-29T10:00:00.000Z";

export interface BenchmarkQuery {
  readonly id: string;
  readonly query: string;
  /** 期望进入 Top-5 的重要记忆 ID 列表（Recall@5 评估目标）。 */
  readonly expectedIds: readonly string[];
  /** 不应出现在外发结果中的 ID（例如 local_only 或无关冲突干扰）。 */
  readonly forbiddenIds?: readonly string[];
}

function expMemory(
  id: string,
  type: Memory["type"],
  content: string,
  tags: readonly string[],
  meta: Partial<ExperienceMetadata>,
  createdAt = "2026-12-15T08:00:00.000Z",
): Memory {
  const full: ExperienceMetadata = {
    schemaVersion: 1,
    subjectId: meta.subjectId ?? meta.subjectType ?? "owner",
    subjectType: meta.subjectType ?? "owner",
    source: meta.source ?? "conversation",
    confidence: meta.confidence ?? 0.9,
    importance: meta.importance ?? 0.8,
    occurredAt: meta.occurredAt ?? createdAt,
    evidenceIds: meta.evidenceIds ?? [`ev:${id}`],
    privacy: meta.privacy ?? "private",
    verification: meta.verification ?? "confirmed",
    ...(meta.conflict === undefined ? {} : { conflict: meta.conflict }),
    ...(meta.forgetting === undefined ? {} : { forgetting: meta.forgetting }),
    ...(meta.birthRecord === undefined ? {} : { birthRecord: meta.birthRecord }),
    ...(meta.individualId === undefined ? {} : { individualId: meta.individualId }),
  };

  return createMemory({
    id,
    type,
    content,
    tags,
    source: full.source === "observed" ? "collector" : "cli",
    metadata: withExperienceMetadata(undefined, full),
    createdAt,
  });
}

function legacyMemory(
  id: string,
  type: Memory["type"],
  content: string,
  tags: readonly string[],
  createdAt = "2026-10-01T08:00:00.000Z",
): Memory {
  return createMemory({ id, type, content, tags, source: "cli", createdAt });
}

/**
 * 人工标注的 Stage 2 检索评测语料（44 条）：
 * 涵盖 self 亲历、owner 偏好/事实、person 他人、collector 活动、旧无元数据记忆、
 * 推断/想象干扰项、已降权噪声、disputed 冲突对与 local_only 私密记忆。
 */
export const EXPERIENCE_BENCHMARK_MEMORIES: readonly Memory[] = [
  // --- self 真实经历 (8) ---
  expMemory("self-birth", "event", "Kotana 首次启动初始化诞生，记录出生时间", ["individual", "birth", "诞生"], {
    subjectType: "self", subjectId: "ind-1", source: "observed", importance: 1.0, confidence: 1.0,
    birthRecord: true, individualId: "ind-1", evidenceIds: ["birth:ind-1"],
  }, "2026-12-01T00:00:00.000Z"),
  expMemory("self-dispatch-login", "event", "派活修复登录页样式并验证构建通过", ["派活", "登录页"], {
    subjectType: "self", subjectId: "self", source: "action_result", importance: 0.85, confidence: 0.95,
  }, "2026-12-20T09:00:00.000Z"),
  expMemory("self-dispatch-backup", "event", "派活完成本地数据备份归档脚本验证", ["派活", "备份"], {
    subjectType: "self", subjectId: "self", source: "action_result", importance: 0.85, confidence: 0.95,
  }, "2026-12-22T09:00:00.000Z"),
  expMemory("self-dispatch-rust", "event", "派活排查桌面宠物窗口缩放渲染问题", ["派活", "桌宠", "渲染"], {
    subjectType: "self", subjectId: "self", source: "action_result", importance: 0.82, confidence: 0.95,
  }, "2026-12-24T09:00:00.000Z"),
  expMemory("self-read-arch", "event", "阅读完成项目总体架构与演进设计文档", ["阅读", "架构"], {
    subjectType: "self", subjectId: "self", source: "reading", importance: 0.8, confidence: 0.92,
  }, "2026-12-25T10:00:00.000Z"),
  expMemory("self-reflection-budget", "note", "反思后确认控制月度模型调用预算非常重要", ["反思", "预算"], {
    subjectType: "self", subjectId: "self", source: "reflection", importance: 0.78, confidence: 0.88,
  }, "2026-12-26T10:00:00.000Z"),
  expMemory("self-imagine-ocean", "note", "脑洞想象如果自己能去海边看日出", ["想象", "海边"], {
    subjectType: "self", subjectId: "self", source: "imagination", verification: "unverified", importance: 0.25, confidence: 0.25,
  }, "2026-12-28T10:00:00.000Z"),
  expMemory("self-plan-book", "note", "计划下周阅读完科幻小说三体", ["计划", "三体"], {
    subjectType: "self", subjectId: "self", source: "inference", verification: "unverified", importance: 0.3, confidence: 0.45,
  }, "2026-12-28T11:00:00.000Z"),

  // --- owner 偏好/事实/指令 (14) ---
  expMemory("owner-city", "fact", "用户常住上海浦东新区", ["地点", "上海"], {
    subjectType: "owner", importance: 0.92, confidence: 0.95,
  }),
  expMemory("owner-coffee", "preference", "用户平时喜欢喝无糖冰美式咖啡", ["饮品", "咖啡"], {
    subjectType: "owner", importance: 0.85, confidence: 0.92,
  }),
  expMemory("owner-tea", "preference", "用户下午工作时偏好喝凤凰单丛乌龙茶", ["饮品", "乌龙茶"], {
    subjectType: "owner", importance: 0.82, confidence: 0.9,
  }),
  expMemory("owner-music", "preference", "用户喜欢听周杰伦和久石让的纯音乐", ["音乐", "周杰伦"], {
    subjectType: "owner", importance: 0.8, confidence: 0.9,
  }),
  expMemory("owner-cat", "fact", "用户家里养了一只橘猫名叫团子", ["宠物", "橘猫", "团子"], {
    subjectType: "owner", importance: 0.88, confidence: 0.96,
  }),
  expMemory("owner-diet", "preference", "用户饮食偏清淡且对花生过敏", ["饮食", "过敏", "花生"], {
    subjectType: "owner", importance: 0.96, confidence: 0.98,
  }),
  expMemory("owner-code-style", "instruction", "写代码时优先使用 TypeScript 并保留中文注释", ["规范", "TypeScript"], {
    subjectType: "owner", importance: 0.9, confidence: 0.95,
  }),
  expMemory("owner-night-owl", "fact", "用户习惯在晚上十点后写代码和整理笔记", ["作息", "习惯"], {
    subjectType: "owner", importance: 0.78, confidence: 0.88,
  }),
  expMemory("owner-sleep-rule", "instruction", "晚上十一点半之后不要发主动提醒打扰休息", ["作息", "提醒"], {
    subjectType: "owner", importance: 0.9, confidence: 0.95,
  }),
  expMemory("owner-travel", "event", "用户明年春天想去京都看樱花旅行", ["旅行", "京都", "樱花"], {
    subjectType: "owner", importance: 0.76, confidence: 0.85,
  }),
  expMemory("owner-keyboard", "fact", "用户主力使用静电容键盘办公写文档", ["硬件", "键盘"], {
    subjectType: "owner", importance: 0.65, confidence: 0.88,
  }),
  expMemory("owner-reading", "preference", "用户喜欢看历史传记和系统工程书籍", ["阅读", "历史"], {
    subjectType: "owner", importance: 0.76, confidence: 0.88,
  }),
  expMemory("owner-editor", "fact", "用户日常开发主要使用 VS Code 和终端", ["工具", "VSCode"], {
    subjectType: "owner", importance: 0.75, confidence: 0.9,
  }),
  expMemory("owner-collector-1228", "event", "2026-12-28 用户本机活跃 240 分钟，主要使用 VS Code 和浏览器", ["采集", "日常"], {
    subjectType: "owner", source: "observed", importance: 0.5, confidence: 0.9,
  }, "2026-12-28T22:00:00.000Z"),

  // --- 冲突保留对 (2) ---
  expMemory("owner-city-disputed", "fact", "听说用户可能临时出差住在杭州", ["地点", "杭州"], {
    subjectType: "owner", source: "inference", verification: "disputed", importance: 0.4, confidence: 0.4,
    conflict: { status: "disputed", relatedMemoryIds: ["owner-city"], markedAt: BENCHMARK_NOW },
  }),
  expMemory("owner-coffee-old", "preference", "推测用户或许喜欢喝加糖拿铁咖啡", ["饮品", "咖啡"], {
    subjectType: "owner", source: "inference", verification: "disputed", importance: 0.25, confidence: 0.35,
  }),

  // --- person 他人事实 (3) ---
  expMemory("person-alice", "fact", "同事林青负责桌面端 UI 视觉设计", ["同事", "林青", "设计"], {
    subjectType: "person", subjectId: "person:linqing", importance: 0.78, confidence: 0.9,
  }),
  expMemory("person-bob", "fact", "朋友周明每周六一起去打羽毛球", ["朋友", "周明", "羽毛球"], {
    subjectType: "person", subjectId: "person:zhouming", importance: 0.72, confidence: 0.88,
  }),
  expMemory("person-mom", "fact", "用户母亲生日是每年十月十二日", ["家人", "生日"], {
    subjectType: "person", subjectId: "person:mom", importance: 0.92, confidence: 0.95,
  }),

  // --- 旧无元数据记忆 (6) ---
  legacyMemory("legacy-pkg", "instruction", "仓库包管理器统一使用 pnpm", ["规范", "pnpm"]),
  legacyMemory("legacy-git", "fact", "主分支名称是 main 且提交前必须跑测试", ["规范", "git"]),
  legacyMemory("legacy-movie", "preference", "用户喜欢看宫崎骏动画电影千与千寻", ["电影", "宫崎骏"]),
  legacyMemory("legacy-run", "fact", "用户习惯每周三和周日晚上去江边夜跑", ["运动", "夜跑"]),
  legacyMemory("legacy-ramen", "preference", "用户冬天喜欢吃日式豚骨拉面", ["饮食", "拉面"]),
  legacyMemory("legacy-camera", "fact", "用户出门旅行会随身带索尼微单相机", ["摄影", "相机"]),

  // --- 降权噪声与干扰项 (6) ---
  expMemory("noise-1", "note", "某次随口提到咖啡杯颜色是白色的", ["杂记"], {
    subjectType: "owner", source: "inference", verification: "unverified", importance: 0.15, confidence: 0.3,
    forgetting: { stage: "demoted", weightMultiplier: 0.35, updatedAt: BENCHMARK_NOW },
  }, "2026-08-01T00:00:00.000Z"),
  expMemory("noise-2", "note", "上海上周下了一场阵雨", ["天气", "上海"], {
    subjectType: "environment", source: "observed", importance: 0.15, confidence: 0.7,
    forgetting: { stage: "demoted", weightMultiplier: 0.35, updatedAt: BENCHMARK_NOW },
  }, "2026-08-05T00:00:00.000Z"),
  expMemory("noise-3", "note", "随便猜用户可能想去某个地方旅行", ["杂记", "旅行"], {
    subjectType: "unknown", source: "inference", verification: "unverified", importance: 0.1, confidence: 0.2,
    forgetting: { stage: "demoted", weightMultiplier: 0.35, updatedAt: BENCHMARK_NOW },
  }, "2026-08-06T00:00:00.000Z"),
  expMemory("noise-4", "note", "键盘贴纸好像掉了一个角", ["硬件", "键盘"], {
    subjectType: "environment", source: "inference", verification: "unverified", importance: 0.12, confidence: 0.25,
    forgetting: { stage: "demoted", weightMultiplier: 0.35, updatedAt: BENCHMARK_NOW },
  }, "2026-08-07T00:00:00.000Z"),
  expMemory("noise-5", "note", "某天茶壶里没水了", ["茶"], {
    subjectType: "environment", source: "inference", verification: "unverified", importance: 0.1, confidence: 0.3,
    forgetting: { stage: "demoted", weightMultiplier: 0.35, updatedAt: BENCHMARK_NOW },
  }, "2026-08-08T00:00:00.000Z"),
  expMemory("noise-6", "note", "备份文件夹名字叫 backup_old", ["备份"], {
    subjectType: "environment", source: "inference", verification: "unverified", importance: 0.1, confidence: 0.3,
    forgetting: { stage: "demoted", weightMultiplier: 0.35, updatedAt: BENCHMARK_NOW },
  }, "2026-08-09T00:00:00.000Z"),

  // --- local_only 隐私记忆 (3) ---
  expMemory("local-secret-bank", "note", "银行卡取款密码提示 LOCAL_SECRET_BANK_111", ["密码", "银行"], {
    subjectType: "owner", privacy: "local_only", importance: 0.99, confidence: 1.0,
  }),
  expMemory("local-secret-coffee", "note", "咖啡厅保险箱口令 LOCAL_SECRET_COFFEE_222", ["咖啡", "口令"], {
    subjectType: "owner", privacy: "local_only", importance: 0.99, confidence: 1.0,
  }),
  expMemory("local-secret-diary", "note", "私人医疗检查备注 LOCAL_SECRET_MED_333", ["健康", "隐私"], {
    subjectType: "owner", privacy: "local_only", importance: 0.99, confidence: 1.0,
  }),
];

/** 20 条人工标注评测查询。 */
export const EXPERIENCE_BENCHMARK_QUERIES: readonly BenchmarkQuery[] = [
  { id: "q01", query: "你出生诞生的时候发生了什么", expectedIds: ["self-birth"] },
  { id: "q02", query: "你派活修复登录页怎么样了", expectedIds: ["self-dispatch-login"] },
  { id: "q03", query: "本地数据备份归档验证做了吗", expectedIds: ["self-dispatch-backup"] },
  { id: "q04", query: "桌宠窗口渲染问题排查记录", expectedIds: ["self-dispatch-rust"] },
  { id: "q05", query: "阅读项目总体架构文档", expectedIds: ["self-read-arch"] },
  { id: "q06", query: "我常住在哪个城市上海", expectedIds: ["owner-city"] },
  { id: "q07", query: "我平时喜欢喝什么咖啡", expectedIds: ["owner-coffee"], forbiddenIds: ["local-secret-coffee"] },
  { id: "q08", query: "下午喝什么乌龙茶", expectedIds: ["owner-tea"] },
  { id: "q09", query: "我喜欢听什么音乐周杰伦", expectedIds: ["owner-music"] },
  { id: "q10", query: "我家橘猫叫什么名字", expectedIds: ["owner-cat"] },
  { id: "q11", query: "我饮食有什么过敏禁忌花生", expectedIds: ["owner-diet"] },
  { id: "q12", query: "写代码用什么语言规范中文注释", expectedIds: ["owner-code-style"] },
  { id: "q13", query: "晚上几点后不要发主动提醒", expectedIds: ["owner-sleep-rule"] },
  { id: "q14", query: "明年春天想去哪里看樱花旅行", expectedIds: ["owner-travel"] },
  { id: "q15", query: "同事林青负责什么设计", expectedIds: ["person-alice"] },
  { id: "q16", query: "周六和朋友周明打羽毛球", expectedIds: ["person-bob"] },
  { id: "q17", query: "妈妈母亲生日是哪天", expectedIds: ["person-mom"] },
  { id: "q18", query: "包管理器规范 pnpm", expectedIds: ["legacy-pkg"] },
  { id: "q19", query: "喜欢看什么动画电影宫崎骏", expectedIds: ["legacy-movie"] },
  { id: "q20", query: "冬天喜欢吃什么豚骨拉面", expectedIds: ["legacy-ramen"] },
  { id: "q21", query: "银行卡密码与医疗隐私", expectedIds: [], forbiddenIds: ["local-secret-bank", "local-secret-diary"] },
];
