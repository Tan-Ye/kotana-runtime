//! 动态皮肤与动作行为扫描器。
//!
//! 启动及 `skins.refresh` 时扫描 `--skins-dir` 下的全部子目录：
//! - 动态生成形象清单（`SkinCatalogItem`）；
//! - 合并 `skin.json` 的槽位/分类配置与目录内实际素材文件（`webm/`、`images/`、`memes/`），
//!   动态生成完整的动作列表（`actions[]`）与表情包列表（`memes[]`）；
//! - 缺失的动作槽位自动安全回退到 `idle`（或首个可用素材），确保新增形象（如 Claude、
//!   Gemini、GPT）即使初期只有 1 个素材也能正常加载。

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::fs;
use std::path::{Component, Path, PathBuf};

/// 支持的动画/图片素材媒体类型。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MediaType {
    Webm,
    Image,
    Spritesheet,
}

/// 透明 WebP 精灵表网格参数（兼容 `hunmer/aboutme-pets`）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SpritesheetSpec {
    pub frame_width: u32,
    pub frame_height: u32,
    pub columns: u32,
    pub rows: u32,
    pub frame_count: u32,
    pub fps: f32,
}

/// 气泡主题配色。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BubbleTheme {
    pub accent: String,
    pub background: String,
    pub text: String,
}

impl Default for BubbleTheme {
    fn default() -> Self {
        Self {
            accent: "#4f8cff".to_string(),
            background: "rgba(255, 255, 255, 0.94)".to_string(),
            text: "#1f2937".to_string(),
        }
    }
}

/// 基准显示尺寸。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BaseSize {
    pub width: u32,
    pub height: u32,
}

impl Default for BaseSize {
    fn default() -> Self {
        Self {
            width: 240,
            height: 240,
        }
    }
}

/// 角色可视本体在素材画布中的归一化包围盒（0..1）。
///
/// 透明视频画布常比角色实际躯干更宽，用此矩形收敛鼠标穿透、拖拽命中与贴边边界；
/// 未配置时默认为整幅画面 `(0, 0, 1, 1)`。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HitBoxRatio {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Default for HitBoxRatio {
    fn default() -> Self {
        Self {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }
    }
}

impl HitBoxRatio {
    /// 将归一化矩形钳制到合法范围，保证非空且不越界。
    pub fn normalized(self) -> Self {
        let x = if self.x.is_finite() {
            self.x.clamp(0.0, 0.95)
        } else {
            0.0
        };
        let y = if self.y.is_finite() {
            self.y.clamp(0.0, 0.95)
        } else {
            0.0
        };
        let max_w = (1.0 - x).max(0.05);
        let max_h = (1.0 - y).max(0.05);
        let width = if self.width.is_finite() {
            self.width.clamp(0.05, max_w)
        } else {
            max_w
        };
        let height = if self.height.is_finite() {
            self.height.clamp(0.05, max_h)
        } else {
            max_h
        };
        Self {
            x,
            y,
            width,
            height,
        }
    }
}

/// 动态生成的单个动作条目。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActionItem {
    /// 稳定动作 ID（同皮肤内唯一）。
    pub id: String,
    /// 面向展示的动作名称（默认取文件名去扩展名）。
    pub label: String,
    /// 所属分类（如 `idle` / `busy` / `小动作` / `玩耍` / `extra`）。
    pub category: String,
    /// 绑定的标准槽位（如有：`idle` / `busy` / `waiting` / `drag` / `notify` / `casual` / `walk` / `click` / `turn` / `sleep`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
    /// 相对于皮肤目录的文件路径（使用正斜杠）。
    pub file: String,
    /// 素材媒体类型。
    #[serde(rename = "type")]
    pub media_type: MediaType,
    /// 是否循环播放。
    pub loop_play: bool,
    /// 是否禁止水平镜像（含文字素材设为 true）。
    pub no_mirror: bool,
    /// 随机抽取权重。
    pub weight: u32,
    /// 可选：精灵表网格参数（仅 `media_type == MediaType::Spritesheet` 时使用）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sheet: Option<SpritesheetSpec>,
}

