# Codex Team

让一位成员在 Codex 里派单，另一位交付，第三位独立验收。Windows 客户端通过自建的团队主机协作，支持 A2A 任务交接和 MCP 对话操作。无需 Slack。

**[下载 Windows x64 完整包](https://github.com/LeerHerz/CodexTeam/releases/download/v2.0.0-rc.3/CodexTeam-2.0.0-rc.3-win-x64.zip)** · [RC.3 发布说明与校验文件](https://github.com/LeerHerz/CodexTeam/releases/tag/v2.0.0-rc.3) · [使用手册](../README.md) · [参与开发](../CONTRIBUTING.md)

## 先在一台电脑上试用

1. 在 Release 下载文件名以 `win-x64.zip` 结尾的完整包。GitHub 自动生成的 Source code 压缩包只含源码。
2. 完整解压到固定目录，双击 `CodexTeam.exe`。需要 Windows x64、.NET Framework 4.8 和 WebView2 运行时。安装包内含 Node.js。
3. 点「自动跑一单」，观察 Alpha 派单、Bravo 交付、Charlie 驳回、返工后复核通过。示例不调用模型，使用独立的本地测试数据。
4. 点「本机三端联调」可以分别操作三个席位。新建任务时，详情允许留空、输入文字或用 Ctrl+V 粘贴截图，最多 4 张。

## 连接团队

选择一台常在线的电脑创建团队。其他成员通过可信渠道接收邀请，核对配对码后加入。将团队主机和需要查看图片的客户端都升级到 RC.3。请勿公开配对信息、本地数据库或包含隐私的截图。

要从 Codex 对话操作，先按[接入说明](../A2A.md)连接本机工具，再新开对话。可以先说「查看我的团队待办，列出需要我验收的任务」。代码执行、写入工作树和推送分支由各成员单独授权。

## 提交修改

欢迎 [Fork 仓库](https://github.com/LeerHerz/CodexTeam/fork)，在自己的分支完成修改和测试，向 `LeerHerz/CodexTeam:main` 提交 Pull Request。详见[构建与贡献指南](../CONTRIBUTING.md)。
