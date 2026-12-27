//! 启动器布局解析。
//!
//! 启动器既能在仓库里直接运行（development），也能放在便携包根目录运行
//! （production）。这里集中处理根目录、数据目录、node、桌宠和值班台 exe
//! 的定位，避免其它模块各自猜路径。

use std::env;
use std::path::{Path, PathBuf};

/// 启动器识别的运行环境。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Environment {
    /// 仓库内开发：数据目录使用 `.kotana-dev/`，桌宠源码可自动构建。
    Development,
    /// 便携包：数据目录使用安装目录下的 `data/`。
    Production,
}

impl Environment {
    /// 转换为 Runtime 使用的环境变量值。
    pub fn as_str(self) -> &'static str {
        match self {
            Environment::Development => "development",
            Environment::Production => "production",
        }
    }
}

/// 启动器运行所需的全部本机路径。
#[derive(Debug, Clone)]
pub struct Layout {
    /// 便携包根目录或仓库根目录。
    pub root: PathBuf,
    /// 当前运行环境。
    pub environment: Environment,
    /// Kotana 数据目录。
    pub data_dir: PathBuf,
    /// 启动 Runtime 使用的 node.exe；找不到时为 None。
    pub node_exe: Option<PathBuf>,
    /// Runtime 无头入口 `app/dist/cli/entry.js`。
    pub runtime_entry: PathBuf,
    /// 桌宠打包目录；开发环境未构建时为 None。
    pub pet_dir: Option<PathBuf>,
    /// 值班台 exe；未构建时为 None。
    pub web_console_exe: Option<PathBuf>,
}

/// 读取环境变量的函数；测试时注入静态表，生产时读取进程环境。
pub type EnvLookup<'a> = dyn Fn(&str) -> Option<String> + 'a;

/// 从当前进程环境解析布局。
pub fn resolve_from_process(exe_dir: &Path) -> Result<Layout, String> {
    resolve_layout(&|name| env::var(name).ok(), exe_dir)
}

/// 解析布局。
///
/// 根目录优先级：`KOTANA_LAUNCHER_ROOT` > `exe_dir` 及其最多 8 层父目录。
/// 根目录必须包含 `app/package.json`，否则返回可读错误。
pub fn resolve_layout(lookup: &EnvLookup<'_>, exe_dir: &Path) -> Result<Layout, String> {
    let root = find_root(lookup, exe_dir).ok_or_else(|| {
        format!(
            "找不到 Kotana 根目录（需要 app/package.json）。启动器当前位于 {}，\
             请把启动器放到便携包根目录，或设置 KOTANA_LAUNCHER_ROOT。",
            exe_dir.display()
        )
    })?;

    let environment = if root.join("pnpm-workspace.yaml").is_file() {
        Environment::Development
    } else {
        Environment::Production
    };

    let data_dir = match non_empty(lookup("KOTANA_DATA_DIR")) {
        Some(value) => absolute_from(&root, Path::new(&value)),
        None => match environment {
            Environment::Development => root.join(".kotana-dev"),
            Environment::Production => root.join("data"),
        },
    };

    let node_exe = resolve_node(lookup, &root);
    let pet_dir = resolve_pet_dir(lookup, &root, environment);
    let web_console_exe = resolve_web_console(lookup, &root, environment);

    Ok(Layout {
        runtime_entry: root.join("app").join("dist").join("cli").join("entry.js"),
        root,
        environment,
        data_dir,
        node_exe,
        pet_dir,
        web_console_exe,
    })
}

/// 查找根目录。
fn find_root(lookup: &EnvLookup<'_>, exe_dir: &Path) -> Option<PathBuf> {
    if let Some(value) = non_empty(lookup("KOTANA_LAUNCHER_ROOT")) {
        let root = absolute_from(exe_dir, Path::new(&value));
        // 显式指定的根目录同样必须是有效的 Kotana 根目录。
        return root
            .join("app")
            .join("package.json")
            .is_file()
            .then_some(root);
    }

    let mut current = exe_dir.to_path_buf();
    for _ in 0..=8 {
        if current.join("app").join("package.json").is_file() {
            return Some(current);
        }

        match current.parent() {
            Some(parent) => current = parent.to_path_buf(),
            None => break,
        }
    }

    None
}

