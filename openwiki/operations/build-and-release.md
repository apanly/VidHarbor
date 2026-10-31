---
type: 构建与发布
title: 构建、容器交付与发布检查
description: 说明 VidHarbor 的 TypeScript 与 Sass 产物、容器运行时依赖、Compose 持久化和健康检查，以及 CI 的多架构镜像发布契约。
tags: [build, docker, ci, release]
verified:
  - by: openwiki/0.7.2
    at: 2026-10-31T15:11:20.586Z
sources:
  - id: openwiki-source-164e2da859b5277df81c7d94
    resource: repo://.github/workflows/ci.yml
  - id: openwiki-source-38d00014c0d727f49f3cc55f
    resource: repo://compose.image.yaml
  - id: openwiki-source-e201e686a785f09b6d899f0b
    resource: repo://compose.yaml
  - id: openwiki-source-f317ee207e1653d2033c81a4
    resource: repo://CONTRIBUTING.md
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-4e1998b79639c789b2cdeef3
    resource: repo://README.en.md
  - id: openwiki-source-922cdec7f67c4a5ba5000ecc
    resource: repo://src/routes/pages.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-2711fc1b02f8eb7572c265be
    resource: repo://test/integration/server-lifecycle.test.ts
  - id: openwiki-source-98d5ddb014a0fd4d678f6f2a
    resource: repo://tsconfig.json
generated: { by: "openwiki/0.7.2", at: "2026-10-31T15:11:20.586Z" }
---

# 构建、容器交付与发布检查

本页定义从源码到可运行镜像的交付边界。应用以 Node.js 24.x 为运行契约，TypeScript 采用严格的 `NodeNext` 编译并输出到 `dist`；但 `dist` 不是唯一的发布物：运行中的 Web 页面、数据库迁移和系统指南还依赖一组复制进发布目录或镜像的非 JavaScript 文件。有关运行时配置、持久化和内网部署的安全要求，见[安全与配置](security-and-configuration.md)；组件关系见[架构概览](../architecture/overview.md)，测试范围见[验证](../testing/validation.md)。

## 本地构建与产物完整性

`npm run build` 先删除旧 `dist`，以 `tsc -p tsconfig.json` 将 `src/**/*.ts` 编译到 `dist`，再将 Sass 的 `src/styles/main.scss` 编译为 `dist/public/main.css`。随后脚本复制 Bootstrap bundle、`src/public/*`、全部迁移 SQL 和 `src/views`：

| 运行时输入 | 交付位置 | 为什么必须存在 |
| --- | --- | --- |
| 编译后的服务与应用代码 | `dist/**/*.js` | `npm start` / 容器命令以 `node dist/server.js` 启动。 |
| Sass、Bootstrap 与其他静态文件 | `dist/public/` | 页面路由以 `dist/public` 挂载 `/public`。 |
| EJS 模板 | `dist/views/` | Express 渲染页面模板。 |
| `src/db/migrations/*.sql` | `dist/db/migrations/` | 启动迁移通过相对模块 URL 同步读取固定的迁移文件集合。 |
| `README.md`、`README.en.md` | 镜像工作目录 `/app`，与 `dist` 同级 | `/guide` 在创建路由时读取两份 README；每份必须恰有一对 `APP_GUIDE_EXCLUDE` 标记。 |

因此不要把“`tsc` 成功”视为可发布的证明：漏掉模板、迁移、静态文件或任一 README 都会造成启动失败或页面功能缺失。集成测试会先清空并重建 `dist`，把它与两份 README 复制到干净的临时发布根目录，再验证双语首页和指南；它还覆盖 README 标记缺失、重复或顺序错误时拒绝启动的情况。

```mermaid
flowchart TD
    source["src TypeScript Sass views migrations public"] --> build["npm run build"]
    build --> compiled["dist server modules"]
    build --> assets["dist public views migrations"]
    readmes["README.md and README.en.md"] --> image["runtime image app directory"]
    compiled --> image
    assets --> image
    image --> startup["node dist/server.js"]
    startup --> routes["pages static assets migrations guide"]
```

上图说明发布运行时由编译模块、复制资源和 README 指南源共同组成。

推荐的提交前检查与 CI 的 test job 对齐：

```sh
npm ci
npm test -- --run --maxWorkers=1
npm run build
docker compose config --quiet
```

测试必须离线，不应需要真实站点、代理凭据或网络访问。不要提交 SQLite、下载内容、凭据、`.env`、生成的 `dist` 或 `node_modules`。对用户可见行为的改动还应更新 README、变更日志和相关文档。

