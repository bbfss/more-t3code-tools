---
name: more-t3code-devices
description: 只读查看 More T3 Code Tools 的 T3 链接、权限和本机项目映射。
---

使用 $more-t3code-devices 或 /skill:more-t3code-devices。

调用 more-t3-code 的 devices({}) 和宿主 t3_environment_links({})，按 environmentId 合并本机、已链接设备和本地配置，保留来源。只列 label、environmentId、local、status、access、projectId 和 accountTransport。t3 表示可尝试通过现有全权限链接读取额度，ssh 表示已有手动配置。只有实际查询成功后才能确认可用。不要展示链接 URL、lastError 原文、私有路径或凭证。设备重名时用各自 ID 区分。

source=configuration 表示没有实时 CLI 结果，unknown 不能当作在线或离线。environment_unbound 表示尚未识别本机 T3 环境。缺少固定 projectId 不代表无法使用，选机时另行核验当前会话或唯一匹配的仓库。CLI 和宿主状态不一致时说明差异，不承诺可派发。不要登录、探测进程、修改连接或派发。
