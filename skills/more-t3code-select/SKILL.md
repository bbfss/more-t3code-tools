---
name: more-t3code-select
description: 只预览 More T3 Code Tools 选机结果，可附自然语言任务和设备限制，绝不派发。
---

使用 $more-t3code-select 或 /skill:more-t3code-select。

读取 [context.js](../more-t3code-dashboard/context.js)，在 T3 工具环境执行 collectContext(tools)。指定设备时，先用 devices 和无参数 t3_environment_links 核对唯一 environmentId，再用 collectContext(tools, overrides, {environmentId})，未指定设置时 overrides 传 {}。不按设备名称猜测，目标不可用时不改派。若宿主不能运行 JavaScript，按同一逻辑调用原生工具。

只把当前会话的活跃项目作为来源。固定映射须核实本机和目标各自的项目 ID。无成对映射时，分页读取两端 t3_project_list，只接受未归档、未删除且唯一匹配仓库 canonicalKey 和 origin 的项目。不要按名称、路径或相同 ID 猜测。先核验当前会话和每台设备的 orchestrator_capabilities，再并行采集 t3_environment_read。上下文不含仓库 URL、账号、命令行或凭证。采样超过 15 秒或超前 5 秒时重新采样，不改时间戳。

默认继承渠道、模型与推理设置。要求本机 CLI 和宿主同时核实远端链接可写，渠道实例与精确模型 ID 可用，canRunChildTask 为真且选项受支持。仅对用户明确指定的字段用相同设备限制和 collectContext(tools, overrides, filter) 重新核验，options 仅含渠道支持的设置。保留 context.overrides，不追加顶层 overrides。默认 target 本机为 {}，远端仅含 environmentId、projectId，省略 driverKind、providerInstanceId、model、options。无法核验兼容性时停止，不换账号或模型。

按任务剔除缺少权限、工具、文件或输入的候选，不能假定跨设备共享未提交修改或附件。只过滤 context.rows，保留来源、requestedEnvironmentId、projectMatch 和覆盖字段。不得把未核验的行改为 compatible。用户指定设备时解析唯一 environmentId 并传入，歧义先询问，不可用时说明原因，禁止改派。否则省略 environmentId。无合格候选时停止。

调用 More T3 Code Tools 的 auto_delegate({task,context,dryRun:true})，有指定设备时加 environmentId。无任务用“只读选机预览”。仅报告 preview 的设备、项目、score、过期时间、选择依据和排除原因。若用户只要求对已有快照排序，可用 select_device({rows})，每行须含 environmentId、projectId、status、compatible、sampledAt、machine（cpuCount、cpuUsedPercent、memoryAvailableGb、memoryTotalGb），可含 weight、alwaysOn。不得把无状态的 context.rows 直接传入。禁止提交、进程探测委派或登录。
