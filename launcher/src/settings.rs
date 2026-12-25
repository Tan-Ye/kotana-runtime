//! 启动器设置文件读写。
//!
//! 与 Runtime 共用 `<dataDir>/config.json`，只保存非敏感 Provider 设置；
//! API Key 由 `secrets` 模块写入 Windows 凭据管理器。保存时保留文件里
//! 未识别的字段，避免启动器覆盖用户手工配置。

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

/// 设置文件 schema 版本，与 Runtime 保持一致。
const SCHEMA_VERSION: u64 = 1;

/// 设置页提交的表单。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSettingsInput {
    /// Provider 标识。
    pub provider: String,
    /// 模型；留空时使用 Provider 默认值。
    #[serde(default)]
    pub model: String,
    /// API 地址；留空时使用 Provider 默认值。
    #[serde(default)]
    pub base_url: String,
    /// 新的 API Key；None 或空白表示保持原有凭据不变。
    #[serde(default)]
    pub api_key: Option<String>,
}

/// 面向设置页的只读视图，不包含密钥。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    /// Provider 标识。
    pub provider: String,
    /// 模型名称。
    pub model: String,
    /// API 地址。
    pub base_url: String,
    /// 启动器是否已为该 Provider 保存 API Key。
    pub has_api_key: bool,
    /// 是否在 Kotana 启动时拉起桌宠。
    pub pet_enabled: bool,
    /// 当前用户是否已配置 Kotana 开机自启值。
    pub autostart_configured: bool,
    /// 当前用户自启值是否指向本启动器。
    pub autostart_enabled: bool,
    /// 同名自启值是否指向其它程序；为 true 时不会覆盖或删除。
    pub autostart_conflict: bool,
    /// 当前运行环境是否支持修改用户级自启。
    pub autostart_supported: bool,
}

/// 从设置文件读出的 Provider 配置。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProviderSettings {
    /// Provider 标识。
    pub provider: Option<String>,
    /// 模型名称。
    pub model: Option<String>,
    /// API 地址。
    pub base_url: Option<String>,
}

/// 设置文件路径。
pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("config.json")
}

/// 读取 Provider 设置；文件不存在时返回空设置。
pub fn load_provider(data_dir: &Path) -> Result<ProviderSettings, String> {
    let path = settings_path(data_dir);
    let root = match read_root(&path)? {
        Some(root) => root,
        None => return Ok(ProviderSettings::default()),
    };

    validate_schema_version(&root, &path)?;

    let provider = match root.get("provider") {
        None | Some(Value::Null) => return Ok(ProviderSettings::default()),
        Some(Value::Object(object)) => object,
        Some(_) => {
            return Err(format!(
                "设置文件的 provider 必须是对象：{}",
                path.display()
            ))
        }
    };

    Ok(ProviderSettings {
        provider: read_optional_string(provider.get("provider"), "provider", &path)?,
        model: read_optional_string(provider.get("model"), "model", &path)?,
        base_url: read_optional_string(provider.get("baseUrl"), "baseUrl", &path)?,
    })
}

/// 保存设置并返回非敏感配置。
///
/// `has_api_key` 由调用方在写入凭据后判断；这里只负责非敏感配置。
pub fn save(data_dir: &Path, input: &SaveSettingsInput) -> Result<ProviderSettings, String> {
    let provider = normalize_provider(&input.provider)?;
    let model = match input.model.trim() {
        "" => default_model(&provider).to_string(),
        value => value.to_string(),
    };
    let base_url = match input.base_url.trim().trim_end_matches('/') {
        "" => default_base_url(&provider).to_string(),
        value => value.to_string(),
    };

    if provider == "openai" && base_url.is_empty() {
        return Err("OpenAI 兼容 Provider 需要填写 Base URL".to_string());
    }

    let path = settings_path(data_dir);
    let mut root = match read_root(&path)? {
        Some(root) => {
            validate_schema_version(&root, &path)?;
            root
        }
        None => Map::new(),
    };

    let mut provider_object = match root.get("provider") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(object)) => object.clone(),
        Some(_) => {
            return Err(format!(
                "设置文件的 provider 必须是对象：{}",
                path.display()
            ))
        }
    };

    provider_object.insert("provider".to_string(), json!(provider));
    // Runtime 的设置加载器把空字符串视为非法，空值直接省略。
    if model.is_empty() {
        provider_object.remove("model");
    } else {
        provider_object.insert("model".to_string(), json!(model));
    }
    if base_url.is_empty() {
        provider_object.remove("baseUrl");
    } else {
        provider_object.insert("baseUrl".to_string(), json!(base_url));
    }

    root.insert("schemaVersion".to_string(), json!(SCHEMA_VERSION));
    root.insert("provider".to_string(), Value::Object(provider_object));

    write_root(&path, &root)?;

    Ok(ProviderSettings {
        provider: Some(provider),
        model: (!model.is_empty()).then_some(model),
        base_url: (!base_url.is_empty()).then_some(base_url),
    })
}

