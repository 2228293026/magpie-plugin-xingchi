# Changelog

## Unreleased

提交记录：[#7](https://github.com/2228293026/magpie-plugin-xingchi/pull/7)（待作者评审）。

### Fixed

- Responses 历史封装只排除已归档顶层 reasoning 的 `encrypted_content`，减少失去协议用途的密文文本输入；可见摘要、其他字段、用户及工具原文保持完整，近期原生推理密文与工具依赖保持不变。
- 两种旧归档格式在预算未知、轮数以内及再次封装时均能清理旧密文，保留重复请求段、附件编号与容器元数据；输入对象及本地会话保持不变。

### Compatibility

- 公开 API、选项及默认值保持不变；更新并重新加载插件即可生效，无须迁移。`historyPacking: false` 保持全部历史原样。
- 封装仍受模型上下文容量约束；本修复处理归档密文带来的额外文本占用。

### Tests

- 新增 24 项单元及 loader 回归和 1 项探针离线契约，覆盖 JSON/SSE、字符串/二进制请求、限轮重试、缓存预封装、旧格式清理、附件、幂等及业务字段保护。
- 新增显式启用、有调用预算的合成真实接口探针 `probes/history-reasoning.mjs`，使用方法见 README。
