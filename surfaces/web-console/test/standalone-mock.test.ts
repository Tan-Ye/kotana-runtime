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

test("独立检视桩走通 Stage 5.3 多维人际关系、同名隔离、主动联系门禁与停聊", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-standalone");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  await store.init();
  const initialProfiles = await store.listRelations();
  assert.ok(initialProfiles.length >= 2);

  const dup = await store.createRelationPerson({
    displayName: "林夕",
    qqOpenid: "qq-friend-002",
    role: "contact",
  });
  assert.equal(dup.possibleDuplicateNickname, true);

  const deniedPreview = await store.previewRelationOutreach(dup.person.id, "你好");
  assert.equal(deniedPreview.allowed, false);
  assert.equal(deniedPreview.reasonCode, "NO_CONSENT");

  await store.setRelationConsent(dup.person.id, "granted");
  const okPreview = await store.previewRelationOutreach(dup.person.id, "你好");
  assert.equal(okPreview.allowed, true);
  assert.ok(okPreview.finalText?.includes("AI"));

  const sent = await store.sendRelationOutreach(dup.person.id, "你好");
  assert.equal(sent.sent, true);

  await store.setRelationStopChat(dup.person.id, true, { reason: "单测停聊" });
  const stoppedSend = await store.sendRelationOutreach(dup.person.id, "再发一条");
  assert.equal(stoppedSend.sent, false);
  assert.equal(stoppedSend.reasonCode, "STOP_CHAT_ACTIVE");

  const audits = await store.listRelationsAudits();
  assert.ok(audits.length >= 3);
});

test("独立检视桩走通 Stage 5.4 环境感知与主客体隔离双栏快照", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-standalone");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  await store.init();
  const snap = await store.getEnvironment();
  assert.equal(snap.ownerActivity.actor, "owner");
  assert.equal(snap.selfActivity.actor, "self");
  assert.equal(snap.ownerActivity.mediaActive, true);
  assert.equal(snap.ownerActivity.presence, "focused");

  await store.updateEnvironmentSettings({ enabled: false });
  const disabledSnap = await store.refreshEnvironment();
  assert.equal(disabledSnap.ownerActivity.presence, "unknown");

  const envAudits = await store.listEnvironmentAudits();
  assert.ok(envAudits.length >= 3);
});

test("独立检视桩走通 expression.status 与 Stage 5.5 多模态与受控空间接口", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-standalone");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  await store.init();

  const expr = (await invoke("kotana_request", {
    method: "expression.status",
    payload: null,
  })) as {
    channels: Array<{ id: string }>;
    preferredChannel: string;
  };
  assert.equal(expr.channels.length, 5);
  assert.equal(expr.preferredChannel, "qq");

  const snap = await store.getMultimodal();
  assert.equal(snap.settings.bodyEnabled, false);
  assert.equal(snap.sttAvailable, false);

  const blocked = await store.executeBodyAction({ kind: "speech.speak", text: "hi" }, false);
  assert.equal(blocked.status, "blocked");

  await store.updateMultimodalSettings({ bodyEnabled: true, ttsEnabled: true });
  const root = await store.addBodyRoot({
    path: "D:/Notes",
    label: "笔记目录",
    permission: "read",
    confirm: true,
  });
  const obs = await store.inspectImage({
    source: "home",
    relativePath: "sample.png",
    mode: "vision_ocr",
    privacy: "local_only",
  });
  assert.equal(obs.usedCloudApi, false);

  const audioObs = await store.inspectAudio({
    source: "home",
    relativePath: "note.wav",
    mode: "metadata_only",
    privacy: "private",
  });
  assert.equal(audioObs.kind, "audio");

  const executed = await store.executeBodyAction({ kind: "speech.speak", text: "你好" }, false);
  assert.equal(executed.status, "completed");

  const removed = await store.removeBodyRoot(root.id);
  assert.equal(removed.removed, true);
});

