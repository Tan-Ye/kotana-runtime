//! 桌宠动作状态机与槽位权重抽取（从原前端 `state-machine.ts` 完整迁入 Rust）。

use crate::skins::{ActionItem, SkinCatalogItem};

/// Kotana 工作状态枚举。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkState {
    Idle,
    Busy,
    Waiting,
    Error,
    Sleep,
}

impl WorkState {
    pub fn from_wire(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "busy" => Self::Busy,
            "waiting" => Self::Waiting,
            "error" => Self::Error,
            "sleep" => Self::Sleep,
            _ => Self::Idle,
        }
    }

    pub fn as_slot(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Busy => "busy",
            Self::Waiting => "waiting",
            Self::Error => "error",
            Self::Sleep => "sleep",
        }
    }
}

/// 瞬态动作槽位。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransientSlot {
    Notify,
    Click,
    Turn,
    Casual,
}

impl TransientSlot {
    pub fn as_slot(self) -> &'static str {
        match self {
            Self::Notify => "notify",
            Self::Click => "click",
            Self::Turn => "turn",
            Self::Casual => "casual",
        }
    }

    pub fn as_reason(self) -> PlaybackReason {
        match self {
            Self::Notify => PlaybackReason::Notify,
            Self::Click => PlaybackReason::Click,
            Self::Turn => PlaybackReason::Turn,
            Self::Casual => PlaybackReason::Casual,
        }
    }
}

/// 动作驱动来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaybackReason {
    Drag,
    Manual,
    Notify,
    Work,
    Turn,
    Walk,
    Sleep,
    Casual,
    Click,
    Idle,
}

/// 状态机输出的单次播放指令。
#[derive(Debug, Clone, PartialEq)]
pub struct PlaybackChoice {
    pub action: ActionItem,
    pub loop_play: bool,
    pub one_shot: bool,
    pub reason: PlaybackReason,
}

/// 宿主手动指定动作指令。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ManualAction {
    pub action_id: String,
    pub loop_play: Option<bool>,
}

/// 状态机决策输入快照。
pub struct StateSnapshot<'a> {
    pub skin: &'a SkinCatalogItem,
    pub dragging: bool,
    pub work_state: WorkState,
    pub walking: bool,
    pub auto_sleeping: bool,
    pub manual_action: Option<&'a ManualAction>,
    pub transient_slot: Option<TransientSlot>,
    pub last_action_id: Option<&'a str>,
}

/// 按槽位解析动作列表；槽位缺失时自动回退 `idle`，再缺失回退首个可用动作。
pub fn resolve_slot_actions<'a>(skin: &'a SkinCatalogItem, slot: &str) -> Vec<&'a ActionItem> {
    skin.resolve_slot_actions(slot)
}

/// 按权重从候选动作中抽取一项，尽量避免连续重复同一动作。
pub fn pick_weighted_action<'a>(
    candidates: &[&'a ActionItem],
    last_action_id: Option<&str>,
    rng: f64,
) -> Option<&'a ActionItem> {
    if candidates.is_empty() {
        return None;
    }
    if candidates.len() == 1 {
        return Some(candidates[0]);
    }

    let pool: Vec<&'a ActionItem> = match last_action_id {
        Some(last) => {
            let filtered: Vec<&'a ActionItem> = candidates
                .iter()
                .copied()
                .filter(|item| item.id != last)
                .collect();
            if filtered.is_empty() {
                candidates.to_vec()
            } else {
                filtered
            }
        }
        None => candidates.to_vec(),
    };

    let total_weight: f64 = pool.iter().map(|item| item.weight.max(1) as f64).sum();
    let r = if rng.is_finite() {
        rng.clamp(0.0, 0.999_999_9)
    } else {
        0.0
    };
    let mut ticket = r * total_weight;
    for item in &pool {
        ticket -= item.weight.max(1) as f64;
        if ticket <= 0.0 {
            return Some(*item);
        }
    }
    pool.last().copied()
}

