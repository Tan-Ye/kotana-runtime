import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_AVATAR_HD_SRC,
  DEFAULT_AVATAR_ID,
  DEFAULT_AVATAR_SRC,
  UI_PREFERENCES_STORAGE_KEY,
  UiPreferencesStore,
  resolveActiveAvatarSrc,
  type KeyValueStorage,
} from "../web/src/lib/ui-preferences.ts";
import {
  VIEW_TITLES,
  isViewEnabled,
  sanitizeNavTarget,
  visibleSystemTabs,
} from "../web/src/lib/views.ts";

class MemoryStorage implements KeyValueStorage {
  private readonly map = new Map<string, string>();

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }
}

test("对话入口标题文案统一为 chat", () => {
  assert.equal(VIEW_TITLES.chat, "chat");
});

test("默认日常交流层放行 chat / 生活与近况 / 工单 / 记忆与人格 / 设置，开发者层放行全部", () => {
  assert.equal(isViewEnabled("chat"), true);
  assert.equal(isViewEnabled("life"), true);
  assert.equal(isViewEnabled("orders"), true);
  assert.equal(isViewEnabled("memory"), true);
  assert.equal(isViewEnabled("system"), true);
  assert.equal(isViewEnabled("observer"), false);
  assert.equal(isViewEnabled("overview"), false);
  assert.equal(isViewEnabled("automation"), false);
  assert.equal(isViewEnabled("runtime"), false);

  assert.equal(isViewEnabled("observer", "developer"), true);
  assert.equal(isViewEnabled("overview", "developer"), true);
  assert.equal(isViewEnabled("automation", "developer"), true);
  assert.equal(isViewEnabled("runtime", "developer"), true);

  assert.deepEqual(
    visibleSystemTabs().map((item) => item.value),
    ["settings"],
  );
  assert.deepEqual(
    visibleSystemTabs("developer").map((item) => item.value),
    ["settings", "usage", "data", "doctor"],
  );

  assert.deepEqual(sanitizeNavTarget({ view: "overview" }), { view: "chat" });
  assert.deepEqual(sanitizeNavTarget({ view: "observer" }), { view: "chat" });
  assert.deepEqual(
    sanitizeNavTarget({ view: "observer", tab: "growth" }, "developer"),
    { view: "observer", tab: "growth" },
  );
  assert.deepEqual(
    sanitizeNavTarget({ view: "automation", tab: "agents" }),
    { view: "chat" },
  );
  assert.deepEqual(
    sanitizeNavTarget({ view: "runtime", tab: "software" }),
    { view: "chat" },
  );
  assert.deepEqual(
    sanitizeNavTarget({ view: "system", tab: "usage" }),
    { view: "system", tab: "settings" },
  );
  assert.deepEqual(
    sanitizeNavTarget({ view: "system", tab: "usage" }, "developer"),
    { view: "system", tab: "usage" },
  );
  assert.deepEqual(
    sanitizeNavTarget({ view: "system", tab: "data" }),
    { view: "system", tab: "settings" },
  );
  assert.deepEqual(
    sanitizeNavTarget({ view: "system", tab: "doctor" }),
    { view: "system", tab: "settings" },
  );
});

test("视角层切换可持久化，并兼容不含 layer 字段的旧偏好 JSON", () => {
  const storage = new MemoryStorage();
  storage.setItem(
    UI_PREFERENCES_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: 1,
      theme: "sage",
      activeAvatarId: DEFAULT_AVATAR_ID,
      savedAvatars: [],
      inspectorOpen: true,
    }),
  );

  const loaded = new UiPreferencesStore(storage);
  assert.equal(loaded.getSnapshot().layer, "daily");
  assert.equal(loaded.getSnapshot().theme, "sage");

  loaded.setLayer("developer");
  const reloaded = new UiPreferencesStore(storage);
  assert.equal(reloaded.getSnapshot().layer, "developer");
});

