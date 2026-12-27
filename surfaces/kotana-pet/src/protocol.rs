//! 宿主命令（stdin JSONL）与桌宠事件流（stdout JSONL）协议定义。
//!
//! 采用单向解耦的 Command → Event 模型：
//! - 宿主通过 stdin 下发命令驱动桌宠（气泡、工作状态、指定动作、右键菜单树、运行态设置、刷新皮肤、退出）；
//! - 桌宠通过 stdout 发射标准事件流，包括通用自定义事件 `custom`，供宿主按需监听。

use crate::config::{PetLayerMode, PetSettingsPatch};
use crate::skins::{ActionItem, SkinCatalogItem};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{self, BufRead, Write};
use std::sync::Mutex;

/// 全局 stdout 写锁，保证多线程发射 JSONL 事件时单行不交错。
static STDOUT_LOCK: Mutex<()> = Mutex::new(());

/// 宿主通过 `menu.set` 注册的右键菜单节点（支持分组子菜单、分隔线、自定义事件与本地动作）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MenuItemSpec {
    pub id: String,
    pub label: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub separator: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<MenuItemSpec>,
    /// 点击后发射的自定义事件名（若设置，则发射 `custom` 事件；否则发射 `menu.click`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event: Option<String>,
    /// 随菜单点击事件原样回传给宿主的自定义载荷。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
    /// 可选：点击后直接触发桌宠本地动作（如播放某动作或切皮肤）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local_action: Option<LocalMenuAction>,
}

/// 右键菜单绑定的本地动作。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalMenuAction {
    pub cmd: String,
    #[serde(default)]
    pub payload: Value,
}

fn default_true() -> bool {
    true
}

/// 宿主 → 桌宠（stdin JSONL 命令）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "cmd", content = "payload")]
pub enum HostCommand {
    /// 展示文字气泡（可选配图、停留时长、优先级）。
    #[serde(rename = "bubble.show")]
    BubbleShow {
        text: String,
        #[serde(default)]
        meme: Option<String>,
        #[serde(default, rename = "durationMs")]
        duration_ms: Option<u64>,
        #[serde(default)]
        priority: Option<String>,
    },
    /// 同步 Kotana 工作状态，驱动对应槽位动作。
    #[serde(rename = "state.set")]
    StateSet {
        state: String,
        #[serde(default)]
        label: Option<String>,
    },
    /// 按动态扫描生成的动作 ID 播放指定动作。
    #[serde(rename = "action.play")]
    ActionPlay {
        #[serde(rename = "actionId")]
        action_id: String,
        #[serde(default, rename = "loop")]
        loop_play: Option<bool>,
        #[serde(default)]
        interruptible: Option<bool>,
    },
    /// 覆盖注册右键菜单树（支持自定义事件与子菜单）。
    #[serde(rename = "menu.set")]
    MenuSet { items: Vec<MenuItemSpec> },
    /// 下发或热更新桌宠运行态偏好（皮肤、缩放、坐标、锁定、音量等）。
    #[serde(rename = "settings.apply")]
    SettingsApply(PetSettingsPatch),
    /// 触发重新扫描 `--skins-dir` 并发射 `skins.updated` 事件。
    #[serde(rename = "skins.refresh")]
    SkinsRefresh {},
    /// 优雅退出（幂等）。
    #[serde(rename = "shutdown")]
    Shutdown {},
}

/// 桌宠 → 宿主（stdout JSONL 事件流）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "event", content = "payload")]
pub enum PetEvent {
    /// 启动完成，附带动态扫描生成的形象与动作清单。
    #[serde(rename = "ready")]
    Ready {
        #[serde(rename = "schemaVersion")]
        schema_version: u32,
        pid: u32,
        #[serde(rename = "runtimeDir")]
        runtime_dir: String,
        #[serde(rename = "skinsDir")]
        skins_dir: String,
        #[serde(rename = "skinId")]
        skin_id: String,
        skins: Vec<SkinCatalogItem>,
    },
    /// 通用右键菜单点击事件（菜单项未配置自定义 `event` 名时发射）。
    #[serde(rename = "menu.click")]
    MenuClick {
        #[serde(rename = "itemId")]
        item_id: String,
        label: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        payload: Option<Value>,
    },
    /// 通用自定义事件通道（右键菜单拓展功能或自定义交互触发）。
    #[serde(rename = "custom")]
    Custom {
        name: String,
        source: String,
        #[serde(rename = "itemId", skip_serializing_if = "Option::is_none")]
        item_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        payload: Option<Value>,
    },
    /// 拖拽结束后上报新坐标（由宿主决定是否持久化到 `pet.json`）。
    #[serde(rename = "position.changed")]
    PositionChanged {
        x: i32,
        y: i32,
        #[serde(skip_serializing_if = "Option::is_none")]
        monitor: Option<String>,
    },
    /// 皮肤切换完成，附带当前形象实际可用动作列表。
    #[serde(rename = "skin.changed")]
    SkinChanged {
        #[serde(rename = "skinId")]
        skin_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        provider: Option<String>,
        actions: Vec<ActionItem>,
    },
    /// 桌宠本地菜单触发的偏好变更（由宿主持久化到 `pet.json`）。
    #[serde(rename = "settings.changed")]
    SettingsChanged {
        #[serde(rename = "layerMode", skip_serializing_if = "Option::is_none")]
        layer_mode: Option<PetLayerMode>,
    },
    /// 动态重新扫描皮肤目录后的最新清单。
    #[serde(rename = "skins.updated")]
    SkinsUpdated { skins: Vec<SkinCatalogItem> },
    /// 基础交互事件（点击、双击、拖拽起止）。
    #[serde(rename = "interaction")]
    Interaction { kind: String },
    /// 可观测错误事件。
    #[serde(rename = "error")]
    Error {
        code: String,
        message: String,
        fatal: bool,
    },
}