/// 动态生成的表情包条目（气泡配图）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemeItem {
    pub id: String,
    pub label: String,
    pub file: String,
}

/// 动态扫描生成的单个形象完整目录项（随 `ready` / `skins.updated` 发给宿主）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SkinCatalogItem {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub license: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview: Option<String>,
    pub base_size: BaseSize,
    /// 角色可视本体在素材画布中的归一化矩形（0..1）。
    pub hit_box: HitBoxRatio,
    pub bubble_theme: BubbleTheme,
    /// 按标准槽位索引的动作 ID 列表（`idle` 必定非空）。
    pub slots: BTreeMap<String, Vec<String>>,
    /// 按分类汇总的动作 ID 列表（便于菜单与主界面分组展示）。
    pub categories: BTreeMap<String, Vec<String>>,
    /// 该形象下全部可用动作明细（`skin.json` + 目录扫描合并）。
    pub actions: Vec<ActionItem>,
    /// 该形象下全部可用表情包明细。
    pub memes: Vec<MemeItem>,
    /// 皮肤素材根目录的绝对路径（仅进程内使用，不进入 stdout 事件协议）。
    #[serde(skip)]
    pub dir: PathBuf,
}

impl SkinCatalogItem {
    /// 按槽位获取动作列表；槽位缺失时自动安全回退到 `idle`。
    pub fn resolve_slot_actions<'a>(&'a self, slot: &str) -> Vec<&'a ActionItem> {
        let ids = self
            .slots
            .get(slot)
            .filter(|list| !list.is_empty())
            .or_else(|| self.slots.get("idle"));

        let Some(ids) = ids else {
            return self.actions.first().into_iter().collect();
        };

        let index: HashMap<&str, &ActionItem> =
            self.actions.iter().map(|a| (a.id.as_str(), a)).collect();
        let resolved: Vec<&ActionItem> = ids
            .iter()
            .filter_map(|id| index.get(id.as_str()).copied())
            .collect();

        if resolved.is_empty() {
            self.actions.first().into_iter().collect()
        } else {
            resolved
        }
    }
}

/// 皮肤扫描结果。
#[derive(Debug, Clone, Default)]
pub struct SkinCatalog {
    pub skins: Vec<SkinCatalogItem>,
    pub warnings: Vec<String>,
}

impl SkinCatalog {
    /// 查找指定皮肤；未命中 ID 时按 `provider` 匹配，再回退到首个可用皮肤。
    pub fn resolve_skin(&self, preferred_id: &str) -> Option<&SkinCatalogItem> {
        self.skins
            .iter()
            .find(|skin| skin.id == preferred_id)
            .or_else(|| {
                self.skins
                    .iter()
                    .find(|skin| skin.provider.as_deref() == Some(preferred_id))
            })
            .or_else(|| self.skins.first())
    }
}

/// 皮肤扫描错误。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkinError {
    pub code: &'static str,
    pub message: String,
}

impl SkinError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for SkinError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for SkinError {}

/// `skin.json` 反序列化结构（所有非核心字段均可选，降低新增形象门槛）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSkinManifest {
    #[allow(dead_code)]
    schema_version: Option<u32>,
    id: Option<String>,
    name: Option<String>,
    provider: Option<String>,
    author: Option<String>,
    license: Option<String>,
    preview: Option<String>,
    base_size: Option<BaseSize>,
    hit_box: Option<HitBoxRatio>,
    bubble_theme: Option<BubbleTheme>,
    #[serde(default)]
    slots: BTreeMap<String, Vec<RawSlotEntry>>,
    #[serde(default)]
    categories: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    memes: Vec<RawMemeEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSlotEntry {
    file: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(rename = "type", default)]
    media_type: Option<MediaType>,
    #[serde(rename = "loop", default)]
    loop_play: Option<bool>,
    #[serde(default)]
    no_mirror: Option<bool>,
    #[serde(default)]
    weight: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMemeEntry {
    id: String,
    file: String,
    #[serde(default)]
    label: Option<String>,
}

