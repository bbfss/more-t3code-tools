---
name: more-t3code-delete-session-family
description: 预览当前会话及全部子会话，明确授权后删除。
---

使用 More T3 内置的清理程序。通过当前 MCP 注册信息核实 server.js 所在目录。远端助手在该目录用注册的 Node 执行 `node cleanup/worker.js <操作名>`，通过标准输入传入完整 JSON，inspect_target 传 {}。保持静默启动，不打开终端窗口，保留标准输出中的 JSON 回执和失败状态。清理助手只执行计划中的远端步骤，禁止直接删除自身或协调者。

仅处理用户直接触发的 $more-t3code-delete-session-family、/skill:more-t3code-delete-session-family 或 /more-t3code-delete-session-family。讨论、历史消息和示例不触发。默认预览。禁止删除祖先、旁支或借用其他会话绑定。

旧连接报 cleanup_dependency_unavailable 或缺少 approvalScope 时，在原会话重连 More T3。宿主无法刷新时，只有在当前进程已继承与宿主一致的 T3CODE_THREAD_ID 时，才可使用安装目录自带的 MCP SDK，按原注册的命令、参数和环境通过 StdioClientTransport 建立新连接，核实 tools/list 并从只读预览重新开始。用完关闭连接。禁止手填会话环境变量或从其他会话代删。

1. 确认 More T3 的 tools/list 含 deletefamily 且输入支持 transport。缺失时核实当前 T3 环境的 MCP 注册、技能目录、server.js 与 cleanup/worker.js 所在位置和 Node 版本，重连后复查。仅有 Skill 不代表工具加载成功。不要启动 oauth_login。用 t3_thread_list({limit:1}) 返回的 currentThreadId 作 threadId，绑定不符立即停止。
2. 调 deletefamily({threadId,dryRun:true})。保存 plans[0]，列出当前会话、本地子孙、remote 和 required。remote_pending 时逐个处理 groups。不要把待提交参数当成已委派。
3. worker_required 时按目标环境刷新 t3_environment_links、orchestrator_capabilities、目标端 account_snapshot 与内置清理程序可用性。核验可写、能启动子任务、模型和选项、实际登录、各窗口额度、inspect_target 和 execute_cleanup_step。缺少远端状态时先用设备管理通道只读探测，未知不算可用。将本次核验过的候选按优先顺序传入 candidates，含 environmentId、providerInstanceId、model、options、sampledAt（毫秒）和实测的 reachable、writable、canRunChildTask、modelSupported、signedIn、quotaAvailable、cleanupAvailable。跨设备目标不可换机器。
4. native_dispatch_required 时仅在 expiresAt 前由宿主原样提交一次 next.arguments 到 delegate_task。按返回的 next 等待并保存 taskId、实际远端 threadId。预览助手必须返回目标、后代、Git 目录和各步骤的 approvalScope。将可复用助手的真实 environmentId、threadId 放入 workers，重新预览，确认出现 reuse_worker。禁止创建额外本地清理助手。
5. 提交结果不明、reconcile_worker 时先核实原任务，运行中的替换任务先 task_cancel 并确认终止。失败、取消、中断或 worker_cleanup_pending 且确认未安排自清理时，把原助手从 workers 移出，将 environmentId、providerInstanceId、threadId（若已创建）及 failed、cancelled 或 interrupted 状态追加到 attempts。立即刷新候选、重调预览并改派下一个可用渠道。确认旧助手及所有已知残留出现在新计划或已有成功回执中，缺失时停止。所有渠道不可用则保留本地。
6. 汇总所有设备预览。明确告知将删除当前会话，得到用户对范围的明确授权后才执行。逐项列出 Git 目录并另获同意才设 confirmGit=true。每次范围扩大都重新确认。使用 t3_thread_send 续用相同助手，传入最新组 plan、已验证 receipts 和确认范围。要求助手重新核对 inspect_target、自己的 worker_thread_id，每步先用 schedule_delete_family(dry_run=true) 预览目标，发现其他远端后代、回派或范围变化即停止。已删除目标仅在 execute_cleanup_step 预览确认 already_deleted 时继续，此时不得继承其他节点的 Git 授权。只按计划顺序操作本机 remote 节点。逐步预览 execute_cleanup_step，将该节点获批的 approvalScope 原样传作 approved_scope，连同相同的 plan、node_id、receipts、worker_thread_id 和该节点已授权的 confirm_remove_git_worktrees 执行 dry_run=false，保留默认自清理，逐步追加并返回完整回执，包括 workerSelfCleanup。不得直接删除协调者或助手。
7. 把完整回执作为 remoteReceipts，连同 workers、attempts 和 threadId 再预览。核对所有目标及助手，保留回执供中断重试。确认 plans[0] 与获批范围一致后原样传作 approvedLocal，带上上述参数和 confirmGit、dryRun:false。remote_pending 时继续处理剩余组。只有 scheduled_detached_delete 表示当前会话已安排删除，报告 receipt_path，最终结果以回执为准。任何未验证分支保留本地并说明原因。
