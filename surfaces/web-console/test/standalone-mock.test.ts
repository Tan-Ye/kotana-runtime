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
