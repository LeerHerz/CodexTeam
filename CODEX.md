# 每台电脑如何使用自己的 Codex

三位成员在各自电脑上操作。便携版已带 Node.js 24，还需 Git 和支持 `codex app-server --stdio`、`codex exec --ignore-user-config` 的新版 Codex CLI。Windows 用户可直接使用 Codex 桌面版附带的 CLI。程序可从桌面版环境、PATH、常见 npm 安装目录或当前用户的 Windows 应用包中定位它。

1. 在本机用本人的 ChatGPT 账号登录。若命令行已可用，运行 `codex login status` 核对登录方式。请勿分享登录缓存、API Key 或 Slack 令牌。
2. 在 ChatGPT 用量设置确认订阅、额外积分、自动充值和组织的按量计费策略。希望仅使用已有订阅时，请关闭自动充值，并与工作区管理员确认付费策略。
3. 从程序目录运行以下只读检查。它会联网查询账号状态和额度，不会提交模型任务或发 Slack 消息。

```powershell
.\runtime\node.exe --input-type=module -e "import {probeCodex} from './lib/codex.mjs'; console.log(await probeCodex())"
```

当结果为 `available: true` 和 `auth: 'chatgpt'` 时，`remaining` 表示服务返回的 Codex 主窗口、次窗口中较小的剩余百分比，`resetAt` 为这个窗口的预计重置时间，采用 UTC。该值不代表余额或可执行的任务数量。每次执行前都会重新检查。低于或等于设定的保留百分比、身份不符、额度未知或探测失败时，执行程序会停止，保留任务供核对。

## 费用边界

程序不要求 OpenAI API Key。它使用本机 Codex 的 ChatGPT 登录，执行时限制登录方式，清除传入的 API Key、Slack 令牌和第三方服务入口环境变量，关闭个人配置加载，明确选用内置 OpenAI 提供商。不会自动切换账号、购买积分或者调用额度重置接口。程序不改变用户的全局登录配置。

每次任务都消耗本人的 Codex 用量。额度检查是启动前的快照，多个任务、同一账号上的其他会话或一个长任务都可能超过保留线。订阅额度用尽后，已有积分可能被自动使用。程序不能替账户设置费用硬上限。请以 ChatGPT 用量页和组织账单为准。

## 工作边界和证据

- 交给程序的项目必须是可信的私有仓库。分别在每台电脑上授权项目、成员和允许的操作，不要把自己的账号开放给别人直接执行任意命令。
- 模型任务只在 Git 工作副本中启动。只读任务使用 `read-only`，允许修改时使用 `workspace-write`。禁止自动升级权限，关闭内置网页搜索、应用、插件、钩子、子代理和个人记忆。任务进程忽略用户配置中的团队 MCP，避免任务递归调用。管理员强制配置可能影响实际可用工具。
- Git 工作树隔离代码改动。它与 Codex 的写入沙箱都不能保证项目外的文件完全不可读。保护私密资料时，请使用仅有项目访问权的操作系统用户或专用虚拟机。不要在仓库中放入密码、访问令牌、私钥或个人文件。
- 模型仅返回状态、摘要、证据和疑问。程序拒绝明显含令牌及密码等内容的结果。这是基本的格式检查，无法识别所有敏感信息。不要把秘密写入任务。
- 进程的原始输出来往不会写入本模块的日志。执行记录来自 Codex 的命令完成事件，只收录最近 50 条退出码和白名单内的命令名称。若使用 PowerShell 包装，可能只显示 `pwsh.exe` 等名称。退出码只能证明命令运行过。游戏体验、界面效果仍需独立测试和人工检查。
- 模型默认在后台独立执行，无需控制聊天窗口。任务超时、取消或子进程异常时，请先核对隔离目录中的修改再决定是否重试。本模块不会自动重放失败的任务。

## 验证与参考

运行 `node --test test/codex.test.mjs` 可使用模拟 CLI 核对身份、额度、输出、故障和取消逻辑。模拟测试不访问真实账号，不代表真实模型完成了项目任务。

可查阅 OpenAI 的[非交互执行说明](https://learn.chatgpt.com/docs/non-interactive-mode)、[账号认证](https://learn.chatgpt.com/docs/auth)、[App Server 接口](https://learn.chatgpt.com/docs/app-server)和[额度与积分说明](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business)。
