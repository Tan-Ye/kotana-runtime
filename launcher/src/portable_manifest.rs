//! 便携包发布清单校验。
//!
//! 生产环境启动 Runtime 前必须校验便携包固定文件的版本、大小和 SHA-256。
//! `data/` 不在清单中，它是运行时可变数据；开发环境不要求清单。

use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io;
use std::path::{Component, Path};

const MANIFEST_FILE: &str = "portable-manifest.json";
const SCHEMA_VERSION: u32 = 1;
const PRODUCT: &str = "kotana";
const PLATFORM: &str = "win32-x64";
const SHA256_LENGTH: usize = 64;

/// 便携包清单中的文件记录。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManifestFile {
    path: String,
    size: u64,
    sha256: String,
}

/// 便携包清单契约。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PortableManifest {
    schema_version: u32,
    product: String,
    version: String,
    platform: String,
    created_at: String,
    files: Vec<ManifestFile>,
}

/// 校验生产便携包根目录。
pub fn validate(root: &Path) -> Result<(), String> {
    let manifest_path = root.join(MANIFEST_FILE);
    match fs::symlink_metadata(&manifest_path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() || is_reparse_point(&meta) {
                return Err(format!(
                    "PORTABLE_MANIFEST_SYMLINK_NOT_ALLOWED: 便携包清单不能是符号链接或 reparse point：{MANIFEST_FILE}"
                ));
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(format!(
                "PORTABLE_MANIFEST_MISSING: 找不到便携包清单：{}",
                manifest_path.display()
            ));
        }
        Err(error) => {
            return Err(format!(
                "PORTABLE_MANIFEST_READ_FAILED: 无法访问便携包清单 {}：{error}",
                manifest_path.display()
            ));
        }
    }
    let text = fs::read_to_string(&manifest_path).map_err(|error| {
        if error.kind() == io::ErrorKind::NotFound {
            format!(
                "PORTABLE_MANIFEST_MISSING: 找不到便携包清单：{}",
                manifest_path.display()
            )
        } else {
            format!(
                "PORTABLE_MANIFEST_READ_FAILED: 无法读取便携包清单 {}：{error}",
                manifest_path.display()
            )
        }
    })?;

    let manifest: PortableManifest = serde_json::from_str(&text).map_err(|error| {
        format!(
            "PORTABLE_MANIFEST_INVALID_JSON: 无法解析便携包清单 {}：{error}",
            manifest_path.display()
        )
    })?;

    validate_manifest(root, &manifest)
}

