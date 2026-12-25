//! API Key 的系统凭据存储。
//!
//! 启动器只把非敏感配置写入 `config.json`；API Key 存在 Windows 凭据管理器，
//! 按 Provider 分开保存。启动 Runtime 时读取并仅通过环境变量注入。

/// 凭据管理器里的目标名前缀。
const TARGET_PREFIX: &str = "Kotana/provider/";

/// 凭据账号名；仅用于标识来源。
const USER_NAME: &str = "kotana";

/// 生成某个 Provider 的凭据目标名。
pub fn credential_target(provider: &str) -> String {
    format!("{TARGET_PREFIX}{provider}")
}

/// 校验 Provider 名称，避免非法字符拼入凭据管理器目标名。
fn validate_provider_name(provider: &str) -> Result<&str, String> {
    let trimmed = provider.trim();
    if trimmed.is_empty()
        || trimmed.len() > 64
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("无效的 Provider 名称：{provider}"));
    }
    Ok(trimmed)
}

/// 保存 API Key。
#[cfg(windows)]
pub fn write(provider: &str, key: &str) -> Result<(), String> {
    let provider = validate_provider_name(provider)?;
    imp::write(provider, key)
}

/// 读取 API Key；不存在时返回 None。
#[cfg(windows)]
pub fn read(provider: &str) -> Result<Option<String>, String> {
    let provider = validate_provider_name(provider)?;
    imp::read(provider)
}

/// 保存 API Key（非 Windows 平台不可用）。
#[cfg(not(windows))]
pub fn write(_provider: &str, _key: &str) -> Result<(), String> {
    Err("当前平台不支持 Windows 凭据管理器".to_string())
}

/// 读取 API Key（非 Windows 平台不可用）。
#[cfg(not(windows))]
pub fn read(_provider: &str) -> Result<Option<String>, String> {
    Err("当前平台不支持 Windows 凭据管理器".to_string())
}

#[cfg(windows)]
mod imp {
    use super::{credential_target, USER_NAME};
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::null_mut;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND};
    use windows_sys::Win32::Security::Credentials::{
        CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    /// 转为以 NUL 结尾的 UTF-16。
    fn wide(value: &str) -> Vec<u16> {
        std::ffi::OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    /// 保存 API Key。
    pub fn write(provider: &str, key: &str) -> Result<(), String> {
        let target = wide(&credential_target(provider));
        let user = wide(USER_NAME);
        let mut blob = key.as_bytes().to_vec();

        // 用 zeroed 构造，避免依赖 windows-sys 各版本对 FILETIME 的 Default 实现。
        let mut credential: CREDENTIALW = unsafe { std::mem::zeroed() };
        credential.Type = CRED_TYPE_GENERIC;
        credential.TargetName = target.as_ptr() as *mut u16;
        credential.CredentialBlobSize = blob.len() as u32;
        credential.CredentialBlob = blob.as_mut_ptr();
        credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
        credential.UserName = user.as_ptr() as *mut u16;

        let ok = unsafe { CredWriteW(&credential, 0) };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            return Err(format!(
                "保存 API Key 到 Windows 凭据管理器失败（错误 {code}）"
            ));
        }

        Ok(())
    }

    /// 读取 API Key；不存在时返回 None。
    pub fn read(provider: &str) -> Result<Option<String>, String> {
        let target = wide(&credential_target(provider));
        let mut credential: *mut CREDENTIALW = null_mut();

        let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            if code == ERROR_NOT_FOUND {
                return Ok(None);
            }

            return Err(format!("读取 Windows 凭据管理器失败（错误 {code}）"));
        }

        if credential.is_null() {
            return Ok(None);
        }

        let text = unsafe {
            let entry = &*credential;
            if entry.CredentialBlob.is_null() || entry.CredentialBlobSize == 0 {
                Ok(String::new())
            } else {
                let bytes = std::slice::from_raw_parts(
                    entry.CredentialBlob,
                    entry.CredentialBlobSize as usize,
                );
                String::from_utf8(bytes.to_vec())
            }
        };
        unsafe { CredFree(credential as *const c_void) };

        match text {
            Ok(value) => Ok(Some(value)),
            Err(_) => Err("凭据管理器中的 API Key 不是有效 UTF-8".to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::credential_target;

    #[test]
    fn target_name_is_provider_scoped() {
        assert_eq!(credential_target("deepseek"), "Kotana/provider/deepseek");
    }
}
