---
name: deletefamily
description: More T3 Code Tools 当前会话树清理预览。仅明确授权执行时才清理后代和当前会话。
---

使用 $deletefamily 或 /skill:deletefamily。

单独触发只预览。使用 More T3 Code Tools 的 deletefamily，禁止串用 Magpie 同名流程。以 t3_thread_list({limit:1}) 的 currentThreadId 作为 threadId，仅处理当前会话。绑定缺失、不匹配或指定其他会话时停止，不修改绑定。

先调 deletefamily({threadId,dryRun:true,confirmGit:false})，列出 plans 中本地及远端后代、当前会话、各 required Git 目录和 receipts。明确说明会删除当前会话。只有用户明确授权执行整个范围才可继续。逐项列出的 Git 目录另需明确同意，未同意则停止。执行前重新预览，范围变化需重新确认。

同一 threadId 调 deletefamily({threadId,dryRun:false,confirmGit})，仅已确认所列 Git 目录时设 true。由工具按远端后代优先顺序校验并保存匹配设备和会话的 completed、nativeVerified=true 回执，再清本地后代并调度自删。不得伪造、跳过回执或单独强删。任何失败、回执不符或后代未清完即停止，说明已完成部分并保留当前会话。仅当 scheduled_detached_delete 且有 receipt_path 时报告已调度及回执路径并结束，最终结果以回执为准。
