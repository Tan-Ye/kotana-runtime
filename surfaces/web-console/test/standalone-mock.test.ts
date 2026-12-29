import assert from "node:assert/strict";
import { test } from "node:test";
import { LauncherTransport } from "../web/src/lib/launcher-transport.ts";
import {
  createStandaloneMockInvoke,
  createStandaloneMockResponder,
} from "../web/src/lib/standalone-mock.ts";
import { KotanaStore } from "../web/src/lib/store.ts";
import { TauriReadOnlyTransport } from "../web/src/lib/tauri-transport.ts";

test("独立检视桩能完整走通首屏加载、chat 发送派活、审批答复与启动器查询", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-standalone");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);
  const launcher = new LauncherTransport(invoke);

  await store.init();
  const initial = store.getSnapshot();
  assert.equal(initial.ready, true);
  assert.equal(initial.warnings.length, 0);
  assert.equal(initial.provider?.provider, "deepseek");
  assert.equal(initial.activeSessionId, "kotana-companion");
  assert.equal(initial.approvals.length, 1);

  // 发送派活消息：自动产生模拟工单、会话追加与记忆提示
  const sent = await store.sendMessage("让 dsh 检查一下类型");
  assert.ok(sent.dispatch);
  assert.equal(sent.dispatch?.agentId, "dsh");
  assert.equal(sent.memoryWritten.length, 1);

  // 处理待审批请求：收件箱清空并追加跟进消息
  const approvalId = initial.approvals[0]!.id;
  const approved = await store.respondApproval(approvalId, true);
  assert.equal(approved.ok, true);
  await store.refreshApprovals();
  assert.equal(store.getSnapshot().approvals.length, 0);

  // 启动器设置与执行者页查询全部打通
  const status = await launcher.status();
  assert.equal(status.configured, true);
  assert.equal(status.environment, "standalone-preview");
  const agents = await launcher.agentsStatus();
  assert.equal(agents.items.length, 2);
});

test("独立检视桩走通 Stage 1/2/4/5.1 生命观测与个人空间预览接口", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-standalone");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  await store.init();

  // Stage 1: 个体、改名与审计回滚
  const ind = await store.getIndividual();
  assert.equal(ind.state.identity.individualId, "ind-standalone-preview");
  await store.setIndividualName("星川");
  assert.equal((await store.getIndividual()).state.identity.name, "星川");
  const audits = await store.listIndividualAudits();
  assert.equal(audits.length, 1);
  const rb = await store.rollbackPersonality(audits[0]!.changeId, "单测回滚");
  assert.equal(rb.audit.kind, "rollback");

  // Stage 2: 冲突裁决与隐私切换
  const conflicts = await store.listMemoryConflicts();
  assert.equal(conflicts.length, 2);
  await store.setMemoryPrivacy(conflicts[0]!.id, "local_only");
  const resolved = await store.resolveMemoryConflict(
    conflicts[0]!.id,
    [conflicts[1]!.id],
    "保留第一条",
  );
  assert.equal(resolved.supersededIds.length, 1);
  assert.equal((await store.listMemoryConflicts()).length, 0);

  // Stage 4: 生命状态、个人空间只读预览、路径穿越拒绝与 tick
  const life = await store.getLife();
  assert.equal(life.state.mood.current, "focused");
  const homeFiles = await store.listHomeSpace("Notes");
  assert.ok(homeFiles.length > 0);
  const preview = await store.readHomeFile("Notes/read-reflection.md");
  assert.equal(preview.previewable, true);
  assert.ok(preview.content.includes("时间与持续身份"));
  await assert.rejects(store.readHomeFile("../secret.txt"));
  const ticked = await store.tickLife(true);
  assert.ok(ticked.activity);

  // Stage 5.1: 同步、一键反思、新建目标与推进作品
  const synced = await store.syncGrowth();
  assert.equal(synced.syncedActivities, 1);
  const report = await store.runGrowthReflection("daily", { force: true });
  assert.equal(report.period, "daily");
  const goal = await store.createGrowthGoal({
    title: "整理阅读清单",
    why: "方便后续续读",
    planSteps: ["盘点 Books/"],
  });
  assert.equal(goal.status, "active");
  const advanced = await store.advanceGrowthWork({
    title: "数字生命笔记方法",
    revisionSummary: "补充案例",
    content: "这是一条测试补充。",
  });
  assert.equal(advanced.work.version, 3);
});
