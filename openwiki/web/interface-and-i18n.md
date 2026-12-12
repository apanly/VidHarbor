---
type: Web 界面与国际化架构
title: 服务端渲染的 Web 界面与国际化
description: 说明 VidHarbor 的 EJS 页面路由、浏览器模块和静态资源如何与 JSON API 分工，并定义 zh-CN/en Cookie 选语言、翻译目录维护及 README 系统说明的契约。
tags: [web, i18n, ejs, frontend]
verified:
  - by: openwiki/0.7.2
    at: 2026-12-12T18:21:15.904Z
sources:
  - id: openwiki-source-bb1ebe868e35e9e500714501
    resource: repo://Dockerfile
  - id: openwiki-source-5b54a58d1b51cd490b0e7162
    resource: repo://package.json
  - id: openwiki-source-03f3a0ca56d51da4cb46f7fa
    resource: repo://src/app.ts
  - id: openwiki-source-feb1402fe795d4a4f9ce2d7d
    resource: repo://src/i18n.ts
  - id: openwiki-source-e6b236745da5d351a67e24bd
    resource: repo://src/public/downloads.js
  - id: openwiki-source-01a399c76a386be28c53a493
    resource: repo://src/public/i18n.js
  - id: openwiki-source-766b98cdaebeb9765b6223d3
    resource: repo://src/public/settings.js
  - id: openwiki-source-8b6c9984d6749b9a8287eeb5
    resource: repo://src/public/shell.js
  - id: openwiki-source-922cdec7f67c4a5ba5000ecc
    resource: repo://src/routes/pages.ts
  - id: openwiki-source-ac8d78708fbfe0044e8179d3
    resource: repo://src/services/proxy.ts
  - id: openwiki-source-74cc5aebf1dbb3273c727eb4
    resource: repo://src/views/download-preview.ejs
  - id: openwiki-source-42a451f9f52ffa8425e27d98
    resource: repo://src/views/downloads.ejs
  - id: openwiki-source-3788c3bf3eced60f9dbff7cd
    resource: repo://src/views/partials/header.ejs
  - id: openwiki-source-1ef93e078ef0457a230b36eb
    resource: repo://src/views/partials/language-switcher.ejs
  - id: openwiki-source-d5aa9221eac3eb0554a63e87
    resource: repo://src/views/settings.ejs
  - id: openwiki-source-9184f3403476a8a63aeb88a9
    resource: repo://test/integration/pages.test.ts
  - id: openwiki-source-7f11b32d8dc3857c0e071e2b
    resource: repo://test/unit/i18n.test.ts
generated: { by: "openwiki/0.7.2", at: "2026-12-12T18:21:15.904Z" }
---

# 服务端渲染的 Web 界面与国际化

Web 层采用“服务端提供可立即显示的页面框架，浏览器模块取得和操作业务数据”的分工。`createApp()` 先将 `/api` 挂载为受同源和请求媒体类型约束的 JSON API，再挂载页面路由；页面路由由 `src/routes/pages.ts` 用 EJS 渲染，且将 `/public` 映射为静态资产。因此，模板不应复刻下载、频道或配置的服务端规则；交互模块应调用 [HTTP API](../api/http-contract.md)，由 API 保持校验、持久化和工作流的唯一权威。

> **语言不改变业务。** 界面语言只影响展示：一个会话仅可经 Cookie 选择 `zh-CN` 或 `en`。切换语言必须保持路由、业务值、JSON schema 和工作流语义不变；例如状态码、平台值、ID 和 API 错误 `code` 仍是原始契约，前端仅将已知固定值映射为显示文本。

```mermaid
sequenceDiagram
    participant Browser
    participant Pages as Pages router
    participant EJS
    participant Module as Browser module
    participant API
    Browser->>Pages: GET page with language Cookie
    Pages->>Pages: select language and create page locals
    Pages->>EJS: render template with t and i18nJson
    EJS-->>Browser: HTML shell and module URL
    Browser->>Module: load ES module
    Module->>API: fetch JSON data or mutation
    API-->>Module: schema data or error code
    Module-->>Browser: render data with localized labels
```

*页面初始渲染、浏览器模块和 JSON API 的职责边界。*

## 页面入口、模板与资源生命周期

`PAGE_ROUTES` 注册总览 `/`、设置、授权、频道、提醒、下载、数据库和下载预览等固定页面；`/guide` 单独渲染系统说明，`/channels/:id` 将路径参数转换为数值 `channelId` 交给频道详情页。页面 locals 统一包含选定的 `language`、服务端翻译函数 `t`、供客户端读取的 `i18nJson`、本地化的 `pageTitle`，以及用于高亮导航的 `currentPath`。下载预览的 `activePath` 被归到 `/downloads`。

