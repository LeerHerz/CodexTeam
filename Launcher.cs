using System;
using System.IO;
using System.Diagnostics;
using System.Windows.Forms;
using System.Text;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
[assembly:AssemblyTitle("Codex Team")]
[assembly:AssemblyProduct("Codex Team")]
[assembly:AssemblyInformationalVersion("2.0.0-rc.3")]
[assembly:AssemblyVersion("2.0.0.5")]
internal static class Launcher {
  internal static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
  internal static readonly string Bin = Path.Combine(Root,"runtime","node.exe");
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

  static int OpenWindow() {
    int port;
    string value = Environment.GetEnvironmentVariable("CODEX_TEAM_PORT");
    if(!int.TryParse(string.IsNullOrEmpty(value) ? "47832" : value, out port) || port < 1 || port > 65535)
      throw new Exception("CODEX_TEAM_PORT 需要是 1 到 65535 之间的整数。");
    string user = WindowsIdentity.GetCurrent().User.Value;
    bool first;
    using(var wake = new EventWaitHandle(false,EventResetMode.AutoReset,
        @"Local\CodexTeam-Window-"+user+"-"+port,out first)) {
      if(!first){wake.Set();return 0;}
      using(var window = new TeamWindow(port,wake)) Application.Run(window);
    }
    return 0;
  }

  internal static string Run(string command, int timeout, string error) {
    if (!File.Exists(Bin)) throw new FileNotFoundException("未找到 runtime\\node.exe，请将整个 ZIP 解压到同一个文件夹后运行。");
    var start = new ProcessStartInfo(Bin,command);
    start.WorkingDirectory = Root;
    start.CreateNoWindow = true;
    start.UseShellExecute = false;
    start.RedirectStandardOutput = true;
    start.RedirectStandardError = true;
    start.StandardOutputEncoding = Encoding.UTF8;
    start.StandardErrorEncoding = Encoding.UTF8;
    using(var p = Process.Start(start)){
      var read = p.StandardOutput.ReadToEndAsync();
      p.BeginErrorReadLine();
      if(!p.WaitForExit(timeout))throw new TimeoutException(error);
      if(p.ExitCode!=0) throw new InvalidOperationException(error);
      return read.Result;
    }
  }

  [STAThread]
  static int Main(string[] args) {
    SetProcessDPIAware();
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    string mode = args.Length > 0 ? args[0] : "open";
    bool setup = mode=="connect" || mode=="disconnect";
    string command = mode=="connect" ? "setup.mjs" : mode=="disconnect" ? "setup.mjs --remove" :
                     mode=="background" ? "boot.mjs" : "server.mjs --stop";
    try {
      if(!setup && mode!="background" && mode!="stop"){
        foreach (var file in new[]{"Microsoft.Web.WebView2.Core.dll","Microsoft.Web.WebView2.WinForms.dll","WebView2Loader.dll"})
          if(!File.Exists(Path.Combine(Root,file))) throw new FileNotFoundException("缺少 "+file+"，请先完整解压 ZIP，再运行 CodexTeam.exe。");
        return OpenWindow();
      }
      if(setup && MessageBox.Show(mode=="connect" ?
         "将此目录的 codex_team 工具注册到当前用户的 Codex。它可读取团队任务，并根据你的指令分派和处理任务。请将程序放在固定目录后再连接。继续吗？" :
         "从当前用户的 Codex 解绑此目录的 codex_team 工具？本地数据将保留。",
         "Codex Team",MessageBoxButtons.OKCancel,MessageBoxIcon.Question) != DialogResult.OK) return 0;
      var result=Run(command,55000,mode=="stop" ? "未发现可停止的本机服务。" :
        setup ? "请检查程序目录和 Codex CLI 安装情况。" : "本机服务启动失败，请运行 CodexTeam.exe 查看详情。");
      if(setup)MessageBox.Show(result,"Codex Team",MessageBoxButtons.OK,MessageBoxIcon.Information);
      return 0;
    } catch(Exception e) {
      MessageBox.Show(e.Message,"Codex Team",MessageBoxButtons.OK,MessageBoxIcon.Warning);
      return 1;
    }
  }
}
