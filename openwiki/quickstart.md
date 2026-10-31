---
type: 导航指南
title: VidHarbor 代码 Wiki 导航
description: 面向安全变更的 VidHarbor 仓库导航，说明系统边界、代码入口、按领域分层的阅读路线和聚焦验证命令。
tags: [overview, navigation, development]
verified:
  - by: openwiki/0.7.2
    at: 2026-10-31T15:11:20.586Z
sources:
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-4e1998b79639c789b2cdeef3
    resource: repo://README.en.md
  - id: openwiki-source-03f3a0ca56d51da4cb46f7fa
    resource: repo://src/app.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-d9db300f774007bab2aaf720
    resource: repo://test/integration/end-to-end.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-10-31T15:11:20.586Z" }
---

# VidHarbor 代码 Wiki 导航

VidHarbor 是一个仅供**可信私有网络**中单用户使用的视频管理服务：它订阅 YouTube 和 Bilibili 频道、发现新视频并产生站内通知；媒体归档只由用户明确创建下载任务触发。SQLite 保存业务状态，`yt-dlp` 和 `ffmpeg` 是运行时依赖；服务启动前会确认下载挂载目录可读、可写、可进入，并确认两个可执行文件可用。

> **部署边界：** 本项目没有登录、用户隔离或授权系统。same-origin 检查不是认证；不得将服务端口直接暴露到公网。Cookie、代理凭据、SQLite 数据库及其备份均可能包含敏感信息。

## 从进程到请求的入口

生产进程由 `src/server.ts` 的 `startServer` 装配：读取配置、初始化 Cookie 存储、打开并迁移 SQLite，恢复中断的频道同步和下载，然后创建 `YtDlpTaskManager`、`DownloadWorker`、`ChannelScheduler` 与 HTTP 应用。它还负责将 worker、调度器和 HTTP 异常汇入 `RunningServer.failure`，并在停止时关闭事件流、HTTP、后台任务和数据库。

HTTP 装配入口是 `src/app.ts`：`createApp` 将 API 固定挂在 `/api`，在其前应用 JSON 响应类型、same-origin 检查、内容类型检查和 JSON 解析；业务错误被转换为结构化响应，未知错误不记录原始消息或堆栈。`createApiRouter` 再组合授权、设置、数据库、代理、频道、通知、yt-dlp 任务和下载路由。页面路由由 `createPagesRouter` 独立挂载。

```mermaid
flowchart TD
    Proc["src/server.ts startServer"] --> Checks["检查挂载目录和工具"]
    Checks --> Store["Cookie 存储和 SQLite 迁移"]
    Store --> Recovery["恢复频道和下载状态"]
    Recovery --> Background["任务管理器 worker 调度器"]
    Background --> App["createApp 和 createApiRouter"]
    App --> Http["HTTP 服务"]
    Http --> Api["API 请求经过 same-origin 和内容类型检查"]
    Api --> Routes["领域路由和服务"]
```

*服务从启动检查到领域路由的装配路径；后台组件与 HTTP 应用共享同一 SQLite 连接和运行时协调器。*

## 文档层级与任务路由

先从本页确定边界和入口；随后按变更影响的层级进入相应领域页面。跨层变更应阅读上游的运行时/持久化约束，以及下游的 API 和验证页面，而不是只改路由或页面。

- **全局基础与运行时**
  - [运行时架构与生命周期](architecture/overview.md)：启动、恢复、故障升级、关闭及单实例约束。
  - [SQLite 模式、事务与恢复](architecture/persistence.md)：迁移、耐久实体、事务和重启语义。
  - [安全、配置与文件系统](operations/security-and-configuration.md)：部署信任模型、挂载、凭据、代理、same-origin 与路径安全。
- **核心业务工作流**
  - [频道订阅、同步与通知](channels/workflow.md)：YouTube/Bilibili 采集、首次同步、手动/定时检查及去重。
  - [下载生命周期与本地归档](downloads/workflow.md)：创建、队列、worker、完成、取消、重试、流式访问和删除。
  - [微信视频号解析与下载](downloads/weixin.md)：视频号分享链接、元宝 Cookie、临时媒体 URL 及标准 worker 交接。
  - [yt-dlp 任务与频道调度](runtime/yt-dlp-and-scheduling.md)：并发准入、子进程、取消、故障脱敏和分钟级调度。
- **交付表面**
  - [HTTP 应用与 API 合约](api/http-contract.md)：请求格式、错误、分页、SSE 和安全文件响应。
  - [服务端渲染界面与国际化](web/interface-and-i18n.md)：EJS、浏览器模块、页面/API 分界和语言 Cookie。
  - [构建、容器交付与发布](operations/build-and-release.md)：`dist` 组装、Docker/Compose、运行时文件和发布检查。
  - [测试策略与变更验证](testing/validation.md)：单元、集成、恢复和全量验证矩阵。

## 按改动选择阅读与验证

