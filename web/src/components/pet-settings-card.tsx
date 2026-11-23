import { useEffect, useState, type ReactNode } from "react";
import type {
  PetDisplayMode,
  PetEnvironmentSettings,
  PetFontSettings,
  PetGlobalSettings,
  PetMotionSettings,
  PetProfileSettings,
  PetScreenCorner,
  PetSettings,
  PetVoiceSettings,
} from "../../../src/ports/pet-settings.js";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStore } from "@/lib/store-context";
import { useKotanaSnapshot } from "@/lib/store";

const DISPLAY_OPTIONS: readonly { value: PetDisplayMode; label: string }[] = [
  { value: "desktop", label: "仅桌面" },
  { value: "both", label: "桌面和浏览器" },
  { value: "web", label: "仅浏览器" },
  { value: "none", label: "都不显示" },
];

const CORNER_OPTIONS: readonly { value: PetScreenCorner; label: string }[] = [
  { value: "top-right", label: "右上角" },
  { value: "top-left", label: "左上角" },
  { value: "bottom-right", label: "右下角" },
  { value: "bottom-left", label: "左下角" },
];

const FONT_OPTIONS: readonly { value: string; label: string }[] = [
  { value: "candy", label: "软糖体（内置）" },
  { value: "yahei", label: "微软雅黑 / 苹方" },
  { value: "youyuan", label: "幼圆" },
  { value: "kaiti", label: "楷体" },
  { value: "simsun", label: "宋体" },
  { value: "comic", label: "漫画体" },
  { value: "system", label: "系统默认" },
];

/**
 * 桌宠配置表单。
 *
 * 只覆盖 dsh-pet 自己那份 `main-config.jsonc` 里和「外观 / 行为」有关的字段；
 * 对话模型、长期记忆、快捷键属于 Kotana 自己的概念，不放进这里。
 */
