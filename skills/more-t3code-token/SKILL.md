---
name: more-t3code-token
description: 按本机 T3 渠道查看套餐、5 小时和每周剩余额度、重置时间及历史用量。
---

用户单独发送 $more-t3code-token、/skill:more-t3code-token 或 /more-t3code-token 时，分别调用一次 More T3 的 `account_snapshot({})` 和 `token_usage({})`。两项可独立失败。只读本机，禁止登录、委派、读取凭据或查询其他设备。

account_snapshot 会先请求 T3 刷新额度。本轮没有更新的订阅标为未知。quota_refresh_failed 表示刷新失败，不能用历史消耗推算剩余额度。

先列渠道额度。按 account_snapshot 的 accounts 每个订阅一行，合并 providerInstanceIds 中的渠道别名。列出套餐 plan、5 小时和每周剩余百分比、各自重置时间与时区。用 windowDurationMins 识别 300 和 10080 分钟窗口，剩余百分比为 100 减 usedPercent。仅有周限额时注明。不同模型或额度池的窗口分开列。full 或 zeroSpendCap 表示已受限，blockedWindows 在重置前只对指定模型或额度池生效。以每项 checkedAt 标注采样时间，超过 15 分钟、已过重置时间、读数有误或缺失时标为未知。注明 unidentifiedCount 对应的未核实渠道数。不得显示 fingerprint、邮箱、工作区 ID、密钥、路径或原始报错。

另列 token_usage 的归档会话数、tokens、input、output、估算费用 costUsd 及 lastCapture，毫秒时间戳按毫秒转换。归档累计不等于账单。limits 按匿名 accountAlias 和 unit 摘要列出成功样本范围及 observedMs。pp 仅表示百分点，不能据此推算剩余额度或与实时窗口相加。单列 failed 非零的流数及 archiveError、limitsError 等脱敏错误。缺失值写未知。
