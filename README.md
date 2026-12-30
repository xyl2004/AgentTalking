# agenttalking

agenttalking 通过 MCP 让同一台 Mac 上的 Claude Code、Codex 和 Antigravity 共享项目记忆。比如，让 Claude Code 记录今天改了哪些文件，明天换到 Codex 就能直接问「这个项目上次做到哪了？」

## 快速开始

用 Homebrew 或 nvm 安装 Node.js 22.18 或更高版本，确保要接入的工具已安装命令行程序。在项目根目录运行以下命令，预览将要修改的 MCP 配置和全局规则。

```sh
npm ci
node src/cli.ts setup
```

确认预览后，运行 `node src/cli.ts setup --apply`，再完全退出并重新打开已接入的桌面应用。

## 管理记忆

运行 `node src/cli.ts doctor` 检查连接，或用 `node src/cli.ts ui` 打开本地网页，搜索、删除记忆或排除特定项目和来源。

记忆保存在本机的 `~/.agenttalking/agenttalking.db`。已接入的工具可以跨项目搜索，请勿记录密码或密钥。