export function PetSettingsCard(): ReactNode {
  const store = useStore();
  const snapshot = useKotanaSnapshot(store);
  const saved = snapshot.petSettings;
  const [draft, setDraft] = useState<PetSettings | null>(saved);

  useEffect(() => {
    setDraft(saved);
  }, [saved]);

  const reload = (
    <Button
      size="sm"
      variant="outline"
      disabled={snapshot.petSettingsBusy}
      onClick={() => void store.loadPetSettings()}
    >
      读取配置
    </Button>
  );

  if (draft === null) {
    return (
      <section className="rounded-lg border border-border bg-card p-4">
        <h3 className="text-sm font-medium">桌宠配置</h3>
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
          {snapshot.petSettingsBusy ? "正在读取配置…" : "还没有读到配置。"}
        </p>
        <div className="mt-3">{reload}</div>
      </section>
    );
  }

  const pet = draft.pets[0];

  const patchPet = (changes: Partial<PetProfileSettings>) => {
    if (!pet) return;
    setDraft({ ...draft, pets: [{ ...pet, ...changes }, ...draft.pets.slice(1)] });
  };
  const patchGlobal = (changes: Partial<PetGlobalSettings>) => {
    setDraft({ ...draft, global: { ...draft.global, ...changes } });
  };
  const patchVoice = (changes: Partial<PetVoiceSettings>) => {
    setDraft({ ...draft, voice: { ...draft.voice, ...changes } });
  };
  const patchFont = (changes: Partial<PetFontSettings>) => {
    setDraft({ ...draft, font: { ...draft.font, ...changes } });
  };
  const patchMotion = (changes: Partial<PetMotionSettings>) => {
    setDraft({ ...draft, motion: { ...draft.motion, ...changes } });
  };
  const patchEnvironment = (changes: Partial<PetEnvironmentSettings>) => {
    setDraft({ ...draft, environment: { ...draft.environment, ...changes } });
  };

  return (
    <div className="space-y-4">
      {pet ? (
        <Card title="宠物外观" hint="改完点最下面的「保存」，重启桌宠后生效。">
          <Row label="名字">
            <Input value={pet.name} onChange={(event) => patchPet({ name: event.target.value })} />
          </Row>
          <Row label="大小（宽度 px）" hint="高度由它按 9/16 自动算。">
            <NumberInput value={pet.size} onChange={(size) => patchPet({ size })} />
          </Row>
          <Row label="显示位置">
            <Select
              value={pet.display}
              options={DISPLAY_OPTIONS}
              onChange={(value) => patchPet({ display: value })}
            />
          </Row>
          <Row label="贴着哪个角">
            <Select
              value={pet.corner}
              options={CORNER_OPTIONS}
              onChange={(value) => patchPet({ corner: value })}
            />
          </Row>
          <Row label="水平偏移 / 垂直偏移" hint="距所选角落的像素。">
            <div className="flex gap-2">
              <NumberInput value={pet.marginX} onChange={(marginX) => patchPet({ marginX })} />
              <NumberInput value={pet.marginY} onChange={(marginY) => patchPet({ marginY })} />
            </div>
          </Row>
          <ToggleGroup>
            <Toggle
              label="余额功能"
              checked={pet.balanceEnabled}
              onChange={(balanceEnabled) => patchPet({ balanceEnabled })}
            />
            <Toggle
              label="碎碎念"
              checked={pet.whisperEnabled}
              onChange={(whisperEnabled) => patchPet({ whisperEnabled })}
            />
            <Toggle
              label="工作状态联动"
              checked={pet.workStatusEnabled}
              onChange={(workStatusEnabled) => patchPet({ workStatusEnabled })}
            />
            <Toggle
              label="宠物固定（不自己乱走）"
              checked={pet.fixedEnabled}
              onChange={(fixedEnabled) => patchPet({ fixedEnabled })}
            />
          </ToggleGroup>
        </Card>
      ) : null}

      <Card title="全局开关" hint="所有宠物共用。">
        <ToggleGroup>
          <Toggle
            label="系统通知"
            checked={draft.global.notificationsEnabled}
            onChange={(notificationsEnabled) => patchGlobal({ notificationsEnabled })}
          />
          <Toggle
            label="前台聚焦时也提醒"
            checked={draft.global.notifyWhenFocused}
            onChange={(notifyWhenFocused) => patchGlobal({ notifyWhenFocused })}
          />
          <Toggle
            label="点击音效"
            checked={draft.global.clickSoundEnabled}
            onChange={(clickSoundEnabled) => patchGlobal({ clickSoundEnabled })}
          />
          <Toggle
            label="碎碎念配图"
            checked={draft.global.whisperImageEnabled}
            onChange={(whisperImageEnabled) => patchGlobal({ whisperImageEnabled })}
          />
          <Toggle
            label="对话配图"
            checked={draft.global.chatImageEnabled}
            onChange={(chatImageEnabled) => patchGlobal({ chatImageEnabled })}
          />
          <Toggle
            label="对话动作联动"
            checked={draft.global.chatAnimationEnabled}
            onChange={(chatAnimationEnabled) => patchGlobal({ chatAnimationEnabled })}
          />
          <Toggle
            label="锁定在当前屏幕"
            checked={draft.global.confineToScreen}
            onChange={(confineToScreen) => patchGlobal({ confineToScreen })}
          />
          <Toggle
            label="系统托盘"
            checked={draft.global.trayEnabled}
            onChange={(trayEnabled) => patchGlobal({ trayEnabled })}
          />
        </ToggleGroup>
      </Card>

      <Card title="语音播报" hint="它自己的语音是四类开关；音色由它的语音实现决定。">
        <ToggleGroup>
          <Toggle
            label="手动播报"
            checked={draft.voice.enabled}
            onChange={(enabled) => patchVoice({ enabled })}
          />
          <Toggle
            label="碎碎念播报"
            checked={draft.voice.whisperEnabled}
            onChange={(whisperEnabled) => patchVoice({ whisperEnabled })}
          />
          <Toggle
            label="待办播报"
            checked={draft.voice.todoEnabled}
            onChange={(todoEnabled) => patchVoice({ todoEnabled })}
          />
          <Toggle
            label="通知播报"
            checked={draft.voice.notifyEnabled}
            onChange={(notifyEnabled) => patchVoice({ notifyEnabled })}
          />
        </ToggleGroup>
        <Row label="音量（0–1）">
          <NumberInput
            value={draft.voice.volume}
            step={0.1}
            onChange={(volume) => patchVoice({ volume })}
          />
        </Row>
        <Row label="音色">
          <Input
            value={draft.voice.name}
            placeholder="留空用默认音色"
            onChange={(event) => patchVoice({ name: event.target.value })}
          />
        </Row>
      </Card>

      <Card title="气泡外观与动作" hint="字号 4–200；动作权重填 0–100。">
        <Row label="字体">
          <Select
            value={draft.font.family}
            options={FONT_OPTIONS}
            onChange={(family) => patchFont({ family })}
          />
        </Row>
        <Row label="字号（px）">
          <NumberInput value={draft.font.size} onChange={(size) => patchFont({ size })} />
        </Row>
        <ToggleGroup>
          <Toggle
            label="字号随宠物大小缩放"
            checked={draft.font.followPet}
            onChange={(followPet) => patchFont({ followPet })}
          />
        </ToggleGroup>
        <Row label="待机 / 转向 / 移动权重">
          <div className="flex gap-2">
            <NumberInput value={draft.motion.idle} onChange={(idle) => patchMotion({ idle })} />
            <NumberInput value={draft.motion.turn} onChange={(turn) => patchMotion({ turn })} />
            <NumberInput value={draft.motion.move} onChange={(move) => patchMotion({ move })} />
          </div>
        </Row>
      </Card>

      <Card title="环境与定位" hint="天气查哪座城市；留空表示自动定位。">
        <Row label="城市">
          <Input
            value={draft.environment.city}
            placeholder="例如：扬州"
            onChange={(event) => patchEnvironment({ city: event.target.value })}
          />
        </Row>
      </Card>

      <div className="flex items-center gap-2">
        <Button
          size="sm"
          disabled={snapshot.petSettingsBusy}
          onClick={() => void store.savePetSettings(draft)}
        >
          {snapshot.petSettingsBusy ? "保存中…" : "保存配置"}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setDraft(saved)}>
          撤销改动
        </Button>
      </div>
    </div>
  );
}

