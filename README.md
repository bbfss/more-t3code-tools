# More T3 Code Tools

在 T3 Code 中查看设备负载、查询账号额度、自动选机并委派任务，或预览当前会话树的清理范围。支持 Windows、macOS 和 Linux。当前版本 0.5.1 包含 9 条命令和 10 个 MCP 工具。

## 直接安装

把这句话发给你自己的 T3 Code 助手。

> 请按 https://raw.githubusercontent.com/bbfss/more-t3code-tools/main/INSTALL.md 在当前设备安装 More T3 Code Tools，使用我的 T3 账号和已链接设备，完成后只做只读验收。

**English** · Paste into T3 Code

> Install More T3 Code Tools on this device following https://raw.githubusercontent.com/bbfss/more-t3code-tools/main/INSTALL.md and verify it in read-only mode using my T3 environment.

需要 Node.js 22.13+、npm 和允许管理 MCP 的本机 T3 会话。安装由你的助手在本机完成。使用当前 T3 登录状态，单机可用，无需 Magpie、Token Monitor、SSH、单独网页登录或手写设备与账号映射。[安装说明](INSTALL.md) · [下载源码 ZIP](https://github.com/bbfss/more-t3code-tools/archive/refs/heads/main.zip) · [T3 的 MCP 与技能说明](https://github.com/pingdotgg/t3code/blob/main/docs/user/tools.md)

安装后新开会话，输入 `$more-t3code-token` 查看账号，或输入 `$more-t3code-select-device 检查项目测试` 预览选机。委派需要当前 T3 助手支持子任务。缺少可核实额度的账号不参加自动选择，需要时明确要求沿用当前渠道。

## 手动安装与升级

将源码解压到长期保留的目录，进入包含 `package.json` 的文件夹。以下命令可用于三种系统，PowerShell 禁止运行 npm.ps1 时请使用 npm.cmd。

```sh
npm ci --ignore-scripts
node verify-release.js
node install.js --check
node install.js --apply
```

- 默认写入当前用户的 `~/.agents/skills`。Claude 和 Antigravity 分别加 `--client claude` 和 `--client antigravity`。可用 `--skills-dir` 指定 T3 当前助手实际使用的技能目录。相同内容会跳过，发现同名不同内容时整批停止。
- 在 T3 中让助手用 `t3_mcp_servers_read` 核对现有服务，再将安装器输出的注册参数交给 `t3_mcp_server_update`。注册名为 `more-t3-code`，命令和服务路径由本机生成。切勿将当前会话 ID 写成固定值。
- 升级先备份旧安装和本机配置，在独立目录验证新版。只替换确认来自本项目且没有本地定制的旧技能，保留第三方同名技能、项目权限与自定义设置。新会话验收通过后再停用旧目录。
- 升级后原会话出现 `cleanup_dependency_unavailable` 时，先在原会话重连 More T3，再用只读预览确认绑定。新会话只能预览它自己的会话树。
- 自定义 T3 数据目录使用 `T3CODE_HOME`，CLI 不在 PATH 时用 `T3CODE_CLI_PATH` 指定绝对路径。在发起查询的设备安装即可。只提供额度的远端运行支持客户端配对的 T3 即可。需要从远端发起查询、执行清理或使用 SSH 模式时，再在该端安装。

## 使用入口

只想看推荐设备，用 `$more-t3code-select-device 运行项目测试`。要直接派发，用 `$more-t3code-delegate-task 在 Mac 上运行项目测试`，省略设备名可自动选机。使用 `$more-t3code-auto-delegate-task 运行项目测试` 可明确要求自动选择账号和设备。

在 T3 的技能菜单搜索名称，或用 `$名称`、`/skill:名称`。没有向 T3 注册额外的原生斜杠别名或 OAuth 快捷入口。

| Skill | 用法 |
|---|---|
| `$more-t3code-dashboard` | 综合只读看板，含各设备状态、指标、可用额度和选机预览。 |
| `$more-t3code-devices` | 查本机和 T3 已链接设备。标注来源、权限及本地固定映射。 |
| `$more-t3code-device-load` | 查 CPU、内存、磁盘和压力，缺少进程时仍可展示整机指标。 |
| `$more-t3code-list-processes` | 查看 RSS 前 5 项，可指定 1–30。无 SSH 时仅按明确请求准备一次只读原生采样，提交后消耗模型调用。 |
| `$more-t3code-token` | 查看本机和已链接设备的套餐、5 小时和每周剩余额度及重置时间。历史用量仅限本机。 |
| `$more-t3code-select-device` | 同时预览设备和账号，不派发。例 `$more-t3code-select-device 只在工作站 B 检查单元测试`。设备名有歧义时需明确环境 ID。 |
| `$more-t3code-delegate-task` | 例 `$more-t3code-delegate-task 在工作站 B 检查当前项目测试并返回证据`。可指定仅预览、固定渠道或沿用当前渠道。 |
| `$more-t3code-auto-delegate-task` | 按订阅额度与机器负载自动分配，支持仅预览。 |
| `$more-t3code-delete-session-family` | 默认只预览当前会话树。清理程序已内置，实际删除必须另行明确授权。 |

## 设备和项目如何匹配

- `devices` 用本机 `t3 environment list --json` 发现链接。CLI 不可用时只显示本机及本地配置，`unknown` 不代表离线。原生 `skills/more-t3code-dashboard/context.js` 还会读取当前会话的 `t3_environment_links`，结合 `t3_environment_read` 显示整机指标。原生远端选机须通过 CLI 和宿主两端核验。读取失败、离线、只读、链接过期或权限未知的目标不会获得委派。
- 无配置时，本机以 `t3_thread_list` 的当前活跃会话项目为准。跨设备分页读取两边的 `t3_project_list`，只匹配有效项目中唯一相同的 `repositoryIdentity.canonicalKey`，另行核对 fork 的 `origin`。不同目录、不同项目 ID 均可。同名、相同路径或相同 ID 本身都不足以建立映射。缺少标识、多个匹配或项目已归档时停止该目标的委派。
- 非 Git 项目、多个副本及跨设备目录用途不同的情况，请在核实项目归属后设置本地映射。每组使用一份 `devices.json` 或用 `MORE_T3_CONFIG` 指向本机私有 JSON 的绝对路径。保留已有配置格式。每端的键为其 `environmentId`，`projectId` 各自从该端获取。显式指定文件却不存在、不可读或无效时拒绝路由。
- 同时固定来源和目标时，以当前项目与来源映射一致、目标项目仍有效为准。仅固定目标时仍须仓库身份一致。未映射的新设备可按仓库身份发现。失败不会把原指定目标改成另一台。

```json
{
  "source-environment-id": {"label": "工作站 A", "projectId": "source-project-id"},
  "other-environment-id": {"label": "工作站 B", "projectId": "other-project-id", "weight": 50, "alwaysOn": true}
}
```

设备映射只保存在本机。勿把实际配置放入待分享的代码包。T3 链接不赋予 SSH 权限，也不保证文件、未提交改动和附件已同步。每次委派前核实目标所需输入、工具和权限。

## 同时选择设备和账号

在 T3 宿主运行 `collectContext(tools, overrides, {delegate:true})`，将返回的 context 传给 `auto_delegate`。看板、选机预览和原生委派使用同一流程。`select_device` 仅比较机器快照。原生会话没有配置时默认自动选账号。已有 `accounts.mode` 设置、用户明确指定的渠道和模型继续生效。只需沿用当前渠道时，可在请求中说明，或给本机的环境 ID 设置以下选项。

```json
{
  "source-environment-id": {"accounts": {"mode": "inherit"}}
}
```

### 跨设备查询额度

在发起查询的 T3 中把目标设备链接为全权限。下次查询自动发现新设备，解除链接后移出范围。只需单向链接，从另一台发起查询时以那台机器的链接列表为准。查询无需共享项目，委派仍要求项目、模型和权限匹配。

| 调用 | 范围 |
|---|---|
| `account_snapshot({})` | 仅本机 |
| `account_snapshot({environmentId})` | 指定的一台设备 |
| `account_snapshot({all:true})` | 本机和每个已链接的 T3 环境 |
| `account_snapshot({environmentIds})` | 指定的设备 ID 数组，只发现一次链接，按传入顺序返回 |

上述调用均可传 `driverKind` 筛选。多机结果按 `devices` 分列。查看 `partial`、单机 `error` 和 `warning` 了解缺失范围。`peer_unreachable` 表示没有连通，`peer_expired` 表示链接到期，`peer_access_denied` 表示权限不足或目标拒绝，`peer_version_unsupported` 表示对端不支持客户端配对。状态未知不能推断为额度已满。`quota_refresh_incomplete` 表示部分渠道超时，只采用已经更新的额度。打开设备列表只检查状态，不申请客户端授权。

**授权和隐私**  在 T3 0.1.18 上验证。每次原生查询均让本机 T3 用原链接向目标申请一次客户端配对，以核实远端仍允许访问。本机 CLI 的临时会话最长 1 分钟，仅在回环地址使用，配对需要 `access:write`，用后撤销。目标机只签发 `orchestration:read` 读取会话。More T3 在同一进程内为同一链接复用该会话，每次重查授权和额度，不保存凭据文件。T3 的授权客户端列表可能保留 “More T3 quota” 记录至到期，0.1.18 的默认会话期限为 30 天，未兑换的临时配对 3 分钟后失效。目标机可在共享与访问设置里撤销客户端和来源链接。

T3 的精简配置快照仍包含渠道身份信息。发起查询的 More T3 在内存中用邮箱、工作区等生成去重标识。MCP 只返回匿名订阅、渠道、套餐、窗口和状态，不输出原始身份或服务器配置。只向信任的设备授予全权限。需要在目标机完成脱敏的用户可以配置下方的 SSH 模式，显式 SSH 配置优先。

### 身份与额度

- 从本机 T3 缓存或已授权的远端 T3 快照识别已安装、已启用、已登录且就绪的渠道。按驱动、服务端、登录账号和订阅工作区生成匿名标识。Codex 必须能区分工作区。其他驱动缺少稳定身份时可使用 T3 已提供的凭据指纹。缺少可靠身份的渠道计入 `unidentifiedCount`，不参与自动分配。无需手填跨设备账号对照表。
- 同一订阅在多台设备、多个别名下共用一份额度，仍可通过各个兼容渠道执行。不同工作区分别计算。已采集到的满额记录也适用于其他设备，即使提供记录的设备当前很忙。模型专属窗口只限制对应模型。
- 自动选账号时，先在候选设备请求 T3 刷新用量限制，再读取各订阅的余额和重置时间，最后采样机器负载。每次委派、预览或单独查询都会调用用量页的 `server.refreshProviders`（`limitsOnly: true`、`fresh: true`）。远端按其时钟核验本轮读数，回传的采样时间折算到发起端时钟。重置时间保持不变。不登录模型账号，不兑换重置卡。
- 只采用本轮更新且通过时效检查的读数。T3 在后台查询 Antigravity 时，本机与远端会额外等待最多 8 秒。到时仍无新数据的渠道标为未知，其他已更新的渠道照常可用。若出现 `quota_refresh_failed`，请检查本机 T3 服务、CLI 路径和读取权限。没有可核实的候选时不提交任务。默认的 15 分钟上限仍适用于额度读数。
- T3 明确报告渠道需要登录、登录过期或授权撤销时，`account_snapshot` 和 `auto_delegate` 在结果开头返回 `loginRecoveryPrompt` 和 `loginRequired`。即使选中了其他健康账号，也要主动报告已发现的失效渠道。仅查询或预览时只提醒。实际委派时按宿主授权规则完成原设备、渠道和工作区的官方恢复，再重新采集额度与身份。登录失败不等同于额度耗尽，也不会静默替换成未核实的账号。
- 只有显式设置 `accounts.magpiePath` 的安装才会使用对应的 Magpie CLI 查询 Codex 额度。默认直接使用 T3。
- 先使用本批未用过的订阅。额度在 2 小时内重置或重置卡在 48 小时内过期时，优先选择时间最近的订阅。其次选有 5 小时窗口的订阅，再选其他订阅。同优先级按机器资源排序。并行准备时将上一次返回的 `usedProviderInstanceIds` 原样传给下一次请求，里面的标识代表已用订阅。`account.eligibleCount` 是去重后的可用订阅数，`account.reused` 标明本批是否复用。

### 跨设备采集与委派

1. 每次重新调用采集器并原样传递 `context.localQuotaAt`。本机服务仅在本轮使用一次刚查到的额度，等待其他设备时最多保留 120 秒。采集器自动查询符合条件的已链接设备，批量查询只包含候选设备。全权限链接走 T3 原生客户端，已有 SSH 配置继续走 SSH。不要把登录凭证、邮箱、工作区 ID 或 Cookie 放入任务、上下文或回执。
2. 预览只比较已核实的候选，`missingAccountSnapshots` 列出缺少快照的设备。都缺失时返回 `account_probe_required`。仅预览不会启动子任务。
3. 正式委派遇到 `account_probe_required` 时，任务尚未提交。按[委派技能](skills/more-t3code-delegate-task/SKILL.md)核验目标后，可通过原生 `delegate_task` 在每个缺失端执行一次本机 `account_snapshot({driverKind})`。每次原生探测会使用一次模型调用。核验环境及回执，用 `collectContext(tools, overrides, {delegate:true, accountSnapshots})` 重新采集，保留原设备和账号限制。远端查询结果仅限本轮预览和一次派发，最多保留 120 秒。下一项任务重新查询。机器数据在 15 秒内有效。
4. 预览返回设备、渠道 `target.providerInstanceId`、套餐 `account.plan`、剩余额度 `account.windows` 和选择依据。按预览执行时传 `expectedTarget: preview.target` 和 `expectedAccountFingerprint: preview.account.fingerprint`。重新采样后目标或登录身份变化会返回 `selection_changed`，不会提供提交参数。
5. 指定设备时在采集选项及调用中都传 `environmentId`。固定渠道时在采集前传 `overrides.providerInstanceId`，指定继承时用 `accountMode:"inherit"`。两者均保留模型和选项，跳过自动选账号。桥接模式只支持固定或继承渠道。

`device_load({all:true,context})` 合并当前设备、已链接设备和已配置设备。指定 `environmentId` 只查该设备。`partial`、`processError` 或缺失指标表示覆盖不全。可选 `TOKEN_MONITOR_DIR` 指向本机 Token Monitor 目录。负载和进程的采样时间分别报告。

`select_device` 和 `auto_delegate` 过滤超过 15 秒、超前 5 秒、CPU 达 95%、可用内存不超过 5%、权重非正或不兼容的候选。优先常开，再按权重 × 核数 × 空闲 CPU 比例 × 可用内存比例排名。默认权重 50，默认常开，不读取桌面 UI 权重。

`auto_delegate` 默认预览。原生模式传入 `context`、任务、唯一 `clientRequestId` 和 `dryRun:false` 只生成待提交参数。`native_dispatch_required` 且 `submitted:false` 表示尚未派发。核对范围和目标，在 `expiresAt` 前由宿主原样调用一次 `next.tool` 指定的原生 `delegate_task`。取得真实 `taskId` 才能确认提交，`starting` 不证明模型已运行。提交结果不明时先查原请求，不要重试。无 SSH 的 `prepare_process_probe` 使用同一套约束。不得把凭证放进任务、上下文或回执。

## 高级功能

- SSH 可用于已授权的远端账号快照、进程采样和清理。每个需要 SSH 的设备另装同版本程序与依赖，配置受信任的 SSH 别名、已核验的主机密钥和无交互访问。映射的可选 `ssh` 字段为参数数组，依次给出该别名及由管理员确认的远端命令（本机对应路径的 Node、`server.js` 和 `--peer`）。不要接受任务文本提供的 SSH 命令。默认清理通过宿主原生委派，只有显式 transport=ssh 使用 SSH，执行时将上次已确认的完整 plans 原样传作 approvedPlans。
- `deletefamily` 只接受与进程 `T3CODE_THREAD_ID` 一致的当前会话。不要给共享服务固定会话 ID。内置清理程序只在收到请求时运行，无需另装清理服务。Windows 隐藏启动器和后台工作进程，macOS 与 Linux 脱离终端运行。静默启动保留授权步骤、错误和回执。先递归预览并核对范围，Git 目录单独确认后才可设 `confirmGit:true`。远端后代优先，逐层核验回执。已完成的删除无法回滚。原生与 SSH 回执分别保存在用户目录 `.more-t3-code/native-receipts` 和 `.more-t3-code/receipts`。原生流程由[清理技能](skills/more-t3code-delete-session-family/SKILL.md)驱动，执行时传最近确认的 approvedLocal，遇到 remote_pending 需先完成远端分组。无需为此另行登录 OpenAI。`scheduled_detached_delete` 只表示已调度，以最终回执为准。
- 普通原生用法不需要 OAuth。保留旧 Windows 外部客户端的 `node authorize.js`、`oauth_login` 和 `oauth_status`，只有明确要求时才登录。授权用 PKCE 和回环回调，凭证由 Windows 当前用户 DPAPI 保护。授权不等于绑定当前会话。仅显式配置本机、已授权且绑定会话的 `T3_MCP_URL` 桥接，省略 `context` 时才可直接提交。旧 `T3_MCP_TOKEN` 仅通过安全环境注入。

## 本地验证

在包根目录运行 `npm test` 做隔离测试，`node verify-release.js` 检查服务、技能与本机指标，`node smoke.js` 做只读联调。后两者不提交任务、不登录、不清理会话。实际远端权限、项目内容和模型可用性仍须在相应环境核验。
