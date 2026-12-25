---
project: simple-sync-kit-monorepo
stack_adapter: generic-monorepo
hot_reload: true
cross_family_adversarial: true
---

# OmniForge 多角色研发执行铁律 (simple-sync-kit SOP)

1. **国际化商业化第一原则**：遵循国际一流商业 SDK 与产品规范（Apple HIG / Material Design / Clerk / Radix UI），接口命名克制清晰、UI 零冗余按钮、根因彻底解决，不做拼凑式临时补丁。
2. **契约与边界红线**：严禁修改 `readonly_paths` 中的冻结契约（`spec/**`、`packages/core/src/types.ts`、`packages/core/src/layout.ts`）与独立验收测试（`tests/**`）；严禁修改超出自身 `owned_paths` 的文件。
3. **跨端纯净性**：`packages/core` 必须保持 100% 平台无关（仅使用标准 WebCrypto / Fetch / `pako`，绝不引入 `node:fs` / `node:crypto` / `electron`）；Node/Electron 扩展严格收口在 `packages/node`；Cloudflare Worker 代理收口在 `packages/worker`。
4. **商业级安全基线**：严禁硬编码密钥或私钥，严禁在日志中输出密码/Token/Authorization，所有 WebDAV 请求必须设置 `credentials: 'omit'` 并做凭据 `.trim()`，Cloudflare 代理必须剥离 `WWW-Authenticate` 响应头。
5. **无缝自动迁移底线**：统一目录布局 `layout_version = 2` 强制按 `<app_id>/` 隔离，迁移必须支持断点幂等、附件优先服务端 `MOVE`、宽限期双读与最后原子写入 `manifest.json`。
6. **高质量退出纪律**：在当前 Worktree 完成全部代码编写后直接输出简明变更总结并结束本轮，由 OmniForge 外层确定性门禁立即执行 `npm run build && npm test` 与跨家族对抗评审。