/// 解析 node.exe。
fn resolve_node(lookup: &EnvLookup<'_>, root: &Path) -> Option<PathBuf> {
    if let Some(value) = non_empty(lookup("KOTANA_NODE_EXE")) {
        return Some(absolute_from(root, Path::new(&value)));
    }

    let bundled = root.join(node_file_name());
    if bundled.is_file() {
        return Some(bundled);
    }

    find_on_path(node_file_name())
}

/// 解析桌宠目录。
fn resolve_pet_dir(
    lookup: &EnvLookup<'_>,
    root: &Path,
    environment: Environment,
) -> Option<PathBuf> {
    if let Some(value) = non_empty(lookup("KOTANA_PET_DIR"))
        .or_else(|| non_empty(lookup("KOTANA_PET_BUNDLED_DIR")))
    {
        return Some(absolute_from(root, Path::new(&value)));
    }

    let candidate = match environment {
        Environment::Development => root.join("app").join("resources").join("pet"),
        Environment::Production => root.join("pet"),
    };

    candidate.is_dir().then_some(candidate)
}

/// 解析值班台 exe。
fn resolve_web_console(
    lookup: &EnvLookup<'_>,
    root: &Path,
    environment: Environment,
) -> Option<PathBuf> {
    if let Some(value) = non_empty(lookup("KOTANA_WEB_CONSOLE_EXE")) {
        return Some(absolute_from(root, Path::new(&value)));
    }

    let candidates = match environment {
        Environment::Development => vec![
            root.join("surfaces")
                .join("web-console")
                .join("src-tauri")
                .join("target")
                .join("release")
                .join("kotana-web-console.exe"),
            root.join("surfaces")
                .join("web-console")
                .join("src-tauri")
                .join("target")
                .join("debug")
                .join("kotana-web-console.exe"),
        ],
        Environment::Production => vec![root.join("web-console").join("kotana-web-console.exe")],
    };

    candidates.into_iter().find(|path| path.is_file())
}

/// 在 PATH 中查找可执行文件。
fn find_on_path(file_name: &str) -> Option<PathBuf> {
    let path = env::var_os("PATH")?;

    env::split_paths(&path)
        .map(|dir| dir.join(file_name))
        .find(|candidate| candidate.is_file())
}

/// 当前平台的可执行文件名。
fn node_file_name() -> &'static str {
    if cfg!(windows) {
        "node.exe"
    } else {
        "node"
    }
}

/// 把相对路径按给定基准目录解析为绝对路径。
fn absolute_from(base: &Path, value: &Path) -> PathBuf {
    if value.is_absolute() {
        value.to_path_buf()
    } else {
        base.join(value)
    }
}

