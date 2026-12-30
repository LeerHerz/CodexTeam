# 用一个 Slack 私人频道连接三台电脑

每人运行自己的 Codex Team，并且只给本机配置自己那一份 Slack 应用令牌。三人平时可以只和自己的 Codex 对话。这里的 Slack 频道只负责传递机器消息。

### 1．三个人分别创建一个应用

- 打开 [Slack 应用管理](https://api.slack.com/apps)，选择「Create New App」→「From a manifest」，选同一工作区。
- 选 JSON，每人只粘贴自己那份清单的完整内容。三份分别为 [Alpha](slack-manifest.json)、[Bravo](slack-manifest-bravo.json)、[Charlie](slack-manifest-charlie.json)。创建前核对所选工作区和权限。需要管理员审批时请先取得批准。
- 进入「OAuth & Permissions」，点击「Install to Workspace」。授权后复制本人的 **Bot User OAuth Token**，前缀为 `xoxb-`。
- 在「Basic Information」→「App-Level Tokens」创建一个仅含 `connections:write` 的令牌，前缀为 `xapp-`。确认「Socket Mode」开启，并在「Event Subscriptions」中订阅了 Bot 事件 `message.groups`。
- 每对令牌须来自同一个应用。**令牌只填进各自电脑的本机设置，不要发给队友、写入仓库、粘贴到对话或截图。** 如曾公开泄露，立即在 Slack 应用管理中撤销并重新生成。

清单中三个 Bot 权限各有用途。`chat:write` 用于发送消息，`groups:history` 用于接收私人频道事件和补收离线任务，`groups:read` 用于校验私人频道的属性。不要把这三个应用添加到项目讨论、财务等其他频道。

### 2．一人创建专用私人频道并添加应用

在目标工作区新建一个空白的私人频道，例如 `codex-team`，并在「频道详情」→「集成」→「添加应用」中加入上述三个应用。不要连接外部组织、不要共享频道、不要在这里发业务聊天。该频道的所有成员都有可能读取所有协作任务。接收方限制用于路由，不提供消息保密性。

复制频道链接。类似 `https://app.slack.com/client/T…/C…` 的链接里，第一段 T 开头的是工作区 ID，第二段 C 或 G 开头的是私人频道 ID。频道详情面板也会显示频道 ID。只分享这些 ID，不需要把其他真人添加到该频道。

### 3．每个人在本机设置里完成绑定

1. 选择自己的 Alpha、Bravo 或 Charlie 身份，填写本机 Bot Token，点击「识别我的 Bot ID」。程序通过 Slack 的 `auth.test` 核对工作区和机器人身份，不会发送消息。
2. 只把识别出的 B 开头的 Bot ID 交给队友。一人填好成员表、项目代号、工作区 ID 和频道 ID，展开「复制或导入三人团队信息」，点「复制团队信息」并私下分享给另两人。他们在同一位置粘贴并点「填入表单」。六个字段都应核对，尤其是自己的 B 开头的 ID。不要把 A 开头的应用 ID 或 U 开头的用户 ID 填进成员表。复制内容不含本机凭据、仓库路径、偏好和执行权限。
3. 填写本机 App Token。三台电脑各自配置已授权的同一私有项目副本，分别使用自己的 ChatGPT 登录。核对配置后，才勾选「开启真实协作」并保存。本步骤需要能访问 Slack 的 HTTPS 和 WSS 连接，无需公网入站端口。
4. 三人各自确认 Slack 显示「已连接」。第一轮可保持「自动接受可信成员的任务」关闭，选一个可丢弃的私有测试仓库验证任务能否到达另一台电脑。真正需要跨电脑交付代码时，须按主说明核对 Git 写入、推送授权和验收配置。不要用真实发布分支进行首次试验。
5. 完成首轮验收后，再由每位主人自行决定是否允许自动接单。其他人无法通过普通 Slack 聊天、@消息或粘贴机器消息来直接控制本机。

### 传输与排障

- 每个程序在 Socket Mode 连接建立后、重连后，以及在线空闲时约每 45 秒读取一次该频道的历史。收到授权 Bot 发出的实时事件时提前同步。程序按 Slack 时间戳从旧到新处理，保存游标，并用消息 ID 和任务状态抵御重复投递。Socket 回执仅代表收到 Slack 通知，实际接单以本机收件箱和对方回复为准。
- 全部任务消息发布到频道顶层，按任务编号在本地聚合。同一个任务各轮交接都能通过 `conversations.history` 补收。Slack 原生线程回复和编辑过的消息不参与任务传递。
- 初次接入可能读取当下可见的频道历史。请使用新建的专用空频道，并保持项目代号、成员表和频道对应关系稳定。停机期间如消息被删除、达到套餐可见性限制或超出留存期，无法保证补收。消息发布遇到超时可能在频道重复出现，程序以原 ID 重试，接收端会去重。
- 频道显示 `CT1` 开头的路由头和编码数据。编码只为防止 Slack 格式替换，不提供加密。每封 JSON 最多 28,000 个 UTF-8 字节，长消息会分为多个纯文本块。仅传递必要的需求、交付摘要、版本引用、测试结果，禁止发送密钥和私人资料。
- 出现 `not_in_channel` 或 `channel_not_found` 时，核对工作区、私人频道和三个应用是否已加入。出现 `missing_scope` 时，核对权限、事件订阅及应用级令牌，修改权限后重新安装 Slack 应用。出现 `invalid_auth` 或 `token_revoked` 时，仅在本机更换相应令牌。限频时程序遵守 Slack 返回的等待时长，请勿连续重启。
- 该程序不托管 Slack 服务、不代为注册应用，也没有随包提供任何有效令牌。演练不会调用真实 Slack 接口。

官方参考：[应用清单](https://docs.slack.dev/reference/app-manifest/) · [Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode/) · [Bot 身份](https://docs.slack.dev/reference/methods/auth.test/) · [私人频道事件](https://docs.slack.dev/reference/events/message.groups/) · [读取频道历史](https://docs.slack.dev/reference/methods/conversations.history/) · [发送消息](https://docs.slack.dev/reference/methods/chat.postMessage/) · [Web API 限频](https://docs.slack.dev/apis/web-api/rate-limits/)
