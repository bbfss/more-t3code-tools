---
name: more-t3code-delegate-task
description: 委派任务，可指定设备。例如在 Mac 上运行测试。
---

使用 $more-t3code-delegate-task 或 /skill:more-t3code-delegate-task。

直接将入口后的自然语言作为任务，例如 $more-t3code-delegate-task 在 Mac 上检查当前项目的测试失败原因，只读并返回证据。忽略自动附加的技能文本。没有任务先询问要委派什么。写成子任务可独立理解的 task，保留范围、输入位置、限制和验收条件，禁止包含凭证。

读取 [context.js](../more-t3code-dashboard/context.js)，在 T3 工具环境执行 collectContext(tools)。指定设备时，先用 devices 和无参数 t3_environment_links 核对唯一 environmentId，再用 collectContext(tools, overrides, {environmentId})，未指定设置时 overrides 传 {}。不按设备名称猜测，目标不可用时不改派。若宿主不能运行 JavaScript，按同一逻辑调用原生工具。

只把当前会话的活跃项目作为来源。固定映射须核实本机和目标各自的项目 ID。无成对映射时，分页读取两端 t3_project_list，只接受未归档、未删除且唯一匹配仓库 canonicalKey 和 origin 的项目。不要按名称、路径或相同 ID 猜测。先核验当前会话和每台设备的 orchestrator_capabilities，再并行采集 t3_environment_read。上下文不含仓库 URL、账号、命令行或凭证。采样超过 15 秒或超前 5 秒时重新采样，不改时间戳。

默认继承渠道、模型与推理设置。要求本机 CLI 和宿主同时核实远端链接可写，渠道实例与精确模型 ID 可用，canRunChildTask 为真且选项受支持。仅对用户明确指定的字段用相同设备限制和 collectContext(tools, overrides, filter) 重新核验，options 仅含渠道支持的设置。保留 context.overrides，不追加顶层 overrides。默认 target 本机为 {}，远端仅含 environmentId、projectId，省略 driverKind、providerInstanceId、model、options。无法核验兼容性时停止，不换账号或模型。

按任务剔除缺少权限、工具、文件或输入的候选，不能假定跨设备共享未提交修改或附件。只过滤 context.rows，保留来源、requestedEnvironmentId、projectMatch 和覆盖字段。不得把未核验的行改为 compatible。用户指定设备时解析唯一 environmentId 并传入，歧义先询问，不可用时说明原因，禁止改派。否则省略 environmentId。无合格候选时停止。

仅预览时调用 More T3 Code Tools 的 auto_delegate({task,context,dryRun:true})，报告推荐、依据和有效期后结束。实际委派为本次请求生成唯一 clientRequestId，调用 auto_delegate({task,context,clientRequestId,dryRun:false})。两种调用均遵守上述设备限制。使用原生 context 路径，不切换到直提桥接。

仅当返回 native_dispatch_required 且 submitted=false 时，核对 next.tool 为 delegate_task、next.arguments 的任务、权限、clientRequestId、target、mode="async" 和 isolation="shared"。在 expiresAt 前原样调用原生 delegate_task 一次。过期且尚未提交才重新采样并重新准备。收到真实 taskId 才报告已提交，starting 不代表已经运行。提交结果不明时保留请求号核查，禁止重试或改用 thread start。