大部分页面通过 `partials/header.ejs` 取得统一壳层：它写入 `<html lang>`、标题、图标、`/public/main.css`，并以内嵌的 `application/json` 元素 `#vidharbor-i18n` 提供客户端目录。页模板使用 `<%= t(...) %>` 生成初始文案，再加载各自的 ES module，例如总览加载 `dashboard.js` 和 `yt-dlp-tasks.js`，下载页加载 `downloads.js`。`src/public/` 还包含跨页的 `i18n.js`、`pagination.js`、`time.js` 与 `shell.js`；`shell.js` 管理移动侧栏和语言切换。下载预览不包含通用壳层，因而也没有侧栏语言切换器。

构建时，`npm run build` 先运行 `build:web`，再以 Go 构建 `dist/vidharbor-music`；前者清空 `dist`，将 TypeScript 输出、SQL migrations、`src/views/`、`src/public/*` 和 Bootstrap bundle 放入 `dist`，并将 `src/styles/main.scss` 编译为 `dist/public/main.css`。因此新增静态模块或图标时应置于 `src/public/`，新增页面样式应经 Sass 入口产出。Docker 则在独立 Go 阶段按目标架构构建音乐程序，Web 阶段只执行 `build:web`，运行镜像再合并两者；详见[构建与发布](../operations/build-and-release.md)。

### API 边界与安全语义

浏览器模块以 `fetch` 调用同源 `/api` 端点，处理其 JSON 数据和结构化错误；客户端 `formatApiError()` 仅为固定、已知错误 `code` 找到翻译键，并可附加 API 的 `message`。不要把服务端枚举或第三方字段翻译后再提交回 API：模块可以本地化下载状态、任务类型和数字/文件大小的格式，却应保留数据的原始值。有关端点、方法、schema 和错误响应，参见 [HTTP 契约](../api/http-contract.md)；频道与下载操作的业务后果分别参见[频道工作流](../channels/workflow.md)和[下载工作流](../downloads/workflow.md)。

`/api` 在页面路由之前安装，并要求同源请求；对 `POST`、`PUT`、`PATCH` 默认要求 `application/json`，Cookie 上传端点例外地要求 `application/octet-stream`。因此前端变更必须符合 API 的请求媒体类型和 schema，不能以 EJS 表单字段或显示文案替代该契约。

## 下载与音乐交互

下载页默认显示已完成任务，并按进行中、已完成、失败分组展示计数。浏览器加载代理和目录候选项后请求分页列表；搜索输入延迟 250 毫秒，切换分页或筛选后重新建立带相同查询条件的 `EventSource`。事件更新复用卡片，连接出错时关闭；操作成功后重新拉取列表。已完成音乐归档不显示移动按钮，音乐平台显示本地化提供商名和 FLAC 标记。

直接下载表单将网络选择转换为 `auto`、`null`（直连）或数字代理 ID。先调用 `/api/downloads/direct/preview`；浏览器以完整 payload 的序列化值关联预览，字段变化即禁用提交，过期响应也不会启用提交。预览可填入建议目录，提交时仍要求 payload 与最近有效预览一致。匹配微信视频 URL 时前端重置并禁用高级媒体选项；实际校验仍属于 API。

音乐模态框提供 `kugou` 和 `netease`，搜索时去除查询前后空格，以 `POST /api/downloads/music/search` 发送 `{ source, query }`。结果用文本节点显示歌曲、歌手、专辑和时长；保存时原样提交所选结果的 `selection` 到 `POST /api/downloads/music`，成功后关闭模态框、清除列表搜索并切到进行中。搜索和保存期间禁用模态框控件，失败在模态框中显示错误；输入改变会清空旧结果。音乐下载的服务端处理参见[下载工作流](../downloads/workflow.md)。

## 设置和代理规则

设置页并行加载 `/api/settings`、`/api/proxies` 和 `/api/proxies/rules`。下载根目录只读，保存全局检查间隔及下载并发数后刷新页面。代理模态框支持 `http`、`https`、`socks5`，创建用 `POST`、编辑用 `PATCH`；列表只显示服务端返回的掩码密码，编辑时不回填密码。**编辑时空密码会作为 `null` 提交，而不是自动保留旧密码**；服务端以提交的完整代理配置重建代理 URL。删除代理需确认，失败显示在列表中。

