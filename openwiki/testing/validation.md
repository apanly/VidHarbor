---
type: 测试策略
title: 测试与验证
description: 为 VidHarbor 的功能、持久化边界、进程生命周期与交付配置提供按变更选择的测试地图，并定义可重复的完整验证顺序。
tags: [testing, validation]
sources:
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-e201e686a785f09b6d899f0b
    resource: repo://compose.yaml
  - id: openwiki-source-f317ee207e1653d2033c81a4
    resource: repo://CONTRIBUTING.md
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-aa3314ce325d3faa74500359
    resource: repo://docs/testing/stable-docker-test-environment.md
  - id: openwiki-source-d4d8ef32b19ba0409eae098a
    resource: repo://music/main_test.go
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-dcca8ac8113eb87a67aff665
    resource: repo://src/db/migrate.ts
  - id: openwiki-source-ce0088e38df62cdd61212b11
    resource: repo://test/fixtures/fake-yt-dlp.mjs
  - id: openwiki-source-8476206c3278895192cbf78f
    resource: repo://test/integration/database.test.ts
  - id: openwiki-source-d9db300f774007bab2aaf720
    resource: repo://test/integration/end-to-end.test.ts
  - id: openwiki-source-4d625854b020061772fbbacf
    resource: repo://test/integration/music.test.ts
  - id: openwiki-source-6898b818e163a0bcdb42e56d
    resource: repo://test/integration/restart-recovery.test.ts
  - id: openwiki-source-afa51c22b1650784e49d46c4
    resource: repo://test/integration/settings-proxy-api.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
---

# 测试与验证

VidHarbor 使用 Vitest；测试策略不是按目录机械地全跑，而是先将改动映射到它改变的契约，再执行串行的完整套件。单元测试隔离解析、调度和任务队列等局部规则；集成测试以真实 SQLite、临时目录和本地伪进程穿过服务、worker、HTTP 与文件系统边界。这样既能快速定位变更影响，也能在最终检查中验证跨层组合。

本页与[架构概览](../architecture/overview.md)互补：前者说明运行组件，本文说明改动这些组件时应如何取得证据。涉及构建产物、镜像或部署参数时，还应参照[构建、容器交付与发布检查](../operations/build-and-release.md)。

## 先选聚焦测试，再跑完整套件

下表的“最小命令”是一次改动的起点，而不是合并前检查的替代品。若一次变更横跨多行，合并相应的文件参数；新增或改变拒绝路径时，既要覆盖支持的行为，也要覆盖非契约输入。