## 镜像构建与支持的体系结构

`Dockerfile` 使用固定 digest 的 `node:24.18.0-bookworm-slim`，分为 `yt-dlp`、`build` 和 `runtime` 三个阶段，并只接受 `amd64` 与 `arm64`；任何其他 Debian 架构都会明确退出失败。构建时也将 `TARGETARCH` 与容器实际架构、Node `process.arch` 交叉核对，避免交叉构建时悄然混入错误原生二进制。

* `yt-dlp` 阶段按架构选择上游资产，下载固定版本，校验 SHA-256、ELF 文件类型和 `yt-dlp --version`。
* `build` 阶段以锁文件执行 `npm ci`，强制 `better-sqlite3` 从源码构建；运行 `npm run build` 后检查该原生模块的 ELF 架构，并用 `npm prune --omit=dev` 移除开发依赖。
* `runtime` 阶段安装并验证固定版本的 `ffmpeg`，复制已验证的 `yt-dlp`、裁剪后的 `node_modules`、`dist`、两份 README 和 LICENSE；再次验证 `yt-dlp` 与 `better-sqlite3` 的架构后才形成运行镜像。

这意味着支持的是 `linux/amd64` 和 `linux/arm64`，而不是任意 Docker 主机架构；本地镜像验证也应在 Linux AMD64 或 ARM64 上进行。运行镜像设置 `NODE_ENV=production`、`PORT=3000`、`DATABASE_PATH=/data/vidharbor.db` 与 `DOWNLOADS_MOUNT_PATH=/downloads`，以非 root 的 `node` 用户运行，并预创建、授权 `/data` 和 `/downloads`。

## 启动前置条件、挂载与健康语义

服务在监听 HTTP 端口**之前**检查下载根目录是可读、可写、可进入的目录，并执行 `yt-dlp --version` 和 `ffmpeg -version`。接着初始化数据库同级的 Cookie 存储、打开并迁移数据库，恢复中断的工作，再启动下载 worker 和调度器，最后才监听 HTTP。启动过程同一进程只允许一个活动服务器；任一前置条件失败时不会开始监听。

`compose.yaml` 是从当前源码构建 `vidharbor:v0.2` 的入口；`compose.image.yaml` 则直接拉取 `ghcr.io/apanly/vidharbor:latest`。两者均把容器的 3000 映射为仅 loopback 可访问的 `127.0.0.1:3002`，并使用两个命名卷：`vidharbor-data` 挂载 `/data`，`vidharbor-downloads` 挂载 `/downloads`。若改用 bind mount，必须预先创建主机目录，确保容器 `node` 用户有读、写和进入权限。若为受信任 LAN 改成 `"3002:3000"`，仍须用主机防火墙限制来源，绝不可将其公开到互联网。

镜像声明同样的两个卷，并以每 30 秒 `GET http://localhost:3000/` 为健康检查，5 秒超时、10 秒启动宽限、连续 3 次失败判为不健康。**healthy 只说明 HTTP 进程能以 200 响应首页**；它不证明 YouTube、Bilibili、代理、外网 DNS 或实际下载能力可达。外部平台连通性须通过实际受控任务、日志和相应的网络监控单独判断。

## CI 与发布表面

GitHub Actions 在对 `main` 的 push 和 pull request 上运行，但仅文档、变更日志、贡献指南或安全文档的改动被 `paths-ignore` 排除。`test` job 在 `ubuntu-24.04` 上安装 Node 24、使用 npm 缓存，按上述顺序执行依赖安装、串行 Vitest、构建和 Compose 配置校验。`docker` job 必须等待 test 成功，设置 QEMU 与 Buildx，并为 `linux/amd64,linux/arm64` 构建镜像。

在 PR 中 docker job 仅构建，绝不登录或推送。仅 `push` 事件使用 `GITHUB_TOKEN` 登录 GHCR 并推送 `ghcr.io/apanly/vidharbor:latest` 与 `ghcr.io/apanly/vidharbor:sha-<short SHA>`，同时写入源码仓库和完整提交 SHA 的 OCI 标签。因而 `latest` 是 main 分支成功 CI 的滚动标签；需要可追溯部署时应固定使用对应的 `sha-<short SHA>` 标签，并在目标架构上运行镜像。

修改 Docker 基础镜像、系统工具、原生依赖、复制清单、`package.json` 构建脚本、Compose 端口或卷时，应运行完整本地检查，并重点验证：构建后的干净发布目录能够启动、两个持久化路径的权限正确、以及目标架构确实由 CI 的多架构构建覆盖。
