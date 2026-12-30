# Windows native smoke test. Never resolve a window by title alone. A hidden
# window is not returned by MainWindowHandle. Query only the spawned PID.
if(-not ('CodexTeam.WindowTest' -as [type])){
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
namespace CodexTeam {
  public static class WindowTest {
    delegate bool Callback(IntPtr handle, IntPtr param);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr param);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr handle, out int pid);
    [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder text, int max);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr handle, int msg, IntPtr wparam, IntPtr lparam);
    public static string Title(IntPtr handle) {
      var text=new StringBuilder(160);
      GetWindowText(handle,text,text.Capacity);
      return text.ToString();
    }
    public static IntPtr Find(int pid) {
      IntPtr result=IntPtr.Zero;
      EnumWindows(delegate(IntPtr handle,IntPtr param){
        int owner;
        GetWindowThreadProcessId(handle,out owner);
        if(owner==pid && Title(handle).StartsWith("Codex Team")){
          result=handle;
          return false;
        }
        return true;
      },IntPtr.Zero);
      return result;
    }
    public static void Close(int pid) {
      var handle=Find(pid);
      if(handle!=IntPtr.Zero)PostMessage(handle,0x10,IntPtr.Zero,IntPtr.Zero);
    }
  }
}
'@
}
function Invoke-TeamWindowCheck([string]$File, [string]$WorkingDirectory) {
  if(!$env:CODEX_TEAM_HOME -or !$env:CODEX_TEAM_PORT){throw 'Isolated app home and port required'}
  $watch=[Diagnostics.Stopwatch]::StartNew()
  $app=Start-Process -FilePath $File -WorkingDirectory $WorkingDirectory -WindowStyle Hidden -PassThru
  try {
    do {
      if($app.HasExited){throw "No-argument launch exited before the desktop UI was ready ($($app.ExitCode))"}
      $handle=[CodexTeam.WindowTest]::Find($app.Id)
      $title=[CodexTeam.WindowTest]::Title($handle)
      if($title -eq 'Codex Team · 本机控制台'){break}
      if($title -match '连接失败|连接中断'){throw 'Desktop connection failed'}
      if($watch.Elapsed.TotalSeconds -gt 65){throw 'No connected desktop window after 65 seconds'}
      Start-Sleep -Milliseconds 120
    } while($true)
    if(-not ($app.Modules | Where-Object ModuleName -eq 'WebView2Loader.dll')){throw 'Embedded window did not load'}
    Write-Output "No-argument EXE displayed the connected console in $($watch.ElapsedMilliseconds) ms"
  } finally {
    if(!$app.HasExited){
      [CodexTeam.WindowTest]::Close($app.Id)
      if(!$app.WaitForExit(8000)){throw "Test window failed to close for PID $($app.Id)"}
    }
    $app.Dispose()
  }
}
