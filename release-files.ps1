# Only the explicit release files may be bundled. User data is never enumerated.
$version=(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json).version
if($version -notmatch '^\d+\.\d+\.\d+(-[a-z0-9.]+)?$'){ throw 'Invalid package version' }
$bundleName="CodexTeam-$version-win-x64.zip"
$files=@(
  'CodexTeam.ico','tools\make-icon.ps1',
  'CodexTeam.exe','runtime\node.exe','NODE-LICENSE.txt','Launcher.cs','build.ps1','verify-package.ps1','release-files.ps1',
  'TeamWindow.cs','WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll',
  'WEBVIEW2-LICENSE.txt','WEBVIEW2-NOTICE.txt',
  'README.md','PRD.md','M1.md','SLACK.md','CODEX.md','A2A.md','WORKFLOW.example.md','slack-manifest.json','slack-manifest-bravo.json','slack-manifest-charlie.json',
  'package.json','mcp.mjs','setup.mjs','boot.mjs','server.mjs','连接到 Codex.cmd','解除 Codex 连接.cmd','停止本机服务.cmd',
  'lib\board.mjs','lib\codex.mjs','lib\demo.mjs','lib\engine.mjs','lib\git.mjs','lib\local.mjs','lib\relay-lab.mjs',
  'lib\service.mjs','lib\shared-client.mjs','lib\slack-source.mjs','lib\slack.mjs','lib\store.mjs',
  'lib\a2a.mjs','lib\answer-rules.mjs','lib\desk-example.mjs','lib\grants.mjs','lib\hub.mjs','lib\network-agent.mjs',
  'lib\proof.mjs','lib\studio.mjs','lib\team-domain.mjs','lib\team-tools.mjs','lib\team.mjs','lib\transport.mjs','lib\vault.mjs',
  'test\asset-sample.mjs','test\assets.test.mjs','test\check-team-ui.mjs','test\network-fixture.mjs','test\network-git-peer.mjs',
  'test\network-git.test.mjs','test\network.test.mjs','test\team-policy.test.mjs','test\check-studio.ps1',
  'tools\a2a-client.mjs','tools\network-check.mjs','tools\web-smoke.cjs',
  'web\team-dialog.js','web\team-vault.js','web\team.css','web\team.js',
  'web\team-images.js','lib\detail-image.mjs','lib\task-images.mjs',
  'test\check-details-ui.mjs','test\detail-image.test.mjs','test\task-details.test.mjs',
  'test\check-ui.mjs','test\check-window.ps1','test\codex.test.mjs','test\engine.test.mjs','test\evidence.mjs','test\git.test.mjs','test\local.test.mjs',
  'test\relay-device.mjs','test\relay-git.test.mjs','test\roster.test.mjs','test\shared.test.mjs','test\slack.test.mjs','test\source.test.mjs',
  'web\app.js','web\index.html','web\relay.css','web\relay.js','web\roster.js','web\style.css'
)
$bundleRoot=Join-Path (Split-Path -Path $PSScriptRoot -Parent) 'output\CodexTeam'
$zip=Join-Path $bundleRoot $bundleName
