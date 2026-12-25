# simple-sync-kit

通用商业级、跨端（Windows / iOS / Android / Web PWA）本地优先（Local-First）数据同步套件。

## 核心特性

- **统一标准目录布局（`layout_version = 2`）**：按 `app_id` 自动命名空间隔离，同一坚果云/NAS/S3 目录可同时承载多款软件互不干扰。
- **自动无感目录迁移状态机**：自动探测旧版目录结构（`jianzhang`、`jiankang`），执行断点幂等迁移、服务端原地 `MOVE` 零重传流量、14 天宽限期双读防老端掉队与安全收口清理。
- **全存储协议 + 24+ 云盘/NAS 预设**：统一支持 WebDAV、S3（OSS/COS/R2/MinIO）、自建 Server API、桌面本地同步目录；内置 `429/503` 退避重试与 10 分钟限流冷却、ETag 增量跳过、中英文错误正文解析、桌面端国内 WebDAV 绕 VPN 直连。
- **分级隐私与强 E2EE**：支持全量 E2EE（PBKDF2 + UMK + AES-256-GCM + RSA-OAEP 共享信封 + 4MB 分块 `.ssenc`）与分级明文可读目录模式，并透明兼容旧版 `.jkenc` 与 `jianzhang_e2ee_shard_v3/v4`。
- **通用跨端二维码配对（`SMPCFG1`）**：Deflate 压缩 + 可选 PIN + 自动多分片 + 通用 `#sync=` HTTPS 链接（iOS/Android 原生相机直扫），向下兼容 `JZCFG3:` 与 `JKCFG1:` / `#jkcfg=`，支持覆盖式导入防脏目标残留。
- **双层 React UI 架构**：`@simple-sync-kit/react-headless`（零样式 Hooks 自由自画）+ `@simple-sync-kit/react-ui`（商业级开箱组件 + CSS 变量换肤 + 插槽扩展）。
- **Cloudflare Worker 代理**：`@simple-sync-kit/worker` 开箱提供同源流式 `/dav/*` 代理，主动剥离 `WWW-Authenticate` 并重写 `MOVE Destination`。

## 包结构

| 包名 | 职责 |
|---|---|
| `@simple-sync-kit/core` | 纯平台无关核心（WebCrypto + Fetch，零 Node 依赖） |
| `@simple-sync-kit/node` | Electron/Node 扩展（`LocalDirAdapter` + 国内 WebDAV 绕代理 `smartFetch` + Gzip 快照） |
| `@simple-sync-kit/worker` | Cloudflare Workers `/dav/*` 流式代理模块 |
| `@simple-sync-kit/react-headless` | 零样式 React 18 Hooks（`useSyncTargets` / `useSyncRunner` / `useDevicePairing`） |
| `@simple-sync-kit/react-ui` | 开箱商业级 React UI 组件（`SyncSettingsPanel` / `DevicePairModal` / `SyncStatusButton`） |

## 快速验证

```bash
npm install
npm run build
npm test
```
