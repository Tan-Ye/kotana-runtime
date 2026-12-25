/**
 * 精选的可调用软件目录。
 *
 * 这里只收录有明确命令行、脚本 API 或 COM 调用方式的软件，不做全量注册表
 * 安装项枚举。每个条目都要能回答三个问题：能不能调用、能用来做什么、
 * 装不上或调不动时有什么替代方案。
 *
 * 字段约定：
 * - commands：PATH 中查找的命令名（Windows 会按 PATHEXT 尝试 .exe/.cmd）。
 * - windowsPaths：PATH 找不到时的已知安装路径，支持 %LOCALAPPDATA% 这类变量。
 * - windowsDisplayNames：注册表卸载项里的显示名；用于安装到非标准盘符的 GUI 软件。
 * - windowsExeNames：注册表 InstallLocation / DisplayIcon 所在目录下的可执行文件名。
 * - versionArgs：连接测试参数，能快速退出并输出版本即为可用。
 * - capabilities：中文用途，给派活时判断“这活该用哪个工具”。
 * - tasks：可以直接派给它的具体任务示例。
 * - methods：实际调用示例。
 * - alternatives：不可用时的替代方案。
 * - callableVia：仅 GUI 软件通过 COM 等方式调用时标注调用通道。
 */
export type SoftwareKind = "cli" | "app" | "program";

/** 当前仓库可能注册的执行器标识。 */
export type ExecutorId =
  | "windows-shell"
  | "browser"
  | "chromium-headless"
  | "powershell-com"
  | "steam-protocol"
  | "uiautomation";

/** 一条结构化的能力定义。 */
export interface SoftwareAction {
  readonly id: string;
  readonly executor: ExecutorId;
  readonly risk: "low" | "medium" | "high";
  readonly description: string;
}

/** 单个精选软件的静态定义。 */
export interface SoftwareDefinition {
  readonly id: string;
  readonly name: string;
  readonly kind: SoftwareKind;
  /** PATH 中查找的命令名。 */
  readonly commands?: readonly string[];
  /** PATH 找不到时的已知 Windows 安装路径，支持 %LOCALAPPDATA% 这类变量。 */
  readonly windowsPaths?: readonly string[];
  /** 注册表卸载项里的显示名；用于安装到非标准盘符的 GUI 软件。 */
  readonly windowsDisplayNames?: readonly string[];
  /** 注册表安装目录下要查找的可执行文件名。 */
  readonly windowsExeNames?: readonly string[];
  /** 连接测试参数，能快速退出并输出版本即为可用。 */
  readonly versionArgs?: readonly string[];
  /** 版本来源；浏览器等程序不用 --version，直接读文件版本或注册表。 */
  readonly versionSource?: "command" | "file";
  /** 结构化的能力定义；只有声明了动作的能力才可能对应真实执行器。 */
  readonly actions?: readonly SoftwareAction[];
  /** 是否声明了自动化能力。 */
  readonly automationSupported?: boolean;
  /** 中文用途。 */
  readonly capabilities: readonly string[];
  /** 可以直接派给它的具体任务示例。 */
  readonly tasks: readonly string[];
  /** 实际调用示例。 */
  readonly methods: readonly string[];
  /** 不可用时的替代方案。 */
  readonly alternatives: readonly string[];
  /** 仅 GUI 软件通过 COM 等方式调用时标注调用通道。 */
  readonly callableVia?: string;
}

