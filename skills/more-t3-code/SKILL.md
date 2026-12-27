---
name: more-t3-code
description: 在 T3 查询设备、各设备负载、进程和 TokenMonitor，按实时资源自动委派，或按明确指令清理当前会话树。
---

## 单独触发

用户只发送 $more-t3-code 或 /skill:more-t3-code 时（忽略首尾空白和自动附带的技能说明），直接展示只读综合看板，不询问要做什么。带有其他指令时仅按具体指令执行。
- 用同目录 [context.js](./context.js) 的 collectContext(tools) 采集新鲜 context。用 devices({}) 和 t3_environment_links({}) 合并设备清单，不假定设备数量。并行调用 device_load({all:true,context})、token_usage({}) 和 auto_delegate({task:"只读选机预览",context,dryRun:true})。各项独立处理失败。无法建立 context 时仅查询本机 device_load({})、devices({}) 和可用的 token_usage({})，明确标注覆盖范围。严禁实际派发、额外进程探测委派、登录或清理。
- 用 html_preview → html_render 展示采样时间、本机和各已链接设备的状态、CPU、可用/总内存、磁盘余量、系统压力、本机 TokenMonitor 额度摘要及推荐委派设备和理由。标明仅预览。工具不可用时用简表。标注缺失、失败和过期样本，缺少进程不等于离线。额度按账户和单位区分，不将 pp 猜成剩余比例，不把历史累计量当作余额。看板展示后结束。

## 具体指令

默认继承发起会话的渠道、模型和推理设置。先用无参数 orchestrator_capabilities 取得 inheritedProviderInstanceId 和 inheritedModel，再按模型搜索各候选设备，要求同一 providerInstanceId、canRunChildTask 和精确模型 ID。无法核验时仅保留负载展示，禁止自行换账号或模型。原生委派和进程采样的 target 本机为 {}，远端仅含 environmentId 和 projectId。默认省略 driverKind、providerInstanceId、model、options。
用户指定设备时核对唯一 environmentId，调用 collectContext(tools, overrides, {environmentId}) 并在后续请求传相同 ID，禁止改派。只有用户明确指定的渠道或模型设置可写入 overrides，默认 {}，只填明确指定的字段，options 仅含渠道支持的设置。保持生成的 context.overrides 原样提交，禁止采样后追加覆盖。无 context 的会话桥接改用顶层 overrides。核对 next.arguments.target 后才可按原授权范围操作。

- 默认使用当前会话已有的 T3 工具，无需 OAuth。只在用户明确要求登录外部客户端时调用 oauth_login。切勿索取凭证。
- devices 查在线状态，token_usage 查额度和用量。device_load(all=true,context) 合并整机指标和进程。processError 表示进程不可见。仅当用户需要具体进程时，对缺少 SSH 的设备用新鲜 context 调 prepare_process_probe(environmentId,context,limit)，按下文的原生委派流程提交一次。该查询会使用一次模型调用，不得用于后台轮询。回执只展示采样时间、进程名、PID 与常驻内存。
- 跨端查询和委派时按同目录 context.js 的 collectContext(tools) 采集 context，使用宿主的工具编排能力。若不支持 JavaScript，等价地核验 t3_thread_list 当前项目、t3_environment_links、t3_project_list 与 orchestrator_capabilities，最后并行读取 t3_environment_read。有成对映射时核验来源项目和有效目标 ID，否则只接受唯一匹配的仓库 canonicalKey 和 origin，禁止按同名、路径或相同 ID 猜测。保留 context 中的来源、限制和匹配方式。无 SSH 时仍可展示机器指标。远端委派需 CLI 和宿主链接均可写且模型与选项兼容。排除不满足用户要求、缺少任务输入或违反权限的设备。
- 在允许委派时将 context、任务、唯一 clientRequestId、dryRun=false 传给 auto_delegate。绑定设备时指定 environmentId。native_dispatch_required 说明尚未派发，立即核对 next.arguments 与原任务及权限，以原生 delegate_task 调用一次。超过 expiresAt 则重新采样。仅收到真实 taskId 后报告已派发。提交结果未知时禁止重派。不可用 thread start 替代子任务。
- deletefamily 仅限用户明确要求清理当前会话树时，以 t3_thread_list 的 currentThreadId 调用。默认预览，明确执行时 dryRun=false。确认列出的 Git 目录后才传 confirmGit=true。失败立即停止，已调度只报告 receipt_path，最终以回执为准。
