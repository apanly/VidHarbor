# 在本地打包并发布 VidHarbor

维护者在本机用 Docker Buildx 构建 `linux/amd64` 和 `linux/arm64` 镜像，手动发布到 GitHub Container Registry（GHCR）。GitHub Actions 保留 Go 测试、应用测试、应用编译和 Compose 配置检查。推送代码或创建 PR 都不会构建或发布 Docker 镜像。

| 标签 | 用途 |
| --- | --- |
| `ghcr.io/apanly/vidharbor:sha-<提交号前7位>` | 定位源码和部署指定版本。每次发布使用新提交号。 |
| `ghcr.io/apanly/vidharbor:latest` | 指向完成核验的版本。部署端需要主动拉取。 |

## 1. 核对源码和环境

从 VidHarbor 仓库根目录打开 Bash。以下发布命令共用同一终端里的变量。任何一步失败都应停止发布。先将待发布的提交同步到 GitHub 的 `main`，让使用者可以取得对应源码。

```bash
image=ghcr.io/apanly/vidharbor
revision=$(git rev-parse HEAD)
tag="sha-${revision:0:7}"
git status --short --branch
git ls-remote https://github.com/apanly/VidHarbor.git refs/heads/main
echo "$revision  $image:$tag"
docker buildx inspect --bootstrap
```

核对本地工作区没有待提交改动，GitHub 返回的完整提交号与 `revision` 一致，构建器的 `Platforms` 同时列出 `linux/amd64` 和 `linux/arm64`。使用 Node.js 24、Go 1.25 或更新版本及 Docker Compose。

```bash
(cd music && go test ./... && go vet ./...) &&
npm ci &&
npm test -- --run --maxWorkers=1 &&
npm run build &&
docker compose config --quiet &&
docker compose -f compose.image.yaml config --quiet &&
docker buildx build --check --platform linux/amd64,linux/arm64 .
```

## 2. 登录并发布提交号标签

已有 GHCR 写入权限且 Docker 登录仍有效时，跳过登录。否则运行下方命令，在密码提示中输入有 `write:packages` 权限的 GitHub 个人访问令牌（classic）。不要把令牌写入命令、文档或仓库。

```bash
docker login ghcr.io --username apanly
```

下面的命令只上传提交号标签。构建上下文取自该次 Git 提交，排除本机未提交的文件。使用 `--push` 将两个架构合成一个多架构镜像索引。

```bash
set -o pipefail
git archive "$revision" | docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --label "org.opencontainers.image.source=https://github.com/apanly/VidHarbor" \
  --label "org.opencontainers.image.revision=$revision" \
  --tag "$image:$tag" \
  --push -
```

## 3. 核验后更新 latest

```bash
docker buildx imagetools inspect "$image:$tag"
digest=$(docker buildx imagetools inspect "$image:$tag" --format '{{.Manifest.Digest}}')
echo "$digest"
```

检查索引含有 `linux/amd64` 和 `linux/arm64`，并记录以 `sha256:` 开头的索引摘要。构建证明条目可能显示为 `unknown/unknown`，不计入运行架构。缺少任一目标架构时，不要更新 `latest`。需要先试运行时，在测试环境使用提交号标签，参考 [Docker 验收说明](testing/stable-docker-test-environment.md)。

确认发布后，将同一个索引标记为 `latest`，无需再次编译。仅预演时，在 `imagetools create` 后加 `--dry-run`，跳过后面的摘要比较。

```bash
docker buildx imagetools create --tag "$image:latest" "$image@$digest" &&
latest=$(docker buildx imagetools inspect "$image:latest" --format '{{.Manifest.Digest}}') &&
test "$latest" = "$digest" &&
echo "发布核验通过  $image:$tag  $latest"
```

如果提交号标签已上传但更新 `latest` 失败，核对登录权限和远端摘要后从第 3 步继续。不要覆盖已部署的提交号标签。

## 4. 更新群晖或其他部署主机

等待下载队列清空。记录当前版本和挂载配置。按 [备份说明](../README.md#备份) 备份 `/data` 和 `/downloads`。若单独挂载音乐目录，也要备份该目录。保留原有端口、目录映射和运行用户。

使用发布镜像的 Compose 项目，在部署目录运行以下命令。使用源码仓库的 `compose.image.yaml` 时，每条命令都要在 `docker compose` 后加 `-f compose.image.yaml`。默认的源码 `compose.yaml` 使用本地开发镜像。

```bash
docker compose config --images
docker compose pull
docker compose up -d
docker compose ps
```

使用群晖 Container Manager 时，在项目中拉取新镜像并重新创建容器。只重启旧容器不会更换镜像。确认容器健康后，打开网页核对下载记录和文件预览。

核对运行版本时，把下面的 `app` 换成实际 Compose 服务名。输出应与第 1 步的完整提交号一致。

```bash
docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$(docker compose ps -q app)"
```

## 5. 回滚

停止应用，保留当前数据副本。将部署配置中的镜像改为上一个可用的 `sha-<提交号前7位>` 标签。恢复升级前的 `/data` 备份，核对媒体目录和数据库记录一致后，再执行第 4 步的拉取和启动命令。旧版本不保证能读取新版本迁移后的数据库。不要删除持久卷。