fn validate_manifest(root: &Path, manifest: &PortableManifest) -> Result<(), String> {
    if manifest.schema_version != SCHEMA_VERSION {
        let code = if manifest.schema_version > SCHEMA_VERSION {
            "PORTABLE_MANIFEST_UNSUPPORTED_SCHEMA"
        } else {
            "PORTABLE_MANIFEST_INVALID_SCHEMA"
        };
        return Err(format!(
            "{code}: 不支持的 schemaVersion：{}",
            manifest.schema_version
        ));
    }
    if manifest.product != PRODUCT {
        return Err(format!(
            "PORTABLE_MANIFEST_INVALID_PRODUCT: product 必须是 {PRODUCT}，实际为 {}",
            manifest.product
        ));
    }
    if manifest.platform != PLATFORM {
        return Err(format!(
            "PORTABLE_MANIFEST_INVALID_PLATFORM: platform 必须是 {PLATFORM}，实际为 {}",
            manifest.platform
        ));
    }
    if !is_valid_version(&manifest.version) {
        return Err("PORTABLE_MANIFEST_INVALID_VERSION: version 必须是 x.y.z 格式".to_string());
    }
    if manifest.created_at.trim().is_empty() {
        return Err("PORTABLE_MANIFEST_INVALID_CREATED_AT: createdAt 不能为空".to_string());
    }
    if manifest.files.is_empty() {
        return Err("PORTABLE_MANIFEST_INVALID_FILES: files 不能为空".to_string());
    }

    let package_version = read_app_version(root)?;
    if manifest.version != package_version {
        return Err(format!(
            "PORTABLE_MANIFEST_VERSION_MISMATCH: 清单版本 {} 与 app/package.json 版本 {} 不一致",
            manifest.version, package_version
        ));
    }
    let launcher_version = env!("CARGO_PKG_VERSION");
    if manifest.version != launcher_version {
        return Err(format!(
            "PORTABLE_MANIFEST_LAUNCHER_VERSION_MISMATCH: 清单版本 {} 与启动器构建版本 {} 不一致",
            manifest.version, launcher_version
        ));
    }

    let mut seen = HashSet::new();
    let mut seen_lower = HashSet::new();
    let mut previous_path = None::<&str>;
    for file in &manifest.files {
        validate_manifest_path(root, file, &mut seen, &mut seen_lower, &mut previous_path)?;
    }

    for required in [
        "node.exe",
        "kotana-launcher.exe",
        "app/package.json",
        "app/dist/cli/entry.js",
    ] {
        if !seen.contains(required) {
            return Err(format!(
                "PORTABLE_MANIFEST_REQUIRED_FILE_MISSING: 清单缺少启动所需文件：{required}"
            ));
        }
    }

    let actual_files = collect_fixed_files(root, root)?;
    for actual in actual_files {
        if !seen.contains(&actual) {
            return Err(format!(
                "PORTABLE_MANIFEST_UNLISTED_FILE: 便携包存在未列入清单的固定文件：{actual}"
            ));
        }
    }

    Ok(())
}

fn is_valid_version(version: &str) -> bool {
    let core = version.split(['-', '+']).next().unwrap_or("");
    let parts: Vec<_> = core.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|part| {
            !part.is_empty() && part.chars().all(|character| character.is_ascii_digit())
        })
}

fn is_ignored_runtime_log(relative: &str) -> bool {
    matches!(
        relative.to_ascii_lowercase().as_str(),
        "debug.log" | "web-console/debug.log" | "pet/debug.log"
    )
}

fn collect_fixed_files(root: &Path, current: &Path) -> Result<HashSet<String>, String> {
    let mut files = HashSet::new();
    for entry in fs::read_dir(current).map_err(|error| {
        format!(
            "PORTABLE_MANIFEST_DIRECTORY_READ_FAILED: 无法读取便携包目录 {}：{error}",
            current.display()
        )
    })? {
        let entry = entry.map_err(|error| {
            format!(
                "PORTABLE_MANIFEST_DIRECTORY_READ_FAILED: 无法读取便携包目录 {}：{error}",
                current.display()
            )
        })?;
        let entry_path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let relative = entry_path
            .strip_prefix(root)
            .unwrap_or(entry_path.as_path())
            .to_string_lossy()
            .replace('\\', "/");

        if relative == MANIFEST_FILE {
            continue;
        }

        let metadata = fs::symlink_metadata(&entry_path).map_err(|error| {
            format!("PORTABLE_MANIFEST_PATH_ACCESS_FAILED: 无法访问便携包路径 {relative}：{error}")
        })?;
        if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
            return Err(format!(
                "PORTABLE_MANIFEST_SYMLINK_NOT_ALLOWED: 便携包不能包含符号链接或 reparse point：{relative}"
            ));
        }
        if current == root && name == "data" {
            if !metadata.is_dir() {
                return Err(
                    "PORTABLE_MANIFEST_MUTABLE_ROOT_INVALID: 便携包的 data 必须是普通目录"
                        .to_string(),
                );
            }
            continue;
        }
        // 根目录的隐藏文件/目录也属于固定文件，必须纳入清单，不能静默跳过。
        if metadata.is_dir() {
            files.extend(collect_fixed_files(root, &entry_path)?);
        } else if metadata.is_file() {
            if is_ignored_runtime_log(&relative) {
                continue;
            }
            files.insert(relative);
        } else {
            return Err(format!(
                "PORTABLE_MANIFEST_UNSUPPORTED_ENTRY: 便携包包含无法纳入清单的文件系统条目：{relative}"
            ));
        }
    }
    Ok(files)
}