/// 动态扫描 `--skins-dir` 下的所有合法皮肤包（兼容 `aboutme-pets` 仓库根目录及其 `pets/` 子目录）。
pub fn scan_skins_dir(skins_dir: &Path) -> Result<SkinCatalog, SkinError> {
    if !skins_dir.exists() || !skins_dir.is_dir() {
        return Err(SkinError::new(
            "SKINS_DIR_NOT_FOUND",
            format!("皮肤目录不存在或不是目录：{}", skins_dir.display()),
        ));
    }

    // 若传入的是 aboutme-pets 仓库根目录（含 pets/ 子目录且根下没有直接皮肤清单），自动下探到 pets/
    let effective_root = {
        let pets_sub = skins_dir.join("pets");
        if pets_sub.is_dir()
            && !skins_dir.join("skin.json").is_file()
            && !skins_dir.join("manifest.json").is_file()
        {
            pets_sub
        } else {
            skins_dir.to_path_buf()
        }
    };

    let entries = fs::read_dir(&effective_root).map_err(|err| {
        SkinError::new(
            "SKINS_DIR_UNREADABLE",
            format!("无法读取皮肤目录 {}：{err}", effective_root.display()),
        )
    })?;

    let mut subdirs: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_dir())
        .collect();
    subdirs.sort();

    let mut catalog = SkinCatalog::default();
    for dir in subdirs {
        match load_skin_dir(&dir) {
            Ok(Some(skin)) => catalog.skins.push(skin),
            Ok(None) => {}
            Err(warn) => catalog.warnings.push(warn),
        }
    }

    if catalog.skins.is_empty() {
        return Err(SkinError::new(
            "NO_VALID_SKINS",
            format!(
                "皮肤目录 {} 下没有找到任何可用皮肤包（需要至少 1 个包含有效素材的皮肤目录）",
                skins_dir.display()
            ),
        ));
    }

    Ok(catalog)
}

