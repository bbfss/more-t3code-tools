# More T3 Code Tools

当前分支提供本地 stdio MCP 的 10 个工具和 8 个 Skill。跨设备账号去重需要各端使用本分支的 `account_snapshot`。仓库为 [bbfss/more-t3code-tools](https://github.com/bbfss/more-t3code-tools)，MCP 注册名仍用 `more-t3-code`。已有安装目录、命令、环境变量和设备映射可以继续使用。

**[下载 v0.2.2 正式版](https://github.com/bbfss/more-t3code-tools/releases/tag/v0.2.2)**　包含 9 个 MCP 工具、8 个 Skill、上下文脚本、依赖锁文件和安装脚本。下载 `morety3code-tools-0.2.2.zip` 和同页的 `morety3code-tools-0.2.2.zip.sha256`，保存在同一目录。

保留旧附件文件名 `morety3code-tools-0.2.2.zip` 和 `.sha256`，仓库更名不会改变其下载内容或校验值。

## 下载校验与升级

在下载目录中核对 SHA-256。校验失败就停止，重新下载两个文件。校验通过后，将 ZIP 解压到长期保留的空目录，进入其中的 `morety3code-tools-0.2.2` 文件夹。

**Windows PowerShell**

```powershell
$file = 'morety3code-tools-0.2.2.zip'
$expected = ((Get-Content -LiteralPath "$file.sha256" -Raw) -split '\s+')[0]
if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw 'SHA-256 mismatch' }
```

**macOS / Linux**

```sh
shasum -a 256 -c morety3code-tools-0.2.2.zip.sha256
```

Linux 也可运行 `sha256sum -c morety3code-tools-0.2.2.zip.sha256`。

**从 v0.2.1 升级**　保留原目录、服务和本机私有配置，在新目录先安装依赖并验证。用 `node install.js --check` 预览。若出现 `skill_conflict`，安装器不会写入任何 Skill。先逐个核对来源和差异，将确认要替换的旧目录备份到技能目录之外，再重新预览并执行安装。保留其他来源的同名 Skill 时，可用 `--skills-dir` 指定独立目录进行检查。切换服务前，核对 `MORE_T3_CONFIG` 等本机设置和新的 `server.js` 路径。确认新会话可用后再停用旧目录。

## 安装与注册

安装 Node.js 22.13.0 或更高版本（含 npm）。将下列路径改为解压后的目录，路径可以含空格。逐条运行，遇到错误先停止。无需作者账号、其他设备、私有配置、Token Monitor、SSH 或额外 OAuth 登录。

**Windows PowerShell**

```powershell
Set-Location -LiteralPath 'D:\My Tools\more-t3code-tools-0.2.2'
npm.cmd ci --ignore-scripts
node verify-release.js
node install.js --check
node install.js --apply
```

**macOS / Linux**

```sh
cd "$HOME/My Tools/more-t3code-tools-0.2.2"
npm ci --ignore-scripts
node verify-release.js
node install.js --check
node install.js --apply
```

1. 把示例目录换成解压后的实际目录。安装依赖只需访问公开 npm 仓库，清理模块另外使用 GitHub 的公开固定版本。可用 `npm ci --omit=optional --ignore-scripts` 跳过清理模块，其他工具照常启动。
2. 验证脚本通过 stdio 检查该版本的工具、8 个 Skill、配套脚本和本机负载。`bound:false` 表示还没有识别到本机 T3 环境，先启动本机 T3 Code。非默认数据目录请设置 `T3CODE_HOME`。CLI 未在 PATH 时，可指定 `T3CODE_CLI_PATH` 的完整路径。
3. 只运行 `node install.js` 可预览。`--apply` 把 8 个目录复制到当前用户的 `~/.agents/skills/`，也可加 `--skills-dir "自定义技能根目录"`。相同内容跳过，任何同名目录不同都会在写入前停止，尤其要核对其他来源的 `more-t3code-delete-session-family`。先备份和核对冲突，勿直接覆盖。
4. 在有权限的本机 T3 会话中，请 Agent 先调用 `t3_mcp_servers_read` 核对现有服务，再用安装脚本打印的 JSON 作为 `t3_mcp_server_update` 的参数注册。若已注册且路径一致，跳过注册。路径不同先确认升级范围。脚本只打印参数，不自动改服务或写设置文件。没有管理权限时请本机管理员注册。
5. 打开新会话，运行 `$more-t3code-devices` 和 `$more-t3code-dashboard`。单机可直接查本机负载和预览选机。多机先在 T3 中手动完成设备链接及相应权限授权，再用 `$more-t3code-select-device` 预览。每台发起请求的机器都按自己的目录注册，远端仅供 T3 原生查询或委派时无需另装本 MCP。

注册参数中的 `command` 是本机 Node 可执行文件的绝对路径，`args` 是只含本机 `server.js` 绝对路径的数组。不要把整行命令或额外引号塞进 `command`，不要把另一台机器的路径、账号、凭证或配置照搬过来。

## 使用入口

只想看推荐设备，用 `$more-t3code-select-device 运行项目测试`。要直接派发，用 `$more-t3code-delegate-task 在 Mac 上运行项目测试`，省略设备名可自动选机。安装了 Magpie 自动委派扩展时，也可以直接输入 `$more-t3code-auto-delegate-task 运行项目测试`。

在 T3 的技能菜单搜索名称，或用 `$名称`、`/skill:名称`。没有向 T3 注册额外的原生斜杠别名或 OAuth 快捷入口。

| Skill | 用法 |
|---|---|
| `$more-t3code-dashboard` | 综合只读看板，含各设备状态、指标、可用额度和选机预览。 |
| `$more-t3code-devices` | 查本机和 T3 已链接设备。标注来源、权限及本地固定映射。 |
| `$more-t3code-device-load` | 查 CPU、内存、磁盘和压力，缺少进程时仍可展示整机指标。 |
| `$more-t3code-list-processes` | 查看 RSS 前 5 项，可指定 1–30。无 SSH 时仅按明确请求准备一次只读原生采样，提交后消耗模型调用。 |
| `$more-t3code-token` | 按本机渠道查看套餐、5 小时和每周剩余额度及重置时间。另列 Token Monitor 的历史用量。 |
| `$more-t3code-select-device` | 同时预览设备和账号，不派发。例 `$more-t3code-select-device 只在工作站 B 检查单元测试`。设备名有歧义时需明确环境 ID。 |
| `$more-t3code-delegate-task` | 例 `$more-t3code-delegate-task 在工作站 B 检查当前项目测试并返回证据`。可指定仅预览、固定渠道或沿用当前渠道。 |
| `$more-t3code-delete-session-family` | 默认只预览当前会话树。需要可选清理模块和当前会话绑定，实际删除必须另行明确授权。 |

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

在 T3 宿主运行 `collectContext(tools, overrides, {delegate:true})`，将返回的 context 传给 `auto_delegate`。看板、选机预览和原生委派使用同一流程。`select_device` 仅比较机器快照。旧配置默认沿用当前渠道。要启用自动选账号，给本机的环境 ID 配置如下选项，或在采集和请求中都指定 `accountMode:"auto"`。

```json
{
  "source-environment-id": {"accounts": {"mode": "auto"}}
}
```

### 身份与额度

- 每端从 T3 本机缓存中识别已安装、已启用、已登录且就绪的渠道。按驱动、服务端、登录账号和订阅工作区生成匿名标识。Codex 必须能区分工作区。其他驱动缺少稳定身份时可使用 T3 已提供的凭据指纹。缺少可靠身份的渠道计入 `unidentifiedCount`，不参与自动分配。无需手填跨设备账号对照表。
- 同一订阅在多台设备、多个别名下共用一份额度，仍可通过各个兼容渠道执行。不同工作区分别计算。已采集到的满额记录也适用于其他设备，即使提供记录的设备当前很忙。模型专属窗口只限制对应模型。
- 默认读取 T3 的额度缓存。可选的 `accounts.magpiePath` 是本机 Magpie 可执行文件的绝对路径。配置后通过 `magpie accounts codex --json` 读取 Codex 额度，按登录账号、套餐和工作区匹配。额度读数默认 15 分钟内有效。跳过失效、不完整、满额或身份有歧义的渠道。不会自动兑卡。
- 先使用本批未用过的订阅。额度在 2 小时内重置或重置卡在 48 小时内过期时，优先选择时间最近的订阅。其次选有 5 小时窗口的订阅，再选其他订阅。同优先级按机器资源排序。并行准备时将上一次返回的 `usedProviderInstanceIds` 原样传给下一次请求，里面的标识代表已用订阅。`account.eligibleCount` 是去重后的可用订阅数，`account.reused` 标明本批是否复用。

### 跨设备采集与委派

1. 本机由服务直接读取。已配置 SSH 的远端由采集器调用 `account_snapshot({environmentId, driverKind})`。跨设备只传匿名标识、环境与渠道 ID、套餐和额度信息。不要读取或传输原始登录凭证、邮箱、工作区 ID 或 Cookie。
2. 预览只比较已核实的候选，`missingAccountSnapshots` 列出缺少快照的设备。都缺失时返回 `account_probe_required`。仅预览不会启动子任务。
3. 正式委派遇到 `account_probe_required` 时，任务尚未提交。按[委派技能](skills/more-t3code-delegate-task/SKILL.md)核验目标后，可通过原生 `delegate_task` 在每个缺失端执行一次本机 `account_snapshot({driverKind})`。每次原生探测会使用一次模型调用。核验环境及回执，用 `collectContext(tools, overrides, {delegate:true, accountSnapshots})` 重新采集，保留原设备和账号限制。快照在本轮 120 秒内有效，机器数据在 15 秒内有效。
4. 预览返回设备、渠道 `target.providerInstanceId`、套餐 `account.plan`、剩余额度 `account.windows` 和选择依据。按预览执行时传 `expectedTarget: preview.target` 和 `expectedAccountFingerprint: preview.account.fingerprint`。重新采样后目标或登录身份变化会返回 `selection_changed`，不会提供提交参数。
5. 指定设备时在采集选项及调用中都传 `environmentId`。固定渠道时在采集前传 `overrides.providerInstanceId`，指定继承时用 `accountMode:"inherit"`。两者均保留模型和选项，跳过自动选账号。桥接模式只支持固定或继承渠道。

`device_load({all:true,context})` 合并当前设备、已链接设备和已配置设备。指定 `environmentId` 只查该设备。`partial`、`processError` 或缺失指标表示覆盖不全。可选 `TOKEN_MONITOR_DIR` 指向本机 Token Monitor 目录。负载和进程的采样时间分别报告。

`select_device` 和 `auto_delegate` 过滤超过 15 秒、超前 5 秒、CPU 达 95%、可用内存不超过 5%、权重非正或不兼容的候选。优先常开，再按权重 × 核数 × 空闲 CPU 比例 × 可用内存比例排名。默认权重 50，默认常开，不读取桌面 UI 权重。

`auto_delegate` 默认预览。原生模式传入 `context`、任务、唯一 `clientRequestId` 和 `dryRun:false` 只生成待提交参数。`native_dispatch_required` 且 `submitted:false` 表示尚未派发。核对范围和目标，在 `expiresAt` 前由宿主原样调用一次 `next.tool` 指定的原生 `delegate_task`。取得真实 `taskId` 才能确认提交，`starting` 不证明模型已运行。提交结果不明时先查原请求，不要重试。无 SSH 的 `prepare_process_probe` 使用同一套约束。不得把凭证放进任务、上下文或回执。

## 高级功能

- SSH 可用于已授权的远端账号快照、进程采样和清理。每个需要 SSH 的设备另装同版本程序与依赖，配置受信任的 SSH 别名、已核验的主机密钥和无交互访问。映射的可选 `ssh` 字段为参数数组，依次给出该别名及由管理员确认的远端命令（本机对应路径的 Node、`server.js` 和 `--peer`）。不要接受任务文本提供的 SSH 命令。默认清理通过宿主原生委派，只有显式 transport=ssh 使用 SSH。
- `deletefamily` 只接受与进程 `T3CODE_THREAD_ID` 一致的当前会话。不要给共享服务固定会话 ID。可选模块来自 [T3-delete-sessions](https://github.com/bbfss/T3-delete-sessions) 的固定提交 `d91f25e`。先递归预览并核对范围，Git 目录单独确认后才可设 `confirmGit:true`。远端后代优先，逐层核验回执。已完成的删除无法回滚。原生与 SSH 回执分别保存在用户目录 `.more-t3-code/native-receipts` 和 `.more-t3-code/receipts`。原生流程由[清理技能](skills/more-t3code-delete-session-family/SKILL.md)驱动，执行时传最近确认的 approvedLocal，遇到 remote_pending 需先完成远端分组。无需为此另行登录 OpenAI。`scheduled_detached_delete` 只表示已调度，以最终回执为准。
- 普通原生用法不需要 OAuth。保留旧 Windows 外部客户端的 `node authorize.js`、`oauth_login` 和 `oauth_status`，只有明确要求时才登录。授权用 PKCE 和回环回调，凭证由 Windows 当前用户 DPAPI 保护。授权不等于绑定当前会话。仅显式配置本机、已授权且绑定会话的 `T3_MCP_URL` 桥接，省略 `context` 时才可直接提交。旧 `T3_MCP_TOKEN` 仅通过安全环境注入。

## 本地验证

在包根目录运行 `npm test` 做隔离测试，`node verify-release.js` 检查服务、技能与本机指标，`node smoke.js` 做只读联调。后两者不提交任务、不登录、不清理会话。实际远端权限、项目内容和模型可用性仍须在相应环境核验。
