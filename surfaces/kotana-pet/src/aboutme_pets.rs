//! `hunmer/aboutme-pets` 上游皮肤包独立接入适配器。
//!
//! 职责：
//! - 直接读取上游 `pets/<id>/manifest.json`（及可选 `actions.json`）；
//! - 仅收录本地实际存在的 `spritesheet/*.webp` 文件（支持仅拉取核心动作包）；
//! - 从 `regions`（`head` / `body`）并集自动计算精准 `HitBoxRatio`；
//! - 按 `idleAnimationId` / `movement` 及中文动作关键词自动映射到 Kotana 标准槽位。

use crate::skins::{
    BaseSize, BubbleTheme, HitBoxRatio, MediaType, SkinCatalogItem, SpritesheetSpec, ActionItem,
};
use serde::Deserialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawManifest {
    id: Option<String>,
    name: Option<String>,
    canvas_width: Option<u32>,
    canvas_height: Option<u32>,
    idle_animation_id: Option<String>,
    #[serde(default)]
    animations: Vec<RawAnimation>,
    movement: Option<RawMovement>,
    #[serde(default)]
    regions: Vec<RawRegion>,
    metadata: Option<RawMetadata>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawActionsFile {
    #[serde(default)]
    animations: Vec<RawAnimation>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawAnimation {
    id: Option<String>,
    name: Option<String>,
    category: Option<String>,
    sources: Option<RawSources>,
    spritesheet: Option<RawSpritesheet>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSources {
    webp: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSpritesheet {
    frame_width: u32,
    frame_height: u32,
    columns: u32,
    rows: u32,
    frame_count: u32,
    #[serde(default = "default_fps")]
    fps: f32,
}

fn default_fps() -> f32 {
    12.0
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMovement {
    left_animation_id: Option<String>,
    right_animation_id: Option<String>,
    drag_animation_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRegion {
    id: Option<String>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    #[serde(default = "default_true")]
    enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMetadata {
    code_license: Option<String>,
    asset_license: Option<String>,
}

/// 加载单个 `aboutme-pets` 角色目录，转换为标准 `SkinCatalogItem`。
pub fn load_aboutme_pet_dir(pet_dir: &Path) -> Result<Option<SkinCatalogItem>, String> {
    let manifest_path = pet_dir.join("manifest.json");
    if !manifest_path.is_file() {
        return Ok(None);
    }

    let raw_text = fs::read_to_string(&manifest_path)
        .map_err(|err| format!("读取 {} 失败：{err}", manifest_path.display()))?;
    let manifest: RawManifest = serde_json::from_str(&raw_text)
        .map_err(|err| format!("解析 {} 失败：{err}", manifest_path.display()))?;

    let folder_name = pet_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("pet")
        .to_string();
    let id = manifest
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&folder_name)
        .to_string();
    let name = manifest
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&id)
        .to_string();

    // 合并 manifest.json 与可选 actions.json 中的全部动作定义
    let mut merged_anims = manifest.animations.clone();
    let actions_path = pet_dir.join("actions.json");
    if actions_path.is_file() {
        if let Ok(actions_text) = fs::read_to_string(&actions_path) {
            if let Ok(actions_file) = serde_json::from_str::<RawActionsFile>(&actions_text) {
                let mut seen_files: HashSet<String> = merged_anims
                    .iter()
                    .filter_map(|a| a.sources.as_ref()?.webp.clone())
                    .collect();
                for anim in actions_file.animations {
                    if let Some(webp) = anim.sources.as_ref().and_then(|s| s.webp.as_ref()) {
                        if seen_files.insert(webp.clone()) {
                            merged_anims.push(anim);
                        }
                    }
                }
            }
        }
    }

    let mut actions: Vec<ActionItem> = Vec::new();
    let mut categories: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut name_to_id: HashMap<String, String> = HashMap::new();

    for raw in merged_anims {
        let Some(rel_webp) = raw
            .sources
            .as_ref()
            .and_then(|s| s.webp.as_deref())
            .map(|s| s.trim().replace('\\', "/"))
            .filter(|s| !s.is_empty() && !s.contains(".."))
        else {
            continue;
        };
        if !pet_dir.join(&rel_webp).is_file() {
            continue;
        }
        let Some(raw_sheet) = raw.spritesheet else {
            continue;
        };
        if raw_sheet.frame_width == 0
            || raw_sheet.frame_height == 0
            || raw_sheet.columns == 0
            || raw_sheet.rows == 0
            || raw_sheet.frame_count == 0
        {
            continue;
        }

        let base_id = raw
            .id
            .as_deref()
            .or(raw.name.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("action");
        let label = raw
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(base_id)
            .to_string();
        let category = raw
            .category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("extra")
            .to_string();

        let action_id = allocate_unique_id(base_id, &mut used_ids);
        let sheet = SpritesheetSpec {
            frame_width: raw_sheet.frame_width,
            frame_height: raw_sheet.frame_height,
            columns: raw_sheet.columns,
            rows: raw_sheet.rows,
            frame_count: raw_sheet.frame_count,
            fps: if raw_sheet.fps.is_finite() && raw_sheet.fps > 0.0 {
                raw_sheet.fps
            } else {
                12.0
            },
        };
        let loop_play = matches!(
            category.as_str(),
            "待机" | "移动" | "拖拽" | "睡眠" | "idle" | "walk" | "drag" | "sleep"
        );

        name_to_id.entry(label.clone()).or_insert_with(|| action_id.clone());
        categories
            .entry(category.clone())
            .or_default()
            .push(action_id.clone());
        actions.push(ActionItem {
            id: action_id,
            label,
            category,
            slot: None,
            file: rel_webp,
            media_type: MediaType::Spritesheet,
            loop_play,
            no_mirror: false,
            weight: 1,
            sheet: Some(sheet),
        });
    }

    if actions.is_empty() {
        return Err(format!(
            "aboutme-pets 目录 {} 中没有找到任何已下载的 WebP 精灵表，已跳过",
            pet_dir.display()
        ));
    }

    // 槽位自动映射
    let mut slots: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let push_slot = |slots: &mut BTreeMap<String, Vec<String>>, slot: &str, id: &str| {
        let bucket = slots.entry(slot.to_string()).or_default();
        if !bucket.iter().any(|existing| existing == id) {
            bucket.push(id.to_string());
        }
    };

    if let Some(idle_ref) = manifest.idle_animation_id.as_deref() {
        if let Some(found) = name_to_id.get(idle_ref) {
            push_slot(&mut slots, "idle", found);
        }
    }
    if let Some(mv) = &manifest.movement {
        for walk_ref in [mv.left_animation_id.as_deref(), mv.right_animation_id.as_deref()]
            .into_iter()
            .flatten()
        {
            if let Some(found) = name_to_id.get(walk_ref) {
                push_slot(&mut slots, "walk", found);
            }
        }
        if let Some(drag_ref) = mv.drag_animation_id.as_deref() {
            if let Some(found) = name_to_id.get(drag_ref) {
                push_slot(&mut slots, "drag", found);
            }
        }
    }

    for action in &actions {
        let label = action.label.as_str();
        let cat = action.category.as_str();
        if cat == "待机" || label.contains("待机") {
            push_slot(&mut slots, "idle", &action.id);
        } else if cat == "拖拽" || label.contains("拖拽") {
            push_slot(&mut slots, "drag", &action.id);
        } else if cat == "移动" || label.contains("走路") || label.contains("踏步") || label.contains("奔跑") {
            push_slot(&mut slots, "walk", &action.id);
        } else if cat == "转向" || label.contains("东张西望") || label.contains("转向") {
            push_slot(&mut slots, "turn", &action.id);
        } else if cat == "睡眠" || label.contains("睡觉") || label.contains("打瞌睡") || label.contains("沉眠") {
            push_slot(&mut slots, "sleep", &action.id);
        } else if cat == "点击" || label.contains("点击回应") {
            push_slot(&mut slots, "click", &action.id);
        } else if label.contains("叹气") || label.contains("失败") || label.contains("哭") {
            push_slot(&mut slots, "error", &action.id);
        } else if label.contains("踱步") || label.contains("张望") {
            push_slot(&mut slots, "waiting", &action.id);
        } else if label.contains("工作状态") || label.contains("思考") || label.contains("写代码") {
            push_slot(&mut slots, "busy", &action.id);
        } else if label.contains("碎碎念") || label.contains("雀跃") || label.contains("庆祝") {
            push_slot(&mut slots, "notify", &action.id);
        } else if matches!(cat, "小动作" | "玩耍" | "吃什么" | "时节" | "日常起居" | "才艺表演" | "娱乐休闲") {
            push_slot(&mut slots, "casual", &action.id);
        }
    }

    if slots.get("idle").map_or(true, Vec::is_empty) {
        slots.insert("idle".to_string(), vec![actions[0].id.clone()]);
    }

    let cw = manifest.canvas_width.unwrap_or(640).max(1);
    let ch = manifest.canvas_height.unwrap_or(360).max(1);
    let base_w = 462u32;
    let base_h = ((base_w as f64 * ch as f64) / cw as f64).round().max(120.0) as u32;

    let hit_box = compute_hit_box_from_regions(&manifest.regions);
    let provider = infer_provider(&folder_name, &id);
    let bubble_theme = theme_for_provider(provider.as_deref());
    let preview = if pet_dir.join("avatar.webp").is_file() {
        Some("avatar.webp".to_string())
    } else {
        None
    };

    let license = manifest
        .metadata
        .as_ref()
        .and_then(|m| m.asset_license.clone().or_else(|| m.code_license.clone()))
        .or_else(|| Some("素材禁止商用（CC BY-NC-SA 4.0 / 详见 aboutme-pets）".to_string()));

    Ok(Some(SkinCatalogItem {
        id,
        name,
        provider,
        author: Some("hunmer/aboutme-pets contributors".to_string()),
        license,
        preview,
        base_size: BaseSize {
            width: base_w,
            height: base_h,
        },
        hit_box,
        bubble_theme,
        slots,
        categories,
        actions,
        memes: Vec::new(),
        dir: pet_dir.to_path_buf(),
    }))
}

/// 从 `regions` 中的 `head` / `body` 区域并集计算精准归一化 `HitBoxRatio`。
fn compute_hit_box_from_regions(regions: &[RawRegion]) -> HitBoxRatio {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut found = false;

    for r in regions {
        if !r.enabled {
            continue;
        }
        if let Some(id) = r.id.as_deref() {
            if !matches!(id, "head" | "body") {
                continue;
            }
        }
        min_x = min_x.min(r.x);
        min_y = min_y.min(r.y);
        max_x = max_x.max(r.x + r.width);
        max_y = max_y.max(r.y + r.height);
        found = true;
    }

    if !found || !min_x.is_finite() || !min_y.is_finite() || max_x <= min_x || max_y <= min_y {
        return HitBoxRatio {
            x: 0.3125,
            y: 0.1389,
            width: 0.375,
            height: 0.7917,
        };
    }

    HitBoxRatio {
        x: min_x,
        y: min_y,
        width: max_x - min_x,
        height: max_y - min_y,
    }
    .normalized()
}

fn infer_provider(folder: &str, id: &str) -> Option<String> {
    let key = format!("{} {}", folder.to_ascii_lowercase(), id.to_ascii_lowercase());
    if key.contains("dsh") || key.contains("deepseek") {
        Some("deepseek".to_string())
    } else if key.contains("gemini") {
        Some("google".to_string())
    } else if key.contains("claude") {
        Some("anthropic".to_string())
    } else if key.contains("gpt") || key.contains("openai") {
        Some("openai".to_string())
    } else if key.contains("qwen") {
        Some("qwen".to_string())
    } else if key.contains("glm") {
        Some("zhipu".to_string())
    } else if key.contains("grok") {
        Some("xai".to_string())
    } else if key.contains("kimi") {
        Some("moonshot".to_string())
    } else {
        None
    }
}

fn theme_for_provider(provider: Option<&str>) -> BubbleTheme {
    let accent = match provider {
        Some("google") => "#4285f4",
        Some("anthropic") => "#d97757",
        Some("openai") => "#10a37f",
        Some("qwen") => "#6d4aff",
        Some("zhipu") => "#3860f4",
        Some("xai") => "#4b5563",
        Some("moonshot") => "#2b6cb0",
        _ => "#4f8cff",
    };
    BubbleTheme {
        accent: accent.to_string(),
        background: "rgba(255, 255, 255, 0.96)".to_string(),
        text: "#1f2937".to_string(),
    }
}

fn allocate_unique_id(base: &str, used: &mut HashSet<String>) -> String {
    if used.insert(base.to_string()) {
        return base.to_string();
    }
    let mut seq = 2;
    loop {
        let candidate = format!("{base}#{seq}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        seq += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn loads_aboutme_pet_manifest_regions_and_slots() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("aboutme-{}-{nanos}", std::process::id()));
        fs::create_dir_all(dir.join("spritesheet")).unwrap();
        fs::write(dir.join("spritesheet/待机呼吸休闲.webp"), b"fake").unwrap();
        fs::write(dir.join("spritesheet/螃蟹走路.webp"), b"fake").unwrap();
        fs::write(dir.join("spritesheet/被鼠标拖拽悬空反馈.webp"), b"fake").unwrap();
        fs::write(
            dir.join("manifest.json"),
            r#"{
              "schemaVersion": 1,
              "id": "gemini-pet",
              "name": "gemini",
              "canvasWidth": 640,
              "canvasHeight": 360,
              "idleAnimationId": "待机呼吸休闲",
              "movement": {
                "leftAnimationId": "螃蟹走路",
                "rightAnimationId": "螃蟹走路",
                "dragAnimationId": "被鼠标拖拽悬空反馈"
              },
              "regions": [
                { "id": "head", "x": 0.36, "y": 0.08, "width": 0.26, "height": 0.38, "enabled": true },
                { "id": "body", "x": 0.34, "y": 0.46, "width": 0.32, "height": 0.44, "enabled": true }
              ],
              "animations": [
                {
                  "id": "待机呼吸休闲",
                  "name": "待机呼吸休闲",
                  "category": "待机",
                  "sources": { "webp": "spritesheet/待机呼吸休闲.webp" },
                  "spritesheet": { "frameWidth": 640, "frameHeight": 360, "columns": 8, "rows": 15, "frameCount": 120, "fps": 12 }
                },
                {
                  "id": "螃蟹走路",
                  "name": "螃蟹走路",
                  "category": "移动",
                  "sources": { "webp": "spritesheet/螃蟹走路.webp" },
                  "spritesheet": { "frameWidth": 640, "frameHeight": 360, "columns": 8, "rows": 15, "frameCount": 120, "fps": 12 }
                },
                {
                  "id": "被鼠标拖拽悬空反馈",
                  "name": "被鼠标拖拽悬空反馈",
                  "category": "拖拽",
                  "sources": { "webp": "spritesheet/被鼠标拖拽悬空反馈.webp" },
                  "spritesheet": { "frameWidth": 640, "frameHeight": 360, "columns": 8, "rows": 15, "frameCount": 120, "fps": 12 }
                }
              ]
            }"#,
        )
        .unwrap();

        let skin = load_aboutme_pet_dir(&dir).unwrap().unwrap();
        assert_eq!(skin.id, "gemini-pet");
        // id 与目录名不同时，素材路径必须基于实际目录解析
        assert_eq!(skin.dir, dir);
        for action in &skin.actions {
            assert!(
                skin.dir.join(&action.file).is_file(),
                "素材不存在：{}",
                action.file
            );
        }
        assert_eq!(skin.provider.as_deref(), Some("google"));
        assert_eq!(skin.actions.len(), 3);
        assert_eq!(skin.actions[0].media_type, MediaType::Spritesheet);
        assert!(skin.slots.contains_key("idle"));
        assert!(skin.slots.contains_key("walk"));
        assert!(skin.slots.contains_key("drag"));
        assert!((skin.hit_box.x - 0.34).abs() < 0.001);
        assert!((skin.hit_box.y - 0.08).abs() < 0.001);

        let _ = fs::remove_dir_all(&dir);
    }
}