test("独立检视桩走通 web.status 与 life.settings.update 自主网页订阅校验", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-standalone");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  await store.init();

  const status = await store.getWebStatus();
  assert.equal(status.paused, false);
  assert.equal(status.allowProxyFakeIp, false);
  assert.equal(status.searchConfigured, false);
  assert.equal(status.counters.read, 5);

  const updated = await store.updateLifeSettings({
    webExploreEnabled: true,
    webFeedUrls: ["https://example.com/rss.xml", "https://example.com/rss.xml"],
    webBookmarkUrls: ["https://example.com/page"],
  });
  assert.equal(updated.webExploreEnabled, true);
  assert.deepEqual(updated.webFeedUrls, ["https://example.com/rss.xml"]);
  assert.deepEqual(updated.webBookmarkUrls, ["https://example.com/page"]);

  await assert.rejects(
    store.updateLifeSettings({
      webFeedUrls: ["https://user:secret@example.com/rss.xml"],
    }),
  );
  await assert.rejects(
    store.updateLifeSettings({
      webBookmarkUrls: ["file:///C:/secret.txt"],
    }),
  );

  // web.config.get / web.config.update 与 web.status 联动
  const initialCfg = await store.getWebConfig();
  assert.equal(initialCfg.persisted.allowProxyFakeIp, false);
  assert.equal(initialCfg.persisted.searchProvider, "none");

  const updatedCfg = await store.updateWebConfig({
    allowProxyFakeIp: true,
    cacheEnabled: false,
    searchProvider: "searxng",
    searchEndpoint: "http://127.0.0.1:8080",
  });
  assert.equal(updatedCfg.persisted.allowProxyFakeIp, true);
  assert.equal(updatedCfg.effective.cacheEnabled, false);
  assert.equal(updatedCfg.effective.searchConfigured, true);
  assert.equal(updatedCfg.effective.searchProvider, "searxng");

  const refreshedStatus = await store.getWebStatus();
  assert.equal(refreshedStatus.allowProxyFakeIp, true);
  assert.equal(refreshedStatus.cacheEnabled, false);
  assert.equal(refreshedStatus.searchConfigured, true);
  assert.equal(refreshedStatus.searchProvider, "searxng");

  await assert.rejects(
    store.updateWebConfig({
      apiKey: "should-reject",
    } as never),
  );
  await assert.rejects(
    store.updateWebConfig({
      searchProvider: "searxng",
      searchEndpoint: "",
    }),
  );
});

test("离线桩支持桌面感知 10 个 desktop.* 接口并遵循 confirm/privacy/外发开关边界", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-desktop");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  const initial = await store.getDesktop();
  assert.equal(initial.settings.visionOutboundEnabled, false);
  assert.equal(initial.settings.visionMaxTokens, 4096);
  assert.equal(initial.bindings.length, 0);

  const winList = await store.listDesktopWindows({ processName: "QQ" });
  assert.equal(winList.total, 2);
  const target = {
    hwnd: winList.windows[0]!.hwnd,
    pid: winList.windows[0]!.pid,
    processStartTime: winList.windows[0]!.processStartTime,
  };

  // 未传 confirm=true 必须拒绝
  await assert.rejects(
    store.addDesktopBinding({
      label: "测试小号",
      target,
      confirm: false as unknown as true,
    }),
  );

  const binding = await store.addDesktopBinding({
    label: "测试小号",
    target,
    crop: { unit: "normalized", x: 0.33, y: 0, width: 0.67, height: 1 },
    privacy: "local_only",
    confirm: true,
  });

  // 重复三元组必须拒绝
  await assert.rejects(
    store.addDesktopBinding({
      label: "重复绑定",
      target,
      confirm: true,
    }),
  );

  // local_only 跳过云端外发
  const localRec = await store.observeDesktopBinding(binding.id);
  assert.equal(localRec.status, "local_only_skipped");
  assert.equal(localRec.usedCloudApi, false);

  // 切为 private 但总开关关闭仍不外发
  await store.updateDesktopSettings({ visionOutboundEnabled: false });
  await store.updateDesktopBinding(binding.id, { privacy: "private" });
  const offRec = await store.observeDesktopBinding(binding.id);
  assert.equal(offRec.status, "vision_disabled");
  assert.equal(offRec.usedCloudApi, false);

  // 开启总开关后返回结构化 chat_transcript 提取
  await store.updateDesktopSettings({ visionOutboundEnabled: true });
  const observed = await store.observeDesktopBinding(binding.id);
  assert.equal(observed.status, "observed");
  assert.equal(observed.usedCloudApi, true);
  assert.equal(observed.visionAnalysis?.messages.length, 2);

  const obsList = await store.listDesktopObservations({ bindingId: binding.id });
  assert.equal(obsList.length, 3);

  const uia = await store.inspectDesktopUia(binding.id);
  assert.equal(uia.nodeCount, 2);

  const audits = await store.listDesktopAudits();
  assert.ok(audits.length >= 2);

  const removed = await store.removeDesktopBinding(binding.id);
  assert.deepEqual(removed, { removed: true });

  // 验证新增业务接入字段的持久化更新与默认值
  const snap = await store.getDesktop();
  assert.equal(snap.settings.injectToPrompt, true);
  assert.equal(snap.settings.notifyOnChange, false);
  assert.equal(snap.settings.notifyCooldownMs, 300_000);
  assert.equal(snap.counters.notificationsDelivered, 0);
  const patched = await store.updateDesktopSettings({
    injectToPrompt: false,
    notifyOnChange: true,
    notifyCooldownMs: 60_000,
  });
  assert.equal(patched.injectToPrompt, false);
  assert.equal(patched.notifyOnChange, true);
  assert.equal(patched.notifyCooldownMs, 60_000);
});

