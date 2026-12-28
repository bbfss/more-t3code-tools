---
name: more-t3code-device-load
description: 查看各台设备的 CPU、内存、磁盘和系统压力。
---

使用 $more-t3code-device-load 或 /skill:more-t3code-device-load。

读取 [context.js](../more-t3code-dashboard/context.js)，在 T3 工具环境执行 collectContext(tools)。指定设备时，先用 devices 和无参数 t3_environment_links 核对唯一 environmentId，再用 collectContext(tools, overrides, {environmentId})，未指定设置时 overrides 传 {}。不按设备名称猜测，目标不可用时不改派。若宿主不能运行 JavaScript，按同一逻辑调用原生工具。

只把当前会话的活跃项目作为来源。固定映射须核实本机和目标各自的项目 ID。无成对映射时，分页读取两端 t3_project_list，只接受未归档、未删除且唯一匹配仓库 canonicalKey 和 origin 的项目。不要按名称、路径或相同 ID 猜测。先核验当前会话和每台设备的 orchestrator_capabilities，再并行采集 t3_environment_read。上下文不含仓库 URL、账号、命令行或凭证。采样超过 15 秒或超前 5 秒时重新采样，不改时间戳。

调用 More T3 Code Tools 的 device_load({all:true,context})，指定单机时改用 {environmentId,context}。缺少 context 时可仅查本机或已配置的 SSH 指标，注明范围。按设备展示采样时间、CPU、可用/总内存、磁盘余量及压力，注明过期、缺失、partial 和 error。未匹配项目、只读或兼容性未知时仍可展示可读指标。context 缺失时不能声称已覆盖全部设备。processError 仅代表进程不可见。禁止补派进程采样、登录或修改设备。