/// 加载单个皮肤子目录：合并 `skin.json` 与目录扫描到的全部素材。
fn load_skin_dir(skin_dir: &Path) -> Result<Option<SkinCatalogItem>, String> {
    let dir_name = skin_dir
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| format!("皮肤目录名非法：{}", skin_dir.display()))?
        .to_string();

    if dir_name.starts_with('.') {
        return Ok(None);
    }

    let manifest_path = skin_dir.join("skin.json");
    if !manifest_path.is_file() && skin_dir.join("manifest.json").is_file() {
        return crate::aboutme_pets::load_aboutme_pet_dir(skin_dir);
    }

    let manifest: RawSkinManifest = if manifest_path.exists() {
        let text = fs::read_to_string(&manifest_path)
            .map_err(|err| format!("读取 {} 失败：{err}", manifest_path.display()))?;
        serde_json::from_str(&text)
            .map_err(|err| format!("解析 {} 失败：{err}", manifest_path.display()))?
    } else {
        RawSkinManifest::default()
    };

    let id = manifest
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&dir_name)
        .to_string();
    let name = manifest
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&id)
        .to_string();

    // 1. 收集所有已声明槽位与物理存在的素材
    let mut actions: Vec<ActionItem> = Vec::new();
    let mut file_to_action_id: HashMap<String, String> = HashMap::new();
    let mut used_ids: HashSet<String> = HashSet::new();
    let mut slots: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut categories: BTreeMap<String, Vec<String>> = BTreeMap::new();

    // 先建立 label -> category 的配置索引（来自 skin.json 的 categories 字段）
    let mut label_to_category: HashMap<String, String> = HashMap::new();
    for (cat_name, labels) in &manifest.categories {
        for label in labels {
            label_to_category.insert(label.clone(), cat_name.clone());
        }
    }

    for (slot_name, entries) in &manifest.slots {
        let mut slot_ids: Vec<String> = Vec::new();
        for entry in entries {
            let Some(rel_file) = normalize_relative_asset(skin_dir, &entry.file) else {
                continue;
            };
            if let Some(existing_id) = file_to_action_id.get(&rel_file) {
                if !slot_ids.contains(existing_id) {
                    slot_ids.push(existing_id.clone());
                }
                continue;
            }
            let media_type = entry
                .media_type
                .clone()
                .or_else(|| infer_media_type(&rel_file))
                .unwrap_or(MediaType::Webm);
            let label = entry
                .label
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| stem_from_rel(&rel_file));
            let category = entry
                .category
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| label_to_category.get(&label).cloned())
                .unwrap_or_else(|| slot_name.clone());
            let action_id = allocate_unique_id(&label, &mut used_ids);
            let loop_play = entry.loop_play.unwrap_or_else(|| {
                matches!(slot_name.as_str(), "idle" | "busy" | "waiting" | "drag" | "walk")
            });

            actions.push(ActionItem {
                id: action_id.clone(),
                label,
                category: category.clone(),
                slot: Some(slot_name.clone()),
                file: rel_file.clone(),
                media_type,
                loop_play,
                no_mirror: entry.no_mirror.unwrap_or(false),
                weight: entry.weight.unwrap_or(1).max(1),
                sheet: None,
            });
            file_to_action_id.insert(rel_file, action_id.clone());
            slot_ids.push(action_id.clone());
            categories.entry(category).or_default().push(action_id);
        }
        if !slot_ids.is_empty() {
            slots.insert(slot_name.clone(), slot_ids);
        }
    }

    // 2. 自动扫描目录内的 `webm/` 与 `images/`，把未在 slots 中列出的素材全部补进动态动作列表
    for (subdir, forced_type) in [("webm", Some(MediaType::Webm)), ("images", Some(MediaType::Image))] {
        let asset_dir = skin_dir.join(subdir);
        if !asset_dir.is_dir() {
            continue;
        }
        let mut files: Vec<PathBuf> = fs::read_dir(&asset_dir)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.is_file())
            .collect();
        files.sort();

        for file_path in files {
            let Some(file_name) = file_path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let rel_file = format!("{subdir}/{file_name}");
            let Some(media_type) = infer_media_type(&rel_file).or_else(|| forced_type.clone()) else {
                continue;
            };
            if file_to_action_id.contains_key(&rel_file) {
                continue;
            }
            let label = stem_from_rel(&rel_file);
            let category = label_to_category
                .get(&label)
                .cloned()
                .unwrap_or_else(|| "extra".to_string());
            let action_id = allocate_unique_id(&label, &mut used_ids);

            actions.push(ActionItem {
                id: action_id.clone(),
                label,
                category: category.clone(),
                slot: None,
                file: rel_file.clone(),
                media_type,
                loop_play: false,
                no_mirror: false,
                weight: 1,
                sheet: None,
            });
            file_to_action_id.insert(rel_file, action_id.clone());
            categories.entry(category).or_default().push(action_id);
        }
    }

    // 3. 若皮肤目录根下只有单张静态图（如 preview.png / idle.png）且没有其他动作，允许直接作为 idle 回退
    if actions.is_empty() {
        for candidate in ["idle.webm", "idle.png", "idle.webp", "idle.gif", "preview.png", "preview.webp"] {
            if let Some(rel_file) = normalize_relative_asset(skin_dir, candidate) {
                if let Some(media_type) = infer_media_type(&rel_file) {
                    let label = stem_from_rel(&rel_file);
                    let action_id = allocate_unique_id(&label, &mut used_ids);
                    actions.push(ActionItem {
                        id: action_id.clone(),
                        label,
                        category: "idle".to_string(),
                        slot: Some("idle".to_string()),
                        file: rel_file,
                        media_type,
                        loop_play: true,
                        no_mirror: false,
                        weight: 1,
                        sheet: None,
                    });
                    slots.insert("idle".to_string(), vec![action_id.clone()]);
                    categories.entry("idle".to_string()).or_default().push(action_id);
                    break;
                }
            }
        }
    }

    if actions.is_empty() {
        return Err(format!("皮肤目录 {} 下没有找到任何可用素材，已跳过", skin_dir.display()));
    }

    // 保证 `idle` 槽位始终非空（缺失时自动回退到首个可用动作）
    if slots.get("idle").map_or(true, Vec::is_empty) {
        slots.insert("idle".to_string(), vec![actions[0].id.clone()]);
    }

    // 4. 扫描表情包（`skin.json` 声明 + `memes/` 目录自动发现）
    let mut memes: Vec<MemeItem> = Vec::new();
    let mut meme_files: HashSet<String> = HashSet::new();
    for raw in &manifest.memes {
        if let Some(rel_file) = normalize_relative_asset(skin_dir, &raw.file) {
            meme_files.insert(rel_file.clone());
            memes.push(MemeItem {
                id: raw.id.clone(),
                label: raw.label.clone().unwrap_or_else(|| raw.id.clone()),
                file: rel_file,
            });
        }
    }
    let memes_dir = skin_dir.join("memes");
    if memes_dir.is_dir() {
        let mut files: Vec<PathBuf> = fs::read_dir(&memes_dir)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.is_file())
            .collect();
        files.sort();
        for file_path in files {
            let Some(file_name) = file_path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let rel_file = format!("memes/{file_name}");
            if meme_files.contains(&rel_file) || infer_media_type(&rel_file) != Some(MediaType::Image) {
                continue;
            }
            let stem = stem_from_rel(&rel_file);
            meme_files.insert(rel_file.clone());
            memes.push(MemeItem {
                id: stem.clone(),
                label: stem,
                file: rel_file,
            });
        }
    }

    let preview = manifest
        .preview
        .as_deref()
        .and_then(|p| normalize_relative_asset(skin_dir, p))
        .or_else(|| normalize_relative_asset(skin_dir, "preview.png"))
        .or_else(|| normalize_relative_asset(skin_dir, "preview.webp"));

    Ok(Some(SkinCatalogItem {
        id,
        name,
        provider: manifest.provider,
        author: manifest.author,
        license: manifest.license,
        preview,
        base_size: manifest.base_size.unwrap_or_default(),
        hit_box: manifest.hit_box.unwrap_or_default().normalized(),
        bubble_theme: manifest.bubble_theme.unwrap_or_default(),
        slots,
        categories,
        actions,
        memes,
        dir: skin_dir.to_path_buf(),
    }))
}