test("离线桩完整走通受控操作 9 个 gui.* 接口与 T2/T3 审批收件箱闭环", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-gui");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  const initial = await store.getGui();
  assert.equal(initial.settings.enabled, false);
  assert.equal(initial.grants.length, 0);

  const winList = await store.listDesktopWindows({ processName: "QQ" });
  const target = {
    hwnd: winList.windows[0]!.hwnd,
    pid: winList.windows[0]!.pid,
    processStartTime: winList.windows[0]!.processStartTime,
  };
  const regions = [
    { unit: "normalized" as const, x: 0.33, y: 0.75, width: 0.65, height: 0.22 },
  ];

  // 未 confirm=true 必须拒绝新增
  await assert.rejects(
    store.addGuiGrant({
      label: "测试小号输入区",
      target,
      allowedActions: ["click", "type_text", "hotkey", "submit_key"],
      allowedRegions: regions,
      confirm: false as unknown as true,
    }),
  );

  const grant = await store.addGuiGrant({
    label: "测试小号输入区",
    target,
    allowedActions: ["click", "type_text", "hotkey", "submit_key"],
    allowedRegions: regions,
    confirm: true,
  });

  // 重复三元组（大小写不同）必须拒绝
  await assert.rejects(
    store.addGuiGrant({
      label: "重复许可",
      target: { ...target, hwnd: target.hwnd.toLowerCase() },
      allowedActions: ["click"],
      allowedRegions: regions,
      confirm: true,
    }),
  );

  // 开启 allowActivate 未传 confirm=true 必须拒绝
  await assert.rejects(
    store.updateGuiGrant(grant.id, { allowActivate: true }),
  );
  const updatedGrant = await store.updateGuiGrant(
    grant.id,
    { allowActivate: true },
    true,
  );
  assert.equal(updatedGrant.allowActivate, true);

  // T0 预检：区域内 operable=true，区域外包含 OUT_OF_ALLOWED_REGION
  const okPf = await store.preflightGuiGrant(grant.id, {
    point: { unit: "normalized", x: 0.5, y: 0.85 },
  });
  assert.equal(okPf.operable, true);
  assert.equal(okPf.inAllowedRegion, true);

  const outPf = await store.preflightGuiGrant(grant.id, {
    point: { unit: "normalized", x: 0.1, y: 0.1 },
  });
  assert.equal(outPf.operable, false);
  assert.ok(outPf.blockers.includes("OUT_OF_ALLOWED_REGION"));

  // 总开关默认关闭：拦截写操作
  const disabledRec = await store.executeGuiAction(
    grant.id,
    { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.85 } },
    true,
  );
  assert.equal(disabledRec.status, "blocked_disabled");

  await store.updateGuiSettings({ enabled: true });

  // T1 缺少 confirm=true 被拦截，有 confirm=true 正常完成
  const unconfirmed = await store.executeGuiAction(
    grant.id,
    { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.85 } },
    false,
  );
  assert.equal(unconfirmed.status, "blocked_confirm_required");
  const clicked = await store.executeGuiAction(
    grant.id,
    { kind: "click", point: { unit: "normalized", x: 0.5, y: 0.85 } },
    true,
  );
  assert.equal(clicked.status, "completed");

  // T4 危险热键与明文凭据永久硬阻断
  const t4 = await store.executeGuiAction(grant.id, {
    kind: "hotkey",
    key: "alt+f4",
  });
  assert.equal(t4.status, "blocked_t4");
  const cred = await store.executeGuiAction(grant.id, {
    kind: "type_text",
    text: "密码: secret123",
  });
  assert.equal(cred.status, "blocked_credential");

  // T2 经 approval.respond 批准完成
  const typePromise = store.executeGuiAction(grant.id, {
    kind: "type_text",
    text: "你好世界",
  });
  await store.refreshApprovals();
  const typeApproval = store
    .getSnapshot()
    .approvals.find((item) => item.toolName === "gui.type_text");
  assert.ok(typeApproval, "T2 type_text 应进入待审批收件箱");
  await store.respondApproval(typeApproval!.id, true);
  const typedReceipt = await typePromise;
  assert.equal(typedReceipt.status, "completed");
  assert.equal(typedReceipt.approvalStatus, "approved");

  // T3 经 approval.respond 拒绝收敛为 approval_rejected
  const submitPromise = store.executeGuiAction(grant.id, {
    kind: "submit_key",
    key: "enter",
  });
  await store.refreshApprovals();
  const submitApproval = store
    .getSnapshot()
    .approvals.find((item) => item.toolName === "gui.submit_key");
  assert.ok(submitApproval, "T3 submit_key 应进入待审批收件箱");
  await store.respondApproval(submitApproval!.id, false);
  const submitReceipt = await submitPromise;
  assert.equal(submitReceipt.status, "approval_rejected");
  assert.equal(submitReceipt.approvalStatus, "rejected");

  const receipts = await store.listGuiReceipts({ grantId: grant.id });
  assert.equal(receipts.length, 7);
  const audits = await store.listGuiAudits();
  assert.ok(audits.length >= 6);

  // 回归：gui.settings.update 校验整数与上下界，且 allowChatProposals 默认关闭可切换
  const initialGui = await store.getGui();
  assert.equal(initialGui.settings.allowChatProposals, false);
  assert.equal(initialGui.counters.chatProposalsQueued, 0);
  assert.equal(initialGui.counters.chatProposalsBlocked, 0);
  const enabledProposals = await store.updateGuiSettings({
    allowChatProposals: true,
  });
  assert.equal(enabledProposals.allowChatProposals, true);
  await store.updateGuiSettings({ allowChatProposals: false });
  await assert.rejects(store.updateGuiSettings({ maxActionsPerMinute: 0 }));
  await assert.rejects(store.updateGuiSettings({ maxActionsPerMinute: 12.5 }));
  await assert.rejects(store.updateGuiSettings({ approvalTimeoutMs: 1000 }));

  // 回归：gui.grant.update 支持写入与清空 observerBindingId
  const withObs = await store.updateGuiGrant(grant.id, {
    observerBindingId: "bind-01",
  });
  assert.equal(withObs.observerBindingId, "bind-01");
  const clearedObs = await store.updateGuiGrant(grant.id, {
    observerBindingId: null,
  });
  assert.equal(clearedObs.observerBindingId, undefined);

  // 回归：T1 区域外点击返回 OUT_OF_ALLOWED_REGION，hotkey 提交键与控制符抛错
  const outClick = await store.executeGuiAction(
    grant.id,
    { kind: "click", point: { unit: "normalized", x: 0.05, y: 0.05 } },
    true,
  );
  assert.equal(outClick.status, "failed");
  assert.equal(outClick.errorCode, "OUT_OF_ALLOWED_REGION");
  await assert.rejects(
    store.executeGuiAction(grant.id, { kind: "hotkey", key: "enter" }),
  );
  await assert.rejects(
    store.executeGuiAction(grant.id, { kind: "type_text", text: "a\nb" }),
  );

  // 回归：跨单位 preflight 真实换算（px 点位落在 normalized 区域外应报错）
  const crossUnitPf = await store.preflightGuiGrant(grant.id, {
    point: { unit: "pixels", x: 10, y: 10 },
  });
  assert.equal(crossUnitPf.inAllowedRegion, false);
  assert.ok(crossUnitPf.blockers.includes("OUT_OF_ALLOWED_REGION"));

  // 回归：等待 T2 审批期间触发急停应立即收敛为 blocked_paused 并清空待审批队列
  const pausedActionPromise = store.executeGuiAction(grant.id, {
    kind: "type_text",
    text: "等待急停",
  });
  await store.pauseExecution("单测急停");
  const pausedReceipt = await pausedActionPromise;
  assert.equal(pausedReceipt.status, "blocked_paused");
  await store.refreshApprovals();
  assert.equal(
    store
      .getSnapshot()
      .approvals.some((item) => item.toolName === "gui.type_text"),
    false,
  );
  // 急停期间 preflight 与 addGrant 必须拒收
  await assert.rejects(store.preflightGuiGrant(grant.id));
  await assert.rejects(
    store.addGuiGrant({
      label: "急停期新增",
      target: {
        hwnd: winList.windows[1]!.hwnd,
        pid: winList.windows[1]!.pid,
        processStartTime: winList.windows[1]!.processStartTime,
      },
      allowedActions: ["click"],
      allowedRegions: regions,
      confirm: true,
    }),
  );
  await store.resumeExecution();

  const removed = await store.removeGuiGrant(grant.id);
  assert.deepEqual(removed, { removed: true });
});

