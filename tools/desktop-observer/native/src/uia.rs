//! 可选只读 UIA（UI Automation）树探针。
//! 严格只读：仅遍历 ControlViewWalker 与读取属性，严禁调用任何写/点击/设值 Pattern。

use std::time::Instant;

use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationElement, IUIAutomationTreeWalker,
    IUIAutomationValuePattern, UIA_ButtonControlTypeId, UIA_CheckBoxControlTypeId,
    UIA_ComboBoxControlTypeId, UIA_CONTROLTYPE_ID, UIA_DataGridControlTypeId,
    UIA_DocumentControlTypeId, UIA_EditControlTypeId, UIA_GroupControlTypeId,
    UIA_HyperlinkControlTypeId, UIA_ImageControlTypeId, UIA_ListControlTypeId,
    UIA_ListItemControlTypeId, UIA_MenuBarControlTypeId, UIA_MenuControlTypeId,
    UIA_MenuItemControlTypeId, UIA_PaneControlTypeId, UIA_RadioButtonControlTypeId,
    UIA_ScrollBarControlTypeId, UIA_StatusBarControlTypeId, UIA_TabControlTypeId,
    UIA_TabItemControlTypeId, UIA_TableControlTypeId, UIA_TextControlTypeId,
    UIA_TitleBarControlTypeId, UIA_ToolBarControlTypeId, UIA_TreeControlTypeId,
    UIA_TreeItemControlTypeId, UIA_ValuePatternId, UIA_WindowControlTypeId,
};

use crate::protocol::{
    error_codes, HelperError, PixelRect, UiaNodeOutput, UiaTreeOutput, WindowTarget,
    SCHEMA_VERSION,
};
use crate::window::{ensure_capturable, verify_target_binding};

const MAX_DEPTH_LIMIT: u32 = 12;
const MAX_NODES_LIMIT: u32 = 2000;
const VALUE_PREVIEW_MAX_CHARS: usize = 256;

#[allow(non_upper_case_globals)]
fn control_type_name(id: UIA_CONTROLTYPE_ID) -> String {
    match id {
        UIA_ButtonControlTypeId => "Button",
        UIA_CheckBoxControlTypeId => "CheckBox",
        UIA_ComboBoxControlTypeId => "ComboBox",
        UIA_DataGridControlTypeId => "DataGrid",
        UIA_DocumentControlTypeId => "Document",
        UIA_EditControlTypeId => "Edit",
        UIA_GroupControlTypeId => "Group",
        UIA_HyperlinkControlTypeId => "Hyperlink",
        UIA_ImageControlTypeId => "Image",
        UIA_ListControlTypeId => "List",
        UIA_ListItemControlTypeId => "ListItem",
        UIA_MenuBarControlTypeId => "MenuBar",
        UIA_MenuControlTypeId => "Menu",
        UIA_MenuItemControlTypeId => "MenuItem",
        UIA_PaneControlTypeId => "Pane",
        UIA_RadioButtonControlTypeId => "RadioButton",
        UIA_ScrollBarControlTypeId => "ScrollBar",
        UIA_StatusBarControlTypeId => "StatusBar",
        UIA_TabControlTypeId => "Tab",
        UIA_TabItemControlTypeId => "TabItem",
        UIA_TableControlTypeId => "Table",
        UIA_TextControlTypeId => "Text",
        UIA_TitleBarControlTypeId => "TitleBar",
        UIA_ToolBarControlTypeId => "ToolBar",
        UIA_TreeControlTypeId => "Tree",
        UIA_TreeItemControlTypeId => "TreeItem",
        UIA_WindowControlTypeId => "Window",
        other => return format!("ControlType({})", other.0),
    }
    .to_string()
}

struct WalkState {
    walker: IUIAutomationTreeWalker,
    max_depth: u32,
    max_nodes: u32,
    include_offscreen: bool,
    node_count: u32,
    truncated: bool,
    max_depth_reached: bool,
}

fn truncate_preview(text: String) -> String {
    if text.chars().count() <= VALUE_PREVIEW_MAX_CHARS {
        text
    } else {
        let mut s: String = text.chars().take(VALUE_PREVIEW_MAX_CHARS).collect();
        s.push('…');
        s
    }
}

fn read_value_preview(elem: &IUIAutomationElement) -> Option<String> {
    let raw = unsafe { elem.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) }
        .ok()?;
    let val = unsafe { raw.CurrentValue() }.ok()?.to_string();
    if val.is_empty() {
        None
    } else {
        Some(truncate_preview(val))
    }
}

