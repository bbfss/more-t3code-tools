---
name: more-t3code-delegate-task
description: 同时选择设备与账号并派发任务。可指定设备或渠道。
---

使用 $more-t3code-delegate-task 或 /skill:more-t3code-delegate-task。

每次自动选账号前重新调用 collectContext，保留返回的 localQuotaAt。工具先让 T3 刷新额度，再按各账号本轮更新的读数选择。预览后正式派发也要重新采集。远端额度只用于本次任务，下一项任务重新查询。quota_refresh_incomplete 时仅采用本轮已更新的窗口。quota_refresh_failed 表示 T3 额度刷新失败，请核对本机服务和 CLI，禁止用旧余额派发。

直接将入口后的自然语言作为任务，例如 $more-t3code-delegate-task 在 Mac 上检查当前项目的测试失败原因，只读并返回证据。忽略自动附加的技能文本。没有任务先询问要委派什么。写成子任务可独立理解的 task，保留范围、输入位置、限制和验收条件，禁止包含凭证。

读取 [context.js](../more-t3code-dashboard/context.js)。在 T3 宿主运行 `collectContext(tools, overrides, {delegate:true})`。默认 overrides 为 {}。指定设备时先通过 devices 和 t3_environment_links 核对唯一 environmentId，在采集选项和 auto_delegate 中都传入。每次重新采样，机器数据超过 15 秒即失效。

仅保留满足项目、文件、工具、权限和任务资源要求的候选。以 t3_thread_list 的活跃项目为准，远端同时核验 CLI 与宿主链接可写。核实固定项目映射，或用分页 t3_project_list 唯一匹配仓库 canonicalKey 和 origin。禁止按同名、路径或相同项目 ID 猜测。不得把未核验项改为 compatible。

原生会话未配置时自动选账号。已配置 accounts.mode 时遵循该设置，自动委派入口传入的明确选择优先。用户明确要求自动选择或沿用当前渠道时，在采集选项和 auto_delegate 请求中都传 accountMode="auto" 或 "inherit"。用户固定渠道时在采集前传 overrides.providerInstanceId。保留采集结果中的 account、accountMode、overrides、accountSnapshots 和每台设备的 providerInstanceIds。候选必须支持子任务、指定模型、选项和必要的跨渠道权限。自动模式只使用已核实身份且当前模型各适用窗口均有余量的订阅。禁止按同名猜账号、改用继承模式或自动兑卡。

收到 `loginRecoveryPrompt` 或 `loginRequired` 时，即使已选中健康账号，也要主动告知用户受影响的设备、渠道和原因。刷新令牌被撤销或失效需要重新登录。仅查询或预览时只提醒。实际委派时按宿主授权规则发起或续接一次官方恢复，需本人验证时立即告知入口。避免重复派发。恢复后在原设备核实账号、工作区和额度，再使用该渠道。

本机身份由服务读取。采集器按当前链接批量查询可用设备的 account_snapshot。全权限 T3 链接自动配对只读客户端，无需 SSH 或账号映射。已有 SSH 配置优先。跨设备按匿名标识去重，同一订阅在不同机器或渠道只计一次额度，同一邮箱的不同工作区分别计算。未取得快照的设备列在 missingAccountSnapshots 中。仅预览时标明覆盖范围，account_probe_required 表示缺少快照，禁止启动探测任务。

用一行报告设备、target.providerInstanceId、account.plan 和推荐理由。account.eligibleCount 为去重后的可用订阅数。若 account.reused 为真，标明本批复用。从 account.windows 提取 300 和 10080 分钟的 remainingPercent 及 resetsAt，标明时区。只有周限额时只报周额度。继承模式标注“沿用当前渠道”。缺失的数据标为未知。禁止展示匿名标识、邮箱、工作区 ID、登录信息或原始快照。

只预览时用 `auto_delegate({task,context,dryRun:true})` 并停止。实际委派时生成唯一 clientRequestId，传入 task、context、clientRequestId 和 dryRun:false。同批并行任务逐个准备，向下一次调用原样传入上一份结果的 usedProviderInstanceIds。按先前推荐执行时附上 expectedTarget=preview.target，自动模式还要附上 expectedAccountFingerprint=preview.account.fingerprint。selection_changed 表示目标或登录账号已变，尚未提交。展示新推荐并保留原限制。

## 补齐远端身份

只有已获授权的实际委派返回 account_probe_required 时，才为 missingAccountSnapshots 中的设备各发一次只读探测。每次探测都会消耗一次模型调用。

1. 核对该端可写链接、已匹配项目、设备余量、orchestrator_capabilities 和可用的探测渠道。使用原生 delegate_task，mode="async"，isolation="shared"，明确绑定该端 environmentId、projectId、核实的 providerInstanceId、模型与选项。探测使用独立请求号。禁止将业务任务、账号凭据或登录态发给探针。
2. 探测任务只要求在目标本机调用一次 More T3 的 `account_snapshot({driverKind})`，driverKind 取 context.account.driverKind。返回完整的脱敏 structuredContent JSON。禁止登录、读取凭证、修改文件或再次委派。
3. 跟随原生工具的完成通知，核对回执所属设备和快照的 environmentId。快照只能用于本轮，最多 120 秒。把结果数组传给 `collectContext(tools, overrides, {delegate:true, accountSnapshots})`，保留设备、账号模式、模型和任务限制，重新核验资源与项目后再准备原请求。快照无效、探测不可用或身份仍未核实时，说明受阻设备，不提交原任务。

## 提交任务

仅当返回 native_dispatch_required 且 submitted=false 时，核对 next.tool 为 delegate_task、next.arguments 的任务、权限、clientRequestId、target、mode="async" 和 isolation="shared"。在 expiresAt 前原样调用原生 delegate_task 一次。过期且尚未提交才重新采样并重新准备。收到真实 taskId 才报告已提交，starting 不代表已经运行。提交结果不明时保留请求号核查，禁止重试、改用 thread start 或切换桥接方式。