fn validate_manifest_path<'a>(
    root: &Path,
    file: &'a ManifestFile,
    seen: &mut HashSet<String>,
    seen_lower: &mut HashSet<String>,
    previous_path: &mut Option<&'a str>,
) -> Result<(), String> {
    let path = file.path.as_str();
    if path.is_empty()
        || path.len() > 4096
        || path.contains('\\')
        || path.contains(':')
        || path.starts_with('/')
        || path.contains('\0')
    {
        return Err(format!(
            "PORTABLE_MANIFEST_INVALID_PATH: 清单路径不是安全的相对 POSIX 路径：{path}"
        ));
    }
    if path == MANIFEST_FILE {
        return Err(
            "PORTABLE_MANIFEST_INVALID_PATH: 清单不能把 portable-manifest.json 列入 files"
                .to_string(),
        );
    }
    if is_ignored_runtime_log(path) {
        return Err(format!(
            "PORTABLE_MANIFEST_INVALID_PATH: 运行时动态日志文件不能列入 files：{path}"
        ));
    }

    let path_object = Path::new(path);
    if path_object
        .components()
        .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(format!(
            "PORTABLE_MANIFEST_INVALID_PATH: 清单路径包含路径逃逸或非法段：{path}"
        ));
    }
    if let Some(previous) = *previous_path {
        if previous >= path {
            return Err(
                "PORTABLE_MANIFEST_UNSORTED_FILES: 清单 files 必须按 path 使用确定性升序排列"
                    .to_string(),
            );
        }
    }
    *previous_path = Some(path);
    if !seen.insert(file.path.clone()) || !seen_lower.insert(file.path.to_ascii_lowercase()) {
        return Err(format!(
            "PORTABLE_MANIFEST_DUPLICATE_FILE: files 中存在重复路径：{path}"
        ));
    }

    let target = root.join(path_object);
    let metadata = symlink_metadata(root, &target, path)?;
    if metadata.file_type().is_symlink() {
        return Err(format!(
            "PORTABLE_MANIFEST_SYMLINK_NOT_ALLOWED: 清单路径不能经过符号链接：{path}"
        ));
    }
    if !metadata.is_file() {
        return Err(format!(
            "PORTABLE_MANIFEST_FILE_NOT_REGULAR: 清单路径不是普通文件：{path}"
        ));
    }
    if file.sha256.len() != SHA256_LENGTH
        || !file
            .sha256
            .chars()
            .all(|character| character.is_ascii_hexdigit())
        || file
            .sha256
            .chars()
            .any(|character| character.is_ascii_uppercase())
    {
        return Err(format!(
            "PORTABLE_MANIFEST_INVALID_HASH: 文件 sha256 不是小写 64 位十六进制：{path}"
        ));
    }
    if metadata.len() != file.size {
        return Err(format!(
            "PORTABLE_MANIFEST_FILE_SIZE_MISMATCH: {path} 的大小为 {}，清单为 {}",
            metadata.len(),
            file.size
        ));
    }

    let actual_hash = sha256_file(&target).map_err(|error| {
        format!("PORTABLE_MANIFEST_FILE_READ_FAILED: 无法读取清单文件 {path}：{error}")
    })?;
    if actual_hash != file.sha256 {
        return Err(format!(
            "PORTABLE_MANIFEST_FILE_HASH_MISMATCH: {path} 的 sha256 为 {actual_hash}，清单为 {}",
            file.sha256
        ));
    }

    Ok(())
}

