---
type: 运维安全指南
title: 安全、配置、凭据与文件系统安全
description: 说明 VidHarbor 的可信部署边界、启动配置和持久化要求，以及 Cookie、代理凭据、同源请求与下载文件的防护控制。
tags: [security, operations, configuration, credentials, filesystem]
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
sources:
  - id: openwiki-source-3a44815832a872f4778f822b
    resource: repo://SECURITY.md
  - id: openwiki-source-03f3a0ca56d51da4cb46f7fa
    resource: repo://src/app.ts
  - id: openwiki-source-2b68006c6421e01c95988dcc
    resource: repo://src/config.ts
  - id: openwiki-source-38d5bce26accf558f16b6ddf
    resource: repo://src/filesystem.ts
  - id: openwiki-source-e9a7718a47393eae527e362a
    resource: repo://src/http/same-origin.ts
  - id: openwiki-source-e4312bf909d6e54fe6594dfa
    resource: repo://src/music-archive.ts
  - id: openwiki-source-30251934397a2f490ed8dbae
    resource: repo://src/redaction.ts
  - id: openwiki-source-32b2208fe556da72eddf6ac3
    resource: repo://src/routes/authorizations.ts
  - id: openwiki-source-d9b845a7425932c3767a237e
    resource: repo://src/server.ts
  - id: openwiki-source-ddab7907b96e887eb4c4faf9
    resource: repo://src/services/cookie-authorization.ts
  - id: openwiki-source-71e51fdd587e66e3fc3f092c
    resource: repo://src/services/download.ts
  - id: openwiki-source-e3aedda8c3b8516f982b8dfb
    resource: repo://src/services/proxy-rules.ts
  - id: openwiki-source-ac8d78708fbfe0044e8179d3
    resource: repo://src/services/proxy.ts
  - id: openwiki-source-c81e95770efa839b8d682b84
    resource: repo://test/integration/cookie-authorization-api.test.ts
  - id: openwiki-source-afa51c22b1650784e49d46c4
    resource: repo://test/integration/settings-proxy-api.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
---

# 安全、配置、凭据与文件系统安全

## 信任边界：仅限可信私有网络

VidHarbor **没有认证、授权、用户隔离或面向公网的安全边界**。它只适合单用户 localhost 或可信私有网络；绝不可将应用端口直接发布到互联网。任何能够访问应用的人都能操作其 API；尤其 SQLite 中可能保存明文代理凭据，且只读数据库页面可向访问者显示这些值。因此，应把应用、数据库卷、下载卷和运维备份都置于同一受控访问边界中。

`requireSameOrigin` 是写请求的 CSRF 缓解措施，不是认证：它只对 `POST`、`PUT`、`PATCH`、`DELETE` 要求 `Origin` 存在，并精确匹配 `${request.protocol}://${Host}`；读请求不检查。反向代理必须保留一致的浏览器可见协议和 `Host`，否则写 API 会被拒绝。即使同源检查通过，也不代表请求者可信，不能据此将服务暴露给不可信客户端。

API 内部错误日志有意只记录方法、路径和错误类别，避免未知异常中的代理凭据、Cookie 路径等敏感值外泄；运维侧也不应另行记录原始 Cookie、代理 URL、数据库内容或私有媒体 URL。

## 部署配置、挂载与启动顺序

`loadConfig()` 读取以下环境变量；端口缺失时使用默认值，若 `PORT` 不是 1–65535 的整数则启动配置失败。

| 变量 | 默认值 | 运维含义 |
| --- | --- | --- |
| `PORT` | `3000` | HTTP 监听端口；仅让可信网络路径可达。 |
| `DATABASE_PATH` | `/data/vidharbor.db` | SQLite 数据库位置；其父目录也是 Cookie 目录的基准。 |
| `DOWNLOADS_MOUNT_PATH` | `/downloads` | 可下载文件系统挂载的根边界。 |
| `MUSIC_MOUNT_PATH` | 未设置 | 可选音乐归档挂载；设置时必须是绝对路径。 |

