//! Windows 用户级开机自启。
//!
//! 只写当前用户的 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`，
//! 不需要管理员权限，也不触碰安装器或系统级策略。值名由 Kotana 独占；关闭时只删除
//! 这个值，不会修改同一 Run 键中的其它启动项。

use std::path::Path;

/// Windows 用户级 Run 键路径。
pub const RUN_KEY_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Kotana 在 Run 键中使用的专属值名。
pub const RUN_VALUE_NAME: &str = "Kotana";

/// 当前启动器自启状态。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AutostartStatus {
    /// 当前 Run 值是否存在。
    pub configured: bool,
    /// Run 值是否正好指向当前启动器可执行文件。
    pub enabled: bool,
    /// 同名值是否明确指向其它程序；为 true 时开启/关闭都不会覆盖或删除。
    pub conflict: bool,
}

/// 读取当前启动器路径并检查自启状态。
pub fn status() -> Result<AutostartStatus, String> {
    let executable =
        std::env::current_exe().map_err(|error| format!("读取启动器路径失败：{error}"))?;
    status_for(&executable)
}

/// 针对指定启动器路径检查状态；独立出来便于测试和诊断。
pub fn status_for(executable: &Path) -> Result<AutostartStatus, String> {
    let expected = command_for_executable(executable)?;
    let Some(actual) = platform::read_value()? else {
        return Ok(AutostartStatus::default());
    };

    let enabled = command_matches(&actual, &expected);
    Ok(AutostartStatus {
        configured: true,
        enabled,
        conflict: !enabled && !looks_like_kotana_command(&actual),
    })
}

/// 开启或关闭当前用户自启，并返回写入后的状态。
pub fn set_enabled(enabled: bool) -> Result<AutostartStatus, String> {
    let executable =
        std::env::current_exe().map_err(|error| format!("读取启动器路径失败：{error}"))?;
    set_enabled_for(enabled, &executable)
}

/// 针对指定启动器路径写入自启；独立出来便于测试和诊断。
pub fn set_enabled_for(enabled: bool, executable: &Path) -> Result<AutostartStatus, String> {
    let command = command_for_executable(executable)?;
    let existing = platform::read_value()?;

    match plan_change(enabled, existing.as_deref(), &command) {
        Ok(AutostartAction::Write) => platform::write_value(&command)?,
        Ok(AutostartAction::Delete) => platform::delete_value()?,
        Ok(AutostartAction::Noop) => {}
        Err(error) => return Err(error),
    }
    status_for(executable)
}

/// 自启写操作的纯策略结果。
///
/// 将“是否允许覆盖/删除”从注册表 I/O 中拆出，避免安全边界只能靠真实用户
/// 注册表回归测试覆盖；策略本身可以在任何平台快速验证。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AutostartAction {
    /// 写入当前启动器路径（新建、幂等更新或迁移旧 Kotana 路径）。
    Write,
    /// 删除精确指向当前启动器的值。
    Delete,
    /// 没有值可删除，保持现状。
    Noop,
}

/// 根据已有 Run 值规划操作；拒绝覆盖或删除明显属于其它程序的值。
fn plan_change(
    enabled: bool,
    existing: Option<&str>,
    expected: &str,
) -> Result<AutostartAction, String> {
    match (enabled, existing) {
        (true, None) => Ok(AutostartAction::Write),
        (true, Some(actual))
            if command_matches(actual, expected) || looks_like_kotana_command(actual) =>
        {
            Ok(AutostartAction::Write)
        }
        (true, Some(_)) => Err(format!(
            "用户自启值 {RUN_VALUE_NAME} 已指向其它程序；为避免覆盖，请先在 Windows 启动应用设置中移除同名项"
        )),
        (false, None) => Ok(AutostartAction::Noop),
        (false, Some(actual)) if command_matches(actual, expected) => Ok(AutostartAction::Delete),
        (false, Some(_)) => Err(format!(
            "用户自启值 {RUN_VALUE_NAME} 指向其它程序；为避免误删，Kotana 未修改它"
        )),
    }
}
/// 生成 Run 键需要的稳定命令行。
///
/// 启动器不接受额外参数，路径始终完整加引号；这样便携包放在带空格的目录中时，
/// Windows 登录启动仍不会把路径截断成多个参数。
pub fn command_for_executable(executable: &Path) -> Result<String, String> {
    if !executable.is_absolute() {
        return Err(format!(
            "启动器路径必须是绝对路径：{}",
            executable.display()
        ));
    }

    let text = executable.to_string_lossy();
    if text.is_empty() || text.contains('\0') {
        return Err("启动器路径为空或包含 NUL 字符".to_string());
    }

    // 本模块只接收本机 Path，不允许把引号作为路径的一部分写入 Run 值。
    if text.contains('"') {
        return Err(format!(
            "启动器路径包含不支持的引号：{}",
            executable.display()
        ));
    }

    Ok(format!("\"{text}\""))
}