fn walk_element(
    elem: &IUIAutomationElement,
    depth: u32,
    state: &mut WalkState,
) -> Option<UiaNodeOutput> {
    if state.node_count >= state.max_nodes {
        state.truncated = true;
        return None;
    }

    let is_offscreen = unsafe { elem.CurrentIsOffscreen() }
        .map(|b| b.as_bool())
        .unwrap_or(false);
    if depth > 0 && is_offscreen && !state.include_offscreen {
        return None;
    }

    state.node_count += 1;

    let control_type = unsafe { elem.CurrentControlType() }
        .map(control_type_name)
        .unwrap_or_else(|_| "Unknown".to_string());
    let name = unsafe { elem.CurrentName() }
        .map(|s| s.to_string())
        .unwrap_or_default();
    let automation_id = unsafe { elem.CurrentAutomationId() }
        .map(|s| s.to_string())
        .unwrap_or_default();
    let class_name = unsafe { elem.CurrentClassName() }
        .map(|s| s.to_string())
        .unwrap_or_default();
    let is_enabled = unsafe { elem.CurrentIsEnabled() }
        .map(|b| b.as_bool())
        .unwrap_or(false);
    let rect = unsafe { elem.CurrentBoundingRectangle() }.unwrap_or_default();
    let bounds = PixelRect {
        x: rect.left,
        y: rect.top,
        width: (rect.right - rect.left).max(0),
        height: (rect.bottom - rect.top).max(0),
    };
    let value_preview = read_value_preview(elem);

    let mut children = Vec::new();
    if depth < state.max_depth {
        let mut child_opt = unsafe { state.walker.GetFirstChildElement(elem) }.ok();
        while let Some(child) = child_opt {
            if state.node_count >= state.max_nodes {
                state.truncated = true;
                break;
            }
            if let Some(child_node) = walk_element(&child, depth + 1, state) {
                children.push(child_node);
            }
            child_opt = unsafe { state.walker.GetNextSiblingElement(&child) }.ok();
        }
    } else if unsafe { state.walker.GetFirstChildElement(elem) }.is_ok() {
        state.max_depth_reached = true;
    }

    Some(UiaNodeOutput {
        control_type,
        name,
        automation_id,
        class_name,
        bounds,
        is_enabled,
        is_offscreen,
        value_preview,
        children,
    })
}

/// 执行只读 `uia_tree` 探针。
pub fn inspect_uia_tree(
    target: &WindowTarget,
    max_depth: u32,
    max_nodes: u32,
    include_offscreen: bool,
) -> Result<UiaTreeOutput, HelperError> {
    let started = Instant::now();
    if max_depth > MAX_DEPTH_LIMIT {
        return Err(HelperError::new(
            error_codes::INVALID_CONFIG,
            format!("maxDepth 不能超过 {MAX_DEPTH_LIMIT}"),
        ));
    }
    if max_nodes == 0 || max_nodes > MAX_NODES_LIMIT {
        return Err(HelperError::new(
            error_codes::INVALID_CONFIG,
            format!("maxNodes 必须在 [1, {MAX_NODES_LIMIT}] 范围内"),
        ));
    }

    let verified = verify_target_binding(target)?;
    ensure_capturable(&verified)?;

    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    if !hr.is_ok() && hr != RPC_E_CHANGED_MODE {
        return Err(HelperError::new(
            error_codes::UIA_FAILED,
            format!("COM 初始化失败: {hr:?}"),
        ));
    }

    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }.map_err(
            |err| {
                HelperError::new(
                    error_codes::UIA_FAILED,
                    format!("创建 IUIAutomation 失败: {err}"),
                )
            },
        )?;

    let root_elem = unsafe { automation.ElementFromHandle(verified.hwnd) }.map_err(|err| {
        HelperError::new(
            error_codes::UIA_FAILED,
            format!("ElementFromHandle 失败: {err}"),
        )
    })?;

    let walker = unsafe { automation.ControlViewWalker() }.map_err(|err| {
        HelperError::new(
            error_codes::UIA_FAILED,
            format!("获取 ControlViewWalker 失败: {err}"),
        )
    })?;

    let mut state = WalkState {
        walker,
        max_depth,
        max_nodes,
        include_offscreen,
        node_count: 0,
        truncated: false,
        max_depth_reached: false,
    };

    let root = walk_element(&root_elem, 0, &mut state).ok_or_else(|| {
        HelperError::new(error_codes::UIA_FAILED, "无法读取窗口 UIA 根节点")
    })?;

    Ok(UiaTreeOutput {
        schema_version: SCHEMA_VERSION,
        target: WindowTarget {
            hwnd: verified.info.hwnd,
            pid: verified.info.pid,
            process_start_time: verified.info.process_start_time,
        },
        root,
        node_count: state.node_count,
        truncated: state.truncated,
        max_depth_reached: state.max_depth_reached,
        duration_ms: started.elapsed().as_millis() as u64,
    })
}