| 改动范围 | 先读的领域页 | 代码入口/影响面 | 聚焦验证 |
| --- | --- | --- | --- |
| 启动顺序、恢复、依赖检查、停止或故障传播 | [运行时架构](architecture/overview.md) | `src/server.ts:startServer`、`RunningServer` | `npm test -- --run test/integration/server-lifecycle.test.ts test/integration/restart-recovery.test.ts` |
| 表、迁移、事务或重启后的业务状态 | [SQLite 模式与恢复](architecture/persistence.md) | `src/db/`、领域 service 的写入路径 | `npm test -- --run test/integration/database.test.ts test/integration/restart-recovery.test.ts` |
| 频道 URL、首次同步、检查、去重、通知或暂停 | [频道工作流](channels/workflow.md) | `src/services/channel.ts`、`src/routes/channels.ts`、`src/scheduler.ts` | `npm test -- --run test/integration/channel-initial-sync.test.ts test/integration/channel-scheduled-check.test.ts` |
| 直连或频道下载、归档、移动、删除、预览或恢复 | [下载工作流](downloads/workflow.md) | `src/services/download.ts`、`src/download-worker.ts`、`src/routes/downloads.ts` | `npm test -- --run test/integration/download-service.test.ts test/integration/download-worker.test.ts test/integration/download-delete-recovery.test.ts` |
| 视频号分享 URL、元宝授权或解析 | [微信视频号下载](downloads/weixin.md) | 视频号解析服务、`DownloadWorker` | `npm test -- --run test/unit/weixin.test.ts test/integration/download-worker.test.ts` |
| yt-dlp 参数、进程、并发、取消、任务快照或频道到期规则 | [yt-dlp 与调度](runtime/yt-dlp-and-scheduling.md) | `src/yt-dlp-task-manager.ts`、`src/scheduler.ts` | `npm test -- --run test/unit/yt-dlp-task-manager.test.ts test/unit/scheduler.test.ts` |
| Cookie、代理、环境配置、下载根或路径/文件校验 | [安全与配置](operations/security-and-configuration.md) | `src/config.ts`、`src/filesystem.ts`、Cookie 服务 | `npm test -- --run test/unit/cookie-authorization.test.ts test/unit/filesystem.test.ts` |
| API 中间件、响应、SSE、分页或文件传输 | [HTTP API 合约](api/http-contract.md) | `src/app.ts`、`src/routes/`、`src/http/` | `npm test -- --run test/integration/http-contract.test.ts test/integration/download-api.test.ts` |
| EJS 页面、浏览器脚本、翻译或 guide | [Web 与国际化](web/interface-and-i18n.md) | `src/routes/pages.ts`、`src/views/`、`src/public/` | `npm test -- --run test/integration/pages.test.ts test/unit/i18n.test.ts` |
| TypeScript/Sass 产物、镜像、Compose 或发布 | [构建与发布](operations/build-and-release.md) | `package.json`、`Dockerfile`、`compose.yaml` | `npm run build && docker compose config --quiet` |

涉及“频道发现到用户选择归档”的端到端行为时，补跑：

```sh
npm test -- --run test/integration/end-to-end.test.ts
```

该测试覆盖持久化设置、历史同步不通知、后续检查创建通知、显式选择频道视频后才入队下载、单个下载失败隔离，以及重启恢复路径。

## 不可破坏的边界

1. **发现不等于下载。** 首次历史同步只写入视频；历史同步和后续频道检查都不会自动下载。后续检查仅为以前未见的平台视频 ID 创建记录和通知，下载必须由用户从频道/通知选择，或提交受支持的单视频 URL。
2. **信任网络不替代安全处理。** 不要把 same-origin 当作认证，也不要输出原始 Cookie、代理 URL、错误堆栈或数据库查询结果。Cookie 仅以每个平台一个 Netscape `cookies.txt` 文件保存；视频号的元宝 Cookie 只能用于解析，绝不能传给 yt-dlp。
3. **文件必须留在受控下载根内。** 下载根和产物必须经过真实路径、包含关系及安全打开校验。更改目标子目录、worker 输出、移动或删除逻辑时，同时检查服务层与 worker 层的路径验证及中断/`deleting` 恢复语义。
4. **状态由 SQLite 和单进程运行时共同维护。** 数据库迁移必须保持与内置迁移一致；队列、调度器和任务快照没有多实例协调能力。下载并发在启动时从设置读取，修改后需要重启才会改变已创建任务管理器的容量。
5. **下载是显式、单资源的操作。** 直接下载必须解析为恰好一个资源并满足元数据契约；同一平台和视频 ID 在 pending、running 或 completed 状态不得重复创建。失败、取消和中断后才可由用户显式重建或重试。

## 构建与完整检查

`npm run build` 清理并生成 `dist`、编译 TypeScript、编译 Sass，并复制 Bootstrap、公共资源、SQL 迁移与 EJS 视图；`npm start` 执行 `dist/server.js`。提交跨领域变更前运行：

```sh
npm test -- --run --maxWorkers=1
npm run build
docker compose config --quiet
```

容器或运行时依赖变更还应遵循[构建与发布](operations/build-and-release.md)的镜像验证。实际部署应持久化 `/data` 和 `/downloads`，并在升级或备份 SQLite 前停止应用。