规则模态框将每行域名去空白并过滤空行，提交域名数组及数字代理 ID，选择直连则提交 `null`；新增、修改和删除成功后刷新页面，失败保留模态框并显示错误。规则匹配和持久化由服务端负责，而非页面的显示顺序决定。

## 语言选择与翻译目录

语言集合严格固定为 `['zh-CN', 'en']`，默认值为 `zh-CN`，Cookie 名为 `vidharbor_language`。服务端 `selectLanguage()` 仅扫描 `Cookie` 请求头中**精确**同名的首个 Cookie：值只有精确的 `zh-CN` 或 `en` 才有效；缺失、空值、大小写变体、编码值或其他值一律回退中文，且不采用 `Accept-Language`。这使页面、导航和嵌入目录在一次响应内使用同一种语言。

语言开关按钮由 `shell.js` 写入 `vidharbor_language=<language>; Path=/; SameSite=Lax`，然后执行 `location.reload()`。它不重写 URL，因此当前路径、查询参数和 hash 会保留；后续刷新和站内导航由同一 Cookie 继续选择语言。Cookie 不是用户偏好以外的业务输入，也不用于 API 的领域行为。

`src/i18n.ts` 是双语目录的来源：`zhCN` 与 `en` 都是扁平的“键到非空字符串”对象，模块初始化时验证目录恰好包含这两种语言、两边排序后的键集合完全相同。新增界面文字的安全步骤是：

1. 在两个目录中以相同的稳定键补入非空翻译；不要新增第三种语言或默认英文回退。
2. 在 EJS 或浏览器模块使用固定键调用 `t(key, params)`；目录覆盖测试拒绝动态键和临时默认文本。
3. 若文字含 `{name}` 形式占位符，调用方必须提供恰好相同的一组参数：缺参和额外参数都会抛出错误。
4. 运行下述双语测试，并检查原始 API 值仍可被提交和解释。

服务端 `serializeI18n()` 将当前语言和整本目录交给模板。`safeJson()` 在嵌入 `<script type="application/json">` 前转义 `<`、U+2028 和 U+2029，以避免从 JSON 数据突破脚本上下文。浏览器 `readI18n()` 则要求 HTML `lang`、JSON 中的 language 和支持集合一致，之后 `createI18n()` 才提供 `t`、本地化数字/文件大小、固定值映射和 API 错误格式化；目录或页面注入不一致会显式失败，而非静默使用错误语言。

## README 驱动的系统说明

创建页面路由时会同步读取仓库根目录的 `README.md` 与 `README.en.md`，分别删除唯一的一段 `<!-- APP_GUIDE_EXCLUDE_START -->` 到 `<!-- APP_GUIDE_EXCLUDE_END -->`，再用 `marked.parse(..., { async: false })` 预先生成中文和英文 HTML。`/guide` 按本次请求选出的语言取对应 HTML；内容不会在每次请求重新读盘。

两个标记各缺失、重复，或结束标记位于开始标记之前，都会在创建路由时抛错，阻止应用正常启动。README HTML 没有额外净化，因此这是一条信任边界：只应让受信任的仓库维护者修改 README 内容。发布时也必须让 README 位于运行中 `dist` 的上一级；Docker 构建和运行阶段显式复制两份 README，满足相对 `import.meta.url` 的读取位置。

## 验证与变更检查

`test/integration/pages.test.ts` 启动完整应用并验证每个页面的 HTML、壳层导航、标题、嵌入目录和双语 Cookie 行为；它也确认没有 Cookie 或无效 Cookie 时即便有 `Accept-Language` 仍选择中文，且点击开关保留地址并在刷新/导航中生效。该测试还执行代表性的浏览器模块，验证翻译后的固定状态与未改变的原始业务值可以共存。

`test/unit/i18n.test.ts` 覆盖固定语言集合、Cookie 的精确匹配和重复 Cookie 的首值规则、目录形状/键一致性、插值严格性、JSON 安全序列化，以及所有 EJS 与浏览器 `t()` 调用能在两份目录中解析。修改页面、模块或翻译后，建议运行：

```bash
npm test -- --run test/integration/pages.test.ts test/unit/i18n.test.ts
```

若变更触及 API 请求或下载操作，再运行与该端点对应的 API 测试，并以[测试与验证](../testing/validation.md)的完整分层检查为准。修改 README 标记、构建复制路径或容器产物时，应额外运行 server lifecycle 相关集成测试。
