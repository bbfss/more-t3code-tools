---
name: more-t3code-process
description: 按常驻内存只读查询 T3 设备进程，仅按需为无 SSH 的远端准备一次采样。
---

使用 $more-t3code-process 或 /skill:more-t3code-process。

读取 [context.js](../more-t3code-dashboard/context.js)，在 T3 工具环境执行 collectContext(tools)。指定设备时，先用 devices 和无参数 t3_environment_links 核对唯一 environmentId，再用 collectContext(tools, overrides, {environmentId})，未指定设置时 overrides 传 {}。不按设备名称猜测，目标不可用时不改派。若宿主不能运行 JavaScript，按同一逻辑调用原生工具。

只把当前会话的活跃项目作为来源。固定映射须核实本机和目标各自的项目 ID。无成对映射时，分页读取两端 t3_project_list，只接受未归档、未删除且唯一匹配仓库 canonicalKey 和 origin 的项目。不要按名称、路径或相同 ID 猜测。先核验当前会话和每台设备的 orchestrator_capabilities，再并行采集 t3_environment_read。上下文不含仓库 URL、账号、命令行或凭证。采样超过 15 秒或超前 5 秒时重新采样，不改时间戳。

先用 More T3 Code Tools 的 device_load({all:true,context,limit})，指定单机时以 environmentId 替换 all。limit 默认 5，限整数 1–30。只展示设备、processSampledAt（独立快照用 sampledAt）、进程名、PID 和 RSS，隐藏路径、命令行及环境变量。processError 不代表离线。

仅在用户明确需要该远端具体进程且无 SSH、缺少进程数据时，说明会占用一次模型调用。禁止委派、仅预览、后台轮询或普通负载查询时不得补采。确认目标项目和采样命令可用，用新鲜 context 调 prepare_process_probe({environmentId,context,limit})，每个所需远端至多一次只读采样。禁止额外操作。核对生成的任务仅采样指定数量，回执仅取 sampledAt、pid、name、rss（字节）。

默认继承渠道、模型与推理设置。要求本机 CLI 和宿主同时核实远端链接可写，渠道实例与精确模型 ID 可用，canRunChildTask 为真且选项受支持。仅对用户明确指定的字段用相同设备限制和 collectContext(tools, overrides, filter) 重新核验，options 仅含渠道支持的设置。保留 context.overrides，不追加顶层 overrides。默认 target 本机为 {}，远端仅含 environmentId、projectId，省略 driverKind、providerInstanceId、model、options。无法核验兼容性时停止，不换账号或模型。

仅当返回 native_dispatch_required 且 submitted=false 时，核对 next.tool 为 delegate_task、next.arguments 的任务、权限、clientRequestId、target、mode="async" 和 isolation="shared"。在 expiresAt 前原样调用原生 delegate_task 一次。过期且尚未提交才重新采样并重新准备。收到真实 taskId 才报告已提交，starting 不代表已经运行。提交结果不明时保留请求号核查，禁止重试或改用 thread start。
