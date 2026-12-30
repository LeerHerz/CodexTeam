using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed class TeamWindow : Form {
  readonly int port;
  readonly string home;
  readonly string origin;
  readonly EventWaitHandle wake;
  readonly System.Windows.Forms.Timer pulse = new System.Windows.Forms.Timer { Interval=160 };
  readonly Panel cover = new Panel { Dock=DockStyle.Fill, BackColor=Color.FromArgb(245,248,249) };
  readonly Label heading = new Label { AutoSize=false, TextAlign=ContentAlignment.MiddleCenter };
  readonly Label detail = new Label { AutoSize=false, TextAlign=ContentAlignment.TopCenter };
  readonly Button retry = new Button { Text="重新连接", Visible=false, FlatStyle=FlatStyle.Flat };
  WebView2 view;
  bool loading, disconnected;
  int attempt;
  readonly string connectedTitle;
  int unread;
  [System.Runtime.InteropServices.DllImport("user32.dll")]
  static extern bool FlashWindow(IntPtr handle, bool invert);

  internal TeamWindow(int port, EventWaitHandle wake) {
    this.port=port;
    this.wake=wake;
    origin="http://127.0.0.1:"+port;
    string configured=Environment.GetEnvironmentVariable("CODEX_TEAM_HOME");
    home=string.IsNullOrEmpty(configured)
      ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"CodexTeam-M1")
      : Path.GetFullPath(Path.Combine(Launcher.Root,configured));
    Text="Codex Team · 正在启动";
    try { Icon=System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
    StartPosition=FormStartPosition.CenterScreen;
    Font=new Font("Microsoft YaHei UI",10F);
    AutoScaleMode=AutoScaleMode.None;
    var area=Screen.FromPoint(Cursor.Position).WorkingArea;
    float scale=Font.GetHeight()/18F;
    MinimumSize=new Size(Math.Min(area.Width,740),Math.Min(area.Height,510));
    Size=new Size(Math.Min(area.Width-24,(int)(1300*scale)),Math.Min(area.Height-24,(int)(830*scale)));
    string role=Environment.GetEnvironmentVariable("CODEX_TEAM_SEAT");
    int place=Array.IndexOf(new string[]{"alpha","bravo","charlie"},role);
    connectedTitle=place<0?"Codex Team · 本机控制台":"Codex Team · "+new string[]{"Alpha","Bravo","Charlie"}[place]+" · 本机联调";
    if(place>=0){
      StartPosition=FormStartPosition.Manual;
      if(area.Width>=2250){
        int width=area.Width/3;
        Bounds=new Rectangle(area.Left+place*width+4,area.Top+10,width-8,area.Height-20);
      }else{
        int dx=Math.Min(64,Math.Max(0,(area.Width-MinimumSize.Width-16)/2));
        int dy=Math.Min(36,Math.Max(0,(area.Height-MinimumSize.Height-16)/2));
        Width=Math.Min(Width,area.Width-dx*2-16);
        Height=Math.Min(Height,area.Height-dy*2-16);
        Location=new Point(area.Left+(area.Width-Width)/2+(place-1)*dx,area.Top+(area.Height-Height)/2+(place-1)*dy);
      }
    }
    heading.Text="Codex Team";
    heading.Font=new Font(Font.FontFamily,20F,FontStyle.Bold);
    heading.ForeColor=Color.FromArgb(23,47,51);
    detail.ForeColor=Color.FromArgb(65,89,95);
    detail.Text="正在启动本机控制台…";
    retry.BackColor=Color.FromArgb(12,107,94);
    retry.ForeColor=Color.White;
    retry.FlatAppearance.BorderSize=0;
    retry.Cursor=Cursors.Hand;
    retry.Click+=delegate { StartConsole(); };
    cover.Controls.AddRange(new Control[]{heading,detail,retry});
    cover.Resize+=delegate {
      int y=cover.Height/2, line=Font.Height, w=cover.Width;
      heading.SetBounds(18,y-5*line,w-36,4*line);
      detail.SetBounds(22,y,w-44,4*line);
      retry.SetBounds(w/2-4*line,y+4*line,8*line,2*line+6);
    };
    Controls.Add(cover);
    pulse.Tick+=delegate {
      if(!wake.WaitOne(0))return;
      if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;
      Show();
      BringToFront();
      Activate();
      if(disconnected && !loading)StartConsole();
    };
    Shown+=delegate { pulse.Start(); StartConsole(); };
    FormClosed+=delegate { ++attempt; pulse.Dispose(); };
  }

  // The bearer token stays in this process and the loopback service. No shell
  // command, browser association, log or process argument receives a ticket.
  string StartService() {
    Launcher.Run("boot.mjs",20000,
      "无法连接本机端口 "+port+"。请检查解压是否完整。如有旧版服务在运行，请核对待办后先停止旧服务。");
    var json=new JavaScriptSerializer {MaxJsonLength=8192};
    var session=json.Deserialize<Dictionary<string,object>>(File.ReadAllText(Path.Combine(home,"session.json")));
    var token=(string)session["token"];
    if((int)session["port"]!=port || !Regex.IsMatch(token,"^[a-f0-9]{64}$"))throw new InvalidDataException();
    var request=(HttpWebRequest)WebRequest.Create(origin+"/api/action");
    request.Method="POST";
    request.Proxy=null;
    request.AllowAutoRedirect=false;
    request.Timeout=5000;
    request.ReadWriteTimeout=5000;
    request.ContentType="application/json";
    request.Headers[HttpRequestHeader.Authorization]="Bearer "+token;
    byte[] body=Encoding.UTF8.GetBytes("{\"action\":\"ticket\"}");
    request.ContentLength=body.Length;
    using(var stream=request.GetRequestStream())stream.Write(body,0,body.Length);
    using(var response=request.GetResponse())
    using(var reader=new StreamReader(response.GetResponseStream())){
      var ticket=(string)json.Deserialize<Dictionary<string,object>>(reader.ReadToEnd())["ticket"];
      if(!Regex.IsMatch(ticket,"^[a-f0-9]{64}$"))throw new InvalidDataException();
      return ticket;
    }
  }

  void Failure(int id, string message) {
    if(attempt!=id || IsDisposed)return;
    ++attempt;
    loading=false;
    disconnected=true;
    Text="Codex Team · 连接失败";
    cover.Visible=true;
    cover.BringToFront();
    heading.Text="控制台未能打开";
    detail.Text=message;
    retry.Visible=true;
    retry.Focus();
  }

  async void StartConsole() {
    if(loading || IsDisposed)return;
    int id=++attempt;
    loading=true;
    disconnected=false;
    Text="Codex Team · 正在连接";
    heading.Text="Codex Team";
    detail.Text="正在连接本机服务…";
    retry.Visible=false;
    cover.Visible=true;
    cover.BringToFront();
    string reason="无法读取本机会话。请检查数据目录是否可用，或稍后重试。";
    try {
      if(view!=null){view.Dispose();view=null;}
      var ticket=await Task.Run(new Func<string>(StartService));
      if(id!=attempt || IsDisposed)return;
      detail.Text="本机服务已连接，正在打开控制台…";
      reason="无法初始化内置窗口。请检查 Microsoft Edge WebView2 运行时及用户数据目录。";
      var browser=new WebView2 { Dock=DockStyle.Fill, AllowExternalDrop=false };
      view=browser;
      Controls.Add(browser);
      cover.BringToFront();
      var init=Initialize(browser,id);
      if(await Task.WhenAny(init,Task.Delay(20000))!=init) {Failure(id,reason);return;}
      await init;
      if(id!=attempt || IsDisposed)return;
      reason="控制台页面未能加载。请确认 web 文件夹已完整解压，或重新连接。";
      browser.CoreWebView2.Navigate(origin+"/#ticket="+ticket);
      await Task.Delay(15000);
      if(id==attempt && loading)Failure(id,reason);
    } catch(WebView2RuntimeNotFoundException) {
      Failure(id,"未找到 Microsoft Edge WebView2 运行时。请安装或修复该运行时后重新连接。");
    } catch(FileNotFoundException) {
      Failure(id,File.Exists(Launcher.Bin) ? reason : "缺少 runtime\\node.exe，请完整解压 ZIP 后重试。");
    } catch(TimeoutException) {
      Failure(id,"本机服务启动超时。请检查端口 "+port+" 是否被其他程序占用。");
    } catch(InvalidOperationException) {
      Failure(id,view==null ? "本机服务启动失败。请检查端口 "+port+" 是否被占用，并确认程序已完整解压。" : reason);
    } catch(Exception) {Failure(id,reason);}
  }

  async Task Initialize(WebView2 browser,int id) {
    var environment=await CoreWebView2Environment.CreateAsync(null,Path.Combine(home,"window"),null);
    if(id!=attempt || IsDisposed)return;
    await browser.EnsureCoreWebView2Async(environment);
    if(id!=attempt || IsDisposed)return;
    var core=browser.CoreWebView2;
    core.Settings.AreHostObjectsAllowed=false;
    core.Settings.IsPasswordAutosaveEnabled=false;
    core.Settings.IsGeneralAutofillEnabled=false;
    core.Settings.AreDevToolsEnabled=false;
    core.Settings.IsStatusBarEnabled=false;
    core.NavigationStarting+=delegate(object sender, CoreWebView2NavigationStartingEventArgs e) {
      Uri uri;
      if(!Uri.TryCreate(e.Uri,UriKind.Absolute,out uri) || uri.Scheme!="http" || uri.Host!="127.0.0.1" ||
         uri.Port!=port || uri.AbsolutePath!="/" || uri.UserInfo!="" || uri.Query!="")e.Cancel=true;
    };
    core.NewWindowRequested+=delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e){e.Handled=true;};
    core.ProcessFailed+=delegate(object sender, CoreWebView2ProcessFailedEventArgs e) {
      if(e.ProcessFailedKind==CoreWebView2ProcessFailedKind.BrowserProcessExited ||
         e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited)
        Failure(id,"内置窗口异常关闭，请重新连接。本机任务数据仍保留在数据目录中。");
    };
    core.WebMessageReceived+=delegate(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
      if(attempt!=id || IsDisposed || e.Source!=origin+"/")return;
      switch(e.WebMessageAsJson) {
        case "\"team-ready\"":
          loading=false;
          disconnected=false;
          Text=connectedTitle+(unread>0?" · "+unread+" 条未读":"");
          if(cover.Visible){cover.Visible=false;browser.Focus();}
          break;
        case "\"team-stopped\"":
          Failure(id,"本机服务已停止。点击重新连接即可再次启动。");
          break;
        case "\"team-disconnected\"":
          if(loading)Failure(id,"控制台无法读取本机状态。请重新连接。");
          else {disconnected=true;Text="Codex Team · 连接中断";}
          break;
        default:
          var badge=Regex.Match(e.WebMessageAsJson,"^\"team-inbox:([0-9]{1,5})\"$");
          if(!loading&&!disconnected&&badge.Success){
            int count=Int32.Parse(badge.Groups[1].Value);
            if(count>unread&&Visible&&!ContainsFocus)FlashWindow(Handle,true);
            unread=count;
            Text=connectedTitle+(unread>0?" · "+unread+" 条未读":"");
          }
          break;
      }
    };
  }
}