test("离线桩完整走通 QQ 窗口私聊 9 个 qqwin.* 接口与 confirm=true 门禁", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-qqwin");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  const initial = await store.getQqWin();
  assert.equal(initial.settings.enabled, false);
  assert.equal(initial.settings.focusMode, "queue_wait");
  assert.equal(initial.binding, null);

  const windows = await store.listQqWinWindows();
  assert.ok(windows.windows.length >= 1, "应返回示例 QQ 候选窗口");
  const targetWin = windows.windows[0]!;

  await assert.rejects(
    store.setQqWinBinding({
      label: "测试小号",
      target: {
        hwnd: targetWin.hwnd,
        pid: targetWin.pid,
        processStartTime: targetWin.processStartTime,
      },
      allowedPeerTitles: ["夜,太朦胧"],
    } as never),
  );

  const bound = await store.setQqWinBinding({
    label: "测试小号",
    target: {
      hwnd: targetWin.hwnd,
      pid: targetWin.pid,
      processStartTime: targetWin.processStartTime,
    },
    allowedPeerTitles: ["夜,太朦胧"],
    confirm: true,
  });
  assert.equal(bound.target.hwnd, targetWin.hwnd);

  await assert.rejects(
    store.updateQqWinSettings({ focusMode: "temporary_activate_restore" }),
  );
  const updated = await store.updateQqWinSettings({
    enabled: true,
    focusMode: "temporary_activate_restore",
    confirm: true,
  });
  assert.equal(updated.enabled, true);
  assert.equal(updated.focusMode, "temporary_activate_restore");

  const r1 = await store.pollQqWin();
  assert.equal(r1.status, "ignored_baseline");
  const r2 = await store.pollQqWin();
  assert.equal(r2.status, "ignored_unchanged");

  await assert.rejects(
    store.sendQqWinMessage({
      peerTitle: "夜,太朦胧",
      text: "晚上好",
    } as never),
  );
  const blockedPeer = await store.sendQqWinMessage({
    peerTitle: "陌生群",
    text: "晚上好",
    confirm: true,
  });
  assert.equal(blockedPeer.status, "ignored_peer_not_whitelisted");
  const sent = await store.sendQqWinMessage({
    peerTitle: "夜,太朦胧",
    text: "晚上好",
    confirm: true,
  });
  assert.equal(sent.status, "proactive_sent");
  const snapAfterSend = await store.getQqWin();
  assert.equal(snapAfterSend.counters.proactiveSent, 1);

  const exchanges = await store.listQqWinExchanges();
  assert.equal(exchanges.length, 4);
  const audits = await store.listQqWinAudits();
  assert.ok(audits.length >= 4);

  await assert.rejects(store.clearQqWinBinding(false as never));
  const cleared = await store.clearQqWinBinding(true);
  assert.deepEqual(cleared, { cleared: true });
});

