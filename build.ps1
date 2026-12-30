#requires -Version 7.0
param([switch]$UseExistingLauncher)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'release-files.ps1')
New-Item -ItemType Directory -Force -Path $bundleRoot | Out-Null
Push-Location -LiteralPath $PSScriptRoot
try {
$runtime=Join-Path $PSScriptRoot 'runtime'
$nodeTarget=Join-Path $runtime 'node.exe'
if((Get-FileHash -LiteralPath $nodeTarget).Hash -ne '3602F2BB1A10F2CBAB4C36886218A33C1AB3DB87290E73B033C46C77147D0237'){throw 'Bundled Node hash differs from handoff'}
if ((& $nodeTarget --version) -ne 'v24.19.0' -or (& $nodeTarget -p 'process.arch') -ne 'x64') {throw 'Use Node 24.19.0 x64 with the bundled license'}
$compiler=Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$webview=@{
  'Microsoft.Web.WebView2.Core.dll'='5E172B4F558723B7DBB7F568F301077C84D6571436FBE5A5F45BFA621C020403'
  'Microsoft.Web.WebView2.WinForms.dll'='BEF507A4CE7B6A848993BC504AF7E2273CEC22E77469787CB1D47D3F362164ED'
  'WebView2Loader.dll'='31423E905E29C8A40A483E81DAE1491990805FA066634D218B35BB96692BEF0D'
}
foreach ($key in $webview.Keys){
  if((Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $key)).Hash -ne $webview[$key]){throw "WebView2 SDK file mismatch $key"}
}
if($UseExistingLauncher){
  $launcher=Get-Item -LiteralPath 'CodexTeam.exe'
  if($launcher.VersionInfo.FileVersion -ne '2.0.0.5' -or
     (Get-Item -LiteralPath 'Launcher.cs','TeamWindow.cs' | Where-Object LastWriteTimeUtc -gt $launcher.LastWriteTimeUtc)){
    throw 'Close Codex Team and rebuild the launcher from the current sources'
  }
  Write-Output 'Reusing the compiled desktop launcher'
}else{
  & $compiler /nologo /target:winexe /platform:x64 /codepage:65001 /win32icon:CodexTeam.ico /out:CodexTeam.exe /reference:System.Windows.Forms.dll /reference:System.Drawing.dll /reference:System.Web.Extensions.dll /reference:Microsoft.Web.WebView2.Core.dll /reference:Microsoft.Web.WebView2.WinForms.dll Launcher.cs TeamWindow.cs
  if($LASTEXITCODE -ne 0){throw 'Launcher build failed. Close the local window before recompiling.'}
}
foreach($file in $files){
  if(-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $file) -PathType Leaf)){throw "Missing $file"}
}
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stream=[IO.File]::Open($zip,[IO.FileMode]::Create)
$archive=New-Object IO.Compression.ZipArchive($stream,[IO.Compression.ZipArchiveMode]::Create,$false,[Text.Encoding]::UTF8)
try{
  foreach($file in $files){
    $path=Join-Path $PSScriptRoot $file
    if(-not (Test-Path -LiteralPath $path -PathType Leaf)){throw "Missing $file"}
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,$path,'CodexTeam/'+$file.Replace('\','/'),[IO.Compression.CompressionLevel]::Fastest) | Out-Null
  }
}finally{$archive.Dispose();$stream.Dispose()}
$hash=Get-FileHash -LiteralPath $zip -Algorithm SHA256
Set-Content -LiteralPath ($zip+'.sha256') -Value ($hash.Hash.ToLowerInvariant()+'  '+$bundleName) -Encoding utf8
$hash | Format-List
} finally { Pop-Location }