export const SOFTWARE_CATALOG: readonly SoftwareDefinition[] = [
  {
    id: "calculator",
    name: "计算器",
    kind: "app",
    windowsPaths: ["%SystemRoot%\\System32\\calc.exe"],
    windowsExeNames: ["calc.exe"],
    versionSource: "file",
    automationSupported: true,
    actions: [
      {
        id: "launch",
        executor: "windows-shell",
        risk: "low",
        description: "启动 Windows 计算器",
      },
    ],
    capabilities: ["启动系统计算器"],
    tasks: ["打开计算器"],
    methods: ["start calc.exe", "calc.exe"],
    alternatives: ["在开始菜单中搜索“计算器”，或从 Microsoft Store 安装"],
  },
  {
    id: "git",
    name: "Git",
    kind: "cli",
    commands: ["git"],
    versionArgs: ["--version"],
    windowsPaths: [
      "%ProgramFiles%\\Git\\cmd\\git.exe",
      "%ProgramFiles(x86)%\\Git\\cmd\\git.exe",
      "%LOCALAPPDATA%\\Programs\\Git\\cmd\\git.exe",
    ],
    capabilities: [
      "版本控制：查看状态、提交、分支、合并与回溯",
      "对比改动（git diff）与查看提交历史（git log）",
      "克隆、拉取和推送远程仓库",
    ],
    tasks: [
      "查看当前改动并总结",
      "创建或切换分支并提交",
      "对比两个版本或提交的差异",
      "查看最近提交历史",
    ],
    methods: [
      "git status",
      "git log --oneline -n 20",
      "git diff",
      "git clone <仓库地址>",
    ],
    alternatives: [
      "未安装时无法执行版本控制操作，先安装 Git for Windows 并加入 PATH",
      "只读浏览文件可用 PowerShell 的 Get-ChildItem / Get-Content",
    ],
  },
  {
    id: "node",
    name: "Node.js",
    kind: "cli",
    commands: ["node"],
    versionArgs: ["--version"],
    windowsPaths: [
      "%ProgramFiles%\\nodejs\\node.exe",
      "%LOCALAPPDATA%\\Programs\\nodejs\\node.exe",
    ],
    capabilities: [
      "运行 JavaScript/TypeScript 脚本与一次性代码片段",
      "启动本地服务、构建工具与命令行工具链",
    ],
    tasks: [
      "运行一段 JS/TS 脚本处理数据",
      "启动本地 HTTP 服务",
      "执行项目构建或工具命令",
    ],
    methods: ["node --version", "node script.js", "node -e \"console.log(1)\""],
    alternatives: [
      "安装 Node.js LTS；Kotana 自身运行也依赖 Node",
      "简单系统脚本可改用 PowerShell",
    ],
  },
  {
    id: "pnpm",
    name: "pnpm",
    kind: "cli",
    commands: ["pnpm"],
    versionArgs: ["--version"],
    capabilities: ["安装依赖、运行 package.json 脚本", "管理 monorepo workspace"],
    tasks: [
      "安装或更新项目依赖",
      "运行测试、构建或 lint 脚本",
      "按 workspace 过滤执行子包命令",
    ],
    methods: ["pnpm install", "pnpm test", "pnpm --filter <包名> build"],
    alternatives: ["用 npm 或 yarn 执行同类命令"],
  },
  {
    id: "python",
    name: "Python",
    kind: "cli",
    commands: ["python", "python3", "py"],
    versionArgs: ["--version"],
    capabilities: [
      "运行 Python 脚本、数据处理与自动化",
      "调用第三方库（文档处理、图像、爬虫等）",
    ],
    tasks: [
      "运行 Python 脚本处理数据",
      "调用第三方库做文档、图像或爬虫处理",
      "执行一次性计算或格式转换",
    ],
    methods: ["python --version", "python script.py", "python -c \"print(1)\""],
    alternatives: [
      "未安装时用 Node.js 脚本替代",
      "Windows 可用 py 启动器检查是否已装多个版本",
    ],
  },
  {
    id: "ffmpeg",
    name: "FFmpeg",
    kind: "cli",
    commands: ["ffmpeg"],
    versionArgs: ["-version"],
    capabilities: [
      "音视频转码、压缩、裁剪与拼接",
      "抽取音轨、截取视频帧、生成缩略图",
    ],
    tasks: [
      "批量转码或压缩音视频",
      "从视频截帧生成缩略图",
      "提取音轨或裁剪片段",
    ],
    methods: [
      "ffmpeg -i input.mp4 output.mp3",
      "ffmpeg -ss 00:00:05 -i input.mp4 -frames:v 1 frame.png",
    ],
    alternatives: [
      "未安装时无法批量转码，可安装 FFmpeg 并加入 PATH",
      "简单截帧可尝试用 PowerShell 调用系统解码器，但格式支持有限",
    ],
  },
  {
    id: "magick",
    name: "ImageMagick",
    kind: "cli",
    commands: ["magick"],
    versionArgs: ["-version"],
    capabilities: ["图片裁剪、缩放、旋转与格式转换", "批量加水印、拼接与颜色处理"],
    tasks: [
      "批量缩放或裁剪图片",
      "转换图片格式",
      "给图片加水印或拼接长图",
    ],
    methods: [
      "magick input.png -resize 800x600 output.jpg",
      "magick input.png -crop 200x200+0+0 output.png",
    ],
    alternatives: [
      "用 PowerShell 的 System.Drawing 做简单缩放与格式转换",
      "视频/图片通用的裁剪缩放也可以交给 FFmpeg",
    ],
  },
  {
    id: "7zip",
    name: "7-Zip",
    kind: "cli",
    commands: ["7z", "7za"],
    versionArgs: [],
    windowsPaths: ["%ProgramFiles%\\7-Zip\\7z.exe", "%ProgramFiles(x86)%\\7-Zip\\7z.exe"],
    capabilities: ["压缩与解压 zip/7z/rar 等归档", "批量打包目录、查看归档内容"],
    tasks: [
      "把目录打包成 zip/7z",
      "解压归档到指定目录",
      "查看压缩包内容",
    ],
    methods: ["7z a archive.7z folder\\", "7z x archive.7z -oout", "7z l archive.zip"],
    alternatives: ["PowerShell 的 Compress-Archive / Expand-Archive 可处理 zip"],
  },
  {
    id: "curl",
    name: "curl",
    kind: "cli",
    commands: ["curl"],
    versionArgs: ["--version"],
    capabilities: ["HTTP 请求、文件下载与接口调试", "查看响应头和状态码"],
    tasks: [
      "下载文件到本地",
      "调用 HTTP 接口并检查响应",
      "探测状态码与响应头",
    ],
    methods: [
      "curl -s https://example.com",
      "curl -o file.zip <下载地址>",
      "curl -H \"content-type: application/json\" -d \"{}\" <接口地址>",
    ],
    alternatives: ["PowerShell 的 Invoke-WebRequest / Invoke-RestMethod"],
  },
  {
    id: "powershell",
    name: "PowerShell",
    kind: "cli",
    commands: ["powershell", "pwsh"],
    versionArgs: ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"],
    capabilities: [
      "系统自动化：文件、进程、服务与注册表",
      "调用 COM 组件（Office、浏览器等）",
      "批量执行 Windows 管理命令",
    ],
    tasks: [
      "批量整理文件或目录",
      "查询进程、服务或注册表",
      "通过 COM 操作 Office 或浏览器",
    ],
    methods: [
      "powershell -NoProfile -Command \"Get-Process\"",
      "powershell -File script.ps1",
    ],
    alternatives: ["cmd.exe 批处理能力较弱，复杂自动化仍建议保留 PowerShell"],
  },
  {
    id: "vscode",
    name: "Visual Studio Code",
    kind: "cli",
    commands: ["code"],
    versionArgs: ["--version"],
    windowsPaths: [
      "%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\bin\\code.cmd",
      "%ProgramFiles%\\Microsoft VS Code\\bin\\code.cmd",
    ],
    capabilities: ["打开文件或目录、跳转到指定行", "比较两个文件、安装扩展"],
    tasks: [
      "打开项目或文件到指定行",
      "比较两个文件的差异",
      "安装或管理扩展",
    ],
    methods: ["code .", "code --diff a.txt b.txt", "code --goto file.ts:12"],
    alternatives: ["用系统默认程序打开文件，或由 agent 直接读写文件"],
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe",
      "%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
    windowsDisplayNames: ["Microsoft Edge"],
    windowsExeNames: ["msedge.exe"],
    versionSource: "file",
    automationSupported: true,
    actions: [
      { id: "launch", executor: "windows-shell", risk: "low", description: "启动 Edge" },
      {
        id: "open-url",
        executor: "browser",
        risk: "low",
        description: "在 Edge 中打开 URL",
      },
      {
        id: "dump-dom",
        executor: "chromium-headless",
        risk: "medium",
        description: "用无头 Edge 抓取渲染后的 DOM",
      },
      {
        id: "screenshot",
        executor: "chromium-headless",
        risk: "medium",
        description: "用无头 Edge 截图",
      },
      {
        id: "print-pdf",
        executor: "chromium-headless",
        risk: "medium",
        description: "用无头 Edge 打印 PDF",
      },
    ],
    capabilities: ["启动并打开网页", "无头浏览器：抓取渲染后的 DOM、截图、打印 PDF"],
    tasks: [
      "打开浏览器或指定网页",
      "抓取渲染后的页面 DOM",
      "给网页截图",
      "把网页打印成 PDF",
    ],
    methods: [
      "启动：msedge.exe <URL>",
      "msedge --headless --disable-gpu --dump-dom https://example.com",
      "msedge --headless --screenshot=out.png https://example.com",
    ],
    alternatives: ["静态页面可用 curl 直接抓取；需要渲染时安装 Chrome/Edge"],
  },
  {
    id: "chrome",
    name: "Google Chrome",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe",
      "%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe",
      "%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe",
    ],
    windowsDisplayNames: ["Google Chrome"],
    windowsExeNames: ["chrome.exe"],
    versionSource: "file",
    automationSupported: true,
    actions: [
      { id: "launch", executor: "windows-shell", risk: "low", description: "启动 Chrome" },
      {
        id: "open-url",
        executor: "browser",
        risk: "low",
        description: "在 Chrome 中打开 URL",
      },
      {
        id: "dump-dom",
        executor: "chromium-headless",
        risk: "medium",
        description: "用无头 Chrome 抓取渲染后的 DOM",
      },
      {
        id: "screenshot",
        executor: "chromium-headless",
        risk: "medium",
        description: "用无头 Chrome 截图",
      },
      {
        id: "print-pdf",
        executor: "chromium-headless",
        risk: "medium",
        description: "用无头 Chrome 打印 PDF",
      },
    ],
    capabilities: ["启动并打开网页", "无头浏览器：抓取渲染后的 DOM、截图、打印 PDF"],
    tasks: [
      "打开浏览器或指定网页",
      "抓取渲染后的页面 DOM",
      "给网页截图",
      "把网页打印成 PDF",
    ],
    methods: [
      "启动：chrome.exe <URL>",
      "chrome --headless --disable-gpu --dump-dom https://example.com",
      "chrome --headless --screenshot=out.png https://example.com",
    ],
    alternatives: ["Edge 同样支持 headless；静态页面可用 curl"],
  },
  {
    id: "docker",
    name: "Docker",
    kind: "cli",
    commands: ["docker"],
    versionArgs: ["--version"],
    capabilities: ["运行、构建和管理容器与镜像", "用 Compose 启动多服务环境"],
    tasks: [
      "启动、停止或查看容器",
      "构建或拉取镜像",
      "用 Compose 启动多服务环境",
    ],
    methods: ["docker ps", "docker run --rm hello-world", "docker compose up -d"],
    alternatives: ["未安装 Docker Desktop 时可直接在本机进程或 WSL 中运行"],
  },
  {
    id: "wsl",
    name: "WSL",
    kind: "cli",
    commands: ["wsl"],
    versionArgs: ["--version"],
    capabilities: ["在 Windows 上运行 Linux 发行版命令", "管理发行版与跨系统文件访问"],
    tasks: [
      "执行 Linux 命令",
      "查看或切换发行版",
      "在 Windows 与 Linux 文件系统间操作文件",
    ],
    methods: ["wsl -l -v", "wsl -- uname -a", "wsl -- bash -lc \"ls -la\""],
    alternatives: ["直接用 PowerShell 或 Git Bash 执行同类命令"],
  },
  {
    id: "pandoc",
    name: "Pandoc",
    kind: "cli",
    commands: ["pandoc"],
    versionArgs: ["--version"],
    capabilities: ["Markdown/HTML/DOCX/PDF 等文档格式互转", "批量转换与模板套用"],
    tasks: [
      "Markdown 转 DOCX、HTML 或 PDF",
      "批量转换文档格式",
      "套用模板生成文档",
    ],
    methods: ["pandoc input.md -o output.docx", "pandoc input.md -o output.html --standalone"],
    alternatives: [
      "用 Office COM（Word）另存为 PDF 或 DOCX",
      "用 docx 等库直接生成文档",
    ],
  },
  {
    id: "tesseract",
    name: "Tesseract OCR",
    kind: "cli",
    commands: ["tesseract"],
    versionArgs: ["--version"],
    capabilities: ["图片文字识别（OCR）", "批量提取截图或扫描件中的文字"],
    tasks: [
      "识别截图或扫描件中的文字",
      "批量 OCR 图片",
      "指定中英文语言识别",
    ],
    methods: ["tesseract image.png stdout -l chi_sim+eng", "tesseract image.png out -l eng"],
    alternatives: [
      "调用在线 OCR 接口",
      "中文识别可先安装 chi_sim 语言包；否则只能识别英文",
    ],
  },
  {
    id: "sqlite3",
    name: "SQLite",
    kind: "cli",
    commands: ["sqlite3"],
    versionArgs: ["--version"],
    capabilities: ["查询、导入导出 SQLite 数据库", "快速检查本地数据文件"],
    tasks: [
      "查询本地 SQLite 数据库",
      "导入或导出 CSV/SQL",
      "检查表结构与数据",
    ],
    methods: ["sqlite3 app.db \"select * from t;\"", "sqlite3 app.db \".tables\""],
    alternatives: ["Node 内置 node:sqlite 或 Python 的 sqlite3 模块可直接读写"],
  },
  {
    id: "gh",
    name: "GitHub CLI",
    kind: "cli",
    commands: ["gh"],
    versionArgs: ["--version"],
    capabilities: ["查看和操作 PR、Issue、Release", "触发和查看 GitHub Actions 运行"],
    tasks: [
      "查看或创建 PR 与 Issue",
      "查看 Actions 运行状态",
      "管理 Release 或调用 GitHub API",
    ],
    methods: ["gh pr list", "gh issue list", "gh run list", "gh api <路径>"],
    alternatives: ["用 curl 调用 GitHub REST API（需要 token）"],
  },
  {
    id: "office-word",
    name: "Microsoft Word",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles%\\Microsoft Office\\root\\Office16\\WINWORD.EXE",
      "%ProgramFiles(x86)%\\Microsoft Office\\root\\Office16\\WINWORD.EXE",
      "%ProgramFiles%\\Microsoft Office\\Office16\\WINWORD.EXE",
    ],
    callableVia: "PowerShell COM",
    automationSupported: true,
    actions: [
      { id: "launch", executor: "windows-shell", risk: "low", description: "启动 Word" },
      {
        id: "export-pdf",
        executor: "powershell-com",
        risk: "high",
        description: "通过 COM 把文档导出为 PDF",
      },
    ],
    capabilities: ["读取、生成和编辑 .docx 文档", "导出 PDF、批量套用模板与替换文本"],
    tasks: [
      "生成或修改 .docx 文档",
      "批量替换文本并套用模板",
      "把文档导出为 PDF",
    ],
    methods: [
      "PowerShell: New-Object -ComObject Word.Application",
      "PowerShell: $doc.SaveAs([ref]\"out.pdf\", [ref]17)",
    ],
    alternatives: ["未安装时用 Pandoc 或 docx 库生成/转换文档"],
  },
  {
    id: "office-excel",
    name: "Microsoft Excel",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles%\\Microsoft Office\\root\\Office16\\EXCEL.EXE",
      "%ProgramFiles(x86)%\\Microsoft Office\\root\\Office16\\EXCEL.EXE",
      "%ProgramFiles%\\Microsoft Office\\Office16\\EXCEL.EXE",
    ],
    callableVia: "PowerShell COM",
    automationSupported: true,
    actions: [
      { id: "launch", executor: "windows-shell", risk: "low", description: "启动 Excel" },
      {
        id: "export-pdf",
        executor: "powershell-com",
        risk: "high",
        description: "通过 COM 把工作簿导出为 PDF",
      },
    ],
    capabilities: ["读写 .xlsx、计算公式与生成报表", "批量整理数据并导出 CSV/PDF"],
    tasks: [
      "读写 .xlsx 并计算公式",
      "批量整理数据",
      "生成报表并导出 CSV/PDF",
    ],
    methods: [
      "PowerShell: New-Object -ComObject Excel.Application",
      "PowerShell: $sheet.Range(\"A1\").Value2 = 1",
    ],
    alternatives: ["未安装时用 Python openpyxl 或 Node xlsx 库处理表格"],
  },
  {
    id: "steam",
    name: "Steam",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles(x86)%\\Steam\\steam.exe",
      "%ProgramFiles%\\Steam\\steam.exe",
    ],
    windowsDisplayNames: ["Steam"],
    windowsExeNames: ["steam.exe"],
    automationSupported: true,
    actions: [
      { id: "launch", executor: "windows-shell", risk: "low", description: "启动 Steam" },
      {
        id: "open-url",
        executor: "steam-protocol",
        risk: "low",
        description: "通过 steam:// 打开库、商店或游戏",
      },
    ],
    capabilities: [
      "启动已安装游戏、打开游戏库与商店",
      "通过 steam:// 协议打开库、商店、安装或启动游戏",
    ],
    tasks: [
      "启动指定游戏",
      "打开游戏库或商店",
      "通过协议安装或打开游戏页面",
    ],
    methods: [
      "start steam://open/library",
      "start steam://install/<AppID>",
      "steam.exe -applaunch <AppID>",
    ],
    alternatives: [
      "没有官方桌面自动化 API；批量操作可用 Steam Web API（需要 Key）或 SteamCMD",
      "需要点击界面时可用 PowerShell + UIAutomation 做 UI 自动化",
    ],
  },
  {
    id: "wechat",
    name: "微信",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles%\\Tencent\\Weixin\\Weixin.exe",
      "%ProgramFiles(x86)%\\Tencent\\Weixin\\Weixin.exe",
      "%ProgramFiles%\\Tencent\\WeChat\\WeChat.exe",
      "%ProgramFiles(x86)%\\Tencent\\WeChat\\WeChat.exe",
    ],
    windowsDisplayNames: ["微信", "WeChat", "Weixin"],
    windowsExeNames: ["Weixin.exe", "WeChat.exe"],
    capabilities: [
      "桌面聊天、群聊、文件传输与朋友圈",
      "启动客户端后由人工或 UI 自动化操作",
    ],
    tasks: [
      "打开聊天窗口（人工或 UI）",
      "发送或接收文件（人工或 UI）",
      "查看群消息（人工或 UI）",
    ],
    methods: [
      "start \"\" \"<安装目录>\\Weixin.exe\"",
      "PowerShell: Start-Process \"<安装目录>\\Weixin.exe\"",
    ],
    alternatives: [
      "没有官方个人微信桌面消息 API；企业场景优先用企业微信 API",
      "个人微信可用 PowerShell + UIAutomation 做界面自动化，需自行评估稳定性与合规性",
    ],
  },
  {
    id: "douyin",
    name: "抖音",
    kind: "app",
    windowsPaths: [
      "%LOCALAPPDATA%\\Programs\\Douyin\\Douyin.exe",
      "%LOCALAPPDATA%\\Douyin\\Douyin.exe",
      "%ProgramFiles%\\Douyin\\Douyin.exe",
      "%ProgramFiles(x86)%\\Douyin\\Douyin.exe",
    ],
    windowsDisplayNames: ["抖音", "Douyin"],
    windowsExeNames: ["douyin.exe", "Douyin.exe"],
    capabilities: [
      "桌面浏览视频、直播与创作发布入口",
      "启动客户端后由人工或 UI 自动化操作",
    ],
    tasks: [
      "打开视频或直播页面（人工或 UI）",
      "进入创作发布入口（人工或 UI）",
      "浏览指定账号内容（人工或 UI）",
    ],
    methods: [
      "start \"\" \"<安装目录>\\douyin.exe\"",
      "PowerShell: Start-Process \"<安装目录>\\douyin.exe\"",
    ],
    alternatives: [
      "没有官方桌面自动化 API；开放平台 API 需要应用审核与授权",
      "需要界面操作时可用 PowerShell + UIAutomation，注意平台规则",
    ],
  },
  {
    id: "qq",
    name: "QQ",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles%\\Tencent\\QQNT\\QQ.exe",
      "%ProgramFiles(x86)%\\Tencent\\QQNT\\QQ.exe",
    ],
    windowsDisplayNames: ["QQ"],
    windowsExeNames: ["QQ.exe"],
    capabilities: ["桌面聊天、群聊与文件传输", "启动客户端后由人工或 UI 自动化操作"],
    tasks: [
      "打开聊天或群窗口（人工或 UI）",
      "传输文件（人工或 UI）",
      "查看消息（人工或 UI）",
    ],
    methods: ["start \"\" \"<安装目录>\\QQ.exe\""],
    alternatives: [
      "没有官方桌面消息 API；可用 QQ 机器人框架",
      "需要界面操作时可用 PowerShell + UIAutomation",
    ],
  },
  {
    id: "quark-drive",
    name: "夸克网盘",
    kind: "app",
    windowsPaths: [
      "%ProgramFiles%\\QuarkCloudDrive\\quark_cloud_drive.exe",
      "%ProgramFiles(x86)%\\QuarkCloudDrive\\quark_cloud_drive.exe",
      "%LOCALAPPDATA%\\QuarkCloudDrive\\quark_cloud_drive.exe",
    ],
    windowsDisplayNames: ["夸克网盘", "QuarkCloudDrive", "Quark"],
    windowsExeNames: ["quark_cloud_drive.exe"],
    capabilities: [
      "上传、下载、同步与分享网盘文件",
      "启动客户端后由人工或 UI 自动化操作",
    ],
    tasks: [
      "上传或下载网盘文件（人工或 UI）",
      "同步本地目录（人工或 UI）",
      "创建分享链接（人工或 UI）",
    ],
    methods: [
      "start \"\" \"<安装目录>\\quark_cloud_drive.exe\"",
      "PowerShell: Start-Process \"<安装目录>\\quark_cloud_drive.exe\"",
    ],
    alternatives: [
      "没有稳定公开的个人网盘命令行入口；网页版可手动上传下载",
      "批量同步可用 PowerShell + UIAutomation，或自行接入第三方网盘工具并评估合规性",
    ],
  },
  {
    id: "onedrive",
    name: "Microsoft OneDrive",
    kind: "app",
    windowsPaths: [
      "%LOCALAPPDATA%\\Microsoft\\OneDrive\\OneDrive.exe",
      "%ProgramFiles%\\Microsoft OneDrive\\OneDrive.exe",
      "%ProgramFiles(x86)%\\Microsoft OneDrive\\OneDrive.exe",
    ],
    windowsDisplayNames: ["Microsoft OneDrive", "OneDrive"],
    windowsExeNames: ["OneDrive.exe"],
    capabilities: [
      "把 OneDrive 文件同步到本地目录",
      "查看同步状态、共享文件与账户设置",
    ],
    tasks: [
      "同步 OneDrive 文件到本地",
      "查看同步状态",
      "打开共享文件或账户设置",
    ],
    methods: [
      "start \"\" \"%LOCALAPPDATA%\\Microsoft\\OneDrive\\OneDrive.exe\"",
      "PowerShell: Start-Process OneDrive.exe",
    ],
    alternatives: [
      "批量操作可用 Microsoft Graph API（需要授权）或 rclone 的 OneDrive 后端",
      "仅处理文件时可直接读写本地 OneDrive 同步目录",
    ],
  },
];
