# 参与 Codex Team 开发

## 从 Fork 提交 PR

1. 登录 GitHub，在 [LeerHerz/CodexTeam](https://github.com/LeerHerz/CodexTeam) 点 **Fork**，克隆自己的副本。
2. 从最新的 `main` 建分支，例如 `git switch -c fix/task-preview`。每个分支集中解决一个问题。
3. 在独立测试环境复现并验证。提交前检查 `git diff --cached`，只提交与本次修改有关的源码、文档和测试。不要提交个人配置、登录凭证、配对码、数据库、私有项目路径或真实任务截图。
4. 用 `git push -u origin HEAD` 推送到自己的 Fork，打开 **Compare & pull request**。将目标仓库和分支设为 `LeerHerz/CodexTeam` 的 `main`，来源选自己的分支。写明修改动机、验证结果和未覆盖项，再点 **Create pull request**。

提交 PR 无需获得主仓库写权限。参考 [GitHub 的 Fork 提交流程](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/creating-a-pull-request-from-a-fork)。

## 运行单元测试和本机联调

在 Windows x64 安装 Git 与 Node.js 24.19.0。用 PowerShell 7 在仓库根目录执行以下命令。测试脚本使用 Node.js 内置模块，无需安装 npm 依赖。

```powershell
node --test --test-reporter=spec 'test/*.test.mjs'
```

测试使用独立的临时目录。请勿在正式团队中派发测试任务。启动完整客户端前请核对本机数据目录和端口是否已被正式客户端使用。

## 从源码构建 RC.3

构建需要 PowerShell 7、.NET Framework 4.8 及其 64 位 C# 编译器。运行桌面窗口还需要 WebView2 Runtime。仓库保留应用源码、图标、测试和第三方许可。Node.js 可执行文件和 3 个 WebView2 DLL 从经过校验的完整包恢复。

在仓库根目录的 PowerShell 7 中执行下面的命令。也可将 `$zipPath` 指向已下载的 [RC.3 完整包](https://github.com/LeerHerz/CodexTeam/releases/tag/v2.0.0-rc.3)，跳过下载命令。脚本只提取这 4 个依赖文件，保留已有源码，遇到同名文件会停止。

```powershell
$ErrorActionPreference = 'Stop'
$name = 'CodexTeam-2.0.0-rc.3-win-x64.zip'
$zipPath = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString() + '.zip')
Invoke-WebRequest "https://github.com/LeerHerz/CodexTeam/releases/download/v2.0.0-rc.3/$name" -OutFile $zipPath
$sha = 'b28204cfc3198abeda0e3af2f9c794891a04a7e0d101d0f075dda039a083220e'
if ((Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash -ne $sha) { throw 'ZIP SHA-256 mismatch' }
$deps = @('runtime/node.exe','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll')
$archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    foreach ($rel in $deps) {
        $path = Join-Path $PWD $rel
        if (Test-Path -LiteralPath $path) { throw "File already exists: $rel" }
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $path))
        [IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry("CodexTeam/$rel"), $path, $false)
    }
} finally {
    $archive.Dispose()
}
pwsh -NoProfile -File ./build.ps1
```

构建脚本会再逐个核对依赖哈希，编译 `CodexTeam.exe`，将完整 ZIP 和校验文件写入仓库上一级的 `output\CodexTeam`。建议在独立的克隆目录构建，避免覆盖已有的同版本发布包。若已恢复依赖，后续只需重跑最后一行。

需要检查解压包、桌面窗口和 MCP 注册时，先安装 Codex CLI，确认可以找到 `codex.exe`，再运行 `pwsh -NoProfile -File ./verify-package.ps1`。该脚本会创建临时配置并启动测试窗口。
