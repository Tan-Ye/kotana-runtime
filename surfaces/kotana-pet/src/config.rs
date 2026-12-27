//! 命令行参数解析与基础配置校验。
//!
//! 遵循 `docs/TOOLS_API.md`：基础配置（`--runtime-dir`、`--skins-dir`）必须由调用方
//! 显式传入绝对路径，不从环境变量、用户目录或当前工作目录推断；校验在产生任何
//! 副作用之前完成。

use serde::{Deserialize, Serialize};
use std::fmt;
use std::path::{Path, PathBuf};

/// 命令行运行模式。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunMode {
    /// 正常启动透明桌宠窗口。
    Run { stdio: bool },
    /// 查询指定 `--runtime-dir` 的运行状态后退出。
    Status,
    /// 冒烟校验：校验参数、单实例锁、动态扫描皮肤并发射 `ready` 事件后退出。
    Smoke,
    /// 打印命令行帮助并退出。
    Help,
}

/// 校验通过后的基础启动配置（运行中不可变）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LaunchConfig {
    /// 桌宠运行模式。
    pub mode: RunMode,
    /// 运行时单实例锁目录（仅运行时隔离，不存业务配置）。
    pub runtime_dir: PathBuf,
    /// 皮肤包根目录（`--status` 模式下可为空）。
    pub skins_dir: Option<PathBuf>,
}

/// 桌宠窗口图层优先级（对应 Win32 Z 序）。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum PetLayerMode {
    /// 始终置顶（位于普通窗口上方）。
    #[default]
    Topmost,
    /// 普通窗口（可被其他激活窗口遮挡）。
    Normal,
    /// 贴近桌面底层（保持在普通窗口底部，不遮挡日常工作窗口）。
    Bottom,
}

impl PetLayerMode {
    /// 从协议字符串解析图层模式。
    pub fn from_wire(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "topmost" => Some(Self::Topmost),
            "normal" => Some(Self::Normal),
            "bottom" => Some(Self::Bottom),
            _ => None,
        }
    }

    /// 序列化使用的协议字符串。
    pub fn as_wire(&self) -> &'static str {
        match self {
            Self::Topmost => "topmost",
            Self::Normal => "normal",
            Self::Bottom => "bottom",
        }
    }

    /// 面向用户的中文名称。
    pub fn label(&self) -> &'static str {
        match self {
            Self::Topmost => "始终置顶",
            Self::Normal => "普通窗口",
            Self::Bottom => "贴近桌面底层",
        }
    }

    /// 全部可选模式（按右键菜单展示顺序）。
    pub const ALL: [Self; 3] = [Self::Topmost, Self::Normal, Self::Bottom];
}

/// 桌宠运行态偏好（由宿主 `app/` 持久化并通过 `settings.apply` 下发，桌宠不落盘）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PetSettings {
    /// 当前生效的皮肤 ID。
    #[serde(default = "default_skin_id")]
    pub skin_id: String,
    /// 形象选择模式：`manual`（手动）或 `follow-provider`（预留：跟随当前模型自动切换）。
    #[serde(default = "default_skin_mode")]
    pub skin_mode: String,
    /// 窗口图层优先级（默认始终置顶）。
    #[serde(default)]
    pub layer_mode: PetLayerMode,
    /// 整体缩放倍率。
    #[serde(default = "default_scale")]
    pub scale: f64,
    /// 窗口位置（由宿主记录与下发）。
    #[serde(default)]
    pub position: PetPosition,
    /// 是否锁定位置禁止拖拽。
    #[serde(default)]
    pub locked: bool,
    /// 是否限制在屏幕边界内。
    #[serde(default = "default_true")]
    pub confine_to_screen: bool,
    /// 是否开启空闲随机休闲动作。
    #[serde(default = "default_true")]
    pub casual_enabled: bool,
    /// 是否开启自主散步（空闲时在桌面水平巡游）。
    #[serde(default)]
    pub walk_enabled: bool,
    /// 无交互自动进入睡眠的分钟数（0 表示关闭）。
    #[serde(default)]
    pub sleep_after_minutes: u32,
    /// 是否静音。
    #[serde(default)]
    pub muted: bool,
    /// 音量（0.0 ~ 1.0）。
    #[serde(default = "default_volume")]
    pub volume: f64,
}

/// 窗口坐标信息。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PetPosition {
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub monitor: Option<String>,
}

/// 宿主通过 `settings.apply` 下发的增量更新。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PetSettingsPatch {
    pub skin_id: Option<String>,
    pub skin_mode: Option<String>,
    pub layer_mode: Option<PetLayerMode>,
    pub scale: Option<f64>,
    pub position: Option<PetPosition>,
    pub locked: Option<bool>,
    pub confine_to_screen: Option<bool>,
    pub casual_enabled: Option<bool>,
    pub walk_enabled: Option<bool>,
    pub sleep_after_minutes: Option<u32>,
    pub muted: Option<bool>,
    pub volume: Option<f64>,
}