启动先确认 `DOWNLOADS_MOUNT_PATH` 是目录且具备读、写、进入权限；若配置音乐挂载，还会验证它可用且真实路径不是 `/`，与下载挂载既不相同也不互相包含。然后执行 `yt-dlp --version` 和 `ffmpeg -version`。随后服务在 `dirname(DATABASE_PATH)/cookies` 初始化 Cookie 存储、打开并迁移数据库、恢复中断状态，再创建下载 worker 和调度器，最后才监听 HTTP。任一前置检查或初始化失败都会使启动失败并清理已创建的运行资源。

默认布局下，`/data`（数据库及 `/data/cookies`）和 `/downloads` 都应是持久化卷，并以最小权限、加密/受控备份和受限恢复流程保护。不要把数据库或 Cookie 目录放在可由不可信用户读取的宿主路径；备份同样含有秘密。下载并发从 SQLite 的单例 settings 行读取以构造 `YtDlpTaskManager`，所以修改该值仅影响下一次启动创建的 worker，而非已经运行的 worker。

## 代理：凭据存储、呈现与故障脱敏

代理只接受 `http`、`https`、`socks5`，端口为 1–65535；用户名和密码必须同时提供或同时省略。服务把结构化输入编码为完整 `proxy_url` 写入 SQLite，因此该数据库是凭据存储，不应当作可分享的诊断工件。对列表、创建和更新响应，密码只以保留前两个字符并追加星号的 `maskedPassword` 给出；仍应将用户名和代理端点视为敏感元数据。

删除代理前会查询频道及代理规则引用；仍被使用时返回 `PROXY_IN_USE`，防止配置悬空。启动时收集数据库中当时已知的 `proxy_url`，对 worker stderr、恢复失败和运行失败信息替换完整 URL 及 userinfo，并限制 stderr 为 4 KiB、最终失败原因为 1 KiB；启动后新增或修改的代理不在这一启动快照中。这是一层针对已知值的防线，而不是将原始 URL 写入日志的许可。

### 单视频代理规则

`/api/proxies/rules` 管理一组域名到代理 ID 的规则；`proxyId: null` 表示直连。创建或更新必须恰好提供非空 `domains` 数组和 `proxyId`，后者为 null 或已存在的正整数代理 ID。域名归一化为小写，只接受 DNS 标签形式，不接受 URL、通配符、端口、IP 或单标签；同一规则内或不同规则之间的重复域名均返回 `PROXY_DOMAIN_EXISTS`。缺失代理返回 `PROXY_NOT_FOUND`，缺失规则返回 `PROXY_RULE_NOT_FOUND`。

单视频直连下载的 `proxyId` 为 `auto` 时，按输入 URL 的主机名选择完全匹配或以点分隔的子域匹配，多个规则中最长域名优先；无匹配或最具体规则为 null 均直连。显式代理 ID 或 null 绕过自动规则。预览会在自动模式返回所选代理名称；探测和创建均重新选择，因而两次请求之间规则变更可能改变选择。频道下载使用其自身的代理选择机制，不经过此单视频规则匹配。

## Cookie 授权：秘密文件而非可导出数据

`CookieAuthorizationService` 管理固定平台 `youtube`、`bilibili`、`x`、`facebook`、`douyin`、`yuanbao`，每个平台至多一个固定名的 Netscape Cookie 文件。其 HTTP 路由只列出已配置平台的 `platform`、`configured`、`updatedAt`，并提供新建、替换和删除；**没有**读取或下载 Cookie 内容的 API，也不应将原始 Cookie 暴露为支持的运维操作。

```mermaid
sequenceDiagram
    participant Browser
    participant API as API router
    participant Guard as Same-origin guard
    participant Cookies as Cookie service
    participant Disk as Cookie directory
    Browser->>Guard: write request with Origin
    Guard->>API: exact origin accepted
    API->>Cookies: stream request body
    Cookies->>Cookies: validate Netscape records
    Cookies->>Disk: create 0600 pending file
    Cookies->>Disk: sync then rename
    Cookies-->>API: public configuration metadata
    API-->>Browser: platform configured updatedAt
```

