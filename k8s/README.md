# MCPHub Kubernetes 部署

当前业务使用 `mcphub-db` Deployment（两个副本）和独立 PostgreSQL 数据库
`mcphub`。公网 HTTPRoute 和 Service 名称仍为 `mcphub`。

服务器、用户、分组、Bearer Key、OAuth 数据和 Prompt 由数据库持久化。
控制台修改后无需同步 ConfigMap；`mcphub-runtime-config` 只存运行环境配置，
数据库连接、JWT 和凭据加密密钥保存在 `mcphub-runtime-secrets` Secret。
不要重新生成该 Secret。旧 PVC 保留作迁移前数据副本。

## 构建 GHCR 镜像

在要发布的提交上创建 `版本号-年月日时` 格式的 Git tag，时间使用北京时间。GitHub Actions 用相同的 tag 发布 `ghcr.io/aicodeing-new/mcphub` 的 AMD64 和 ARM64 基础镜像。以下命令发布基于 MCPHub 1.3.10 的改动。

```sh
mcphub_version=1.3.10
image_tag="$mcphub_version-$(TZ=Asia/Shanghai date +%Y%m%d%H)"
git tag "$image_tag" HEAD
git push origin "refs/tags/$image_tag"
```

## 日常滚动更新

修改 `deployment.yaml` 中的镜像后执行：

```sh
kubectl -n mcphub apply -f deployment.yaml
kubectl -n mcphub rollout status deployment/mcphub-db --timeout=1200s
kubectl -n mcphub get pods -l app=mcphub-db
curl --fail https://mcphub.magikcloud.cn/readyz
```

镜像必须能从集群访问。滚动策略为 `maxUnavailable: 0`、`maxSurge: 1`；
启动探针等待数据库就绪且所有启用上游连接成功，新 Pod 稳定就绪 15 秒后
才退出旧 Pod。集群须能容纳第三个 Pod；若启动失败，旧副本继续接流。
退出前等待 15 秒供路由收敛，终止宽限期为 90 秒。

`backendtrafficpolicy.yaml` 将同一 Authorization 请求头的请求映射到同一副本。
这只提供路由亲和性，不承担认证。旧版 MCP 会话、SSE 和进行中的工具调用
不会迁移到新进程，客户端仍须支持重新初始化；不要自动重放结果不明的写操作。
滚动更新过程中健康探针持续成功不代表所有长连接完全无感。

有数据库结构变更的版本必须先核对其迁移与旧版本兼容性；
`RollingUpdate` 不能保证任意数据库升级都不停服。`setup-job.yaml` 是独立的
schema 准备模板，不应在每个服务 Pod 的 initContainer 中执行。
执行前备份数据库，确保只运行一个 setup Job，并确认适当的维护策略。
不要把整个目录作为日常更新入口，以免误运行 schema Job 或旧版 Deployment。

### 从 1.2.3 升级到 1.3.10

应用副本保持 `DB_SYNCHRONIZE=false`。在替换镜像前，确认已有可恢复的 PostgreSQL 备份，通过 `PGSERVICE` 或 PostgreSQL 客户端环境连接现有 MCPHub 数据库，从仓库根目录运行版本迁移。

```sh
psql -X -f k8s/migrations/1.2.3-to-1.3.10.psql
```

迁移在一个事务内添加列、表和索引，包含 `system_config."normalizeToolNames"` 和 `servers.graphql`。任一语句失败会回滚该事务。提交后可重复执行。回退应用版本时保留新增结构，先核验就绪探针和已有工具调用。已启用的飞书登录、个人 Key 到期时间和其他新版授权设置需要单独核对旧版行为。

如需回退本次发布，在对应的集群上下文将应用切回原生产镜像。数据库保留升级后的写入。

```sh
kubectl -n mcphub set image deployment/mcphub-db mcphub=swr.cn-north-4.myhuaweicloud.com/pixiu-public/admins/mcphub:1.2.3@sha256:cbe07b6ab547a7dfcab898504ec55c55d0cbe8f8f3f6ea4c5a424f5e857a3901
kubectl -n mcphub rollout status deployment/mcphub-db --timeout=1200s
curl --fail https://mcphub.magikcloud.cn/readyz
```

## 飞书企业登录

使用包含本仓库飞书登录改动的镜像。在飞书后台将企业自建网页应用的可用范围设为目标员工，登记回调 `https://mcphub.magikcloud.cn/api/auth/better/callback/feishu`。在 `mcphub` 命名空间准备 `mcphub-feishu-login` Secret，包括 `FEISHU_APP_ID`、`FEISHU_APP_SECRET` 和部署侧生成的 `BETTER_AUTH_SECRET`（所有副本共用，至少 32 个随机字符）。MCPHub 用自建应用凭据核对员工所属企业。需要手动指定企业时，可另行注入 `FEISHU_TENANT_KEY`。

部署配置示例见 [feishu-login.patch.yaml](examples/feishu-login.patch.yaml)。这是用于 `deployment/mcphub-db` 的 strategic merge patch。先在预发布环境验证员工登录、管理员访问和两个团队的个人 Key。管理员在「用户」里分配用户组，再将 MCP 服务和分组共享给相应用户组。启用仅 SSO 登录之前，先确认有可登录的 SSO 管理员。

## 旧文件模式

`legacy-deployment.yaml` 保留旧文件模式部署，副本数为 0，初始化命令仅在配置文件
不存在时复制 ConfigMap，防止覆盖 PVC。不要直接扩容它来回滚：迁移后新数据
写入数据库，旧 PVC 不再同步。需要回滚时应单独评估版本和数据兼容性。

`configmap.yaml` 是历史初始化模板，不再是运行数据源；修改它不会更新数据库。