test("默认使用 Q 版头像，支持上传保存记录、切换、重命名与删除回退", () => {
  const storage = new MemoryStorage();
  const store = new UiPreferencesStore(storage);

  assert.equal(store.getSnapshot().activeAvatarId, DEFAULT_AVATAR_ID);
  assert.equal(store.getSnapshot().theme, "porcelain");
  assert.equal(resolveActiveAvatarSrc(store.getSnapshot()), DEFAULT_AVATAR_SRC);
  assert.equal(
    resolveActiveAvatarSrc(store.getSnapshot(), true),
    DEFAULT_AVATAR_HD_SRC,
  );

  // 上传第一张自定义头像并自动选中
  const first = store.saveUploadedAvatar({
    name: "my-whale.png",
    dataUrl: "data:image/png;base64,AAAA",
  });
  assert.equal(first.name, "my-whale");
  assert.equal(store.getSnapshot().activeAvatarId, first.id);
  assert.equal(store.getSnapshot().savedAvatars.length, 1);
  assert.equal(
    resolveActiveAvatarSrc(store.getSnapshot()),
    "data:image/png;base64,AAAA",
  );

  // 上传第二张头像，保留两条记录
  const second = store.saveUploadedAvatar({
    name: "second.webp",
    dataUrl: "data:image/webp;base64,BBBB",
  });
  assert.equal(store.getSnapshot().savedAvatars.length, 2);
  assert.equal(store.getSnapshot().activeAvatarId, second.id);

  // 相同图片内容重复上传时自动去重而不堆积
  const deduped = store.saveUploadedAvatar({
    name: "renamed-first.png",
    dataUrl: "data:image/png;base64,AAAA",
  });
  assert.equal(deduped.id, first.id);
  assert.equal(store.getSnapshot().savedAvatars.length, 2);
  assert.equal(store.getSnapshot().savedAvatars[0]?.name, "renamed-first");

  // 支持重命名历史记录与切换主题并持久化
  store.renameAvatar(second.id, "夜班蓝鲸");
  store.setTheme("abyss");

  // 重新实例化后从持久化 JSON 完整恢复
  const reloaded = new UiPreferencesStore(storage);
  assert.equal(reloaded.getSnapshot().theme, "abyss");
  assert.equal(reloaded.getSnapshot().activeAvatarId, first.id);
  assert.equal(reloaded.getSnapshot().savedAvatars.length, 2);
  assert.equal(
    reloaded.getSnapshot().savedAvatars.find((item) => item.id === second.id)?.name,
    "夜班蓝鲸",
  );

  // 删除当前正在使用的头像时自动回退到默认 Q 版头像
  reloaded.deleteAvatar(first.id);
  assert.equal(reloaded.getSnapshot().activeAvatarId, DEFAULT_AVATAR_ID);
  assert.equal(reloaded.getSnapshot().savedAvatars.length, 1);
  assert.equal(resolveActiveAvatarSrc(reloaded.getSnapshot()), DEFAULT_AVATAR_SRC);

  // 默认头像不可删除
  assert.throws(() => reloaded.deleteAvatar(DEFAULT_AVATAR_ID), /默认头像不可删除/u);
});

test("本地存储 JSON 损坏时不静默吞掉错误，支持显式重置修复", () => {
  const storage = new MemoryStorage();
  storage.setItem(UI_PREFERENCES_STORAGE_KEY, "{bad-json");

  const store = new UiPreferencesStore(storage);
  assert.ok(store.getSnapshot().storageError);
  assert.match(store.getSnapshot().storageError ?? "", /损坏/u);
  assert.equal(store.getSnapshot().activeAvatarId, DEFAULT_AVATAR_ID);

  store.resetCorruptedStorage();
  assert.equal(store.getSnapshot().storageError, null);

  const afterReset = new UiPreferencesStore(storage);
  assert.equal(afterReset.getSnapshot().storageError, null);
});
