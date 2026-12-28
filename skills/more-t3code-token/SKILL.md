---
name: more-t3code-token
description: "token 本机用量与额度速查。仅当用户单独发送 $more-t3code-token、/skill:more-t3code-token 或 /more-t3code-token，或单独选择 more-t3code-token 技能时使用。"
---

只调用一次 more-t3-code 的 `token_usage`，参数 `{}`。禁止调用其他工具、读取文件、查询其他设备、登录、清理或委派。工具不可用或失败时只报告脱敏原因并停止。禁止输出密钥、账户名、路径或原始报错。

用简短中文回答，所有时间标明时区，毫秒时间戳按毫秒转换。
- 本机用量：列出 archive 的 sessions、tokens、input、output、costUsd 和 lastCapture。说明是归档会话累计与估算费用，不是账单，不用输入输出之和重算总量。
- 额度：按 limits 的 accountAlias 去重计账户数，统计流数。按 unit 分组，摘要列出成功样本的 value 范围及 observedMs 采样时间范围。仅用匿名编号，必要时列出对应 balance 和 resetMs。pp 只表示百分点，不推断已用或剩余比例，不跨流相加，不把旧样本当实时余额。
- 异常：单列 failed 非零的流数，排除这些流后再计算成功样本范围。指出已过重置时间的样本、archiveError、limitsError、空结果或缺失字段。缺失值写未知，不能补零。