/// 读取「随 Kotana 启动」偏好；文件不存在或未配置时默认开启。
///
/// 旧的 `pet.enabled` 只做类型校验，不参与启动判断：它来自旧版
/// 「本次运行」开关，不能阻止下一次启动。
pub fn load_pet_autostart(data_dir: &Path) -> Result<bool, String> {
    let path = settings_path(data_dir);
    let root = match read_root(&path)? {
        Some(root) => root,
        None => return Ok(true),
    };

    validate_schema_version(&root, &path)?;

    let pet = match root.get("pet") {
        None | Some(Value::Null) => return Ok(true),
        Some(Value::Object(object)) => object,
        Some(_) => return Err(format!("设置文件的 pet 必须是对象：{}", path.display())),
    };

    match pet.get("enabled") {
        None | Some(Value::Null) | Some(Value::Bool(_)) => {}
        Some(_) => {
            return Err(format!(
                "设置文件的 pet.enabled 必须是布尔值：{}",
                path.display()
            ))
        }
    }

    match pet.get("autostart") {
        None | Some(Value::Null) => Ok(true),
        Some(Value::Bool(enabled)) => Ok(*enabled),
        Some(_) => Err(format!(
            "设置文件的 pet.autostart 必须是布尔值：{}",
            path.display()
        )),
    }
}

/// 保存「随 Kotana 启动」偏好，保留文件里的其他字段。
pub fn save_pet_autostart(data_dir: &Path, enabled: bool) -> Result<(), String> {
    let path = settings_path(data_dir);
    let mut root = match read_root(&path)? {
        Some(root) => {
            validate_schema_version(&root, &path)?;
            root
        }
        None => Map::new(),
    };

    let mut pet = match root.get("pet") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(object)) => object.clone(),
        Some(_) => return Err(format!("设置文件的 pet 必须是对象：{}", path.display())),
    };

    pet.insert("autostart".to_string(), json!(enabled));
    root.insert("schemaVersion".to_string(), json!(SCHEMA_VERSION));
    root.insert("pet".to_string(), Value::Object(pet));

    write_root(&path, &root)
}

/// 组装设置视图。
pub fn view(
    settings: &ProviderSettings,
    has_api_key: bool,
    pet_enabled: bool,
    autostart_configured: bool,
    autostart_enabled: bool,
    autostart_conflict: bool,
    autostart_supported: bool,
) -> SettingsView {
    let provider = settings
        .provider
        .clone()
        .unwrap_or_else(|| "deepseek".to_string());
    let model = settings
        .model
        .clone()
        .unwrap_or_else(|| default_model(&provider).to_string());
    let base_url = settings
        .base_url
        .clone()
        .unwrap_or_else(|| default_base_url(&provider).to_string());

    SettingsView {
        provider,
        model,
        base_url,
        has_api_key,
        pet_enabled,
        autostart_configured,
        autostart_enabled,
        autostart_conflict,
        autostart_supported,
    }
}

/// Provider 的默认模型。
pub fn default_model(provider: &str) -> &'static str {
    match provider {
        "deepseek" => "deepseek-chat",
        "openai" => "gpt-4o-mini",
        _ => "",
    }
}

