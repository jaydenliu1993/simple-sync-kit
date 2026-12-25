# simple-sync-kit

通用商业级、跨端（Windows / iOS / Android / Web PWA）本地优先（Local-First）数据同步套件。通过 OmniForge 多角色并行编排引擎构建，融合「简账」与「简康」全量实战经验。

## 核心能力

- **统一标准目录布局（`layout_version = 2`）**：强制按 `<app_id>/` 命名空间隔离（`.simple-sync/registry.json` + `<app_id>/{manifest.json,config/,index/,shards/,vaults/,snapshots/}`），同一坚果云/NAS/S3 目录承载多款软件互不串扰。
- **四阶段自动无感目录迁移状态机（`SimpleSyncMigrator`）**：
  1. 自动探测旧版目录结构（`jianzhang` 扁平 E2EE 与 `jiankang` `SimpleWell` 分层目录）；
  2. 断点幂等续迁（`migration_checkpoint.json`）+ 附件优先服务端原地 `MOVE` 零重传流量（不支持自动降级复制）+ 最后原子写 `manifest.json`；
  3. 登录前双读账号快照 + 14 天宽限期增量捞取未升级老设备写入 + 抬升旧 `manifest` 协议版本引导升级；
  4. 宽限期后安全清理旧根目录散落文件。
- **全协议存储 + 26 个分类云盘/NAS 预设**：WebDAV（自动 `MKCOL`、`429/503` 退避重试、ETag `304` 跳过、中英文错误正文解析、浏览器 HTTPS PWA 自动同源 `/dav/*` 代理路由）、S3（纯 WebCrypto AWS SigV4 + CopyObject `MOVE`）、自建 Server API（4MB 分块续传）、桌面本地目录（原子写 + 瞬时 `rename` MOVE）。
- **生产级自愈与防覆写机制**：
  - 云端账号快照采用规范哈希 `canonicalAuthSnapshotHash` 实测远端比对，遇远端缺账号或被新机覆盖自动自愈补推；
  - 缓存键绑定归一化端点指纹（`targetId@endpointHash`），修改同步目标 URL 自动失效旧缓存；
  - 未登录状态禁止覆写云端账号快照，可选 `requireAuthForPush` 严格守卫；
  - 支持单飞锁队列衔接（`queueIfBusy`）、手动同步自动清 429 冷却、`poll_interval_seconds = 0` 禁用轮询、过时本机分片自动 GC 与移动端切后台自动落盘钩子。
- **分级隐私与强 E2EE**：PBKDF2-SHA256（兼容 `pbkdf2_sha256$`、`pbkdf2$` 与历史 `msha:`）、AES-256-GCM（支持 AAD）、UMK + RSA-OAEP-2048 共享密钥信封、4MB 分块 `.ssenc`（`SSE1`）并透明解密旧版 `.jkenc`（`JKE1`）与 `jianzhang_e2ee_shard_v3/v4`。
- **通用跨端二维码配对（`SMPCFG1`）**：Deflate 压缩 + 可选 PIN + 自动多分片 + 通用 `#sync=` HTTPS 链接（iOS/Android 原生相机直扫），向下兼容 `JZCFG3:`、`JZCFG2:`、`JKCFG1:` / `JKCFG1P:` / `#jkcfg=`，支持覆盖式导入并自动剔除桌面 `local_dir`。
- **双层 React UI 架构**：`@simple-sync-kit/react-headless`（零样式 Hooks 自由自画）+ `@simple-sync-kit/react-ui`（开箱商业级组件 + CSS 变量换肤 + 插槽扩展 + 光标防跳尾输入框 + 可选 `draft` 草稿显式保存模式）。
- **Cloudflare Worker 代理**：`@simple-sync-kit/worker` 同源流式 `/dav/*` 代理，主动剥离 `WWW-Authenticate` 防 Safari 认证缓存坑，安全重写 `MOVE Destination` 并内置严格 SSRF 白名单防护。

## 包结构

| 包名 | 职责 |
|---|---|
| `@simple-sync-kit/core` | 纯平台无关核心（WebCrypto + Fetch + pako，零 Node 依赖） |
| `@simple-sync-kit/node` | Electron/Node 扩展（`LocalDirAdapter` + 国内 WebDAV 绕代理 `smartFetch` + Gzip 快照） |
| `@simple-sync-kit/worker` | Cloudflare Workers `/dav/*` 流式代理模块 |
| `@simple-sync-kit/react-headless` | 零样式 React 18 Hooks（`useSyncTargets` / `useSyncRunner` / `useDevicePairing`） |
| `@simple-sync-kit/react-ui` | 开箱商业级 React UI 组件（`SyncSettingsPanel` / `DevicePairModal` / `SyncStatusButton`） |

## 快速接入示例

```ts
import { SimpleSyncEngine, SyncScheduler } from '@simple-sync-kit/core';
import { createNodeStorageAdapter } from '@simple-sync-kit/node';

const engine = new SimpleSyncEngine({
  delegate: myAppDelegate, // 实现 ISyncAppDelegate（约 100 行业务胶水）
  adapterFactory: (target) => createNodeStorageAdapter(target, { directBypassProxy: true }),
  requireAuthForPush: true,
});

// 登录前自动拉取云端账号（支持 v2 与旧版目录双读）
await engine.pullAuthBeforeLogin(targets);

// 登录后启动自动调度器（3s 防抖推送 + 登录拉取 + 180s 轮询 + 429 自动 10 分钟冷却）
const scheduler = new SyncScheduler({ engine, getTargets: () => targets });
scheduler.start();
scheduler.notifyLogin();
```

```tsx
import { SyncSettingsPanel, DevicePairModal, SyncStatusButton } from '@simple-sync-kit/react-ui';

// 10 行代码上线商业级同步设置页（通过 CSS 变量 --ssk-accent 换品牌主题色）
<SyncSettingsPanel
  appId="jiankang"
  platform="desktop"
  editSaveMode="draft"
  targets={targets}
  policy={policy}
  onChange={({ targets, policy }) => saveSettings(targets, policy)}
  onSyncTarget={(id) => runner.syncTarget(id)}
  onFullVerify={() => runner.fullVerify()}
  onOpenPairing={() => setPairOpen(true)}
/>;
```

## 本地构建与全量验证

```bash
npm install
npm run typecheck
npm run build
npm test
```