| 变更区域与应保持的契约 | 优先测试 | 最小命令 |
| --- | --- | --- |
| 平台 URL/元数据解析、语言、分页、配置、错误脱敏、文件路径或调度规则 | 对应 `test/unit/{youtube,bilibili,weixin,i18n,pagination,config,errors-redaction,file-stream,filesystem,scheduler}.test.ts`；任务排队规则改动另加 `yt-dlp-task-manager.test.ts` | `npm test -- --run test/unit/youtube.test.ts test/unit/bilibili.test.ts test/unit/yt-dlp-task-manager.test.ts` |
| yt-dlp 参数、流式输出、进程异常、任务可见性 | `test/integration/yt-dlp.test.ts`、`test/integration/yt-dlp-tasks-api.test.ts`，以及 `test/unit/yt-dlp-task-manager.test.ts` | `npm test -- --run test/integration/yt-dlp.test.ts test/integration/yt-dlp-tasks-api.test.ts test/unit/yt-dlp-task-manager.test.ts` |
| 直接下载或频道下载的创建、并发、进度、归档、移动、删除与失败清理 | `test/integration/download-service.test.ts`、`test/integration/download-worker.test.ts`、`test/integration/download-delete-recovery.test.ts`、`test/integration/download-api.test.ts` | `npm test -- --run test/integration/download-service.test.ts test/integration/download-worker.test.ts test/integration/download-delete-recovery.test.ts test/integration/download-api.test.ts` |
| 频道初始同步、定时/手动检查、视频通知或 Bilibili 行为 | `test/integration/channel-initial-sync.test.ts`、`test/integration/channel-scheduled-check.test.ts`、`test/integration/channel-notification-api.test.ts`，并按改动加 `test/unit/bilibili.test.ts` | `npm test -- --run test/integration/channel-initial-sync.test.ts test/integration/channel-scheduled-check.test.ts test/integration/channel-notification-api.test.ts test/unit/bilibili.test.ts` |
| 音乐搜索、签名选择、无损下载、队列或音乐库 | `music/main_test.go`、`test/integration/music.test.ts` | `(cd music && go test ./... && go vet ./...)`，然后 `npm test -- --run test/integration/music.test.ts` |
| Cookie 授权、代理、全局设置或这些值的持久化错误边界 | `test/unit/cookie-authorization.test.ts`、`test/integration/cookie-authorization-api.test.ts`、`test/integration/settings-proxy-api.test.ts`、`test/integration/settings-proxy-services.test.ts` | `npm test -- --run test/unit/cookie-authorization.test.ts test/integration/cookie-authorization-api.test.ts test/integration/settings-proxy-api.test.ts test/integration/settings-proxy-services.test.ts` |
| 路由状态码/JSON 契约、服务端页面、数据库浏览与分页 | `test/integration/http-contract.test.ts`、`test/integration/pages.test.ts`、`test/integration/database-browser.test.ts`、相关 API 测试 | `npm test -- --run test/integration/http-contract.test.ts test/integration/pages.test.ts test/integration/database-browser.test.ts` |
| migration、SQLite 连接选项、启动前检查、停止或重启恢复 | `test/integration/database.test.ts`、`test/integration/server-lifecycle.test.ts`、`test/integration/restart-recovery.test.ts` | `npm test -- --run test/integration/database.test.ts test/integration/server-lifecycle.test.ts test/integration/restart-recovery.test.ts` |
| 跨域用户流程（设置 → 频道同步 → 通知 → 下载 → 重启） | `test/integration/end-to-end.test.ts` | `npm test -- --run test/integration/end-to-end.test.ts` |

音乐测试分两层：Go 测试用替身 transport 检查提供商目标限制、地址头移除、无损质量顺序、FLAC 内容与失败清理；不接受伪装成 FLAC 的 MP3，也不把凭据传给媒体请求。TypeScript 集成测试验证搜索输入、签名选择防篡改、普通队列归档、失败重试和去重；独立音乐库按创建月份归档，测试覆盖同名冲突、符号链接及文件被替换时的保护。它使用模拟下载，不证明真实音乐服务可用。

代理规则测试覆盖域名小写化、组内及跨规则冲突、无效域名、直接连接选择以及引用中的代理不能删除；更改匹配或解析时还应运行代理服务测试。数据库测试将空库迁移到 schema 10，并检查旧版本数据保留、约束、未知版本、损坏文件和不匹配的 schema 均不会被悄悄接受。参见[持久化](../architecture/persistence.md)。

下载与恢复改动不应只断言最终文件存在。worker 测试会控制 `rm`、硬链接和 `stat` 的失败与竞争条件；恢复测试则验证初始同步或检查被重启打断后持久化为可观察的失败状态，并将活跃下载标为 `interrupted` 而不触碰终态记录。对状态转换、原子删除或重试语义的修改，应把这些失败场景作为回归门槛。

同理，`end-to-end.test.ts` 是离线跨域烟雾测试，而不是替代各集成边界的“大而全”测试：它创建临时数据库和下载根目录，使用伪 yt-dlp/ffmpeg 同时验证历史视频不通知、后续发现会通知、一个下载失败不阻塞另一个下载，以及重启后的读取。因此改动其中任一领域时，先运行该领域测试，再用此测试检查组合行为。

## 测试替身、隔离与确定性

集成测试直接在各测试文件中创建并在 `afterEach` 删除临时 sandbox、SQLite 文件和下载目录；不要让测试共享工作区、真实数据卷或开发机下载目录。数据库测试以新文件运行迁移，并确认每个连接启用外键、WAL 和 busy timeout，故迁移、schema 或 SQL 事务变动必须保留该隔离边界。

