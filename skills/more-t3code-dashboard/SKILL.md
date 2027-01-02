---
name: more-t3code-dashboard
description: 只读展示 T3 设备负载、当前账号额度和委派预览，可选显示历史用量。
---

## 单独触发

用户只发送 $more-t3code-dashboard 或 /skill:more-t3code-dashboard 时（忽略首尾空白和自动附带的技能说明），直接展示只读综合看板，不询问要做什么。带有其他指令时仅按具体指令执行。
- 用同目录 [context.js](./context.js) 的 collectContext(tools, {}, {delegate:true}) 采集新鲜 context。用 devices({}) 和 t3_environment_links({}) 合并设备清单，不假定设备数量。并行调用 device_load({all:true,context})、account_snapshot({})、可选的 token_usage({}) 和 auto_delegate({task:"只读选机预览",context,dryRun:true})。各项独立处理失败。无法建立 context 时仅查询本机 device_load({})、devices({})、account_snapshot({}) 和可用的 token_usage({})，已获跨机查询授权时可直接用 account_snapshot({all:true})，明确标注覆盖范围。严禁实际派发、额外进程探测委派、登录或清理。
- 用 html_preview → html_render 展示采样时间、本机和各已链接设备的状态、CPU、可用/总内存、磁盘余量、系统压力、本机 account_snapshot 和 context.accountSnapshots 中已核实的远端订阅额度摘要及可用的 Token Monitor 历史用量及推荐设备、渠道 target.providerInstanceId、套餐 account.plan、account.windows 里的 5 小时和每周剩余百分比及推荐理由。标明仅预览。按 account.eligibleCount 显示去重后的可用订阅数，列出 missingAccountSnapshots 对应的未核实设备。account_probe_required 表示缺少快照，不启动探测任务。工具不可用时用简表。标注缺失、失败和过期样本，缺少进程不等于离线。额度按账户和单位区分，缺少历史用量不影响订阅额度。禁止展示邮箱、匿名标识或登录信息。不将 pp 猜成剩余比例，不把历史累计量当作余额。看板展示后结束。

## 具体指令

选机、看板推荐与实际委派均传 delegate:true，使用同一设备和账号选择流程。参考 [选机预览](../more-t3code-select-device/SKILL.md) 及 [任务委派](../more-t3code-delegate-task/SKILL.md)。纯负载查询和进程采样沿用当前渠道，不自动换账号。
用户指定设备时核对唯一 environmentId，在采集选项中加入 environmentId 并在后续请求传相同 ID，禁止改派。只有用户明确指定的渠道或模型设置可写入 overrides，默认 {}，只填明确指定的字段，options 仅含渠道支持的设置。保持生成的 context.overrides 原样提交，禁止采样后追加覆盖。无 context 的会话桥接改用顶层 overrides。核对 next.arguments.target 后才可按原授权范围操作。

- 默认使用当前会话已有的 T3 工具，无需 OAuth。只在用户明确要求登录外部客户端时调用 oauth_login。切勿索取凭证。
- devices 查在线状态，account_snapshot({all:true}) 查当前设备和 T3 已链接设备的套餐及额度，指定一台仅传 environmentId。全权限链接会自动配对只读客户端。token_usage 查历史用量。device_load(all=true,context) 合并整机指标和进程。processError 表示进程不可见。仅当用户需要具体进程时，对缺少 SSH 的设备用新鲜 context 调 prepare_process_probe(environmentId,context,limit)，按下文的原生委派流程提交一次。该查询会使用一次模型调用，不得用于后台轮询。回执只展示采样时间、进程名、PID 与常驻内存。
- 按上述场景用同目录 context.js 采集 context，使用宿主的工具编排能力。若不支持 JavaScript，等价地核验 t3_thread_list 当前项目、t3_environment_links、t3_project_list 与 orchestrator_capabilities，最后并行读取 t3_environment_read。有成对映射时核验来源项目和有效目标 ID，否则只接受唯一匹配的仓库 canonicalKey 和 origin，禁止按同名、路径或相同 ID 猜测。保留 context 中的来源、限制和匹配方式。无 SSH 时仍可展示机器指标。远端委派需 CLI 和宿主链接均可写且模型与选项兼容。排除不满足用户要求、缺少任务输入或违反权限的设备。
- 在允许委派时将 context、任务、唯一 clientRequestId、dryRun=false 传给 auto_delegate。绑定设备时指定 environmentId。补齐远端快照和按预览执行时遵循[任务委派](../more-t3code-delegate-task/SKILL.md)，保留原设备、模型、选项和账号限制。native_dispatch_required 说明尚未派发，立即核对 next.arguments 与原任务及权限，以原生 delegate_task 调用一次。超过 expiresAt 则重新采样。仅收到真实 taskId 后报告已派发。提交结果未知时禁止重派。不可用 thread start 替代子任务。
- deletefamily 仅在用户明确触发时按同级 more-t3code-delete-session-family/SKILL.md 执行。先检查 MCP tools/list 和当前会话绑定。默认预览，远端按设备委派，核验完整回执后再清本地。