impl Default for PetSettings {
    fn default() -> Self {
        Self {
            skin_id: default_skin_id(),
            skin_mode: default_skin_mode(),
            layer_mode: PetLayerMode::default(),
            scale: default_scale(),
            position: PetPosition::default(),
            locked: false,
            confine_to_screen: true,
            casual_enabled: true,
            walk_enabled: false,
            sleep_after_minutes: 0,
            muted: false,
            volume: default_volume(),
        }
    }
}

impl PetSettings {
    /// 应用来自宿主的增量偏好更新，并对数值范围做安全钳制。
    pub fn apply_patch(&mut self, patch: PetSettingsPatch) {
        if let Some(skin_id) = patch.skin_id {
            let trimmed = skin_id.trim();
            if !trimmed.is_empty() {
                self.skin_id = trimmed.to_string();
            }
        }
        if let Some(skin_mode) = patch.skin_mode {
            if matches!(skin_mode.as_str(), "manual" | "follow-provider") {
                self.skin_mode = skin_mode;
            }
        }
        if let Some(layer_mode) = patch.layer_mode {
            self.layer_mode = layer_mode;
        }
        if let Some(scale) = patch.scale {
            if scale.is_finite() {
                self.scale = scale.clamp(0.4, 3.0);
            }
        }
        if let Some(position) = patch.position {
            self.position = position;
        }
        if let Some(locked) = patch.locked {
            self.locked = locked;
        }
        if let Some(confine) = patch.confine_to_screen {
            self.confine_to_screen = confine;
        }
        if let Some(casual) = patch.casual_enabled {
            self.casual_enabled = casual;
        }
        if let Some(walk) = patch.walk_enabled {
            self.walk_enabled = walk;
        }
        if let Some(sleep_after) = patch.sleep_after_minutes {
            self.sleep_after_minutes = sleep_after.min(240);
        }
        if let Some(muted) = patch.muted {
            self.muted = muted;
        }
        if let Some(volume) = patch.volume {
            if volume.is_finite() {
                self.volume = volume.clamp(0.0, 1.0);
            }
        }
    }
}

fn default_skin_id() -> String {
    "deepseek".to_string()
}

fn default_skin_mode() -> String {
    "manual".to_string()
}

fn default_scale() -> f64 {
    1.0
}

fn default_true() -> bool {
    true
}

fn default_volume() -> f64 {
    0.8
}

/// 启动参数校验错误（带稳定错误码与可读文案）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError {
    pub code: &'static str,
    pub message: String,
}

impl ConfigError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for ConfigError {}

/// 返回命令行用法说明。
pub fn usage_text() -> &'static str {
    "用法：kotana-pet --runtime-dir <绝对路径> --skins-dir <绝对路径> [--stdio] [--smoke] [--status]\n\n\
     选项：\n\
       --runtime-dir <绝对路径>  必填。运行时单实例锁目录（不存业务配置）\n\
       --skins-dir <绝对路径>    运行与 --smoke 模式必填。皮肤包根目录\n\
       --stdio                   启用 stdin 命令 / stdout 事件流模式（EOF 自动退出）\n\
       --status                  查询指定 --runtime-dir 的运行状态后退出\n\
       --smoke                   冒烟校验：参数校验、皮肤扫描、发射 ready 后退出\n\
       -h, --help                显示帮助"
}

/// 解析并校验命令行参数（传入不含 argv[0] 的参数切片）。
pub fn parse_args<I, S>(args: I) -> Result<LaunchConfig, ConfigError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let items: Vec<String> = args.into_iter().map(|s| s.as_ref().to_string()).collect();
    let mut runtime_dir: Option<String> = None;
    let mut skins_dir: Option<String> = None;
    let mut stdio = false;
    let mut status = false;
    let mut smoke = false;

    let mut idx = 0;
    while idx < items.len() {
        let arg = items[idx].as_str();
        match arg {
            "-h" | "--help" => {
                return Ok(LaunchConfig {
                    mode: RunMode::Help,
                    runtime_dir: PathBuf::new(),
                    skins_dir: None,
                });
            }
            "--runtime-dir" => {
                idx += 1;
                let value = items.get(idx).ok_or_else(|| {
                    ConfigError::new("MISSING_ARG_VALUE", "--runtime-dir 需要一个绝对路径参数")
                })?;
                runtime_dir = Some(value.clone());
            }
            "--skins-dir" => {
                idx += 1;
                let value = items.get(idx).ok_or_else(|| {
                    ConfigError::new("MISSING_ARG_VALUE", "--skins-dir 需要一个绝对路径参数")
                })?;
                skins_dir = Some(value.clone());
            }
            "--stdio" => stdio = true,
            "--status" => status = true,
            "--smoke" => smoke = true,
            unknown => {
                return Err(ConfigError::new(
                    "UNKNOWN_ARGUMENT",
                    format!("未知参数：{unknown}"),
                ));
            }
        }
        idx += 1;
    }

    if status && smoke {
        return Err(ConfigError::new(
            "CONFLICTING_MODES",
            "--status 与 --smoke 不能同时指定",
        ));
    }

    let runtime_path = validate_absolute_path(
        runtime_dir.as_deref(),
        "--runtime-dir",
        "MISSING_RUNTIME_DIR",
        "INVALID_RUNTIME_DIR",
    )?;

    if status {
        let optional_skins = match skins_dir.as_deref() {
            Some(raw) => Some(validate_absolute_path(
                Some(raw),
                "--skins-dir",
                "MISSING_SKINS_DIR",
                "INVALID_SKINS_DIR",
            )?),
            None => None,
        };
        return Ok(LaunchConfig {
            mode: RunMode::Status,
            runtime_dir: runtime_path,
            skins_dir: optional_skins,
        });
    }

    let skins_path = validate_absolute_path(
        skins_dir.as_deref(),
        "--skins-dir",
        "MISSING_SKINS_DIR",
        "INVALID_SKINS_DIR",
    )?;

    let mode = if smoke {
        RunMode::Smoke
    } else {
        RunMode::Run { stdio }
    };

    Ok(LaunchConfig {
        mode,
        runtime_dir: runtime_path,
        skins_dir: Some(skins_path),
    })
}