外部可执行程序是明确的测试边界：`test/fixtures/fake-yt-dlp.mjs` 可模拟 JSON 行输出、进度、非零退出、挂起、子进程树、缺失或越界输出文件；`fake-ffmpeg.mjs` 提供成功/失败媒体后处理。测试可通过临时控制目录驱动这些情形，而非访问实际平台。夹具中的代理秘密也用于检验错误信息脱敏，不能被复制为真实凭据。

测试套件必须离线：不得要求真实 Cookie、代理凭据、站点账号或网络访问。需要新的外部行为时，优先扩展现有伪进程或添加最小确定性夹具，并用临时路径和固定时间使断言可重放；只有端到端环境的受控验收才应另外验证真实连通性。

## 生命周期和发布边界的验证重点

启动/发布类改动同时影响源码运行和构建产物。`server-lifecycle.test.ts` 会从干净临时发布根导入已构建的 `dist/server.js`，并将 `dist`、README 和依赖置入该根目录；它覆盖启动失败时不监听、文件权限/符号链接边界及已构建指南资源。这使其成为修改 `src/server.ts`、迁移复制、`README` 指南标记或发布文件清单时的必要聚焦测试。

改动 `package.json` 的构建脚本、TypeScript/Sass、模板、静态文件或迁移复制规则时，除对应测试外运行 `npm run build`。该脚本先运行 `build:web` 清空 `dist`、编译 TypeScript 与 Sass，并复制 Bootstrap、静态资源、迁移和视图；再以 Go 构建 `dist/vidharbor-music`。因此它验证发布目录资源和音乐可执行文件，而不仅是类型检查；本机构建需要 Go 1.25 或更高版本。

改动 `Dockerfile`、`compose.yaml`、端口、卷、环境变量、基础镜像或原生依赖时，配置语法检查是最低要求，并应额外构建镜像：

```sh
docker compose config --quiet
docker compose build
```

这尤其重要，因为镜像按目标架构构建音乐程序，并校验 yt-dlp、音乐程序和 `better-sqlite3`；Compose 将数据库和下载目录映射为命名卷并仅将服务端口绑定到 loopback。配置验证成功不等于容器镜像成功构建，两者都应在相关改动中保留。

### 稳定 Docker 验收

[稳定 Docker 测试环境](../../docs/testing/stable-docker-test-environment.md)规定 Linux `amd64` 或 `arm64`、Docker Engine `29.4.0`、Compose `v5.1.2` 和镜像 `vidharbor:v0.2` 的固定基线。先通过 Go 测试及 vet、串行 Vitest、构建与 Compose 配置检查，再构建镜像并检查架构和 `/app/LICENSE`。用临时宿主目录分别挂载 `/data`、`/downloads`，在 loopback 随机端口启动容器，检查首页、数据库页、设置 API、音乐可执行文件、下载页提供商和指南，以及启动日志中的迁移、恢复、worker、scheduler 和 HTTP 事件。

用相同挂载目录重启容器，验证写入的设置仍从 SQLite 读取；写 API 必须携带匹配的 `Origin`。无可写下载挂载时应启动失败而不是静默换目录。完整命令及清理步骤见原文；只清理确认属于测试的资源，不删除无关服务或未知卷。该验收不证明真实音乐/视频网站、代理连通性或长期生产稳定性。

## 合并前的串行完整验证

从干净依赖状态按以下顺序执行；`--maxWorkers=1` 消除并行进程、端口和文件系统时序造成的非确定性，并与贡献指南的必需检查一致：

```sh
(cd music && go test ./... && go vet ./...)
npm ci
npm test -- --run --maxWorkers=1
npm run build
docker compose config --quiet
```

GitHub Actions 在 `main` 的 push 和 pull request 上运行 Go 测试、npm 安装、串行测试、构建及 Compose 配置检查；纯 `docs/**`、`CHANGELOG.md`、`CONTRIBUTING.md`、`SECURITY.md` 变更被路径过滤。CI 不运行 `go vet`，也不构建或发布镜像，因此本地贡献检查和容器验收仍不可省略。

若改动容器输入，再追加 `docker compose build`。完整测试失败时，不要以重跑掩盖问题：先以本页对应的聚焦命令复现，检查临时文件清理、伪进程释放和状态/错误断言，再修复后重新执行上面的串行序列。