/// 计算当前最优先的播放动作。
///
/// 优先级：`drag` > `manual` > `transient(notify/click/turn/casual)` > `work` > `walk` > `sleep` > `idle`。
pub fn decide_playback(snapshot: &StateSnapshot<'_>, rng: f64) -> Option<PlaybackChoice> {
    let skin = snapshot.skin;

    if snapshot.dragging {
        let candidates = resolve_slot_actions(skin, "drag");
        if let Some(action) = pick_weighted_action(&candidates, snapshot.last_action_id, rng) {
            return Some(PlaybackChoice {
                action: action.clone(),
                loop_play: true,
                one_shot: false,
                reason: PlaybackReason::Drag,
            });
        }
    }

    if let Some(manual) = snapshot.manual_action {
        let found = skin
            .actions
            .iter()
            .find(|a| a.id == manual.action_id)
            .or_else(|| skin.actions.iter().find(|a| a.label == manual.action_id));
        if let Some(action) = found {
            let loop_play = manual.loop_play.unwrap_or(action.loop_play);
            return Some(PlaybackChoice {
                action: action.clone(),
                loop_play,
                one_shot: !loop_play,
                reason: PlaybackReason::Manual,
            });
        }
    }

    if let Some(transient) = snapshot.transient_slot {
        let candidates = resolve_slot_actions(skin, transient.as_slot());
        if let Some(action) = pick_weighted_action(&candidates, snapshot.last_action_id, rng) {
            return Some(PlaybackChoice {
                action: action.clone(),
                loop_play: false,
                one_shot: true,
                reason: transient.as_reason(),
            });
        }
    }

    if snapshot.work_state != WorkState::Idle {
        let candidates = resolve_slot_actions(skin, snapshot.work_state.as_slot());
        if let Some(action) = pick_weighted_action(&candidates, snapshot.last_action_id, rng) {
            let one_shot = snapshot.work_state == WorkState::Error;
            return Some(PlaybackChoice {
                action: action.clone(),
                loop_play: !one_shot,
                one_shot,
                reason: PlaybackReason::Work,
            });
        }
    }

    if snapshot.walking {
        let candidates = resolve_slot_actions(skin, "walk");
        if let Some(action) = pick_weighted_action(&candidates, snapshot.last_action_id, rng) {
            return Some(PlaybackChoice {
                action: action.clone(),
                loop_play: true,
                one_shot: false,
                reason: PlaybackReason::Walk,
            });
        }
    }

    if snapshot.auto_sleeping {
        let candidates = resolve_slot_actions(skin, "sleep");
        if let Some(action) = pick_weighted_action(&candidates, snapshot.last_action_id, rng) {
            return Some(PlaybackChoice {
                action: action.clone(),
                loop_play: true,
                one_shot: false,
                reason: PlaybackReason::Sleep,
            });
        }
    }

    let idle_candidates = resolve_slot_actions(skin, "idle");
    let idle = pick_weighted_action(&idle_candidates, snapshot.last_action_id, rng)?;
    Some(PlaybackChoice {
        action: idle.clone(),
        loop_play: true,
        one_shot: false,
        reason: PlaybackReason::Idle,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::skins::{BaseSize, BubbleTheme, HitBoxRatio, MediaType};
    use std::collections::BTreeMap;

    fn make_action(id: &str, slot: &str, loop_play: bool) -> ActionItem {
        ActionItem {
            id: id.to_string(),
            label: id.to_string(),
            category: slot.to_string(),
            slot: Some(slot.to_string()),
            file: format!("webm/{id}.webm"),
            media_type: MediaType::Webm,
            loop_play,
            no_mirror: false,
            weight: 1,
            sheet: None,
        }
    }

    fn minimal_skin() -> SkinCatalogItem {
        let mut slots = BTreeMap::new();
        slots.insert("idle".to_string(), vec!["待机".to_string()]);
        SkinCatalogItem {
            id: "claude".to_string(),
            name: "Claude".to_string(),
            provider: Some("anthropic".to_string()),
            author: None,
            license: None,
            preview: None,
            base_size: BaseSize::default(),
            hit_box: HitBoxRatio::default(),
            bubble_theme: BubbleTheme::default(),
            slots,
            categories: BTreeMap::new(),
            actions: vec![make_action("待机", "idle", true)],
            memes: Vec::new(),
            dir: std::path::PathBuf::new(),
        }
    }

    fn rich_skin() -> SkinCatalogItem {
        let mut slots = BTreeMap::new();
        for (slot, id) in [
            ("idle", "待机"),
            ("busy", "写代码"),
            ("drag", "悬空"),
            ("notify", "雀跃"),
            ("walk", "螃蟹走路"),
            ("turn", "东张西望"),
            ("sleep", "睡觉-循环"),
        ] {
            slots.insert(slot.to_string(), vec![id.to_string()]);
        }
        SkinCatalogItem {
            id: "deepseek".to_string(),
            name: "大肥鱼".to_string(),
            provider: Some("deepseek".to_string()),
            author: None,
            license: None,
            preview: None,
            base_size: BaseSize {
                width: 462,
                height: 260,
            },
            hit_box: HitBoxRatio::default(),
            bubble_theme: BubbleTheme::default(),
            slots,
            categories: BTreeMap::new(),
            actions: vec![
                make_action("待机", "idle", true),
                make_action("写代码", "busy", true),
                make_action("悬空", "drag", true),
                make_action("雀跃", "notify", false),
                make_action("螃蟹走路", "walk", true),
                make_action("东张西望", "turn", false),
                make_action("睡觉-循环", "sleep", true),
            ],
            memes: Vec::new(),
            dir: std::path::PathBuf::new(),
        }
    }

    #[test]
    fn missing_slots_fall_back_to_idle() {
        let skin = minimal_skin();
        let choice = decide_playback(
            &StateSnapshot {
                skin: &skin,
                dragging: false,
                work_state: WorkState::Busy,
                walking: true,
                auto_sleeping: true,
                manual_action: None,
                transient_slot: None,
                last_action_id: None,
            },
            0.0,
        )
        .unwrap();
        assert_eq!(choice.action.id, "待机");
    }

    #[test]
    fn respects_full_priority_order() {
        let skin = rich_skin();
        let manual = ManualAction {
            action_id: "雀跃".to_string(),
            loop_play: Some(false),
        };

        // drag > manual > transient > work > walk > sleep > idle
        assert_eq!(
            decide_playback(
                &StateSnapshot {
                    skin: &skin,
                    dragging: true,
                    work_state: WorkState::Busy,
                    walking: true,
                    auto_sleeping: true,
                    manual_action: Some(&manual),
                    transient_slot: Some(TransientSlot::Notify),
                    last_action_id: None,
                },
                0.0,
            )
            .unwrap()
            .reason,
            PlaybackReason::Drag
        );

        assert_eq!(
            decide_playback(
                &StateSnapshot {
                    skin: &skin,
                    dragging: false,
                    work_state: WorkState::Busy,
                    walking: true,
                    auto_sleeping: true,
                    manual_action: Some(&manual),
                    transient_slot: Some(TransientSlot::Turn),
                    last_action_id: None,
                },
                0.0,
            )
            .unwrap()
            .reason,
            PlaybackReason::Manual
        );

        assert_eq!(
            decide_playback(
                &StateSnapshot {
                    skin: &skin,
                    dragging: false,
                    work_state: WorkState::Idle,
                    walking: true,
                    auto_sleeping: true,
                    manual_action: None,
                    transient_slot: Some(TransientSlot::Turn),
                    last_action_id: None,
                },
                0.0,
            )
            .unwrap()
            .reason,
            PlaybackReason::Turn
        );

        assert_eq!(
            decide_playback(
                &StateSnapshot {
                    skin: &skin,
                    dragging: false,
                    work_state: WorkState::Busy,
                    walking: true,
                    auto_sleeping: true,
                    manual_action: None,
                    transient_slot: None,
                    last_action_id: None,
                },
                0.0,
            )
            .unwrap()
            .reason,
            PlaybackReason::Work
        );

        assert_eq!(
            decide_playback(
                &StateSnapshot {
                    skin: &skin,
                    dragging: false,
                    work_state: WorkState::Idle,
                    walking: true,
                    auto_sleeping: true,
                    manual_action: None,
                    transient_slot: None,
                    last_action_id: None,
                },
                0.0,
            )
            .unwrap()
            .reason,
            PlaybackReason::Walk
        );

        assert_eq!(
            decide_playback(
                &StateSnapshot {
                    skin: &skin,
                    dragging: false,
                    work_state: WorkState::Idle,
                    walking: false,
                    auto_sleeping: true,
                    manual_action: None,
                    transient_slot: None,
                    last_action_id: None,
                },
                0.0,
            )
            .unwrap()
            .reason,
            PlaybackReason::Sleep
        );
    }
}