/// 向 stdout 发射一条单行 JSONL 事件。
pub fn emit_event(event: &PetEvent) {
    if let Ok(line) = serde_json::to_string(event) {
        let _guard = STDOUT_LOCK.lock();
        let mut stdout = io::stdout().lock();
        let _ = writeln!(stdout, "{line}");
        let _ = stdout.flush();
    }
}

/// 从给定读取器逐行解析宿主命令，直到 EOF 或 `shutdown`。
pub fn read_command_loop<R, F, E>(reader: R, mut on_command: F, mut on_eof: E)
where
    R: BufRead,
    F: FnMut(HostCommand) -> bool,
    E: FnMut(),
{
    for line_result in reader.lines() {
        let line = match line_result {
            Ok(text) => text,
            Err(err) => {
                emit_event(&PetEvent::Error {
                    code: "STDIN_READ_ERROR".to_string(),
                    message: format!("读取 stdin 失败：{err}"),
                    fatal: false,
                });
                break;
            }
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<HostCommand>(trimmed) {
            Ok(cmd) => {
                let keep_going = on_command(cmd);
                if !keep_going {
                    return;
                }
            }
            Err(err) => {
                emit_event(&PetEvent::Error {
                    code: "INVALID_COMMAND".to_string(),
                    message: format!("无法解析宿主命令：{err}"),
                    fatal: false,
                });
            }
        }
    }
    on_eof();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn parses_menu_set_with_custom_event_and_children() {
        let raw = r#"{
          "cmd": "menu.set",
          "payload": {
            "items": [
              {
                "id": "toggle-console",
                "label": "打开值班台",
                "event": "console.toggle",
                "payload": { "source": "pet-menu" }
              },
              {
                "id": "actions",
                "label": "表演动作",
                "children": [
                  {
                    "id": "act-code",
                    "label": "写代码",
                    "localAction": { "cmd": "action.play", "payload": { "actionId": "写代码" } }
                  }
                ]
              }
            ]
          }
        }"#;

        let cmd: HostCommand = serde_json::from_str(raw).unwrap();
        match cmd {
            HostCommand::MenuSet { items } => {
                assert_eq!(items.len(), 2);
                assert_eq!(items[0].event.as_deref(), Some("console.toggle"));
                assert_eq!(items[1].children.len(), 1);
            }
            other => panic!("unexpected command: {other:?}"),
        }
    }

    #[test]
    fn serializes_custom_event_as_single_line_json() {
        let ev = PetEvent::Custom {
            name: "console.toggle".into(),
            source: "menu".into(),
            item_id: Some("toggle-console".into()),
            payload: Some(serde_json::json!({ "open": true })),
        };
        let text = serde_json::to_string(&ev).unwrap();
        assert!(!text.contains('\n'));
        assert!(text.contains("\"event\":\"custom\""));
        assert!(text.contains("\"name\":\"console.toggle\""));
    }

    #[test]
    fn parses_layer_mode_patch_and_serializes_settings_changed() {
        let raw = r#"{"cmd":"settings.apply","payload":{"layerMode":"bottom"}}"#;
        let cmd: HostCommand = serde_json::from_str(raw).unwrap();
        match cmd {
            HostCommand::SettingsApply(patch) => {
                assert_eq!(patch.layer_mode, Some(PetLayerMode::Bottom));
            }
            other => panic!("unexpected command: {other:?}"),
        }

        let ev = PetEvent::SettingsChanged {
            layer_mode: Some(PetLayerMode::Normal),
        };
        let text = serde_json::to_string(&ev).unwrap();
        assert!(!text.contains('\n'));
        assert!(text.contains("\"event\":\"settings.changed\""));
        assert!(text.contains("\"layerMode\":\"normal\""));
    }

    #[test]
    fn command_loop_stops_on_shutdown_and_triggers_eof() {
        let input = Cursor::new(
            "{\"cmd\":\"state.set\",\"payload\":{\"state\":\"busy\"}}\n\
             {\"cmd\":\"shutdown\",\"payload\":{}}\n",
        );
        let mut received = Vec::new();
        let mut eof_called = false;
        read_command_loop(
            input,
            |cmd| {
                let is_shutdown = matches!(cmd, HostCommand::Shutdown {});
                received.push(cmd);
                !is_shutdown
            },
            || eof_called = true,
        );
        assert_eq!(received.len(), 2);
        assert!(!eof_called);

        let eof_input = Cursor::new("{\"cmd\":\"skins.refresh\",\"payload\":{}}\n");
        let mut eof_flag = false;
        read_command_loop(eof_input, |_| true, || eof_flag = true);
        assert!(eof_flag);
    }
}
