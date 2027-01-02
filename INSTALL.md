# 在当前 T3 Code 设备安装 More T3 Code Tools

以下步骤供收到安装请求的 T3 助手执行。只安装到用户指定的 T3 环境，使用本机已有账号、数据目录和权限。安装与验收不登录、不委派、不清理会话。

## 一、确认目标

1. 用 `t3_environment_links({})` 确认本机 environmentId，用 `orchestrator_capabilities({})` 找到当前 inheritedProviderInstanceId 对应的 driverKind。用 `t3_mcp_servers_read({})` 核对已有服务。已有同名服务或其他名称的 More T3 时，核实路径和版本。保留用户定制、现有服务名称和启用范围，避免重复注册。
2. 检查 Node.js ≥ 22.13 和 npm。找到当前用户的 T3 数据目录，默认是 `~/.t3`。如使用自定义目录或 CLI，将本机绝对路径分别放到当前进程的 `T3CODE_HOME`、`T3CODE_CLI_PATH`。核对 `userdata/environment-id` 与宿主一致。不要复制其他机器的配置或读取登录凭证。
3. 若没有管理权限或缺少原生工具，说明缺失项。用户可以在 T3 的 Settings → Tools 中按安装器给出的 command 和 args 添加本机服务。不要手写 T3 的设置文件。

## 二、安装并验证

从 [GitHub 主分支](https://github.com/bbfss/more-t3code-tools) 获取源码，放在用户目录下长期保留的独立文件夹，建议为 `~/.more-t3-code/releases/<提交号>`。可以使用 Git，或下载[源码 ZIP](https://github.com/bbfss/more-t3code-tools/archive/refs/heads/main.zip) 并解压。不要在当前业务项目里安装。已经有对应的相同版本时复用该目录。

在包含 package.json 的目录中执行以下命令。把 DRIVER 替换为上一步读出的 driverKind。Windows PowerShell 可将 npm 换为 npm.cmd。遇到错误即停止后续写入。

```sh
npm ci --ignore-scripts
node verify-release.js
node install.js --check --json --client DRIVER
```

- 验证结果应包含 10 个工具、9 个技能、`cleanup:"built-in"` 和 `bound:true`。若未绑定，先核对 T3 是否运行及本机数据目录。额度查询和自动委派需要本机 T3 CLI、运行中的 T3 服务及其只读额度刷新接口。查询其他设备时只需在发起端安装。T3 的全权限链接允许自动配对只读客户端，已验证 T3 0.1.18。后续配对的设备自动加入。跨设备委派还需 CLI 与 T3 宿主共同验证链接。
- 默认使用用户的 `.agents/skills`，Claude 和 Antigravity 使用对应的专用目录，设置了 CODEX_HOME 的 Codex 使用该配置下的 skills。若实际助手读取其他目录，改用 `--skills-dir "实际目录"` 重新预览。只写入本次使用的技能目录。
- `conflicts` 非空时不覆盖。升级时核对本机旧版来源及改动，先备份旧目录和配置。仅将与原版完全一致且属于本次升级的旧技能移至技能目录之外，然后重新预览。保留同名第三方技能和手工修改。

## 三、注册并验收

1. 用相同参数执行 `node install.js --apply --json --client DRIVER`。只在 applied 为 true 且 conflicts 为空时继续。使用输出的 registration 对象作为 `t3_mcp_server_update` 参数。全新安装直接注册。若已注册且参数一致，跳过更新。升级时保留原有名称、开关、项目范围及用户的环境变量，无法无损合并时先说明冲突。禁止固定 T3CODE_THREAD_ID 或保存凭据。
2. 再用 `t3_mcp_servers_read` 回读服务，对比 Node 和 server.js 的实际绝对路径。再执行一次安装预览，应有 9 个 unchanged。若服务已在当前会话加载，调用 `devices({})` 核对本机身份，再用 `account_snapshot({})` 检查本机订阅。对比调用开始时间与各账号的 checkedAt，确认本轮已更新。若用户要求跨设备验收，用 `account_snapshot({all:true})` 检查各设备结果，指定设备时只传 `environmentId`。远端授权客户端列表可能出现 More T3 quota 记录，详情见 [授权和隐私](README.md#跨设备查询额度)。仅报告覆盖范围和数量，隐藏账号标识。缺少历史用量插件不影响安装。
3. 分开报告文件安装、MCP 注册、当前会话加载这三项结果。现有会话未刷新时，提示用户新开一个 T3 会话运行 `$more-t3code-devices` 和 `$more-t3code-token`。禁止用删除会话或派发真实任务来测试。