/// 校验必填绝对路径参数（禁止为空、禁止相对路径）。
fn validate_absolute_path(
    raw: Option<&str>,
    flag: &str,
    missing_code: &'static str,
    invalid_code: &'static str,
) -> Result<PathBuf, ConfigError> {
    let text = raw
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ConfigError::new(missing_code, format!("缺少必填参数：{flag}")))?;

    let path = Path::new(text);
    if !path.is_absolute() {
        return Err(ConfigError::new(
            invalid_code,
            format!("{flag} 必须是绝对路径，收到相对路径：{text}"),
        ));
    }

    Ok(path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_abs(name: &str) -> String {
        if cfg!(windows) {
            format!("C:\\kotana-test\\{name}")
        } else {
            format!("/tmp/kotana-test/{name}")
        }
    }

    #[test]
    fn rejects_missing_runtime_dir() {
        let err = parse_args(["--skins-dir", &sample_abs("skins")]).unwrap_err();
        assert_eq!(err.code, "MISSING_RUNTIME_DIR");
    }

    #[test]
    fn rejects_relative_paths() {
        let err = parse_args([
            "--runtime-dir",
            ".kotana-dev/pet",
            "--skins-dir",
            &sample_abs("skins"),
        ])
        .unwrap_err();
        assert_eq!(err.code, "INVALID_RUNTIME_DIR");

        let err2 = parse_args([
            "--runtime-dir",
            &sample_abs("runtime"),
            "--skins-dir",
            "skins",
        ])
        .unwrap_err();
        assert_eq!(err2.code, "INVALID_SKINS_DIR");
    }

    #[test]
    fn parses_valid_smoke_and_status_modes() {
        let runtime = sample_abs("runtime");
        let skins = sample_abs("skins");

        let smoke_cfg =
            parse_args(["--runtime-dir", &runtime, "--skins-dir", &skins, "--smoke"]).unwrap();
        assert_eq!(smoke_cfg.mode, RunMode::Smoke);
        assert_eq!(smoke_cfg.runtime_dir, PathBuf::from(&runtime));
        assert_eq!(smoke_cfg.skins_dir, Some(PathBuf::from(&skins)));

        let status_cfg = parse_args(["--runtime-dir", &runtime, "--status"]).unwrap();
        assert_eq!(status_cfg.mode, RunMode::Status);
        assert_eq!(status_cfg.skins_dir, None);
    }

    #[test]
    fn clamps_settings_patch_values() {
        let mut settings = PetSettings::default();
        settings.apply_patch(PetSettingsPatch {
            skin_id: Some(" claude ".into()),
            skin_mode: Some("follow-provider".into()),
            scale: Some(9.0),
            volume: Some(-2.0),
            locked: Some(true),
            sleep_after_minutes: Some(999),
            ..Default::default()
        });
        assert_eq!(settings.skin_id, "claude");
        assert_eq!(settings.skin_mode, "follow-provider");
        assert_eq!(settings.scale, 3.0);
        assert_eq!(settings.volume, 0.0);
        assert!(settings.locked);
        assert_eq!(settings.sleep_after_minutes, 240);
    }

    #[test]
    fn parses_and_applies_layer_mode_with_topmost_default() {
        let mut settings: PetSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings.layer_mode, PetLayerMode::Topmost);

        settings.apply_patch(PetSettingsPatch {
            layer_mode: Some(PetLayerMode::Bottom),
            ..Default::default()
        });
        assert_eq!(settings.layer_mode, PetLayerMode::Bottom);
        let serialized = serde_json::to_string(&settings).unwrap();
        assert!(serialized.contains("\"layerMode\":\"bottom\""));

        assert_eq!(PetLayerMode::from_wire("topmost"), Some(PetLayerMode::Topmost));
        assert_eq!(PetLayerMode::from_wire("NORMAL"), Some(PetLayerMode::Normal));
        assert_eq!(PetLayerMode::from_wire("bottom"), Some(PetLayerMode::Bottom));
        assert_eq!(PetLayerMode::from_wire("invalid"), None);
    }
}