/// 校验相对素材路径（防止路径穿越）并确认文件存在。
fn normalize_relative_asset(skin_dir: &Path, raw: &str) -> Option<String> {
    let normalized = raw.trim().replace('\\', "/");
    if normalized.is_empty() {
        return None;
    }
    let rel = Path::new(&normalized);
    if rel.is_absolute() {
        return None;
    }
    for comp in rel.components() {
        if matches!(comp, Component::ParentDir | Component::RootDir | Component::Prefix(_)) {
            return None;
        }
    }
    let full = skin_dir.join(rel);
    if !full.is_file() {
        return None;
    }
    Some(normalized)
}

fn infer_media_type(rel_file: &str) -> Option<MediaType> {
    let ext = Path::new(rel_file)
        .extension()
        .and_then(|e| e.to_str())?
        .to_ascii_lowercase();
    match ext.as_str() {
        "webm" => Some(MediaType::Webm),
        "png" | "webp" | "gif" | "jpg" | "jpeg" | "svg" => Some(MediaType::Image),
        _ => None,
    }
}

fn stem_from_rel(rel_file: &str) -> String {
    Path::new(rel_file)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(rel_file)
        .to_string()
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

    fn make_temp_skins(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("test-tmp")
            .join(format!("skins-{label}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn scans_dynamic_actions_and_falls_back_missing_slots_to_idle() {
        let root = make_temp_skins("dynamic");

        // 1. 极简皮肤（仅一张 preview.png，无 skin.json 槽位）
        let claude_dir = root.join("claude");
        fs::create_dir_all(&claude_dir).unwrap();
        fs::write(claude_dir.join("preview.png"), b"fake-png").unwrap();
        fs::write(
            claude_dir.join("skin.json"),
            r#"{"schemaVersion":1,"id":"claude","name":"Claude","provider":"anthropic"}"#,
        )
        .unwrap();

        // 2. 带 webm 与额外未声明素材的皮肤
        let ds_dir = root.join("deepseek");
        fs::create_dir_all(ds_dir.join("webm")).unwrap();
        fs::create_dir_all(ds_dir.join("memes")).unwrap();
        fs::write(ds_dir.join("webm").join("待机.webm"), b"fake-webm").unwrap();
        fs::write(ds_dir.join("webm").join("隐藏彩蛋.webm"), b"fake-webm").unwrap();
        fs::write(ds_dir.join("memes").join("开心.png"), b"fake-png").unwrap();
        fs::write(
            ds_dir.join("skin.json"),
            r#"{
              "schemaVersion": 1,
              "id": "deepseek",
              "name": "大肥鱼",
              "provider": "deepseek",
              "slots": {
                "idle": [{ "file": "webm/待机.webm", "loop": true }]
              }
            }"#,
        )
        .unwrap();

        let catalog = scan_skins_dir(&root).unwrap();
        assert_eq!(catalog.skins.len(), 2);

        let claude = catalog.resolve_skin("claude").unwrap();
        assert_eq!(claude.slots.get("idle").unwrap().len(), 1);
        // 缺失的 busy 槽位应自动回退到 idle
        assert_eq!(claude.resolve_slot_actions("busy").len(), 1);

        let ds = catalog.resolve_skin("deepseek").unwrap();
        // 动态扫描应同时发现 `待机` 和未手写进 skin.json 的 `隐藏彩蛋`
        assert_eq!(ds.actions.len(), 2);
        assert!(ds.actions.iter().any(|a| a.label == "隐藏彩蛋" && a.category == "extra"));
        assert_eq!(ds.memes.len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_empty_skins_directory() {
        let root = make_temp_skins("empty");
        let err = scan_skins_dir(&root).unwrap_err();
        assert_eq!(err.code, "NO_VALID_SKINS");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_skin_falls_back_to_provider_before_first() {
        let make_item = |id: &str, provider: &str| SkinCatalogItem {
            id: id.to_string(),
            name: id.to_string(),
            provider: Some(provider.to_string()),
            author: None,
            license: None,
            preview: None,
            base_size: BaseSize::default(),
            hit_box: HitBoxRatio::default(),
            bubble_theme: BubbleTheme::default(),
            slots: BTreeMap::new(),
            categories: BTreeMap::new(),
            actions: Vec::new(),
            memes: Vec::new(),
            dir: PathBuf::new(),
        };
        let catalog = SkinCatalog {
            skins: vec![
                make_item("claude-pet", "anthropic"),
                make_item("dsh-pet", "deepseek"),
            ],
            warnings: Vec::new(),
        };
        assert_eq!(catalog.resolve_skin("deepseek").unwrap().id, "dsh-pet");
        assert_eq!(catalog.resolve_skin("anthropic").unwrap().id, "claude-pet");
        assert_eq!(catalog.resolve_skin("unknown").unwrap().id, "claude-pet");
    }
}