fn symlink_metadata(root: &Path, path: &Path, manifest_path: &str) -> Result<fs::Metadata, String> {
    let relative = path.strip_prefix(root).unwrap_or(path);
    let mut current = root.to_path_buf();
    for component in relative.components() {
        current.push(component.as_os_str());
        let metadata = fs::symlink_metadata(&current).map_err(|error| {
            if error.kind() == io::ErrorKind::NotFound {
                format!(
                    "PORTABLE_MANIFEST_FILE_MISSING: 清单列出的文件不存在：{manifest_path}"
                )
            } else {
                format!(
                    "PORTABLE_MANIFEST_PATH_ACCESS_FAILED: 无法访问清单路径 {manifest_path}：{error}"
                )
            }
        })?;
        if metadata.file_type().is_symlink() || is_reparse_point(&metadata) {
            return Err(format!(
                "PORTABLE_MANIFEST_SYMLINK_NOT_ALLOWED: 清单路径不能经过符号链接：{manifest_path}"
            ));
        }
    }

    fs::symlink_metadata(path).map_err(|error| {
        format!("PORTABLE_MANIFEST_PATH_ACCESS_FAILED: 无法访问清单路径 {manifest_path}：{error}")
    })
}

#[cfg(windows)]
fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;

    metadata.file_attributes() & 0x400 != 0
}

#[cfg(not(windows))]
fn is_reparse_point(_metadata: &fs::Metadata) -> bool {
    false
}

fn read_app_version(root: &Path) -> Result<String, String> {
    let path = root.join("app").join("package.json");
    let text = fs::read_to_string(&path).map_err(|error| {
        format!(
            "PORTABLE_MANIFEST_VERSION_SOURCE_MISSING: 无法读取版本来源 {}：{error}",
            path.display()
        )
    })?;
    let value: serde_json::Value = serde_json::from_str(&text).map_err(|error| {
        format!(
            "PORTABLE_MANIFEST_VERSION_SOURCE_INVALID: 无法解析版本来源 {}：{error}",
            path.display()
        )
    })?;
    let version = value
        .get("version")
        .and_then(serde_json::Value::as_str)
        .filter(|version| !version.trim().is_empty())
        .ok_or_else(|| {
            format!(
                "PORTABLE_MANIFEST_VERSION_SOURCE_INVALID: {} 缺少非空 version",
                path.display()
            )
        })?;
    Ok(version.to_string())
}

