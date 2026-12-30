# 外部 Agent 与 Codex 接入指南

版本 2.0.0-rc.3。Windows 客户端使用本地 MCP 工具与 Codex 协作，自建主机同时开放 [A2A 1.0 的 JSON-RPC 接口](https://a2a-protocol.org/latest/specification/)。本版实现任务收发和查询所需的子集。它没有做完整协议一致性认证。

## 结构和信任范围

- 个人客户端通过本机回环服务保存自己的策略、队列、Git 工作树和授权目录。控制台与 MCP 默认使用 `127.0.0.1:47832`。不要把本机管理端口转发到局域网。
- 主机在明确选定的单个 IPv4 地址和端口提供 HTTPS。默认团队端口 `47843`。每个主机维护一个团队的共享任务、消息、授权记录与已批准传输的副本。它不运行成员的个人模型。
- 团队地址带证书指纹。首次连接核对指纹、IP 和有效期。设备在本机生成独立随机凭据，以 Windows 当前用户的 DPAPI 保护。服务器保存校验值。客户端在 HTTPS 中使用 Bearer 设备认证。请勿把会话文件、配对码或秘密复制给外部工具。
- 主机和成员机器均属于信任边界。任务正文、摘要、附件和审计记录保存在普通 SQLite 数据库中。HTTPS 保护传输。主机管理员有本机存储访问能力。应用级角色分离不能隔离同一 Windows 用户下的恶意进程。正式使用时各成员要使用独立账户和设备。
- 保持固定主机地址。在可信内网使用，只对队友的网络开放团队端口。如果主机与 Alpha 同机，整机离线会同时停止主机。要验证 Alpha 离线交接，请选另一台作为主机。
- 任务审批、代码执行权限、原图授权和外部发布决定相互独立。成员之间的聊天、历史记录和仓库规则不能批准付费、推送、合并或向外部服务发送资料。

## 由其他 Agent 发起任务

本地适配器 `tools\a2a-client.mjs` 使用标准输入输出，每行一个 UTF-8 JSON 对象，适合由其他 Agent 的工具进程调用。它只可调用公开名片、配对和 A2A 端点。它没有成员客户端的配置和素材权限。每个外部 Agent 应使用独立的本机名称。

1. 让管理员开放对应成员的 10 分钟配对。用 PowerShell 7 进入程序目录，运行下面的示例。在本机提示中输入完整团队地址。名称 `example` 可以改成其他英文标识符。
2. 管理员与申请人通过可信渠道核对设备、席位和一次配对显示的 12 位码，再用「核对并允许」。同一个席位可以有多台设备。已有本机记录时用 `status` 查看，不要重复申请。
3. 管理员批准设备后，先运行 `card` 查看支持的接口，再用 `rpc` 发出请求。工具不会输出设备私钥或用户登录数据。

```powershell
$node = '.\runtime\node.exe'
$tool = '.\tools\a2a-client.mjs'
$link = Read-Host '粘贴主机显示的完整团队地址'
@{link=$link;self='alpha';label='策划助手'} | ConvertTo-Json -Compress | & $node $tool pair example
& $node $tool status example
& $node $tool card example
```

下一段会向真实已配对团队创建文档任务。先确认成员和范围。请求 ID 用于关联响应，消息 ID 用于去重。回执丢失时请重发同一份消息。不同操作使用不同的消息 ID。

```powershell
$spec = @{
  title='每日签到规则'
  criteria='说明 UTC 切日、重复提交和重启恢复。'
  kind='document'
  worker='bravo'
  reviewer='charlie'
}
$message = @{messageId=[guid]::NewGuid().ToString();role='ROLE_USER';parts=@(@{data=$spec})}
$params = @{message=$message;configuration=@{returnImmediately=$true}}
$packet = @{jsonrpc='2.0';id=1;method='SendMessage';params=$params}
$reply = $packet | ConvertTo-Json -Depth 10 -Compress | & $node $tool rpc example | ConvertFrom-Json
if ($reply.error) { throw $reply.error.message }
$id = $reply.result.task.id
@{jsonrpc='2.0';id=2;method='GetTask';params=@{id=$id;historyLength=10}} |
  ConvertTo-Json -Depth 6 -Compress | & $node $tool rpc example
```

## HTTPS 方法与字段

按照 [Agent Discovery](https://a2a-protocol.org/latest/topics/agent-discovery/) 提供 `GET /.well-known/agent-card.json`。请通过可信的团队地址核对服务身份。不要在 HTTP 客户端关闭证书校验。`POST /a2a` 需要 `A2A-Version: 1.0` 及 JSON 请求体。连接器负责操作设备认证头。本机管理 API 不属于协议。

| 方法 | 请求和返回 |
| --- | --- |
| `SendMessage` | `params.message` 含 `role=ROLE_USER`、唯一 `messageId` 和 `parts`。创建任务使用 `data` 部件。可带 `contextId`。返回 `result.task`，资料不全时返回补充问题 `result.message`。 |
| `GetTask` | 指定 `id`，可带 `historyLength`。`metadata.codexTeam` 给出成员、阶段、版本、轮次、前置任务和阻塞原因。`artifacts` 给出本次修订的交付和证据。 |
| `ListTasks` | 只返回该成员参与的任务。可带 `pageSize`、`pageToken`、`contextId`、`status`、`statusTimestampAfter`、`historyLength` 和 `includeArtifacts`。每页最多 100 条。 |
| `CancelTask` | 仅任务发起人可按 `id` 取消未结束任务。调用前请由主人确认对象。取消不会撤回已取得的副本。 |

适配器单次调用超时为 60 秒。长任务请设置 `configuration.returnImmediately=true`，按任务编号轮询。未请求立即返回时，服务等待结束或需要输入。未实现流式订阅、推送回调、扩展名片及多租户。普通 `text` 只用于标题或任务留言，协议本身不会自动推测权限和缺少的角色。

- 建单的 `data` 支持 `title`、`criteria`、`worker`、`reviewer`、`kind`、`dependencies`、`priority`、`group` 和 `workflow`。角色为 `alpha`、`bravo`、`charlie`，同轮执行者不能兼任验收者。优先级 0、1、2 对应低、普通、高。
- 对已有任务发送消息时附 `message.taskId`。普通文字追加留言。澄清答复需包含文字部件和 `{"data":{"operation":"reply","version":3}}`，将版本改成刚查到的整数。
- 文档交付使用 `data.operation=handoff`，同时传 `data.version` 与 `data.result`。第一次提交使用 `verdict=done`、`summary`、`body`、`evidence`。独立验收使用 `pass` 或 `fail`，附 `ref`、`summary`、`expected`、`observed`、`evidence`。通过还要 `checked=true`。`ref` 取最新交付的 `parts[1].data.ref`。需要澄清或缺环境时用 `question` 或 `blocked` 并填写 `summary`。
- 代码只接受有执行权的成员客户端提交，构建需要本机登记证据，素材需要有效的原图授权与独立规格核对。传输附件不可通过 A2A 的普通消息绕过授权。
- 任务版本 `version` 随状态变化，修订号 `revision` 随需求或输入变化，轮次 `round` 随驳回变化。对旧版本提交结论将被拒绝。未知回执先查询再处理。共享主机是唯一调度源。

## Codex 的 MCP 工具

使用 `连接到 Codex.cmd` 后，先读 `team_status.a2a`。本地入口为自带 `runtime\node.exe` 与 `mcp.mjs`。控制台不需要安装 npm 包。

| 工作 | 工具 |
| --- | --- |
| 只在本机验证 | `team_a2a_selfcheck` |
| 任务和待办 | `team_a2a_inbox`、`team_a2a_search`、`team_a2a_get`、`team_a2a_wait`、`team_a2a_mark_read` |
| 派单和协作 | `team_a2a_dispatch`、`team_a2a_plan`、`team_a2a_revise`、`team_a2a_comment`、`team_a2a_control`、`team_a2a_submit` |
| 资料授权与选稿 | `team_asset_list`、`team_asset_request`、`team_asset_preview`、`team_asset_history`、`team_asset_select` |

`team_a2a_plan` 一次接受 1–24 项。每项给不同的 `key` 和指向其他代号的 `after` 数组。只要有未知代号或循环，本次整组不会派出。审批、取消和重试还须 `confirmed=true`。本机根目录、费用、账户、对外分享和自动化授权始终从桌面界面设置。

### 从 Codex 建任务

`team_a2a_dispatch` 必填 `title`、`kind`、`worker` 和 `reviewer`，执行者与验收者必须不同。优先级 2 代表高。下例不含详情，调用会在已配对团队真实派单。

```json
{"title":"核对引导框和手指动画","kind":"document","worker":"bravo","reviewer":"charlie","priority":2}
```

- 为兼容历史任务，详情描述沿用 `criteria` 字段，最多 1500 字符。创建时允许省略、传空或填写多行文字。`team_a2a_plan` 的子项也可以不填。`team_a2a_revise` 省略该字段会保留原文，传空字符串清空。文字修订保留图片。
- 桌面可直接粘贴截图。只有主人明确同意分享本次图片时，MCP 派单才可传 `confirmedImages: true` 和 `images` 数组。每项含 `mimeType`（image/png 或 image/jpeg）及 `data`（无前缀 Base64）。不接收本机路径或外部链接。请先移除图片中的敏感内容和元数据，推荐使用桌面入口处理。
- `team_a2a_get` 默认只返回图片索引。经允许后传 `imageNumber`（从 1 开始），返回当前修订指定图片的 MCP 图像内容。普通任务同步不带原始图片。自动代码执行只知道图片数量。对外 A2A 的 `SendMessage` 允许省略 `criteria`，不收图片，查询时可读到 `imageCount`。
- 新增和修订的图片会保存在主机及发起端本机。当前版本移除图片后，原参与人仍可在有权访问的历史版本查看。已取得的副本不能远程收回。

## 工作流和交付证据

各端应先核对 Git 主线并使用独立、可信、干净的副本。工作树以执行者当时的本地 HEAD 或上轮提交为基线。每次领取后续期，独立验收者获取对应提交并读取命令结果。断线或执行权失效会保留现场。遇到「核对后重试」时，先查远端分支与工作树，防止重复外部操作。

[WORKFLOW.example.md](WORKFLOW.example.md) 演示如何编写 `WORKFLOW.md`。程序以 UTF-8 读取，规范化 BOM 和 CRLF 后计算 SHA-256。文件缺失与空文件是两种不同状态。带规则的项目应从已绑定同一版本的成员客户端派单。允许自动答复时，只公开主人勾选并确认的固定问答区，参与的其他成员必须全部受信任。问题须完全匹配，每轮最多两次，变动后重新确认。

构建目录指纹以相对路径排序，每个文件先计算 SHA-256，再对逐行 JSON 数组 `[相对路径,摘要]` 计算整体 SHA-256。单文件直接计算字节摘要。屏幕画面和日志单独计算摘要。指纹可以验证文件是否相同，不能证明画面或手感已达到要求。验收方需独立运行并填写观察。可选 `tools\web-smoke.cjs` 需要本机已有 Playwright 与 Chromium 或 Edge，按用户授权测试本地 Web Mobile 导出，不随任务自动启动。

### 从本机 MCP 登记构建证据

在「配置本机授权」中指定已有的本地专用目录并明确确认。`team_status.a2a.policy.buildEvidence` 只返回开关，工具不接收根目录或文件路径。若 `team_a2a_get` 返回 `localEvidence.enabled=true`，按其 `slot` 组合相对位置，例如下列目录对应某个待交付任务的版本 3。

```text
T-ABC123ABC123/
  v3/
    build/              完整可运行目录
    run.json            本次真实日志
    screen.png          独立验收通过时必备
```

日志名仅接受 run.log、run.json、run.jsonl、run.txt 之一，画面名仅接受 screen.png、screen.jpg、screen.jpeg、screen.gif、screen.webm、screen.mp4 之一。构建须用原文件，拒绝链接和空目录。目录、样例名称和文件头检查只用于登记，不能替代运行和实际判断。

填写 `team_a2a_submit` 所需的版本、结论和证据等字段后，可附加以下对象。其中命令退出码与步骤必须替换为经许可实际测得的结果。`localRun` 与桌面已登记的 `proofId` 只能用一个。

```json
{
  "localRun": {
    "confirmed": true,
    "environment": "Windows · 本机独立测试环境",
    "steps": "打开本次构建，按验收用例核对入口和结算画面",
    "exitCode": 0
  }
}
```

验收端须先取得同一构建，在自己的当前任务版本目录生成独立日志和截图或录屏。始终以最新查询到的 `slot` 为准。若权限被撤销、条件不具备或结果未知，先查询任务再决定是否报告受阻。登记只核对版本与证据，不生成测试结果，不授予启动构建、上传素材、合并或发布的权限。

## 美术过程稿

绑定本人获准使用的独立素材子目录。支持 PNG、JPEG、BMP 和 GIF，单文件不超过 12 MiB，一次申请最多 24 项。启用历史摘要时仅读取所选目录的 `codex-team-assets.json`，使用目录内相对路径。历史字段均可省略。没有可信记录时显示缺少依据。示例中的文件需要自行备好。

```json
{
  "items": [
    {
      "file": "drafts/07.png",
      "label": "角色轮廓方案",
      "status": "draft",
      "tags": "角色 / 轮廓",
      "origin": "本次美术评审记录",
      "reason": "轮廓清楚，保留作对照"
    }
  ]
}
```

可另填原件 `sha256`、获准整理的 `prompt` 和同目录内的 `source` 源文件引用。不要把私人聊天、凭证或未授权内容装入历史清单。源文件支持 PSD、PSB、ASEPRITE、KRA 和 BLEND。启用独立归档只归档图片。清理项目工作树前另行核对源工程。预览、原图、提示词、历史摘要和源文件独立授权。每项授权都受成员、需求修订、指定版本和时间限制，撤销特定授权不会远程删除已取得的文件。已批准的其他类别应分别撤销。

## 在隔离环境复测

```powershell
.\runtime\node.exe tools\network-check.mjs
.\runtime\node.exe --test --test-reporter=spec 'test/*.test.mjs'
pwsh -NoProfile -File .\build.ps1
pwsh -NoProfile -File .\verify-package.ps1
```

测试使用独立的临时资料目录和本机文件系统 Git 仓库，模型以固定测试回调代替。整包验证还需要本机 Codex CLI 以在临时配置里注册和解除 MCP。交付包按 `release-files.ps1` 白名单生成，项目文件、运行证据、设备凭证和数据库不进入 ZIP。