test("离线桩支持书架与文学阅读 4 个 life.books.* 接口", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-books");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  const initial = await store.listBookshelf();
  assert.ok(initial.books.length >= 1);
  assert.ok(initial.booksDir.includes("Books"));

  await assert.rejects(store.importBook({ sourcePath: "D:\\Books\\bad.exe" }));
  const imported = await store.importBook({ sourcePath: "D:\\Books\\小王子.epub" });
  assert.equal(imported.format, "epub");
  assert.equal(imported.title, "小王子");

  const pinned = await store.updateBookState({
    relativePath: imported.relativePath,
    priority: true,
  });
  assert.equal(pinned.priority, true);

  const paused = await store.updateBookState({
    relativePath: imported.relativePath,
    paused: true,
  });
  assert.equal(paused.paused, true);
  assert.equal(paused.priority, false);

  await store.updateBookState({
    relativePath: imported.relativePath,
    paused: false,
  });
  const readResult = await store.readBookNow(imported.relativePath);
  assert.equal(readResult.activity?.kind, "read_book");
  assert.equal(readResult.activity?.status, "completed");

  const after = await store.listBookshelf();
  const updated = after.books.find((b) => b.relativePath === imported.relativePath);
  assert.ok(updated && updated.chunksRead === 1);
});

test("离线桩支持自主主题探索配置校验与 life.explore.run", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-explore");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  const initialLife = await store.getLife();
  assert.equal(initialLife.settings.webTopicExploreEnabled, false);
  assert.equal(initialLife.settings.maxTopicExplorationsPerDay, 3);

  await assert.rejects(
    store.updateLifeSettings({ maxTopicExplorationsPerDay: 11 }),
  );
  await assert.rejects(
    store.updateLifeSettings({ maxTopicExplorationsPerDay: -1 }),
  );

  const updated = await store.updateLifeSettings({
    webTopicExploreEnabled: true,
    maxTopicExplorationsPerDay: 5,
  });
  assert.equal(updated.webTopicExploreEnabled, true);
  assert.equal(updated.maxTopicExplorationsPerDay, 5);

  const runRes = await store.exploreTopicNow({
    topic: "古代天文历法",
    question: "为什么需要置闰",
  });
  assert.equal(runRes.activity?.kind, "explore_topic");
  assert.equal(runRes.activity?.status, "completed");
  assert.ok(runRes.activity?.outputFiles[0]?.startsWith("Collection/explore-"));
});

test("离线桩支持候选资料源推荐查询、批准入列表、忽略与重复裁决拒绝", async () => {
  const responder = createStandaloneMockResponder("D:/kotana-test-sources");
  const invoke = createStandaloneMockInvoke(responder);
  const transport = new TauriReadOnlyTransport({ invoke });
  const store = new KotanaStore(transport as never);

  const pending = await store.listSourceRecommendations("pending");
  assert.equal(pending.length, 1);
  const target = pending[0]!;

  const decided = await store.decideSourceRecommendation({
    id: target.id,
    decision: "approve",
    kind: "bookmark",
  });
  assert.equal(decided.recommendation.status, "approved");
  assert.equal(decided.addedToList, "bookmark");
  assert.ok(decided.settings.webBookmarkUrls?.includes(target.url));

  await assert.rejects(
    store.decideSourceRecommendation({ id: target.id, decision: "dismiss" }),
  );
  const afterPending = await store.listSourceRecommendations("pending");
  assert.equal(afterPending.length, 0);
});