fn sha256_file(path: &Path) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = std::io::Read::read(&mut file, &mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{create_dir_all, remove_dir_all, write};
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_root(label: &str) -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("kotana-portable-{label}-{suffix}"));
        let _ = remove_dir_all(&root);
        create_dir_all(root.join("app").join("dist").join("cli")).unwrap();
        write(
            root.join("app").join("package.json"),
            format!(r#"{{"version":"{}"}}"#, env!("CARGO_PKG_VERSION")),
        )
        .unwrap();
        write(root.join("node.exe"), b"node").unwrap();
        write(root.join("kotana-launcher.exe"), b"launcher").unwrap();
        write(
            root.join("app").join("dist").join("cli").join("entry.js"),
            b"entry",
        )
        .unwrap();
        root
    }

    fn file_record(root: &Path, path: &str) -> ManifestFile {
        let target = root.join(path);
        let metadata = fs::metadata(&target).unwrap();
        ManifestFile {
            path: path.to_string(),
            size: metadata.len(),
            sha256: sha256_file(&target).unwrap(),
        }
    }

    fn manifest(files: Vec<ManifestFile>) -> PortableManifest {
        PortableManifest {
            schema_version: 1,
            product: PRODUCT.to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            platform: PLATFORM.to_string(),
            created_at: "2026-12-06T00:00:00Z".to_string(),
            files,
        }
    }

    fn complete_manifest(root: &Path) -> PortableManifest {
        let mut files = vec![
            file_record(root, "node.exe"),
            file_record(root, "kotana-launcher.exe"),
            file_record(root, "app/package.json"),
            file_record(root, "app/dist/cli/entry.js"),
        ];
        files.sort_by(|left, right| left.path.cmp(&right.path));
        manifest(files)
    }

    #[test]
    fn accepts_complete_manifest() {
        let root = temp_root("valid");
        assert!(validate_manifest(&root, &complete_manifest(&root)).is_ok());
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_missing_manifest() {
        let root = temp_root("missing");
        let error = validate(&root).unwrap_err();
        assert!(error.starts_with("PORTABLE_MANIFEST_MISSING:"));
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_corrupt_json_and_future_schema() {
        let root = temp_root("schema");
        write(root.join(MANIFEST_FILE), b"{not-json").unwrap();
        let error = validate(&root).unwrap_err();
        assert!(error.starts_with("PORTABLE_MANIFEST_INVALID_JSON:"));

        let mut future = complete_manifest(&root);
        future.schema_version = 2;
        let error = validate_manifest(&root, &future).unwrap_err();
        assert!(error.starts_with("PORTABLE_MANIFEST_UNSUPPORTED_SCHEMA:"));
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_tampered_size_and_hash() {
        let root = temp_root("tamper");
        let mut changed = complete_manifest(&root);
        changed.files[0].size += 1;
        let error = validate_manifest(&root, &changed).unwrap_err();
        assert!(error.starts_with("PORTABLE_MANIFEST_FILE_SIZE_MISMATCH:"));

        let mut changed = complete_manifest(&root);
        changed.files[0].sha256 = "0".repeat(64);
        let error = validate_manifest(&root, &changed).unwrap_err();
        assert!(error.starts_with("PORTABLE_MANIFEST_FILE_HASH_MISMATCH:"));
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_unlisted_fixed_file() {
        let root = temp_root("unlisted");
        write(root.join("unexpected.dll"), b"unexpected").unwrap();
        let error = validate_manifest(&root, &complete_manifest(&root)).unwrap_err();
        assert!(error.starts_with("PORTABLE_MANIFEST_UNLISTED_FILE:"));
        remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_escape_and_absolute_paths() {
        let root = temp_root("paths");
        for path in ["../outside", "/absolute", "app\\package.json"] {
            let mut candidate = complete_manifest(&root);
            candidate.files[0].path = path.to_string();
            candidate
                .files
                .sort_by(|left, right| left.path.cmp(&right.path));
            let error = validate_manifest(&root, &candidate).unwrap_err();
            assert!(error.starts_with("PORTABLE_MANIFEST_INVALID_PATH:"));
        }
        remove_dir_all(root).unwrap();
    }

    #[test]
    fn ignores_runtime_debug_logs_but_rejects_other_unlisted_files() {
        let root = temp_root("debug-log");
        create_dir_all(root.join("web-console")).unwrap();
        let manifest = complete_manifest(&root);

        // 首次运行新建或二次运行追加 debug.log 均不阻断启动校验。
        write(root.join("debug.log"), b"first line\n").unwrap();
        write(root.join("web-console").join("debug.log"), b"wv2\n").unwrap();
        assert!(validate_manifest(&root, &manifest).is_ok());

        write(root.join("debug.log"), b"first line\nsecond line\n").unwrap();
        assert!(validate_manifest(&root, &manifest).is_ok());

        // 若清单显式列入 debug.log，必须拒绝。
        let mut bad_manifest = manifest.clone();
        bad_manifest.files.push(ManifestFile {
            path: "debug.log".to_string(),
            size: 10,
            sha256: "0".repeat(64),
        });
        bad_manifest
            .files
            .sort_by(|left, right| left.path.cmp(&right.path));
        let listed_err = validate_manifest(&root, &bad_manifest).unwrap_err();
        assert!(listed_err.starts_with("PORTABLE_MANIFEST_INVALID_PATH:"));

        // 非白名单的新增文件仍被严格拒绝。
        write(root.join("unexpected.dll"), b"bad").unwrap();
        let error = validate_manifest(&root, &manifest).unwrap_err();
        assert!(error.starts_with("PORTABLE_MANIFEST_UNLISTED_FILE:"));
        remove_dir_all(root).unwrap();
    }
}
