# Findings

## 基线与模块职责

- 本轮基线：`537025d`，当前任务 worktree 为 detached HEAD；主 worktree `/home/dtamade/projects/magpie-plugin-xingchi` 在 `main`，开工时两者 `git status --porcelain` 均为空。
- `history.mjs`：唯一 Responses 历史封装实现；`index.mjs:normalizeResponsesBody` 为普通与流式请求复用该实现；`turn-limits.mjs` 负责动态轮次预算，`stream-limits.mjs` 负责观察 SSE 拒绝与重放边界。
- `history.mjs:archiveValue` 递归保持字段，随后 `JSON.stringify(archived)` 进入 `input_text`。因此旧 reasoning 的 `encrypted_content` 会变成普通模型输入文本，失去原生协议用途。修复仅作用于已归档的顶层 reasoning；嵌套业务对象不按同名字段删改。
- 现有归档有简短和详细两种说明；`unpackArchive` 依赖精确 header，改说明必须保留旧值识别。原生工具链切点、跨边界引用与附件编号需要沿用。
- 旧测试 `test/history.test.mjs` 要求归档密文完整还原；本轮改为保留可见信息与近期原生密文，明确省略旧不透明载荷。

## 证据等级与排除项

- 已确认：密文在归档中被文本化；本地分词对照可显示显著额外 token。原生密文的有效推理 token 与密文文本 token 不可等同。
- 待验证：本修复对真实上游输入 usage、信息找回与工具续跑的效果，以及对用户全部历史超限错误的解释程度。
- 未证实：星驰内部存在具体 256k/384k/512k/1M 线路及会话固定到这些线路的说法。失败请求估算 token 不足以反推窗口；不以此驱动改动。
- 原始失败请求未留存为可控样本，真实验证使用新生成的合成历史；不声称重放了原故障。

## 实施与验证

执行阶段和命令结果按轮记录在 [progress.md](progress.md)，完成后在此汇总最终证据。使用说明的主源为 [README.md](README.md)。

## 最终实现与验证边界

- 复用点：`history.mjs:readableArchiveRecord` 作为唯一顶层协议转换，供新归档及 `cleanPackedHistory` 的旧归档清理复用；`index.mjs` 普通、SSE、限轮重试及缓存预封装沿用该入口。扩展时继续限定协议记录，避免递归改写业务字段。
- 主代理逐行复核：`archiveValue`、安全切点、pending tool 与 `item_reference` 保护、轮次学习及重试接口均未修改；清理生成发送副本，输入与本地会话保持不变。
- 定向集合 93 通过、0 失败；新增归档与 loader 回归在宿主 Bun 1.4.5 上 24 通过、0 失败。探针离线契约另有 1 项通过，验证四次调用预算、真实 native bundle 的结构、前后归档与 SSE 解析；该模拟结果仅证明探针构造。
- 初次全量 277 通过、1 失败；加入探针测试后的最终全量 278 通过、1 失败、0 跳过，1278 断言（279 项 / 14 文件）。唯一失败 `test/plugin.test.mjs:841` 假定机器无浏览器；原始基线 `537025d` 单独运行同测试也返回 `/usr/bin/google-chrome` 并失败。保留无关浏览器代码。
- 直连接口：两次初始 seed-tool、一次最小 `Reply OK` 对照及一次补充标准 instructions 的 seed-tool 均返回 HTTP 400 / `upstream_error`。共 4 次失败后停止，未完成真实修复前后 usage 对照及真实原生工具续跑。探针只使用合成数据，凭据仅在内存读取，没有输出或提交。
- `npm pack --dry-run --json` 确认 12 个发行文件，包含 `history.mjs`，测试、探针及过程日志均不进入发行包。生产变更限于 `history.mjs`，无依赖、公开 API 或选项变化。

## 本机交付

- 安装路径：`~/.config/magpie/plugins/node_modules/magpie-plugin-xingchi`。安装前逐字节比对 `history.mjs`、README 及 6 个运行/元数据文件，全部与 `537025d` 一致，无既有本地改动。仅原子替换 `history.mjs` 和 README，避免改写 Bun 缓存硬链接。
- 回滚副本：`~/.config/magpie/plugin-backups/xingchi-history-20261212-172754/`（原文件及 SHA-256 manifest）。回滚时原子恢复这两份文件，并更新时间戳触发相同加载流程。
- 重新加载：只更新 `plugins/package.json` 的 mtime，文件内容保持原样。Magpie 检测安装清单变化并平滑换代；PID 2637499、父进程 2938，启动时间 2026-12-12 17:27:54，晚于修复安装。已有宿主保留在途请求，未强杀进程。
- 已安装代码验证：宿主 Bun 1.4.5 动态导入实际安装路径的 `history.mjs` / `index.mjs`，6 断言通过（旧密文清理、原生尾部、输入不变与 loader 转换）。安装文件 SHA-256 与任务 worktree 完全一致。
- 运行网关验证：经 `http://127.0.0.1:3425/v1/responses`、`xingchi/gpt-6.1-sol` 发送旧格式归档，包含随机 24000 字节的合成密文；HTTP 200 / `completed`，项目标记及 `retry_limit=7` 找回正确。输入 usage 4787（含宿主 instructions），响应 attribution 的归档 JSON 部分仅 44 token，确认发送清理已生效。这项验证覆盖旧归档清理及信息找回；完整原生工具续跑与前后用量对照仍受直连失败限制。
- `plugins.json` 星驰条目保持 `github:2228293026/magpie-plugin-xingchi` 与 `autoUpdate: off`；凭据、插件选项、客户端窗口与压缩阈值保持不变。本机属于发行前补丁，仍显示包版本 0.5.0；之后手动重装或升级可能覆盖，等待作者合入后再更新到包含修复的版本。

## 上游交付

- 修复提交 `266d8eb`，分支 `fix/dtamade-archive-reasoning` 已推送到 `dtamade/magpie-plugin-xingchi`。
- 作者 PR：[#7](https://github.com/2228293026/magpie-plugin-xingchi/pull/7)，目标 `2228293026/magpie-plugin-xingchi:main`，状态为待评审；未合并、未发布。
- 当前任务 worktree 与原 main worktree 均保留。最终工作区与 PR 状态在交付后只读确认；临时日志与 PR 草稿清理，不删除回滚副本。
