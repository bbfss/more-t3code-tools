# more-t3-code-mcp

本地 Node.js 22.13+ stdio 服务。运行 npm ci --ignore-scripts，再用 node server.js 启动。npm test 运行隔离测试。node smoke.js 用本机 T3 及 TokenMonitor 做只读联调。必须从项目目录启动测试。T3 注册使用绝对路径，无需常驻 HTTP 端口。

| 工具 | 行为 |
|---|---|
| devices | 通过 t3 environment list --json 查询连接并合并项目映射。CLI 不可用时仅返回配置，远端状态 unknown。 |
| device_load | 默认本机，all=true 查询配置中的所有设备，limit 为 1 到 30。进程按 RSS 排序，只含进程名、PID 和驻留内存，不读命令行。部分失败返回 partial。 |
| prepare_process_probe | 无 SSH 时按需生成只读进程采样的原生子任务。需要新鲜 context、目标 environmentId 和可选 limit。由宿主提交，消耗一次模型调用，不会启动后台服务。 |
| token_usage | 读取 Token Monitor 的 session-usage-archive.sqlite 和 limits-history.sqlite。会话 allTime 汇总不是账单。额度按匿名账户和流编号输出最新样本，pp 为百分点，按原库保留 balance、failed 和毫秒时间，过期样本不能当作实时余额。可用 TOKEN_MONITOR_DIR 指定目录。 |
| select_device | 传入实时 rows，仅选机。字段见 Skill。过滤超过 15 秒、CPU 达 95%、可用内存不超过 5%、权重非正或不兼容的候选。优先 alwaysOn，之后按权重 × 核数 × 空闲 CPU 比例 × 可用内存比例排序。默认权重 50，默认常开。与桌面 UI 分开实现，不自动读取 UI 权重。 |
| auto_delegate | 默认预览。传 context、dryRun=false 和 clientRequestId 时生成待提交的原生委派参数。仅显式配置会话桥接并省略 context 才能直接提交。单一项目组配置。不会迁移正在运行的任务，也没有全局并发锁。 |
| deletefamily | 只接受与进程 T3CODE_THREAD_ID 一致的 threadId。默认预览，dryRun=false 执行。没有会话绑定时拒绝运行，不能给共享服务硬编码会话 ID。 |

## 免登录调用

默认继承发起会话的渠道、模型和推理设置。先用无参数 orchestrator_capabilities 取得 inheritedProviderInstanceId 和 inheritedModel，再按模型搜索各候选设备，要求同一 providerInstanceId、canRunChildTask 和精确模型 ID。无法核验时仅保留负载展示，禁止自行换账号或模型。原生委派和进程采样的 target 本机为 {}，远端仅含 environmentId 和 projectId。默认省略 driverKind、providerInstanceId、model、options。
仅当用户明确指定时用 collectContext(tools, overrides) 重新核验，只填明确指定的字段，options 仅含渠道支持的设置。保持生成的 context.overrides 原样提交，禁止采样后追加覆盖。无 context 的会话桥接改用顶层 overrides。核对 next.arguments.target 后才可按原授权范围操作。

Agent 在当前 T3 会话使用 skills/more-t3-code/context.js 所示的工具组合生成 context。该文件依赖宿主提供的 tools 对象。先核验项目和模型，最后并发采样。只将机器指标交给独立 MCP，无需传递任何凭证。调用 device_load 时带 all=true 和 context，机器负载与进程采样独立返回。无 SSH 的设备仅提供原生指标。

auto_delegate 使用 context 和实时 CLI 链接状态选机。native_dispatch_required 表示尚未派发。宿主在 expiresAt 前调用一次 next.tool 指定的原生 delegate_task 并传入 next.arguments，取得 taskId 后才算已提交。status=starting 不能证明模型已经运行。任务内容会出现在待提交参数内，不要包含凭证。没有会话绑定时不能承诺外部单次调用完成派发。

已核对本机 T3 安装包及源码。外部 OAuth 客户端的 thread 为空。原生委派会验证调用者是否拥有活跃父会话。CLI thread start 创建独立会话，RPC 的 delegatedFrom 由服务端写入。MCP App 的工具调用限定到原始工具所属服务。此实现不冒用其他会话，不直接写入 T3 数据库。T3_MCP_URL 仅为将来提供会话绑定的本机桥接保留，默认不启用。

## 连接

devices.json 只在本机保存。键为环境 ID，每项包含 label、projectId，可选 weight、alwaysOn、ssh。每个项目组用独立配置，MORE_T3_CONFIG 可指定绝对路径。项目归属须由配置者核实。示例配置如下。

```json
{
  "environment-id": {
    "label": "Mac mini",
    "projectId": "matching-project-id",
    "weight": 50,
    "alwaysOn": true,
    "ssh": ["trusted-host-alias", "/absolute/path/to/node /opt/more-t3-code-mcp/server.js --peer"]
  }
}
```

远端进程和删除需要在目标设备安装同版本代码和依赖，并使用受信任的 SSH 别名、已核验的主机密钥和无交互登录。进程信息和清理参数通过 stdin/stdout 交付。SSH 命令来自私有配置，不能让工具调用方修改。未配置时拒绝远程清理。T3 设备链接不会自动提供 SSH 权限。

## 可选的 Windows 外部客户端 OAuth

运行 node authorize.js，或明确要求 Agent 调用 oauth_login。服务从本机 T3 CLI 的 mcp url --json 获取原生中继地址，核验资源、签发者和同源端点，动态注册公共客户端并使用 PKCE S256。在浏览器确认 More T3 Code MCP 的 orchestration:read 与 orchestration:operate。回调只监听 127.0.0.1 的随机端口，5 分钟后关闭。拒绝授权或回调校验失败不会覆盖原授权。

授权结果由 Windows DPAPI CurrentUser 加密后保存在用户主目录 .more-t3-code/oauth.dpapi。每次连接重新核对当前 T3 地址，服务不读取桌面会话 Cookie。访问令牌只在当前 Windows 用户上下文下解密。T3 当前只声明 authorization_code，不支持静默刷新。收到 oauth_login_required 时重新授权。oauth_status 只显示连接状态和缺少的工具名。即使授权成功，宿主也可能不给外部客户端提供 delegate_task 或当前线程，不能据此推断可派发。

旧配置 T3_MCP_URL 仅用于已授权的回环地址，优先于自动发现。若使用 Bearer，通过安全环境变量 T3_MCP_TOKEN 注入，不写入仓库。宿主未提供委派能力时，使用 skills/more-t3-code/SKILL.md 组合原生 T3 工具和 select_device。派发结果未知时先核实原请求，禁止盲目重试。

## 删除边界

固定依赖 bbfss/T3-delete-sessions 的 d91f25e。先沿跨设备后代递归预览，检查 Git 目录，再自底向上调用 T3 thread.stop、删除及原生存储核验。每个远端根都要在本地子树清理完成后才能删除。远端成功回执在用户主目录 .more-t3-code/receipts 保存。状态不符、回派协调机、目录未授权、远端不可达或清理未核验时停止。已完成的删除无法回滚。Git 目录只能在明确确认后使用 confirmGit=true。

本机最后重新检查子树，再交给原工具的独立进程自删。scheduled_detached_delete 只代表已调度，最终查看 receipt_path。执行时不要新增子任务。检查与后台删除没有跨机事务锁，不能排除期间的并发修改。使用 T3 的会话停止命令，不按进程名强杀操作系统进程。