/// 比较 Run 值；Run 值由我们写入时没有尾随参数，比较时允许 Windows 路径大小写差异。
fn command_matches(actual: &str, expected: &str) -> bool {
    actual.trim().eq_ignore_ascii_case(expected)
}

/// 判断一个已有 Run 值是否仍然属于 Kotana 的旧路径。
///
/// 只认可执行文件名，不认任意包含“kotana”的字符串；这样更新便携包目录时可以
/// 迁移旧路径，同时不会覆盖普通软件的同名启动项。
fn looks_like_kotana_command(command: &str) -> bool {
    let value = command.trim();
    let executable = if let Some(rest) = value.strip_prefix('"') {
        rest.split_once('"').map(|(path, _)| path)
    } else {
        value.split_whitespace().next()
    };

    executable
        .and_then(|path| Path::new(path).file_name())
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("kotana-launcher.exe"))
}

#[cfg(windows)]
mod platform {
    use super::{RUN_KEY_PATH, RUN_VALUE_NAME};
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::Foundation::{
        ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_SUCCESS,
    };
    use windows_sys::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW,
        RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, KEY_WRITE,
        REG_EXPAND_SZ, REG_OPTION_NON_VOLATILE, REG_SZ,
    };

    pub fn read_value() -> Result<Option<String>, String> {
        read_value_named(RUN_VALUE_NAME)
    }

    pub fn read_value_named(value_name_text: &str) -> Result<Option<String>, String> {
        unsafe {
            let mut key: HKEY = null_mut();
            let key_name = wide(RUN_KEY_PATH);
            let result = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                key_name.as_ptr(),
                0,
                KEY_QUERY_VALUE,
                &mut key,
            );
            if result == ERROR_FILE_NOT_FOUND || result == ERROR_PATH_NOT_FOUND {
                return Ok(None);
            }
            if result != ERROR_SUCCESS {
                return Err(registry_error("打开用户自启键", result));
            }

            let value_name = wide(value_name_text);
            let mut value_type = 0;
            let mut byte_count = 0;
            let result = RegQueryValueExW(
                key,
                value_name.as_ptr(),
                null(),
                &mut value_type,
                null_mut(),
                &mut byte_count,
            );
            if result == ERROR_FILE_NOT_FOUND {
                RegCloseKey(key);
                return Ok(None);
            }
            if result != ERROR_SUCCESS {
                RegCloseKey(key);
                return Err(registry_error("读取用户自启值大小", result));
            }
            if value_type != REG_SZ && value_type != REG_EXPAND_SZ {
                RegCloseKey(key);
                return Err(format!(
                    "用户自启值类型不受支持：期望 REG_SZ 或 REG_EXPAND_SZ，实际类型 {value_type}"
                ));
            }
            if byte_count == 0 || byte_count % 2 != 0 {
                RegCloseKey(key);
                return Err("用户自启值不是有效的 UTF-16 字符串".to_string());
            }

            let mut words = vec![0u16; (byte_count as usize) / 2];
            let result = RegQueryValueExW(
                key,
                value_name.as_ptr(),
                null(),
                &mut value_type,
                words.as_mut_ptr() as *mut u8,
                &mut byte_count,
            );
            RegCloseKey(key);
            if result != ERROR_SUCCESS {
                return Err(registry_error("读取用户自启值", result));
            }

            let actual_words = ((byte_count as usize) / 2).min(words.len());
            let slice = &words[..actual_words];
            let length = slice
                .iter()
                .position(|word| *word == 0)
                .unwrap_or(slice.len());
            Ok(Some(String::from_utf16_lossy(&slice[..length])))
        }
    }

    pub fn write_value(command: &str) -> Result<(), String> {
        write_value_named(RUN_VALUE_NAME, command)
    }

    pub fn write_value_named(value_name_text: &str, command: &str) -> Result<(), String> {
        unsafe {
            let mut key: HKEY = null_mut();
            let key_name = wide(RUN_KEY_PATH);
            let open_result =
                RegOpenKeyExW(HKEY_CURRENT_USER, key_name.as_ptr(), 0, KEY_WRITE, &mut key);
            if open_result != ERROR_SUCCESS {
                if open_result != ERROR_FILE_NOT_FOUND && open_result != ERROR_PATH_NOT_FOUND {
                    return Err(registry_error("打开用户自启键", open_result));
                }

                let mut disposition = 0;
                let create_result = RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    key_name.as_ptr(),
                    0,
                    null(),
                    REG_OPTION_NON_VOLATILE,
                    KEY_WRITE,
                    null(),
                    &mut key,
                    &mut disposition,
                );
                if create_result != ERROR_SUCCESS {
                    return Err(registry_error("创建用户自启键", create_result));
                }
            }

            let value_name = wide(value_name_text);
            let data = wide(command);
            let byte_count = u32::try_from(data.len() * std::mem::size_of::<u16>())
                .map_err(|_| "用户自启命令行过长，无法写入 Windows 注册表".to_string())?;
            let result = RegSetValueExW(
                key,
                value_name.as_ptr(),
                0,
                REG_SZ,
                data.as_ptr() as *const u8,
                byte_count,
            );
            RegCloseKey(key);
            if result != ERROR_SUCCESS {
                return Err(registry_error("写入用户自启值", result));
            }
            Ok(())
        }
    }
    pub fn delete_value() -> Result<(), String> {
        delete_value_named(RUN_VALUE_NAME)
    }

    pub fn delete_value_named(value_name_text: &str) -> Result<(), String> {
        unsafe {
            let mut key: HKEY = null_mut();
            let key_name = wide(RUN_KEY_PATH);
            let result = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                key_name.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut key,
            );
            if result == ERROR_FILE_NOT_FOUND || result == ERROR_PATH_NOT_FOUND {
                return Ok(());
            }
            if result != ERROR_SUCCESS {
                return Err(registry_error("打开用户自启键", result));
            }

            let value_name = wide(value_name_text);
            let result = RegDeleteValueW(key, value_name.as_ptr());
            RegCloseKey(key);
            if result == ERROR_FILE_NOT_FOUND {
                return Ok(());
            }
            if result != ERROR_SUCCESS {
                return Err(registry_error("删除用户自启值", result));
            }
            Ok(())
        }
    }

    fn wide(value: &str) -> Vec<u16> {
        OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    fn registry_error(operation: &str, code: u32) -> String {
        format!("{operation}失败（Windows 错误码 {code}）")
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn read_value() -> Result<Option<String>, String> {
        read_value_named(RUN_VALUE_NAME)
    }

    pub fn read_value_named(value_name_text: &str) -> Result<Option<String>, String> {
        Err("用户自启仅支持 Windows".to_string())
    }

    pub fn write_value(_command: &str) -> Result<(), String> {
        Err("用户自启仅支持 Windows".to_string())
    }

    pub fn delete_value() -> Result<(), String> {
        delete_value_named(RUN_VALUE_NAME)
    }

    pub fn delete_value_named(value_name_text: &str) -> Result<(), String> {
        Err("用户自启仅支持 Windows".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn command_quotes_paths_with_spaces() {
        let path = PathBuf::from(r"C:\Program Files\Kotana\kotana-launcher.exe");
        assert_eq!(
            command_for_executable(&path).unwrap(),
            r#""C:\Program Files\Kotana\kotana-launcher.exe""#
        );
    }

    #[test]
    fn command_rejects_relative_paths() {
        let error = command_for_executable(Path::new(r"kotana-launcher.exe")).unwrap_err();
        assert!(error.contains("绝对路径"));
    }

    #[test]
    fn command_matching_ignores_windows_case_and_outer_spaces() {
        assert!(command_matches(
            r#"  "C:\KOTANA\kotana-launcher.exe"  "#,
            r#""c:\kotana\kotana-launcher.exe""#
        ));
    }

    #[test]
    fn command_with_embedded_quote_is_rejected() {
        let error = command_for_executable(Path::new(r#"C:\Kotana\bad"name.exe"#)).unwrap_err();
        assert!(error.contains("引号"));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "需要在允许启动器测试进程写入 HKCU 的 Windows 环境中运行"]
    fn registry_roundtrip_uses_user_scope_and_cleans_up() {
        let value_name = format!("KotanaTest-{}", std::process::id());
        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = super::platform::delete_value_named(&self.0);
            }
        }

        let cleanup = Cleanup(value_name.clone());
        let executable = std::env::current_exe().unwrap();
        let command = command_for_executable(&executable).unwrap();
        assert!(platform::read_value_named(&value_name).unwrap().is_none());

        platform::write_value_named(&value_name, &command).unwrap();
        assert_eq!(
            platform::read_value_named(&value_name).unwrap(),
            Some(command)
        );
        platform::delete_value_named(&value_name).unwrap();
        assert!(platform::read_value_named(&value_name).unwrap().is_none());
        drop(cleanup);
    }
    #[test]
    fn old_kotana_path_is_owned_but_other_program_is_not() {
        assert!(looks_like_kotana_command(r#""C:\old\kotana-launcher.exe""#));
        assert!(!looks_like_kotana_command(
            r#""C:\other\other-launcher.exe""#
        ));
    }

    #[test]
    fn enable_policy_allows_new_exact_and_old_kotana_values() {
        let expected = r#""C:\new\kotana-launcher.exe""#;
        assert_eq!(
            plan_change(true, None, expected),
            Ok(AutostartAction::Write)
        );
        assert_eq!(
            plan_change(true, Some(expected), expected),
            Ok(AutostartAction::Write)
        );
        assert_eq!(
            plan_change(true, Some(r#""C:\old\kotana-launcher.exe""#), expected),
            Ok(AutostartAction::Write)
        );
    }

    #[test]
    fn enable_policy_rejects_other_program() {
        let error = plan_change(
            true,
            Some(r#""C:\other\launcher.exe""#),
            r#""C:\new\kotana-launcher.exe""#,
        )
        .unwrap_err();
        assert!(error.contains("其它程序"));
    }

    #[test]
    fn disable_policy_only_deletes_exact_current_value() {
        let expected = r#""C:\new\kotana-launcher.exe""#;
        assert_eq!(
            plan_change(false, None, expected),
            Ok(AutostartAction::Noop)
        );
        assert_eq!(
            plan_change(false, Some(expected), expected),
            Ok(AutostartAction::Delete)
        );
        assert!(plan_change(false, Some(r#""C:\old\kotana-launcher.exe""#), expected).is_err());
        assert!(plan_change(false, Some(r#""C:\other\launcher.exe""#), expected).is_err());
    }
    #[test]
    fn status_classifies_old_kotana_and_foreign_values() {
        let expected = r#""C:\new\kotana-launcher.exe""#;
        let old = r#""C:\old\kotana-launcher.exe""#;
        let foreign = r#""C:\other\launcher.exe""#;

        assert!(!command_matches(old, expected));
        assert!(looks_like_kotana_command(old));
        assert!(!looks_like_kotana_command(foreign));
    }
}
