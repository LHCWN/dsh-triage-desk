# Triage Desk

[![check](https://github.com/LHCWN/dsh-triage-desk/actions/workflows/check.yml/badge.svg)](https://github.com/LHCWN/dsh-triage-desk/actions/workflows/check.yml)
[![npm version](https://img.shields.io/npm/v/dsh-triage-desk.svg)](https://www.npmjs.com/package/dsh-triage-desk)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[![已收录于 DSH 1024Store](https://img.shields.io/badge/DSH_1024Store-listed-0969da.svg)](https://deepseek1024.com/plugins/LHCWN/dsh-triage-desk)
[![已收录于 dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/zh/plugins/lhcwn/dsh-triage-desk)
[![开放插件市场](https://img.shields.io/endpoint?url=https%3A%2F%2Fdshopen.org%2Fbadge%2Fdsh-triage-desk.json)](https://dshopen.org/zh/plugins/dsh-triage-desk/)
[![已收录于 Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com/zh/p/LHCWN/dsh-triage-desk/)

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件，每天早上只回答一个问题：**现在有什么需要我处理？** 它把 GitHub 和 GitCode 动态汇总成一个收件箱面板：等待你审核的 PR、可以合并的自己的 PR、需要答复的讨论、失败的 CI，以及新的或分配给你的议题。可复制场景提示，或在 DSH、本地智能体或 SSH 主机中将其作为草稿打开。可以只用 GitHub、只用 GitCode，或两者一起用：收件箱通过已登录的本地 GitHub CLI 读取 GitHub，通过你添加的令牌经 API 读取 GitCode。

<img src="docs/screenshots/inbox.png" width="900" alt="分诊收件箱同时有 GitHub 和 GitCode 来源：审核请求、复审、反馈、可以合并的拉取请求、提及和失败的 CI，每行标有 GH 或 GC">

[English](README.md) · [参考文档（英文）](docs/REFERENCE.md) · [架构](docs/ARCHITECTURE.md) · [更新日志](CHANGELOG.md)

## 显示内容

- **审核**按下一步由谁处理来分组。**等待我审核**列出你尚未审核的 PR 上直接或通过团队发来的审核请求。**等待我复审**列出审核后作者再次请求审核（即使提交未变）、推送新提交或回复你的 PR，可复查上次审核以来的更改与回复。团队审核请求仍然待处理时，新提交也会使 PR 进入复审。**我的 PR 收到的反馈**列出你的 PR（包括草稿）收到的评论和修改请求，机器人（GitHub App，以及两个平台上账号名称含有独立单词 `bot` 或 `robot` 的账号，例如 `ci-bot`，但不包括 `abbott`）的评论不计入；除非开启了“将机器人的审核算作我的审核”，机器人只有评论的审核也不计入。你在 `meLogins` 中列出的登录名（例如你的智能体使用的机器人账号）始终算作你本人，即使它看起来像机器人。登录名看起来像机器人的真人（如 `bot-smith`），把其登录名列入 `humanLogins` 后即按真人处理（[参考文档](docs/REFERENCE.md#configuration)）。点击标题可打开 PR，点击智能体按钮可起草回复。对于修改请求，还可直接打开变更文件。
- **可以合并**列出你已获批准或无需批准且可以合并的 PR。默认仅列出检查通过或没有检查的 PR。检查失败的 PR 会出现在“CI 失败”中。检查通过后，只要满足其他合并条件，下次刷新时该 PR 就会出现在“可以合并”中。
- **需要你处理**：存在合并冲突的 PR，分配给你的议题，以及尚未回复的提及。你回复之后机器人发表的评论不会让提及重新出现，除非它 @ 提及了你。
- **CI 失败**列出你的 PR、你维护的默认分支，以及最新提交由你在过去一周内提交的分支上的红色检查。如果 GitHub 列出了默认分支最新提交的全部检查，且所有失败的检查都来自定时触发的工作流，该行会显示“定时运行失败”。如果还有其他原因导致检查失败，或检查列表不完整，则仍显示“分支检查失败”。
- **你仓库中的新议题**：最近 30 天内未分配的议题，不计入关注计数。
- **延后**：按行、按分类或按所选条目延后，直到有新动态、明天或下周。
- **启动场景**：可针对单行或一组条目自定义场景提示。升级并重启 DSH 主机后，原先用于**需要你处理**的场景也适用于**我的 PR 收到的反馈**。你可以在设置中单独调整这两项。
- **智能体工具**：`triage_desk` 把同一份快照提供给 DSH 智能体，并可按要求打开终端。
- **来源与语言**：个人仓库加最多 10 个组织；面板（包括警告和启动错误）跟随 DSH 的界面语言（英文或中文）。
- **大型组织**：像 `llvm` 这样大的组织会以精简模式加载，而不是直接失败（[详情](docs/REFERENCE.md#large-sources)）。
- **GitCode（AtomGit）**（可单独使用，也可与 GitHub 一起使用）：GitCode 的审核请求显示在**等待我审核**中，你已通过、之后又有新提交或作者回复的请求显示在**等待我复审**中，你自己的 GitCode 拉取请求显示在**我的 PR 收到的反馈**、**可以合并**、**需要你处理**（合并冲突）和 **CI 失败**中，分配给你的议题和未读的提及显示在**需要你处理**中。也可以从 GitCode 的行启动智能体（[设置方法](#gitcodeatomgit)）。

<img src="docs/screenshots/reviews.png" width="900" alt="审核标签页同时显示 GitHub 和 GitCode 的行：审核请求、有新提交或再次请求后的复审，以及我的拉取请求收到的反馈">

*分诊* 旁的计数表示需要你处理的事项；将鼠标悬停或聚焦在计数上，可查看它未计入的内容。

每项功能的完整说明见[参考文档](docs/REFERENCE.md#inbox)。

## 环境要求

- DeepSeek Harness `0.2.2-rc.2` 至 `0.4.x`，包括 `0.4.0-rc.1`。
- **GitHub** 或 **GitCode（AtomGit）** 账号，或两者都有。在设置 → **连接**中连接其中一个或两个；收件箱及其文字会跟随你连接的平台。不支持 GitLab、Bitbucket、Gitea 及其他代码托管平台。
  - **GitHub**：已安装并登录 GitHub CLI（`gh auth login`）。私有仓库需要 `gh auth login` 通常会授予的 `repo` 权限范围。设置中会显示连接状态，并提供**登录 GitHub**按钮。
  - **GitCode**：具有只读权限的个人访问令牌（[三个步骤](#gitcodeatomgit)）。不需要 `gh`：只连接 GitCode 时，会直接略过 GitHub，不显示警告。
- 可选，用于把提示填入 Claude Code 以外的智能体：macOS 和 Linux 上需要 Python 3，Windows 上需要 Windows 10 1809 或更高版本（参见[提示传递方式](docs/REFERENCE.md#prompt-delivery)）。

## 安装

Triage Desk 是一个 DSH **bundle**：DSH 将它安装到某个 profile 中，并作为插件加载。没有构建步骤。

### 从 npm 安装

```sh
dsh plugin --profile <profile> add dsh-triage-desk
```

如果使用 `dsh web`，请将 `<profile>` 替换为 `web`。在桌面应用中，打开**插件 → 添加插件**，输入 `dsh-triage-desk`。重启 DSH，刷新页面，然后打开侧边栏中的**分诊**入口。首次运行会自动检测你的组织；标题栏中的齿轮按钮可以修改。

DSH 0.4.x 需要 Triage Desk 0.3.1 或更高版本。如果在 DSH 0.2.3 或 0.3.x 中打开“分诊”或“设置”时出现 **HTTP 400** 错误，请将 Triage Desk 升级到 0.3.0 或更高版本。

在桌面应用中更新时，请在**插件**中移除并重新安装 Triage Desk。如果使用 `dsh web`，请运行以下命令。然后重启 DSH 并刷新页面。

```sh
dsh plugin --profile <profile> add dsh-triage-desk@latest
```

移除插件（`dsh plugin --profile <profile> remove dsh-triage-desk`，或在 Plugin Manager 中点击**移除**）不会删除 profile 中已保存的设置，重新安装后会再次使用这些设置。如需恢复默认值，参见[卸载与已保存的设置](docs/REFERENCE.md#uninstall-and-saved-settings)。

### 从本地检出安装（开发）

1. 克隆仓库。
2. 在 DSH 中打开**插件 → 添加插件**并选择仓库目录，或者在其父目录中运行 `dsh plugin --profile <profile> add ./dsh-triage-desk`。
3. 打开侧边栏中的**分诊**入口。

修改主机部分后，退出并重新打开 DSH，然后刷新页面；重新加载规则参见[本地开发](docs/DEV_LOCAL.md)。

## 启动智能体

点击行或分类标题上的终端按钮。「提示词」会按任务填入配置的模板；首次审核、复审和议题各用对应的模板。在「设置 → 智能体 → 提示模板」中修改模板，或在启动时直接编辑本次草稿。内置模板不指定工具：在 GitHub 的行上，未修改的内置模板会换成 GitHub 自己的文本（含 `gh` 命令），在 GitCode 的行上换成 GitCode 的文本；修改过的模板或同时包含两个平台的分组会附上每个平台工具的简短说明；在 GitHub 的行上，只有链接的模板不附说明。先选本机或 SSH 主机，再选智能体；切换机器会保留已编辑的内容。「打开」会把草稿交给智能体，由你决定何时发送。「复制提示」复制当前文本，行上的「复制链接」只复制网址。收件箱刷新时，已打开的草稿会保留编辑内容和原先的条目。重新打开编辑器即可使用最新列表。

在「智能体」列表中选择「终端」，即可在「本机」或所选 SSH 主机上打开 shell。单个仓库的任务会优先使用对应的工作副本。终端打开时命令行为空，剪贴板内容保持不变。打开前切回智能体可继续编辑原草稿。

如果找不到匹配的本地工作副本，或同一组任务涉及多个仓库，本机终端和智能体会在工作区中启动。DSH 0.4 使用工作区默认环境的主目录。

<img src="docs/screenshots/group-prompt.png" width="400" alt="在本机选择 Codex，编辑草稿，为两个 PR 收到的反馈起草回复">

即使在“全部”视图中，初审组的草稿也只包含该组可见的初审 PR。复审有单独的操作，批量提示会列出每个 PR 的复审原因，即使没有代码变更，也会让智能体阅读作者的回复。在“我的 PR 收到的反馈”中，点击行上的终端按钮可为该 PR 起草回复，点击组标题上的终端按钮可为多个 PR 起草回复。数量随来源筛选和搜索更新，忽略已延后的条目，同一个 PR 只计一次。默认跳过标有“可选审核”的行。要指定 PR（包括可选审核），请点击“选择”，勾选所需的行，再点击该分类标题上的终端按钮。菜单会显示在该分类中选中的数量。如果提示长度超限，草稿和通知都会显示实际包含的条目数。如果连第一项都放不下，面板会显示错误，并停止打开草稿。每次从终端启动批量操作时都会打开新的标签页或窗口。

如果 PR 在你审核后有新提交，只有其他审核者批准了当前最新提交，复审才可能标记为可选。如果草稿中实际包含的 PR 都属于同一个仓库，启动器会在本机或所选 SSH 服务器查找匹配的工作副本。

发送后，审核类场景会针对所审核的最新提交在 GitHub 上提交一次审核，以行内评论给出发现的问题并标注 `[P1]`–`[P3]`，从不批准。在 GitCode 的行上，由于 GitCode 没有批量审核，它们改为逐条发表评论，并先发一条注明所审核提交的总结。修复和回复类场景在推送或发布前会等待你确认；分诊只汇报结果。所有场景都不会添加 AI 署名。

**GitHub 设置。** 展开「GitHub」可以查看连接、组织和个人仓库；组织说明只列出 GitHub 的来源。刷新间隔和 PR 规则在「收件箱」中。已连接的账号默认折叠，标题中显示登录名。连接检查失败时，标题会显示错误，展开后可重试。需要登录时默认展开。

**运行位置。** 在 GitHub 下方的「设置 → 智能体」中选择「本机」或 SSH 主机。打开草稿时也可使用同一个列表，草稿会在本浏览器的本地存储中记住每一行或分组标题上次启动时所用的机器和智能体。该列表包括已保存的目标和 `~/.ssh/config` 中具名的主机。选择主机后会检查其已安装的智能体。安装新智能体后可「重新扫描」，连接失败时可「重试」，需要交互式 SSH 登录的主机也可手动选择智能体。也可通过「添加 SSH 主机…」手动输入别名。主机别名区分大小写。「重命名已保存的主机…」会将该主机的智能体偏好和仓库目录保留在新别名下。即使扫描没有找到智能体，也能将已保存的默认智能体重置为「自动」。

每台机器分别保存默认智能体。在设置中切换主机仅切换正在编辑的配置。提示词模板由所有机器共享；已有本机智能体例外的模板可选择「使用机器默认设置」清除例外。

<img src="docs/screenshots/ssh-agents.png" width="680" alt="SSH 主机检测到五个智能体，默认使用 Claude Code，并在该主机上找到了 GitCode 令牌">

本机上若有同一仓库的多个工作副本，可在「启动环境」选择「本机」，展开「仓库路径例外」，添加仓库和要使用的本机文件夹。「仓库」留空时，选择 Git 工作副本会自动填入它的仓库：GitHub 为 `owner/repo`，GitCode 为 `gitcode:owner/repo`。每个仓库只能指定一个文件夹，例如 `Acme/App` 和 `acme/app` 指向同一仓库。折叠后，标题会显示例外数量。

在「启动环境 → 仓库目录所在主机」中选择主机，然后逐行填写目录，例如 `~/projects` 或 `/srv/git`。主目录在服务器上展开。保存后可「查找仓库」查看工作副本。

启动时按 Git 远程地址匹配工作副本，包括派生仓库的 `upstream`。多个副本匹配时可选择并记住路径。找不到副本时，终端提示选择文件夹并显示按回车将使用的目录。智能体不可用时，可选择备选智能体或明确打开远程 shell。

连接失败，可在同一终端用原草稿重试。如果在智能体启动前退出，启动器会尝试通过 SSH 删除其私有暂存文件。如果服务器无法连接或需要再次输入密码，终端会显示文件名，方便你重新连接后删除。强制关闭启动器也可能在远程主目录留下名为 `.triage-desk-<uuid>.sh` 的暂存文件。

本机需要 OpenSSH。服务器需要 POSIX shell 和可写的用户主目录。仓库搜索需要 Git，智能体通过远程交互式 shell 的 PATH 查找。shell 配置文件超过 10 秒未完成时会被停止，此时不再依据它查找智能体。Claude Code 使用原生 `--prefill` 将草稿作为命令行参数传入。在共享服务器上，有权查看该进程参数的人可以读取提示。如需避免提示出现在进程列表中，请自行打开 Claude 并使用**复制提示**。其他远程智能体需要 Python 3 和括号粘贴支持。如果两分钟内未能填入草稿，请先在面板中点击**复制提示**，再粘贴到远程智能体。等待确认已识别的文件夹信任对话框的时间不计入此限制。远程智能体以自身默认权限启动。**复制提示**也适用于已打开的 SSH 会话和其他智能体。

<img src="docs/screenshots/launch-environments.png" width="680" alt="启动环境选用 Ghostty 和自动输入提示词，并设置了本机仓库搜索目录">

**终端。** 设置 → *启动环境* → **智能体打开位置**提供*自动*或本平台的某个终端；未安装的终端会显示为禁用。

| 平台 | 终端 | 自动 |
|---|---|---|
| macOS | Terminal、iTerm2、Ghostty | 已安装 iTerm2 时使用它，否则使用 Terminal |
| Linux | GNOME Terminal、Konsole、Xfce Terminal、Ghostty、kitty、Alacritty、xterm | `$TERMINAL`，然后是第一个已安装的终端模拟器 |
| Windows | Windows Terminal、PowerShell 窗口 | 已安装 Windows Terminal 时使用它 |

iTerm2、Ghostty（macOS）、GNOME Terminal、Konsole、Xfce Terminal 和 Windows Terminal 会打开标签页；其他终端每次启动都会打开新窗口。已保存但未安装的终端会回退到“自动”。本地和 SSH 启动的 Toast 提示都会说明这一点。

**提示传递方式。** Claude Code 以其原生 `--prefill` 草稿打开提示。在 Windows 上这要求 Claude Code 是 `.exe`：通过 npm 安装的版本（`.cmd` 包装脚本）按其他智能体的方式处理，因为 `cmd.exe` 无法原样传递提示。Scoop、bun、Chocolatey、Volta、mise 或 proto 的 `.exe` 包装程序同样如此，因为它们可能启动 `.cmd`（[提示传递方式](docs/REFERENCE.md#prompt-delivery)）。对于其他所有智能体，**设置 → 启动环境 → 提示传递方式**提供：

- **填入智能体**（默认，推荐）：一个小型粘贴包装器会等到智能体的输入框就绪，然后把提示粘贴进去，但不按 Enter。macOS 上需要 Python 3（`xcode-select --install`），Linux 上需要 Python 3，Windows 上需要 Windows 10 1809 或更高版本；不满足时，启动会改用剪贴板，设置和 Toast 提示会说明如何解决。本地启动时如果自动粘贴超时，可直接从剪贴板粘贴提示。
- **复制到剪贴板**：智能体以空白状态打开，由你自行粘贴提示（macOS 上按 ⌘V，Linux 终端中按 Ctrl+Shift+V，Windows 上按 Ctrl+V）。

Toast 提示会写明智能体和终端，例如*已在 Ghostty 中打开 Codex（/path）：提示将出现在输入框中，尚未发送——检查后按 Enter*。

**智能体。** 默认情况下，启动会打开一个带有提示的新 DSH 对话；菜单列出本机已安装的编码智能体：Claude Code、Codex、opencode、Gemini CLI、Cursor Agent、Antigravity（`agy`）、pi、Aider、Amp、Droid、Goose 和 Crush。可以在设置中选择其他默认目标，或添加自己的命令。命令必须恰好包含一个未加引号的 `{prompt}`，作为独立参数，或紧跟在 `--flag=` 之后。

与 Orca 的默认设置一样，本地智能体以**完全访问**模式启动：每个内置命令都带有该智能体跳过权限确认的参数，例如 `codex --dangerously-bypass-approvals-and-sandbox` 或 `agy --dangerously-skip-permissions`。此时，场景要求智能体先确认的步骤（例如推送）只依赖智能体遵循提示。如需恢复权限确认，在设置中从该智能体的命令里删除这个参数（[各智能体的参数](docs/REFERENCE.md#agents)）。

详情：[终端启动器参考](docs/REFERENCE.md#terminal-launcher)。

## GitCode（AtomGit）

gitcode.com 与 atomgit.com 是同一平台。连接后，它的审核请求会加入**等待我审核**，你已通过、之后又有新提交或作者回复的请求会加入**等待我复审**，你自己未关闭的 GitCode 拉取请求会加入**我的 PR 收到的反馈**（你最后一条评论之后的评论，包括讨论串中的回复）、**可以合并**（GitCode 报告的所有合并门禁均通过）、**需要你处理**（合并冲突）和 **CI 失败**（头提交的 GitCode Actions 运行）；分配给你的未关闭议题，以及最近 30 天内在 GitCode 上仍为未读的提及，会加入**需要你处理**。在项目工作流中标为“已完成”但未关闭的议题仍会列出，因为 GitCode 的已分配议题列表不包含工作流状态；可以将其**延后**。GitCode 的提及在你从 GitCode 的通知中打开之前一直是未读（直接打开议题或拉取请求页面不会将其标为已读），将鼠标悬停在原因上即可看到这一说明；在别处已回复的提及，可以将其**延后**。GitHub 照常工作。只使用 GitHub 时，除了设置中一行折叠的 GitCode 条目外，不会看到任何变化。GitCode 也可以单独使用：未安装 `gh` 或从未登录时，GitHub 视为未连接，收件箱只显示 GitCode，也不会出现关于 GitHub 的警告。新议题目前只来自 GitHub；外部机器人只通过标签或评论报告的 CI 不会读取；GitCode 请求不经过 `HTTPS_PROXY`。GitCode 没有审核记录列表，因此复审依据它记录推送和通过操作的日志以及评论。作者推送后，GitCode 会重置你的通过状态；此时请求会以新提交为原因进入**等待我复审**，与 GitHub 拉取请求相同。没有新提交的重置（例如更换目标分支）会让请求回到**等待我审核**。作者通常会发表新评论，而不是在你的讨论串中回复，因此作者在你通过或你最后一条评论之后发表的评论都算作回复，除非它 @ 提及了其他人。GitCode 的拉取请求列表都不包含测试请求，因此测试请求通过你的 GitCode 拉取请求通知查找：通知发出不到 30 天时，测试请求会显示出来。

设置 → **连接** → **GitCode（AtomGit）** 会带你完成同样的三个步骤：

1. **在 GitCode 上创建令牌。** 在[令牌页面](https://atomgit.com/setting/token-classic)的 **Select scopes**（选择权限范围）下，把以下各项设为 **Read-only**（只读），其余保持 Forbidden（禁止）。下面是令牌页面英文界面上的名称：
   - **Users**（用户，`read_user`）；
   - **Organizations**（组织，`read_groups`）；
   - **Repositories**（仓库）下的 **PR**（拉取请求，`read_pr`）、**Issue**（议题，`read_issue`）、**Notes**（评论和日志，`read_note`）和 **Action**（CI 运行）。

   提及不需要额外权限。GitCode 拒绝读取流水线时不说明缺少哪个权限，因此尚未确认把 Action 设为 Read-only 是否足够：如果收件箱提示无法读取 GitCode Actions 运行，请在令牌页面上给 **Action** 更高的权限。
2. **添加到 shell 配置文件**（如 `~/.zshrc`）：`export GITCODE_TOKEN=<token>`。即使从程序坞或开始菜单启动 DSH 也能找到。在 Windows 上执行 `setx GITCODE_TOKEN "<token>"`。
3. 点击**重新检查**。无需重启。

<img src="docs/screenshots/connections.png" width="680" alt="设置中的连接：GitHub 卡片标题中显示账号，GitCode（AtomGit）卡片尚未连接，显示状态、三个编号步骤和折叠的详细信息">

卡片标题始终显示状态：未连接、已连接（显示账号）、缺少权限、令牌被拒绝或已过期、请求受限、无法连接 GitCode，以及自托管 GitCode 的主机。连接出错时卡片会展开并说明如何处理；缺少的权限按令牌页面上的名称显示。使用自托管 GitCode（`GC_HOST`）时，标题给出该主机，卡片也不显示上面的步骤，而是说明尚未完全支持自托管 GitCode：令牌变量对它不起作用，只有对该主机的 `gc` 登录有效。`GC_HOST` 不是主机名时（如 `localhost:8080`），卡片会指出这一点。

卡片底部折叠的**其他连接方式和详细信息**：

- 也可以不设置变量，改用 [`gc` CLI](https://gitcode.com/atomgit-cli/cli) 登录：`gc auth login`（Windows 上用 `gitcode auth login`，因为 `gc` 是 PowerShell 中 `Get-Content` 的别名）；
- 也可以使用 `GC_TOKEN` 和 `ATOMGIT_TOKEN`。环境变量按 `GC_TOKEN`、`GITCODE_TOKEN`、`ATOMGIT_TOKEN` 的顺序查找，与 `gc` CLI 相同，因此收件箱和 `gc` 使用同一账号；卡片会显示使用的是哪一个；
- 令牌只保留在你的电脑上：DSH 从不保存它，也只会把它发送给 GitCode API；
- GitCode 在各分区中添加的内容，按 GitCode 适配器填充的分区列出。

连接后，步骤会收起：卡片显示令牌来源和**重新检查**按钮、组织筛选（不勾选表示所有组织）和个人仓库开关。GitCode 没有机器人标记，因此与 GitHub 一样按账号名称识别机器人，显示名称以“（机器人）”结尾的账号也算作机器人；`/retest` 之类的斜杠命令既不算反馈，也不算回复。同时有两个平台的来源时，来源标签显示为“GitCode · cann”，每行带有小的平台标记。

**在 GitCode 的行上启动智能体。** GitCode 的行与 GitHub 的行一样可以启动智能体、终端和 DSH 对话，分组也可以同时包含两个平台的行。内置模板有 GitCode 版本：用 `curl` 调用 GitCode API，并使用普通的 `git`，因此设置了令牌时不需要 GitCode CLI。审核模板逐条发表评论，从不批准、标记测试通过、解决讨论或合并。令牌从不经过 DSH：启动脚本在智能体运行的机器上（这台电脑，或使用自己令牌的 SSH 主机）按上面的顺序查找令牌，并以 `GITCODE_TOKEN` 交给智能体；找不到时会给出提示，但仍会启动智能体。要发表评论，该令牌需要拉取请求和议题的写权限。智能体通过标准输入把令牌交给 `curl`，从不作为命令参数。在 DSH 对话或复制的提示中，智能体使用它自己环境中的 `GITCODE_TOKEN` 或 `GC_TOKEN`，否则通过 `gc api`（Windows 上为 `gitcode api`）调用 API，因此从不读取 `gc` 的登录文件。为 GitCode 的行选择 SSH 主机时，会显示该主机是否有令牌。智能体在本地 Windows 电脑上运行时命令使用 PowerShell 语法，其他情况（包括 SSH 主机）使用 POSIX 语法。自托管 GitCode（`GC_HOST`）的行暂时不能启动智能体：它们的启动按钮不可用并说明原因，分组启动也会略过它们。详情与限制见[参考文档](docs/REFERENCE.md#gitcode-atomgit)。

## 设置

面板标题栏中的齿轮按钮会打开设置。**连接**中 GitHub 和 GitCode 各有一张卡片，包含各自的账号和来源；其下的**收件箱**是两者共用的设置：刷新间隔和 PR 规则。保存的设置通常直接作用于正在运行的插件，无需重启，因此保存期间 `triage_desk` 工具保持可用。保存 PR 规则（`requireGreenChecks`、`includeBotReviews`）时，会用上一次的 GitHub 和 GitCode 读取结果重新分类，不发出新请求；保存来源、`gh` 设置，或改变了缓存时间的刷新间隔（缓存时间即刷新间隔，至少 10 分钟）时，会重新读取 GitHub。如果更改来源后的读取失败，面板会显示错误，而不是按旧来源读取的条目。最常用的字段：

| 字段 | 默认值 | 含义 |
|---|---|---|
| `orgs` | `[]` | 要扫描的组织（最多 10 个）；留空则自动检测 |
| `includePersonal` | `true` | 包含你的个人仓库 |
| `forges` | `{}` | 其他代码托管平台的设置，每个平台一个块（`forges.<id>`）；GitHub 的字段仍在顶层。`forges.gitcode`：`orgs`（要包含的 GitCode 组织；留空表示全部）和 `includePersonal`（默认 `true`）。从不包含令牌 |
| `refreshSeconds` | `1200` | 自动刷新间隔，15–3600 秒 |
| `requireGreenChecks` | `true` | 关闭后，检查尚未完成或已失败但满足其他条件的 PR 也会列入“可以合并”。无论此设置是否开启，GitHub 标记为 `BLOCKED` 的 PR 以及必需流水线尚未通过的 GitCode PR 都不会列入。 |
| `defaultAgent` | `dsh` | 「本机」的默认目标。选 `dsh` 可打开新的 DSH 对话，也可指定本机智能体 ID。每台 SSH 主机单独设置。 |
| `defaultScenario` | 空 | 按任务选择，或保存适用于该行的场景 ID |
| `sshServers` | `[]` | SSH 别名、首选智能体 `agent`、可选的备选智能体 `alternatives` 及有序的远程路径（绝对路径或 `~/…`） `folders`。已有的 `cwd` 会作为单个文件夹读取。 |
| `terminal` | `auto` | 启动所用的终端：`auto` 或某个终端 ID |
| `promptDelivery` | `paste` | `paste`（填入智能体）或 `clipboard`（复制到剪贴板） |

所有字段（包括智能体、场景和克隆搜索）见[配置参考](docs/REFERENCE.md#configuration)。

## 开发

```sh
npm install     # 安装开发依赖并启用 pre-commit 钩子
npm run check   # lint、文档链接、node:test 测试套件以及所有离线 smoke
```

`npm run smoke:host` 是针对 GitHub 的线上检查，会消耗配额；`npm run smoke:host:gitcode` 是针对 GitCode 的线上检查（仅 GET，需要令牌）。两者都不属于 `npm run check`。smoke 说明、目录结构和发布流程见[参考文档](docs/REFERENCE.md#development)；模块地图见[架构](docs/ARCHITECTURE.md)。

## 许可证

[MIT](LICENSE)
