# Windows desktop smoke test. Invoke only from an isolated verification profile.
function Invoke-TeamStudioCheck([string]$File, [string]$WorkingDirectory) {
  $parent=$env:CODEX_TEAM_HOME
  $port=$env:CODEX_TEAM_PORT
  $seat=$env:CODEX_TEAM_SEAT
  if(!$parent -or !$port -or $seat -or !(Test-Path -LiteralPath (Join-Path $parent 'session.json'))){throw 'Isolated parent service required'}
  $node=Join-Path $WorkingDirectory 'runtime\node.exe'
  $appList=[Collections.Generic.List[object]]::new()
  $modeCode="import {request} from './lib/local.mjs';const mode=process.argv[1];const r=await request({action:'team',op:'studio',mode});if(r?.ok!==true)throw Error('Studio');"
  try {
    & $node --input-type=module -e $modeCode sample
    if($LASTEXITCODE){throw 'Isolated studio sample could not start'}
    foreach($name in 'alpha','bravo','charlie'){
      $homeDir=Join-Path $parent ('local-desks\'+$name)
      $data=Get-Content -LiteralPath (Join-Path $homeDir 'session.json') -Raw | ConvertFrom-Json
      $env:CODEX_TEAM_HOME=$homeDir
      $env:CODEX_TEAM_PORT=[string]$data.port
      $env:CODEX_TEAM_SEAT=$name
      $proc=Start-Process -FilePath $File -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -PassThru
      $appList.Add([PSCustomObject]@{Role=$name;Process=$proc;Backend=$data.pid;Port=$data.port})
    }
    $until=[DateTime]::UtcNow.AddSeconds(60)
    if(@($appList.Backend | Sort-Object -Unique).Count -ne 3 -or @($appList.Port | Sort-Object -Unique).Count -ne 3){throw 'Member services must be distinct'}
    foreach($app in $appList){
      $proc=$app.Process
      $title=''
      do {
        if($proc.HasExited){throw "Isolated $($app.Role) window exited early"}
        $h=[CodexTeam.WindowTest]::Find($proc.Id)
        $title=[CodexTeam.WindowTest]::Title($h)
        if($title -like ("Codex Team · "+$app.Role+" · 本机联调*")){break}
        if($title -match '连接失败|连接中断' -or [DateTime]::UtcNow -gt $until){throw "No connected embedded console for $($app.Role)"}
        Start-Sleep -Milliseconds 120
      } while($true)
      if(!($proc.Modules | Where-Object ModuleName -eq 'WebView2Loader.dll')){throw 'Missing WebView2 runtime'}
      Write-Output "Independent embedded window for $($app.Role) is connected"
    }
    $env:CODEX_TEAM_HOME=$parent
    $env:CODEX_TEAM_PORT=$port
    $env:CODEX_TEAM_SEAT=$seat
    & $node --input-type=module -e "import {request} from './lib/local.mjs'; import {setTimeout as delay} from 'node:timers/promises';let t;for(let i=0;i<60;i++){t=(await request()).team.studio.sample;if(t?.finished)break;await delay(600)}if(t?.status!=='passed'||t?.timeline.map(e=>e.type).join('/')!=='create/done/fail/done/pass'||t?.timeline[4].observed!=='[1,0,0,1,1]')throw Error('Incomplete A2A transfer');console.log('Native studio passed with two rounds and three clients',t.id);"
    if($LASTEXITCODE){throw 'Sample failed in extracted Windows application'}
  } finally {
    $env:CODEX_TEAM_HOME=$parent
    $env:CODEX_TEAM_PORT=$port
    $env:CODEX_TEAM_SEAT=$seat
    foreach($app in $appList){
      if(!$app.Process.HasExited){[CodexTeam.WindowTest]::Close($app.Process.Id)}
    }
    foreach($app in $appList){
      if(!$app.Process.WaitForExit(9000)){throw "Studio console did not exit for $($app.Role)"}
      $app.Process.Dispose()
    }
    & $node --input-type=module -e $modeCode stop
    if($LASTEXITCODE){throw 'Could not stop isolated studio'}
  }
}