/** 一张卡片。 */
function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h3 className="text-sm font-medium">{title}</h3>
      {hint === undefined ? null : (
        <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">{hint}</p>
      )}
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

/** 一行「标签 + 控件」。 */
function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0">
        <span className="text-[13px] text-foreground">{label}</span>
        {hint === undefined ? null : (
          <p className="text-[12px] leading-4 text-muted-foreground">{hint}</p>
        )}
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

/** 一排开关。 */
function ToggleGroup({ children }: { children: ReactNode }) {
  return <div className="grid gap-2 sm:grid-cols-2">{children}</div>;
}

/** 单个开关。 */
function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[13px] text-foreground">
      <input
        type="checkbox"
        className="size-4 rounded border-border accent-[var(--primary)]"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      {label}
    </label>
  );
}

/** 数字输入：只在能解析成数字时才提交。 */
function NumberInput({
  value,
  step,
  onChange,
}: {
  value: number;
  step?: number;
  onChange: (value: number) => void;
}) {
  return (
    <Input
      type="number"
      className="w-24 text-right"
      step={step}
      value={String(value)}
      onChange={(event) => {
        const next = Number(event.target.value);
        if (Number.isFinite(next)) onChange(next);
      }}
    />
  );
}

/** 下拉选择。 */
function Select<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <select
      className="h-9 rounded-md border border-input bg-card px-2 text-sm text-foreground outline-none focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring/25"
      value={value}
      onChange={(event) => onChange(event.target.value as T)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
