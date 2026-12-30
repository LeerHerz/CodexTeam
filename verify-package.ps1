#requires -Version 7.0
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'release-files.ps1')
if ((Get-Content -LiteralPath ($zip+'.sha256') -Raw).Trim() -cne ((Get-FileHash -LiteralPath $zip).Hash.ToLowerInvariant()+'  '+$bundleName)){throw 'Package SHA-256 mismatch'}
$manifest=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach($name in $files){[void]$manifest.Add('CodexTeam/'+$name.Replace('\','/'))}
$archive=[IO.Compression.ZipFile]::OpenRead($zip)
try {
  foreach($entry in $archive.Entries) {
    if(-not $manifest.Remove($entry.FullName)){throw 'Unexpected or duplicate entry'}
  }
  if($manifest.Count){throw 'Missing release files'}
} finally { $archive.Dispose() }
$parent=(Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$leaf='ct-release-'+[guid]::NewGuid().ToString('N')
$temp=Join-Path $parent $leaf
$extract=Join-Path $temp '中文 路径'
$dest=Join-Path $extract 'CodexTeam'
$bin=Join-Path $dest 'runtime\node.exe'
$exe=Join-Path $dest 'CodexTeam.exe'
$old=@($env:CODEX_TEAM_HOME,$env:CODEX_HOME,$env:CODEX_TEAM_PORT)
$env:CODEX_TEAM_HOME=Join-Path $temp 'app-data'
# A throwaway CLI profile outside the Windows system temp tree. Never use the
# account's own profile. The CLI disallows creating helper aliases under TEMP.
$testHome=Join-Path $bundleRoot $leaf
if(Test-Path -LiteralPath $testHome){throw 'Duplicate isolated profile'}
$env:CODEX_HOME=$testHome
$session=Join-Path $env:CODEX_TEAM_HOME 'session.json'
function Invoke-TeamCheckLauncher([string]$mode) {
  $p=Start-Process -FilePath $exe -WorkingDirectory $dest -ArgumentList $mode -WindowStyle Hidden -PassThru
  if(-not $p.WaitForExit(25000) -or $p.ExitCode -ne 0){throw "Launcher failed at $mode"}
}
function Test-TeamProcessResult([string]$label) {
  if($LASTEXITCODE -ne 0){throw "$label failed with code $LASTEXITCODE"}
}
Push-Location -LiteralPath $PSScriptRoot
$done=$false
try {
  $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
  $listener.Start()
  try {$env:CODEX_TEAM_PORT=[string]$listener.LocalEndpoint.Port} finally {$listener.Stop()}
  New-Item -ItemType Directory -Path $env:CODEX_HOME | Out-Null
  Expand-Archive -LiteralPath $zip -DestinationPath $extract
  $files=Get-ChildItem -LiteralPath $dest -File -Recurse -Force
  foreach ($file in $files) {
    $relative=[IO.Path]::GetRelativePath($dest,$file.FullName)
    if($relative -match '(^|[\\/])(\.env|\.git|auth\.json|session\.json|config\.toml|.*\.db|.*\.sqlite)'){throw "Unexpected file $relative"}
    $source=Join-Path $PSScriptRoot $relative
    if ((Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash){throw "Different file $relative"}
  }
  Write-Output "Verified $($files.Count) file hashes in isolated path"
  Set-Location -LiteralPath $dest
  $cli=& $bin --input-type=module -e "import {resolveCli} from './lib/codex.mjs';console.log(resolveCli())"
  Test-TeamProcessResult 'Locate CLI'
  # Test the normal zero-argument entry point, including embedded page render.
  # The default Windows browser is not used. Only the test window is closed.
  . (Join-Path $dest 'test\check-window.ps1')
  Invoke-TeamWindowCheck -File $exe -WorkingDirectory $temp
  $daemon=(Get-Content -LiteralPath $session -Raw | ConvertFrom-Json).pid
  Invoke-TeamWindowCheck -File $exe -WorkingDirectory $dest
  if((Get-Content -LiteralPath $session -Raw | ConvertFrom-Json).pid -ne $daemon){throw 'Window did not reuse the service'}
  Invoke-TeamCheckLauncher 'background'
  Invoke-TeamCheckLauncher 'background'
  if((Get-Content -LiteralPath $session -Raw | ConvertFrom-Json).pid -ne $daemon){throw 'Duplicate service'}
  & $bin --input-type=module -e "import {request} from './lib/local.mjs'; import {winSecret} from './lib/store.mjs'; const s=await request(); if(s.version!=='$version'||s.config.live||s.tasks.length||s.config.autoPush||s.config.allowWrite||s.config.autoAccept||s.relay.auto||s.relay.tasks.length||s.config.minRemaining!==10||winSecret(winSecret('test',true),false)!=='test') throw Error('Defaults or DPAPI'); console.log('Offline launch and Windows user key protection passed')"
  Test-TeamProcessResult 'Local state'
  . (Join-Path $dest 'test\check-studio.ps1')
  Invoke-TeamStudioCheck -File $exe -WorkingDirectory $dest
  & $bin setup.mjs
  Test-TeamProcessResult 'Connect'
  $config=& $cli mcp get codex_team --json | ConvertFrom-Json
  Test-TeamProcessResult 'Read back registration'
  if(-not $config.enabled -or $config.transport.command -ne $bin -or $config.transport.args[0] -ne (Join-Path $dest 'mcp.mjs')){throw 'Wrong MCP config'}
  $rpc=@(
    '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"release","version":"1"}}}'
    '{"jsonrpc":"2.0","method":"notifications/initialized"}'
    '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"team_demo","arguments":{}}}'
    '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"team_relay_demo","arguments":{}}}'
    '{"jsonrpc":"2.0","id":4,"method":"tools/list","params":{}}'
    '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"team_a2a_inbox","arguments":{}}}'
    '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"team_a2a_selfcheck","arguments":{}}}'
  )
  $response=$rpc | & $config.transport.command $config.transport.args[0] | ForEach-Object {$_ | ConvertFrom-Json}
  Test-TeamProcessResult 'Registered MCP'
  $toolNames=($response | Where-Object id -eq 4).result.tools.name
  foreach($name in 'team_a2a_dispatch','team_a2a_get','team_a2a_submit','team_a2a_inbox','team_asset_preview','team_asset_select'){
    if($name -notin $toolNames){throw "No registered $name"}
  }
  $state=($response | Where-Object id -eq 5).result.content[0].text | ConvertFrom-Json
  if($state.paired -ne $false){throw 'Isolated lab must not enroll the owner'}
  $network=($response | Where-Object id -eq 6).result.content[0].text | ConvertFrom-Json
  if($network.status -ne 'passed' -or $network.round -ne 2 -or !$network.ownerRestarted -or !$network.repeatedMessageDeduplicated){throw 'MCP and A2A interop failed'}
  Write-Output "A2A MCP, asset tools and unpaired user defaults passed ($($toolNames.Count) tools)"
  $record=($response | Where-Object id -eq 2).result.content[0].text | ConvertFrom-Json
  if(-not $record.demo -or $record.round -ne 2 -or $record.status -ne 'passed' -or 'fail' -notin $record.events.type){throw 'Demo failed'}
  Write-Output "MCP smoke passed for $($record.id) with rejection, rework and acceptance"
  $relay=($response | Where-Object id -eq 3).result.content[0].text | ConvertFrom-Json
  if(-not $relay.relay -or $relay.round -ne 2 -or $relay.status -ne 'passed' -or $relay.attempts.Count -ne 4 -or $relay.walkthrough[0].type -ne 'offline' -or $relay.walkthrough[-1].type -ne 'online'){throw 'Shared relay demo failed'}
  Write-Output "MCP relay passed for $($relay.id) with four attempts and offline owner"
  & $bin setup.mjs --remove
  Test-TeamProcessResult 'Disconnect'
  $after=& $cli mcp list --json | ConvertFrom-Json
  Test-TeamProcessResult 'Read back unregistration'
  if('codex_team' -in $after.name){throw 'Unregistration failed'}
  Invoke-TeamCheckLauncher 'stop'
  for($i=0;$i -lt 50 -and (Get-Process -Id $daemon -ErrorAction SilentlyContinue);$i++){Start-Sleep -Milliseconds 100}
  if((Test-Path -LiteralPath $session) -or (Get-Process -Id $daemon -ErrorAction SilentlyContinue)){throw 'Service did not exit'}
  Write-Output 'Service stopped cleanly'
  $previousAssetRoot=$env:CT_TEST_ART_ROOT
  $env:CT_TEST_ART_ROOT=$testHome
  try { & $bin --test --test-reporter=spec 'test/*.test.mjs' }
  finally { $env:CT_TEST_ART_ROOT=$previousAssetRoot }
  Test-TeamProcessResult 'Extracted tests'
  $done=$true
}finally{
  Pop-Location
  if((Test-Path -LiteralPath $bin) -and (Test-Path -LiteralPath $session)){& $bin (Join-Path $dest 'server.mjs') --stop}
  $env:CODEX_TEAM_HOME,$env:CODEX_HOME,$env:CODEX_TEAM_PORT=$old
  if($done){
    $actual=(Resolve-Path -LiteralPath $temp).Path
    if($actual -ne [IO.Path]::GetFullPath($temp) -or (Split-Path $actual -Leaf) -notmatch '^ct-release-[0-9a-f]{32}$' -or (Split-Path $actual -Parent) -ne $parent.TrimEnd('\')){throw 'Temp path check failed'}
    Remove-Item -LiteralPath $actual -Recurse -Force
    $profilePath=(Resolve-Path -LiteralPath $testHome).Path
    if($profilePath -ne [IO.Path]::GetFullPath($testHome) -or (Split-Path $profilePath -Leaf) -ne $leaf -or (Split-Path $profilePath -Parent) -ne $bundleRoot -or (Get-Item -LiteralPath $profilePath -Force).LinkType){throw 'Isolated profile path check failed'}
    Remove-Item -LiteralPath $profilePath -Force -Recurse
  }else{Write-Output "Check temporary directory $temp"}
}
Get-FileHash -LiteralPath $zip -Algorithm SHA256 | Format-List
