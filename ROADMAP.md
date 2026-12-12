# ROADMAP

## 愿景与边界

为 Magpie/OpenCode 提供星驰网关接入，保持长会话的可读历史、工具依赖与原生附件可用。使用行为以 [README](README.md) 为主源；模块职责与本轮证据见 [findings](findings.md)，对外变更见 [CHANGELOG](CHANGELOG.md)。

本轮只修复历史归档将加密推理载荷变成普通文本的问题。保持公开函数签名、轮次缓存、重试预算及客户端配置；原始会话记录保持不变。自动摘要、工具输出裁剪、模型窗口推断、版本发布及合并均在本轮范围之外。用户追加批准本机插件更新与向作者提交 PR，安装时保留回滚副本与原配置。

## 里程碑与依赖

| 阶段 | 状态 | 验收标准 |
| --- | --- | --- |
| H1：事实与红灯回归 | 已完成 | 新测试 24 项：6 通过、18 预期失败，复现密文与旧归档问题 |
| H2：协议感知归档 | 已完成，依赖 H1 | 旧 reasoning 密文仅从发送副本的文本归档排除；可见历史、附件、工具链完整；旧归档在无须重打包时也可清理 |
| H3：交付验收（0.5.0 后续修复） | 已完成（真实上游阻塞已记录），依赖 H2 | 定向测试、全量测试、语法与差异检查；受控上游验证或明确阻塞；同步使用说明和证据 |

| H4：本机安装与上游 PR | 已完成，依赖 H3 | 本机实际加载修复并通过请求验证；保留回滚副本；提交修复分支与作者 PR，保留 worktree |

## 实施计划

1. `tests/history-reasoning.test.mjs`：新单元测试放 `tests/`；覆盖新归档、旧两种格式、重复请求段、附件、幂等、无预算、关闭开关、恶意/无效归档和不修改输入。
2. `tests/history-reasoning-loader.test.mjs`：通过 `XingchiPlugin.auth.loader` 验证 JSON/SSE 限轮重试、缓存命中预封装、二进制请求和旧归档清理；先执行红灯验证。
3. `history.mjs`：在顶层已归档 reasoning 记录上排除 `encrypted_content`，复用一处纯转换；保留旧 header 识别，更新新 header 对省略项的说明；所有早退前兼容已有归档。近期及依赖保护保留原有逻辑。
4. `test/history.test.mjs`：修正“归档密文完整还原”的旧契约断言，继续断言近期密文及其他字段完整；不调整无关浏览器实现。
5. `probes/history-reasoning.mjs`：提供显式启用的受控真实接口对照，使用新生成的合成历史及同一 key/model；限时、限制输出和调用次数，输出无密钥的结构化证据。原始用户历史不上传。
6. 验收命令：`bun test tests/history-reasoning*.test.mjs test/history.test.mjs test/adaptive-history.test.mjs test/stream-limits.test.mjs`；收尾 `bun test` 与宿主 Bun 1.4.5 对照（仅环境差异需要时）；`node --check history.mjs`、`git diff --check`。
7. 更新 `README.md` 的归档契约、升级方式和容量边界；`CHANGELOG.md`、`findings.md`、`progress.md` 记录结果。终态说明改动清单、未验证项、worktree 与合并状态。

## 决策记录

- 2026-12-12：用户批准定点修复并要求完整计划、实施与验证。采用主代理串行推进，各步骤共享 `history.mjs` 契约，无需子代理。
- “256k/384k/512k/1M 混合通道窗口”缺乏内部路由证据；失败请求估算值与成功请求校准值不可直接比较，不据此修改窗口或新增别名。
- 当前基线有一项浏览器测试依赖机器上没有 Chrome；若本轮全量仍失败，核对基线并单列，不扩展本轮业务改动。

## 交付状态

- 本机补丁已安装并平滑加载，真实 Magpie 网关旧归档清理与信息找回通过；回滚位置和边界见 findings。
- 作者 PR：[#7](https://github.com/2228293026/magpie-plugin-xingchi/pull/7)，来源 `dtamade:fix/dtamade-archive-reasoning`。等待作者评审，未合并、未发布；两个 worktree 均保留。
- 真实直连前后 usage 对照及原生工具续跑仍受 `upstream_error` 阻塞；全量唯一浏览器环境基线失败保持独立记录。后续有可用通道时可复用现有受控探针，无需扩大本次修复范围。
