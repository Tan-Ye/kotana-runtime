import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Camera, Check, Pencil, RotateCcw, Trash2, Upload, X } from "lucide-react";
import {
  DEFAULT_AVATAR_HD_SRC,
  DEFAULT_AVATAR_ID,
  DEFAULT_AVATAR_SRC,
  MAX_SAVED_AVATARS,
  resolveActiveAvatarSrc,
  type SavedAvatarRecord,
  type UiPreferencesSnapshot,
  type UiPreferencesStore,
} from "@/lib/ui-preferences";
import { formatShortDateTime } from "@/lib/format";
import { WhaleAvatar } from "./whale-avatar";

/**
 * 统一管家头像组件。
 *
 * 默认使用 Q 版大肥鱼头像，或用户选中的上传头像记录；
 * 图片加载异常时自动回退到自绘矢量 `WhaleAvatar`，不会出现破损图标。
 */
export function ButlerAvatar({
  prefs,
  hd = false,
  alt = "大肥鱼头像",
  className = "size-10 rounded-2xl",
  onClick,
  editableHint = false,
}: {
  prefs: Pick<UiPreferencesSnapshot, "activeAvatarId" | "savedAvatars">;
  hd?: boolean;
  alt?: string;
  className?: string;
  onClick?: () => void;
  /** 悬停时是否显示相机浮层提示可更换头像。 */
  editableHint?: boolean;
}) {
  const src = resolveActiveAvatarSrc(prefs, hd);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showFallback = failedSrc === src;

  const content = showFallback ? (
    <span className="grid size-full place-items-center bg-desk-teal-soft p-1.5">
      <WhaleAvatar className="size-full" />
    </span>
  ) : (
    <img
      src={src}
      alt={alt}
      onError={() => setFailedSrc(src)}
      className="size-full object-cover"
    />
  );

  if (!onClick) {
    return (
      <span
        className={`relative inline-block shrink-0 overflow-hidden bg-desk-surface ring-1 ring-desk-line ${className}`}
      >
        {content}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title="点击更换或管理管家头像"
      aria-label="更换或管理管家头像"
      className={`group relative inline-block shrink-0 overflow-hidden bg-desk-surface ring-1 ring-desk-line transition hover:ring-desk-teal ${className}`}
    >
      {content}
      {editableHint ? (
        <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100">
          <Camera className="size-4" aria-hidden="true" />
        </span>
      ) : null}
    </button>
  );
}

/**
 * 头像选择、上传修改、历史记录切换与删除弹窗。
 */
export function AvatarManagerModal({
  open,
  prefs,
  prefsStore,
  onClose,
}: {
  open: boolean;
  prefs: UiPreferencesSnapshot;
  prefsStore: UiPreferencesStore;
  onClose: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [defaultFailed, setDefaultFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    setEditingId(null);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setError("请选择 PNG、JPG、WebP 或 GIF 格式的图片文件。");
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setError("原图超过 15 MB，请选择较小的头像图片。");
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);

    try {
      const dataUrl = await normalizeAvatarImage(file);
      const saved = prefsStore.saveUploadedAvatar({
        name: file.name,
        dataUrl,
      });
      setNotice(`已保存并切换至头像「${saved.name}」`);
    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "头像处理失败，请换一张图片再试。",
      );
    } finally {
      setBusy(false);
    }
  }

  function handleSelect(id: string): void {
    setError(null);
    try {
      prefsStore.selectAvatar(id);
      setNotice(id === DEFAULT_AVATAR_ID ? "已恢复默认 Q 版头像" : "已切换头像");
    } catch (selectError) {
      setError(selectError instanceof Error ? selectError.message : "切换头像失败");
    }
  }

  function handleDelete(record: SavedAvatarRecord): void {
    setError(null);
    try {
      prefsStore.deleteAvatar(record.id);
      if (editingId === record.id) setEditingId(null);
      setNotice(`已删除头像记录「${record.name}」`);
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "删除头像失败");
    }
  }

  function startRename(record: SavedAvatarRecord): void {
    setEditingId(record.id);
    setEditingName(record.name);
    setError(null);
  }

  function commitRename(recordId: string): void {
    try {
      prefsStore.renameAvatar(recordId, editingName);
      setEditingId(null);
      setNotice("已更新头像名称");
    } catch (renameError) {
      setError(renameError instanceof Error ? renameError.message : "修改名称失败");
    }
  }

  const isDefaultActive = prefs.activeAvatarId === DEFAULT_AVATAR_ID;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="avatar-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border border-desk-line bg-desk-surface text-desk-ink shadow-2xl">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-desk-line px-5 py-3.5">
          <div>
            <h2 id="avatar-modal-title" className="text-[14px] font-semibold">
              管家头像管理
            </h2>
            <p className="mt-0.5 text-[12px] text-desk-muted">
              默认使用 Q 版大肥鱼头像，可上传自定义图片并随时从历史记录切换或删除
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭头像管理"
            className="grid size-8 place-items-center rounded-xl text-desk-muted transition-colors hover:bg-desk-surface-2 hover:text-desk-ink"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 主体 */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
          {prefs.storageError ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-desk-amber/40 bg-desk-amber-soft px-3.5 py-2.5 text-[12px] text-desk-amber">
              <span className="min-w-0 flex-1">{prefs.storageError}</span>
              <button
                type="button"
                onClick={() => {
                  prefsStore.resetCorruptedStorage();
                  setNotice("已重置修复本地外观存储");
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-desk-amber/40 bg-desk-surface px-2.5 py-1 text-[11.5px] font-semibold text-desk-amber hover:opacity-90"
              >
                <RotateCcw className="size-3" />
                重置修复
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="rounded-xl border border-desk-red/30 bg-desk-red-soft px-3.5 py-2 text-[12px] text-desk-red">
              {error}
            </div>
          ) : null}

          {notice ? (
            <div className="rounded-xl border border-desk-teal/30 bg-desk-teal-soft px-3.5 py-2 text-[12px] text-desk-teal">
              {notice}
            </div>
          ) : null}

          {/* 上传入口栏 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed border-desk-line-2 bg-desk-surface-2 px-4 py-3">
            <div className="min-w-0">
              <p className="text-[12.5px] font-semibold text-desk-ink">上传新头像</p>
              <p className="mt-0.5 text-[11.5px] text-desk-muted">
                支持 PNG / JPG / WebP / GIF，自动居中裁剪为高清方形并保存至本地记录（上限 {MAX_SAVED_AVATARS} 张）
              </p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={(event) => void handleFileChange(event)}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-desk-teal px-3.5 py-2 text-[12px] font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
            >
              <Upload className="size-3.5" aria-hidden="true" />
              {busy ? "处理中…" : "选择图片上传"}
            </button>
          </div>

          {/* 默认头像卡片 */}
          <div>
            <p className="mb-2 text-[12px] font-semibold text-desk-ink-2">默认头像</p>
            <div
              className={
                isDefaultActive
                  ? "flex items-center gap-3.5 rounded-2xl border-2 border-desk-teal bg-desk-teal-soft/40 p-3"
                  : "flex items-center gap-3.5 rounded-2xl border border-desk-line bg-desk-surface-2 p-3"
              }
            >
              <span className="size-14 shrink-0 overflow-hidden rounded-2xl border border-desk-line bg-desk-surface">
                {defaultFailed ? (
                  <span className="grid size-full place-items-center p-2">
                    <WhaleAvatar className="size-full" />
                  </span>
                ) : (
                  <img
                    src={DEFAULT_AVATAR_HD_SRC}
                    onError={(event) => {
                      if (event.currentTarget.src.endsWith(DEFAULT_AVATAR_SRC)) {
                        setDefaultFailed(true);
                      } else {
                        event.currentTarget.src = DEFAULT_AVATAR_SRC;
                      }
                    }}
                    alt="默认 Q 版大肥鱼头像"
                    className="size-full object-cover"
                  />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-semibold">Q 版大肥鱼（默认）</span>
                  {isDefaultActive ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-desk-teal px-2 py-0.5 text-[11px] font-semibold text-white">
                      <Check className="size-3" />
                      当前使用
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-[11.5px] text-desk-muted">
                  内置 DeepSeek 蓝鲸管家 Q 版形象，不可删除，随时可切回
                </p>
              </div>
              {!isDefaultActive ? (
                <button
                  type="button"
                  onClick={() => handleSelect(DEFAULT_AVATAR_ID)}
                  className="rounded-xl border border-desk-line bg-desk-surface px-3 py-1.5 text-[12px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
                >
                  使用默认
                </button>
              ) : null}
            </div>
          </div>

          {/* 历史上传记录 */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <p className="text-[12px] font-semibold text-desk-ink-2">
                已保存记录（{prefs.savedAvatars.length}/{MAX_SAVED_AVATARS}）
              </p>
              {prefs.savedAvatars.length > 0 ? (
                <span className="text-[11px] text-desk-muted">点击切换，删除后不可恢复</span>
              ) : null}
            </div>

            {prefs.savedAvatars.length === 0 ? (
              <div className="rounded-2xl border border-desk-line bg-desk-surface-2 px-4 py-6 text-center text-[12px] text-desk-muted">
                还没有上传过自定义头像记录。上传的图片会自动保存在这里，方便随时换回或删除。
              </div>
            ) : (
              <div className="space-y-2">
                {prefs.savedAvatars.map((record) => {
                  const active = prefs.activeAvatarId === record.id;
                  const isEditing = editingId === record.id;

                  return (
                    <div
                      key={record.id}
                      className={
                        active
                          ? "flex items-center gap-3 rounded-2xl border-2 border-desk-teal bg-desk-teal-soft/35 p-2.5"
                          : "flex items-center gap-3 rounded-2xl border border-desk-line bg-desk-surface p-2.5 transition hover:bg-desk-surface-2"
                      }
                    >
                      <button
                        type="button"
                        onClick={() => handleSelect(record.id)}
                        title={`切换为「${record.name}」`}
                        className="size-12 shrink-0 overflow-hidden rounded-xl border border-desk-line bg-desk-surface-2"
                      >
                        <img
                          src={record.dataUrl}
                          alt={record.name}
                          className="size-full object-cover"
                        />
                      </button>

                      <div className="min-w-0 flex-1">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={editingName}
                              maxLength={24}
                              onChange={(event) => setEditingName(event.target.value)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") commitRename(record.id);
                                if (event.key === "Escape") setEditingId(null);
                              }}
                              aria-label="头像名称"
                              className="w-full max-w-[200px] rounded-lg border border-desk-teal bg-desk-surface px-2 py-1 text-[12px] text-desk-ink outline-none"
                              autoFocus
                            />
                            <button
                              type="button"
                              onClick={() => commitRename(record.id)}
                              className="rounded-lg bg-desk-teal px-2.5 py-1 text-[11.5px] font-semibold text-white"
                            >
                              保存
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[12.5px] font-semibold">
                              {record.name}
                            </span>
                            {active ? (
                              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-desk-teal px-2 py-0.5 text-[10.5px] font-semibold text-white">
                                <Check className="size-2.5" />
                                当前使用
                              </span>
                            ) : null}
                          </div>
                        )}
                        <p className="mt-0.5 font-mono text-[11px] text-desk-muted">
                          保存于 {formatShortDateTime(record.createdAt)}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {!active ? (
                          <button
                            type="button"
                            onClick={() => handleSelect(record.id)}
                            className="rounded-xl border border-desk-line bg-desk-surface px-2.5 py-1 text-[11.5px] font-medium text-desk-ink-2 transition hover:border-desk-teal hover:text-desk-teal"
                          >
                            使用
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => startRename(record)}
                          title="重命名该头像记录"
                          aria-label={`重命名 ${record.name}`}
                          className="grid size-7 place-items-center rounded-lg border border-desk-line text-desk-muted transition hover:border-desk-teal hover:text-desk-teal"
                        >
                          <Pencil className="size-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(record)}
                          title="删除该头像记录"
                          aria-label={`删除 ${record.name}`}
                          className="grid size-7 place-items-center rounded-lg border border-desk-line text-desk-muted transition hover:border-desk-red hover:bg-desk-red-soft hover:text-desk-red"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* 底部 */}
        <div className="flex items-center justify-end border-t border-desk-line bg-desk-surface-2 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-desk-teal px-4 py-1.5 text-[12px] font-semibold text-white transition hover:opacity-90"
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 将用户上传的任意尺寸图片居中裁剪并压缩为 256×256 的 Data URL。
 *
 * 既保证圆角头像框里清晰不变形，又把单张体积稳定控制在约 15–40KB。
 */
async function normalizeAvatarImage(file: File): Promise<string> {
  const rawDataUrl = await readFileAsDataUrl(file);
  // 小体积动图 GIF 直接保留动态效果，不经 Canvas 拍平。
  if (file.type === "image/gif" && rawDataUrl.length <= 240_000) {
    return rawDataUrl;
  }

  const image = await loadHtmlImage(rawDataUrl);
  const targetSize = 256;
  const canvas = document.createElement("canvas");
  canvas.width = targetSize;
  canvas.height = targetSize;
  const ctx = canvas.getContext("2d");

  if (!ctx) {
    return rawDataUrl;
  }

  const side = Math.min(image.naturalWidth || image.width, image.naturalHeight || image.height);
  const sx = Math.max(0, ((image.naturalWidth || image.width) - side) / 2);
  const sy = Math.max(0, ((image.naturalHeight || image.height) - side) / 2);

  // 透明 PNG 铺一层柔和浅底，防止转 JPEG 时透明区域变黑；也可优先输出 webp。
  ctx.fillStyle = "#eef3ff";
  ctx.fillRect(0, 0, targetSize, targetSize);
  ctx.drawImage(image, sx, sy, side, side, 0, 0, targetSize, targetSize);

  const webp = canvas.toDataURL("image/webp", 0.88);
  if (webp.startsWith("data:image/webp") && webp.length <= 320_000) {
    return webp;
  }
  return canvas.toDataURL("image/jpeg", 0.86);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("读取图片文件失败。"));
      }
    };
    reader.onerror = () => reject(new Error("读取图片文件失败。"));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("无法解码所选图片，请确认文件未损坏。"));
    img.src = src;
  });
}