/// Provider 的默认 API 地址。
pub fn default_base_url(provider: &str) -> &'static str {
    match provider {
        "deepseek" => "https://api.deepseek.com",
        "openai" => "https://api.openai.com/v1",
        _ => "",
    }
}

/// 校验并规范化 Provider 标识。
pub fn normalize_provider(value: &str) -> Result<String, String> {
    let provider = value.trim().to_ascii_lowercase();

    match provider.as_str() {
        "deepseek" | "openai" | "fake" => Ok(provider),
        _ => Err(format!(
            "不支持的 Provider：{value}。可用值：deepseek、openai、fake"
        )),
    }
}

/// 读取 JSON 根对象；文件不存在时返回 None。
fn read_root(path: &Path) -> Result<Option<Map<String, Value>>, String> {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(format!("读取设置文件失败（{}）：{error}", path.display()));
        }
    };

    let value: Value = serde_json::from_str(&content)
        .map_err(|error| format!("设置文件不是有效 JSON（{}）：{error}", path.display()))?;

    match value {
        Value::Object(object) => Ok(Some(object)),
        _ => Err(format!("设置文件必须是 JSON 对象：{}", path.display())),
    }
}

/// 校验 schemaVersion。
fn validate_schema_version(root: &Map<String, Value>, path: &Path) -> Result<(), String> {
    match root.get("schemaVersion") {
        Some(Value::Number(number)) if number.as_u64() == Some(SCHEMA_VERSION) => Ok(()),
        None => Err(format!(
            "设置文件缺少 schemaVersion（应为 1）：{}",
            path.display()
        )),
        Some(_) => Err(format!(
            "设置文件 schemaVersion 必须是 1：{}",
            path.display()
        )),
    }
}

/// 读取可选的非空字符串字段。
fn read_optional_string(
    value: Option<&Value>,
    field: &str,
    path: &Path,
) -> Result<Option<String>, String> {
    let Some(value) = value else {
        return Ok(None);
    };

    if value.is_null() {
        return Ok(None);
    }

    let Some(text) = value.as_str() else {
        return Err(format!(
            "设置文件 provider.{field} 必须是字符串：{}",
            path.display()
        ));
    };

    let trimmed = text.trim();
    if trimmed.is_empty() {
        // 留空视为使用 Provider 默认值，不视为损坏。
        return Ok(None);
    }

    Ok(Some(trimmed.to_string()))
}

