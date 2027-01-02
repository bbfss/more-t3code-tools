---
name: more-t3code-token
description: 按本机和已链接设备的 T3 渠道查看套餐、5 小时和每周剩余额度、重置时间及历史用量。
---

用户单独发送 $more-t3code-token、/skill:more-t3code-token 或 /more-t3code-token 时，调用 More T3 的 `devices({})` 获取设备名，再用 `account_snapshot({all:true})` 查询当前设备及已链接设备。指定设备时传唯一的 `environmentId`，只看本机时传 `{}`。全权限链接自动申请 T3 只读客户端。用户需要历史用量或单独调用本命令时，另查本机 `token_usage({})`。各项独立处理失败。禁止登录模型账号、委派、提权或读取凭据。

account_snapshot 会先请求 T3 刷新额度。本轮没有更新的订阅标为未知。quota_refresh_failed 表示刷新失败，不能用历史消耗推算剩余额度。

先列渠道额度。多机结果按 devices 的 environmentId 对应设备名，标明各机的 error、warning 和 loginRequired。未知、离线和权限不足分开报告。只在内部用 fingerprint 合并同一份订阅，列出各设备和 providerInstanceIds 中的渠道别名，不重复累计。单机读取 accounts。列出套餐 plan、5 小时和每周剩余百分比、各自重置时间与时区。用 windowDurationMins 识别 300 和 10080 分钟窗口，剩余百分比为 100 减 usedPercent。仅有周限额时注明。不同模型或额度池的窗口分开列。full 或 zeroSpendCap 表示已受限，blockedWindows 在重置前只对指定模型或额度池生效。以每项 checkedAt 标注采样时间，超过 15 分钟、已过重置时间、读数有误或缺失时标为未知。注明 unidentifiedCount 对应的未核实渠道数。不得显示 fingerprint、邮箱、工作区 ID、密钥、路径或原始报错。

另列 token_usage 的归档会话数、tokens、input、output、估算费用 costUsd 及 lastCapture，毫秒时间戳按毫秒转换。归档累计不等于账单。limits 按匿名 accountAlias 和 unit 摘要列出成功样本范围及 observedMs。pp 仅表示百分点，不能据此推算剩余额度或与实时窗口相加。单列 failed 非零的流数及 archiveError、limitsError 等脱敏错误。缺失值写未知。