/// 把空字符串和空白字符串视为未设置。
fn non_empty(value: Option<String>) -> Option<String> {
    value.and_then(|value| {
        let trimmed = value.trim().to_string();
        (!trimmed.is_empty()).then_some(trimmed)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    static COUNTER: AtomicU64 = AtomicU64::new(0);

    /// 创建隔离的临时目录。
    fn temp_dir(label: &str) -> PathBuf {
        let id = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = env::temp_dir().join(format!(
            "kotana-launcher-layout-{}-{}-{}",
            std::process::id(),
            id,
            label
        ));
        if dir.exists() {
            fs::remove_dir_all(&dir).unwrap();
        }
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 创建仓库形态的根目录。
    fn repo_root(label: &str, workspace_file: bool) -> PathBuf {
        let root = temp_dir(label);
        fs::create_dir_all(root.join("app")).unwrap();
        fs::write(root.join("app").join("package.json"), "{}").unwrap();
        if workspace_file {
            fs::write(root.join("pnpm-workspace.yaml"), "packages:\n").unwrap();
        }
        root
    }

    fn lookup<'a>(values: &'a HashMap<&str, String>) -> impl Fn(&str) -> Option<String> + 'a {
        move |name| values.get(name).cloned()
    }

    #[test]
    fn finds_root_from_nested_exe_dir() {
        let root = repo_root("nested", true);
        let exe_dir = root.join("launcher").join("target").join("debug");
        fs::create_dir_all(&exe_dir).unwrap();

        let values = HashMap::new();
        let layout = resolve_layout(&lookup(&values), &exe_dir).unwrap();

        assert_eq!(layout.root, root);
        assert_eq!(layout.environment, Environment::Development);
        assert_eq!(layout.data_dir, root.join(".kotana-dev"));
        assert_eq!(
            layout.runtime_entry,
            root.join("app").join("dist").join("cli").join("entry.js")
        );
    }

    #[test]
    fn production_without_workspace_uses_data_dir() {
        let root = repo_root("portable", false);
        let values = HashMap::new();

        let layout = resolve_layout(&lookup(&values), &root).unwrap();

        assert_eq!(layout.environment, Environment::Production);
        assert_eq!(layout.data_dir, root.join("data"));
    }

    #[test]
    fn env_overrides_root_and_data_dir() {
        let root = repo_root("env", true);
        let other = temp_dir("other-data");
        let mut values = HashMap::new();
        values.insert("KOTANA_LAUNCHER_ROOT", root.to_string_lossy().to_string());
        values.insert("KOTANA_DATA_DIR", other.to_string_lossy().to_string());

        let layout = resolve_layout(&lookup(&values), Path::new("unused")).unwrap();

        assert_eq!(layout.root, root);
        assert_eq!(layout.data_dir, other);
    }

    #[test]
    fn relative_data_dir_is_resolved_against_root() {
        let root = repo_root("relative", true);
        let mut values = HashMap::new();
        values.insert("KOTANA_DATA_DIR", "var/data".to_string());

        let layout = resolve_layout(&lookup(&values), &root).unwrap();

        assert_eq!(layout.data_dir, root.join("var").join("data"));
    }

    #[test]
    fn missing_root_is_an_error() {
        let dir = temp_dir("empty");
        let mut values = HashMap::new();
        values.insert("KOTANA_LAUNCHER_ROOT", dir.to_string_lossy().to_string());

        let error = resolve_layout(&lookup(&values), &dir).unwrap_err();

        assert!(error.contains("找不到 Kotana 根目录"));
    }

    #[test]
    fn development_web_console_prefers_release_then_debug() {
        let root = repo_root("web-console", true);
        let target = root.join("surfaces").join("web-console").join("src-tauri").join("target");
        fs::create_dir_all(target.join("debug")).unwrap();
        let debug_exe = target.join("debug").join("kotana-web-console.exe");
        fs::write(&debug_exe, "").unwrap();

        let values = HashMap::new();
        let layout = resolve_layout(&lookup(&values), &root).unwrap();
        assert_eq!(layout.web_console_exe, Some(debug_exe.clone()));

        fs::create_dir_all(target.join("release")).unwrap();
        let release_exe = target.join("release").join("kotana-web-console.exe");
        fs::write(&release_exe, "").unwrap();

        let layout = resolve_layout(&lookup(&values), &root).unwrap();
        assert_eq!(layout.web_console_exe, Some(release_exe));
    }

    #[test]
    fn production_pet_dir_is_required_location() {
        let root = repo_root("pet", false);
        fs::create_dir_all(root.join("pet")).unwrap();

        let values = HashMap::new();
        let layout = resolve_layout(&lookup(&values), &root).unwrap();

        assert_eq!(layout.pet_dir, Some(root.join("pet")));
    }
}