/// 串行化同进程对设置文件的写入，并为每次写入生成唯一临时文件名，避免并发碰撞。
static WRITE_TEMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static WRITE_MUTEX: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 原子写入设置文件。
fn write_root(path: &Path, root: &Map<String, Value>) -> Result<(), String> {
    let _guard = WRITE_MUTEX
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("创建设置目录失败（{}）：{error}", parent.display()))?;
    }

    let text = format!(
        "{}\n",
        serde_json::to_string_pretty(root).map_err(|error| format!("序列化设置失败：{error}"))?
    );
    let seq = WRITE_TEMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let temporary = path.with_extension(format!("json.{}.{seq}.tmp", std::process::id()));

    fs::write(&temporary, text)
        .map_err(|error| format!("写入临时设置文件失败（{}）：{error}", temporary.display()))?;
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        format!("替换设置文件失败（{}）：{error}", path.display())
    })?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(label: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "kotana-launcher-settings-{}-{}-{}",
            std::process::id(),
            id,
            label
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn input(provider: &str) -> SaveSettingsInput {
        SaveSettingsInput {
            provider: provider.to_string(),
            model: String::new(),
            base_url: String::new(),
            api_key: None,
        }
    }

    #[test]
    fn missing_file_returns_defaults() {
        let dir = temp_dir("missing");
        let settings = load_provider(&dir).unwrap();

        assert_eq!(settings, ProviderSettings::default());
    }

    #[test]
    fn save_applies_default_model_and_base_url() {
        let dir = temp_dir("save");

        let saved = save(&dir, &input("deepseek")).unwrap();

        assert_eq!(saved.provider.as_deref(), Some("deepseek"));
        assert_eq!(saved.model.as_deref(), Some("deepseek-chat"));
        assert_eq!(saved.base_url.as_deref(), Some("https://api.deepseek.com"));

        let raw = fs::read_to_string(settings_path(&dir)).unwrap();
        let root: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(root["schemaVersion"], 1);
        assert_eq!(root["provider"]["provider"], "deepseek");
    }

    #[test]
    fn save_preserves_unknown_fields() {
        let dir = temp_dir("preserve");
        fs::write(
            settings_path(&dir),
            r#"{
  "schemaVersion": 1,
  "custom": { "keep": true },
  "provider": { "provider": "deepseek", "extra": "keep-me" }
}"#,
        )
        .unwrap();

        save(&dir, &input("openai")).unwrap();

        let raw = fs::read_to_string(settings_path(&dir)).unwrap();
        let root: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(root["custom"]["keep"], true);
        assert_eq!(root["provider"]["extra"], "keep-me");
        assert_eq!(root["provider"]["provider"], "openai");
        assert_eq!(root["provider"]["model"], "gpt-4o-mini");
    }

    #[test]
    fn save_rejects_unknown_provider() {
        let dir = temp_dir("provider");
        let error = save(&dir, &input("siliconflow")).unwrap_err();

        assert!(error.contains("不支持的 Provider"));
    }

    #[test]
    fn load_rejects_wrong_schema_version() {
        let dir = temp_dir("schema");
        fs::write(settings_path(&dir), r#"{ "schemaVersion": 2 }"#).unwrap();

        let error = load_provider(&dir).unwrap_err();

        assert!(error.contains("schemaVersion"));
    }

    #[test]
    fn load_rejects_invalid_json() {
        let dir = temp_dir("json");
        fs::write(settings_path(&dir), "{ not json").unwrap();

        let error = load_provider(&dir).unwrap_err();

        assert!(error.contains("不是有效 JSON"));
    }

    #[test]
    fn view_uses_fallback_defaults_without_file() {
        let view = view(
            &ProviderSettings::default(),
            false,
            true,
            false,
            false,
            false,
            false,
        );

        assert_eq!(view.provider, "deepseek");
        assert_eq!(view.model, "deepseek-chat");
        assert_eq!(view.base_url, "https://api.deepseek.com");
        assert!(!view.has_api_key);
        assert!(view.pet_enabled);
    }

    #[test]
    fn pet_autostart_defaults_to_enabled_and_preserves_other_fields() {
        let dir = temp_dir("pet");
        fs::write(
            settings_path(&dir),
            r#"{
  "schemaVersion": 1,
  "provider": { "provider": "deepseek" },
  "custom": { "keep": true }
}"#,
        )
        .unwrap();

        assert!(load_pet_autostart(&dir).unwrap());

        save_pet_autostart(&dir, false).unwrap();
        assert!(!load_pet_autostart(&dir).unwrap());

        let raw = fs::read_to_string(settings_path(&dir)).unwrap();
        let root: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(root["custom"]["keep"], true);
        assert_eq!(root["provider"]["provider"], "deepseek");
        assert_eq!(root["pet"]["autostart"], false);
    }

    #[test]
    fn legacy_pet_enabled_does_not_block_autostart() {
        let dir = temp_dir("pet-legacy");
        fs::write(
            settings_path(&dir),
            r#"{ "schemaVersion": 1, "pet": { "enabled": false } }"#,
        )
        .unwrap();

        assert!(load_pet_autostart(&dir).unwrap());
    }

    #[test]
    fn pet_rejects_non_boolean_autostart() {
        let dir = temp_dir("pet-invalid");
        fs::write(
            settings_path(&dir),
            r#"{ "schemaVersion": 1, "pet": { "autostart": "yes" } }"#,
        )
        .unwrap();

        let error = load_pet_autostart(&dir).unwrap_err();

        assert!(error.contains("pet.autostart"));
    }
}
