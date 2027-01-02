---
name: more-t3code-select-device
description: 同时推荐设备和账号，显示套餐、5 小时及每周剩余额度。仅预览。
---

使用 $more-t3code-select-device 或 /skill:more-t3code-select-device。

每次自动选账号前重新调用 collectContext，保留返回的 localQuotaAt。工具先让 T3 刷新额度，再按各账号本轮更新的读数选择。预览后正式派发也要重新采集。远端额度只用于本次任务，下一项任务重新查询。quota_refresh_incomplete 时仅采用本轮已更新的窗口。quota_refresh_failed 表示 T3 额度刷新失败，请核对本机服务和 CLI，禁止用旧余额派发。

预览若带有 loginRequired，明确标出需要恢复的渠道。按宿主现有登录恢复规则完成恢复后重新采集，不把登录失败误报为额度耗尽。

读取 [context.js](../more-t3code-dashboard/context.js)。在 T3 宿主运行 `collectContext(tools, overrides, {delegate:true})`。默认 overrides 为 {}。指定设备时先通过 devices 和 t3_environment_links 核对唯一 environmentId，在采集选项和 auto_delegate 中都传入。每次重新采样，机器数据超过 15 秒即失效。

仅保留满足项目、文件、工具、权限和任务资源要求的候选。以 t3_thread_list 的活跃项目为准，远端同时核验 CLI 与宿主链接可写。核实固定项目映射，或用分页 t3_project_list 唯一匹配仓库 canonicalKey 和 origin。禁止按同名、路径或相同项目 ID 猜测。不得把未核验项改为 compatible。

原生会话未配置时自动选账号。已配置 accounts.mode 时遵循该设置，自动委派入口传入的明确选择优先。用户明确要求自动选择或沿用当前渠道时，在采集选项和 auto_delegate 请求中都传 accountMode="auto" 或 "inherit"。用户固定渠道时在采集前传 overrides.providerInstanceId。保留采集结果中的 account、accountMode、overrides、accountSnapshots 和每台设备的 providerInstanceIds。候选必须支持子任务、指定模型、选项和必要的跨渠道权限。自动模式只使用已核实身份且当前模型各适用窗口均有余量的订阅。禁止按同名猜账号、改用继承模式或自动兑卡。

本机身份由服务读取。采集器按当前链接批量查询可用设备的 account_snapshot。全权限 T3 链接自动配对只读客户端，无需 SSH 或账号映射。已有 SSH 配置优先。跨设备按匿名标识去重，同一订阅在不同机器或渠道只计一次额度，同一邮箱的不同工作区分别计算。未取得快照的设备列在 missingAccountSnapshots 中。仅预览时标明覆盖范围，account_probe_required 表示缺少快照，禁止启动探测任务。

用一行报告设备、target.providerInstanceId、account.plan 和推荐理由。account.eligibleCount 为去重后的可用订阅数。若 account.reused 为真，标明本批复用。从 account.windows 提取 300 和 10080 分钟的 remainingPercent 及 resetsAt，标明时区。只有周限额时只报周额度。继承模式标注“沿用当前渠道”。缺失的数据标为未知。禁止展示匿名标识、邮箱、工作区 ID、登录信息或原始快照。

只调用 `auto_delegate({task,context,dryRun:true})` 获取联合推荐。未提供任务时用“只读选机选账号预览”。保留 preview.target 和可用的 preview.account.fingerprint 供后续按预览委派，注明有效期。select_device({rows}) 仅用于已有机器快照排序。禁止提交任务、唤醒设备、委派探测、登录或兑换重置卡。
