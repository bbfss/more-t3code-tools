---
name: more-t3code-select-device
description: 同时推荐设备和账号，显示套餐、5 小时及每周剩余额度。仅预览。
---

使用 $more-t3code-select-device 或 /skill:more-t3code-select-device。

读取 [context.js](../more-t3code-dashboard/context.js)。在 T3 宿主运行 `collectContext(tools, overrides, {delegate:true})`。默认 overrides 为 {}。指定设备时先通过 devices 和 t3_environment_links 核对唯一 environmentId，在采集选项和 auto_delegate 中都传入。每次重新采样，机器数据超过 15 秒即失效。

仅保留满足项目、文件、工具、权限和任务资源要求的候选。以 t3_thread_list 的活跃项目为准，远端同时核验 CLI 与宿主链接可写。核实固定项目映射，或用分页 t3_project_list 唯一匹配仓库 canonicalKey 和 origin。禁止按同名、路径或相同项目 ID 猜测。不得把未核验项改为 compatible。

Codex 使用设备配置的账号模式。自动模式保留 context.account、accountMode、每台设备的 providerInstanceIds 及原始模型和选项。每个候选必须支持子任务、指定模型、选项和必要的跨渠道权限。用户指定渠道时在采集前传 overrides.providerInstanceId，原样保留采集结果。指定继承时在采集选项与请求中都传 accountMode="inherit"。无法核验、额度不足或映射缺失时说明原因，不换成继承模式。其他驱动沿用原渠道。

用一行报告设备、target.providerInstanceId、account.plan 和推荐理由。account.eligibleCount 是按登录账号和订阅工作区去重的可用账号数。同一订阅可通过多台设备执行，额度只算一次。若 account.reused 为真，标明本批复用。其他数据从 account.windows 中读取 300 和 10080 分钟两个窗口的 remainingPercent 及 resetsAt，标明时区。只有周限额时只报周额度。继承模式标注“沿用当前渠道”，缺失的数据标为未知。不要输出邮箱、工作区标识、登录信息或原始账号数据。

只调用 `auto_delegate({task,context,dryRun:true})` 获取联合推荐。未提供任务时用“只读选机选账号预览”。保留 preview.target 供后续按预览委派，注明有效期。select_device({rows}) 仅用于已有机器快照排序。禁止提交任务、唤醒设备、委派探测、登录或兑换重置卡。

每台候选设备的账号身份必须通过该设备上的 More T3 account_snapshot 只读探针获得。探针只返回本地生成的匿名 fingerprint、driver、plan 和额度窗口，不返回邮箱、工作区、密码、Cookie 或 Token。跨设备先按 fingerprint 去重，无法取得或无法匹配 fingerprint 时标记“身份未核实”，保留独立额度，不猜测为同一账号。
