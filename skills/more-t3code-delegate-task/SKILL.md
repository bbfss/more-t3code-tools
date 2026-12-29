---
name: more-t3code-delegate-task
description: 同时选择设备与账号并派发任务。可指定设备或渠道。
---

使用 $more-t3code-delegate-task 或 /skill:more-t3code-delegate-task。

直接将入口后的自然语言作为任务，例如 $more-t3code-delegate-task 在 Mac 上检查当前项目的测试失败原因，只读并返回证据。忽略自动附加的技能文本。没有任务先询问要委派什么。写成子任务可独立理解的 task，保留范围、输入位置、限制和验收条件，禁止包含凭证。

读取 [context.js](../more-t3code-dashboard/context.js)。在 T3 宿主运行 `collectContext(tools, overrides, {delegate:true})`。默认 overrides 为 {}。指定设备时先通过 devices 和 t3_environment_links 核对唯一 environmentId，在采集选项和 auto_delegate 中都传入。每次重新采样，机器数据超过 15 秒即失效。

仅保留满足项目、文件、工具、权限和任务资源要求的候选。以 t3_thread_list 的活跃项目为准，远端同时核验 CLI 与宿主链接可写。核实固定项目映射，或用分页 t3_project_list 唯一匹配仓库 canonicalKey 和 origin。禁止按同名、路径或相同项目 ID 猜测。不得把未核验项改为 compatible。

Codex 使用设备配置的账号模式。自动模式保留 context.account、accountMode、每台设备的 providerInstanceIds 及原始模型和选项。每个候选必须支持子任务、指定模型、选项和必要的跨渠道权限。用户指定渠道时在采集前传 overrides.providerInstanceId，原样保留采集结果。指定继承时在采集选项与请求中都传 accountMode="inherit"。无法核验、额度不足或映射缺失时说明原因，不换成继承模式。其他驱动沿用原渠道。

用一行报告设备、target.providerInstanceId、account.plan 和推荐理由。account.eligibleCount 是按登录账号和订阅工作区去重的可用账号数。同一订阅可通过多台设备执行，额度只算一次。若 account.reused 为真，标明本批复用。其他数据从 account.windows 中读取 300 和 10080 分钟两个窗口的 remainingPercent 及 resetsAt，标明时区。只有周限额时只报周额度。继承模式标注“沿用当前渠道”，缺失的数据标为未知。不要输出邮箱、工作区标识、登录信息或原始账号数据。

只预览时用 `auto_delegate({task,context,dryRun:true})` 并停止。实际委派时生成唯一 clientRequestId，传入 task、context、clientRequestId 和 dryRun:false。同批并行任务逐个准备，向下一次调用传入上一份结果中的 usedProviderInstanceIds。用户要求按先前推荐执行时，附上 expectedTarget=preview.target。selection_changed 表示尚未提交，展示新推荐并保留原限制。不要改用其他桥接方式。

仅当返回 native_dispatch_required 且 submitted=false 时，核对 next.tool 为 delegate_task、next.arguments 的任务、权限、clientRequestId、target、mode="async" 和 isolation="shared"。在 expiresAt 前原样调用原生 delegate_task 一次。过期且尚未提交才重新采样并重新准备。收到真实 taskId 才报告已提交，starting 不代表已经运行。提交结果不明时保留请求号核查，禁止重试或改用 thread start。

每台候选设备的账号身份必须通过该设备上的 More T3 account_snapshot 只读探针获得。探针只返回本地生成的匿名 fingerprint、driver、plan 和额度窗口，不返回邮箱、工作区、密码、Cookie 或 Token。跨设备先按 fingerprint 去重，无法取得或无法匹配 fingerprint 时标记“身份未核实”，保留独立额度，不猜测为同一账号。