上图展示 Cookie 上传或替换的写入路径；响应不包含 Cookie 字节或文件路径。

上传必须使用未缓冲的 `application/octet-stream` 请求。服务流式验证 Netscape 格式：文件至少有一条数据记录，每条恰有七个 tab 分隔字段，域、布尔字段和数字过期字段必须有效，并支持 `#HttpOnly_` 前缀。每平台操作在单个进程内串行：先以 `wx` 创建权限 `0600` 的固定临时文件，写入、验证并 `sync()` 后原子 `rename` 为正式文件。初始化创建/收紧 Cookie 目录为 `0700`、收紧既有正式文件为 `0600`，并移除遗留临时文件；异常会清理未提交临时文件并以不含内容的持久化错误报告。

删除还受数据库频道引用保护：频道选择某授权平台时，删除返回 `AUTHORIZATION_IN_USE`。频道下载仅在频道明确选择授权时取得该平台文件；普通直连下载则按 URL 主机自动匹配 YouTube、Bilibili、X/Twitter、Facebook 或抖音的已配置文件，并把同一路径传给元数据探测和后续下载。Cookie 是登录凭据：不要发送到聊天、截图、日志、工单、Git 或外部备份。

`yuanbao` 是[微信视频号直连下载](../downloads/weixin.md)的专用前置条件。服务用它解析视频号分享链接；其 Cookie 文件路径与一般 yt-dlp Cookie 路径分开传递，避免将元宝登录 Cookie 透传给解析后的媒体下载。

## 下载根、名称和文件句柄安全

下载路径的边界不是字符串前缀。`validateDownloadRoot()` 要求下载根和挂载路径均为绝对路径，分别 `realpath` 并确认都是目录；真实下载根必须包含于真实挂载，且具有读、写、进入权限。不可用时返回 `DOWNLOAD_ROOT_UNAVAILABLE`，越过挂载时返回 `DOWNLOAD_ROOT_OUTSIDE_MOUNT`。服务以此限制配置/恢复工作只能落在部署者指定的下载挂载内。

`validateDownloadFile()` 在打开现有输出文件前重复验证根，解析输出路径的真实路径，并要求它同时位于真实挂载和下载根中、是可读常规文件。随后以 `O_RDONLY | O_NOFOLLOW` 打开，并比较验证时与打开后文件的 `dev`/`ino`；不一致、符号链接、替换或其他文件系统问题统一拒绝为 `DOWNLOAD_FILE_UNAVAILABLE`。调用者应使用返回的已验证句柄而非再次按路径打开文件，以保留这项 TOCTOU 防护。

用户可控的频道名和目标子目录也受限制：名称不能为空、带首尾空白、非 NFC、`.`/`..`、含 `/` 或 `\\`、控制/代理 Unicode 字符，且最多 80 个 Unicode 字符和 255 UTF-8 字节；子目录逐段应用同一校验。修改下载、删除、归档或恢复路径逻辑时，必须保持真实路径包含关系和已验证句柄这一不变量。

## 运维验证重点

变更此区域时，至少运行覆盖相应边界的测试：

- `test/integration/cookie-authorization-api.test.ts`：同源拒绝、二进制上传、Cookie 响应不泄露、无内容读取路由及频道引用删除保护。
- `test/integration/settings-proxy-services.test.ts` 和 `test/integration/settings-proxy-api.test.ts`：settings、代理校验、凭据遮罩、规则域名冲突和引用保护。
- `test/unit/errors-redaction.test.ts`：错误和代理凭据脱敏及长度限制。
- `test/unit/filesystem.test.ts`：下载根、路径包含、符号链接和验证后替换防护。
- `test/integration/download-delete-recovery.test.ts`：下载删除与恢复过程的文件系统边界。

相关的接口状态码和请求格式见 [HTTP 合约](../api/http-contract.md)；下载运行与恢复流程见[下载工作流](../downloads/workflow.md)，镜像/发布配置见[构建与发布](build-and-release.md)。
