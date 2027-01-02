---
name: more-t3code-auto-delegate-task
description: 根据设备负载和订阅剩余额度自动选择执行设备与账号，委派任务或只做预览。
---

使用 $more-t3code-auto-delegate-task 或 /skill:more-t3code-auto-delegate-task，后接任务。没有任务时先询问内容。用户只要求推荐或预览时只读，不启动子任务。

每次自动选账号前重新调用 collectContext，保留返回的 localQuotaAt。工具先让 T3 刷新额度，再按各账号本轮更新的读数选择。预览后正式派发也要重新采集。远端额度只用于本次任务，下一项任务重新查询。quota_refresh_incomplete 时仅采用本轮已更新的窗口。quota_refresh_failed 表示 T3 额度刷新失败，请核对本机服务和 CLI，禁止用旧余额派发。

收到 `loginRecoveryPrompt` 或 `loginRequired` 时，即使已选中健康账号，也要主动告知用户受影响的设备、渠道和原因。刷新令牌被撤销或失效需要重新登录。仅查询或预览时只提醒。实际委派时按宿主授权规则发起或续接一次官方恢复，需本人验证时立即告知入口。避免重复派发。恢复后在原设备核实账号、工作区和额度，再使用该渠道。

按[任务委派](../more-t3code-delegate-task/SKILL.md)执行，复用[采集脚本](../more-t3code-dashboard/context.js)。本入口明确请求自动选择账号，在采集选项和 auto_delegate 请求中都传 accountMode="auto"。用户明确要求沿用当前渠道时改用 "inherit"，固定渠道时传 overrides.providerInstanceId 并保留模型和选项。指定设备时始终限定该设备。

使用用户本机的 T3 会话、已链接设备和可核实的登录账号。不要要求安装额外账号管理器、填写映射或重新登录。无法核实额度时说明原因，不擅自切换渠道或提交。
