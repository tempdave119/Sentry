# Sentry 在 QNAP NAS 的 Docker 部署

使用 GHCR 现成镜像，NAS 上不需要源码、Rust 或 Node 工具链。编排文件为 `deploy/qnap/docker-compose.yml`。

## 前提

- **CPU 架构必须是 x86_64（Intel / AMD）**。GHCR 镜像目前只构建了 `linux/amd64`；ARM 机型（如 TS-233 / TS-433 / TS-133 等，`uname -m` 返回 `aarch64`）无法直接运行，需要先在 CI 增加 `linux/arm64` 构建。
- NAS 已安装并启用 **Container Station**（建议 3.x）。
- 镜像仓库是公开的，无需登录 GHCR。
- SSH 登录 NAS 后执行 `uname -m` 确认是 `x86_64`。

## 1. 建目录

程序数据放 `/share/Container/sentry`，录制产物放 `/share/Apps/sentry`。

1. 在 QTS 控制面板 → 权限 → 共享文件夹中先确认存在名为 `Apps` 的共享文件夹；没有就新建一个，位置选数据卷（如 Volume1）。QNAP 会把它映射为 `/share/Apps`。
2. 建立目录：

```bash
sudo mkdir -p /share/Container/sentry/{data,config,logs} /share/Apps/sentry
df -h /share/Apps/sentry
```

`df -h` 的挂载点必须是 `/share/CACHEDEV1_DATA` 这类数据卷。

> **不能用根路径 `/Apps/sentry`。** QNAP 根路径 `/` 是约 400 MB 的内存根文件系统（`df -h /Apps/sentry` 会显示 `Filesystem: none`、挂载点 `/`），写进去会占满内存盘并影响 QTS，重启后丢失。代码里写的 `/share/Apps/sentry` 就对应 File Station 里看到的共享文件夹 `Apps → sentry`。

## 2. 生成两个密钥

在本机终端（macOS / Linux）执行两次，得到两串 64 位十六进制字符串：

```bash
openssl rand -hex 32
```

替换 `deploy/qnap/docker-compose.yml` 中的 `REPLACE_ME_JWT` 和 `REPLACE_ME_SESSION`。`SESSION_SECRET` 必须至少 32 个字符；这两个占位符故意很短，未替换时前端会启动失败，便于发现问题。

## 3. 启动

### 方式 A：Container Station 图形界面

1. 打开 Container Station → 应用程序（Applications）→ 创建。
2. 应用名称填 `sentry`。
3. YAML 处粘贴**已替换密钥**的 `deploy/qnap/docker-compose.yml` 全文。
4. 创建并等待拉取镜像完成（首次约几百 MB）。

### 方式 B：SSH 命令行

把已替换密钥的 `docker-compose.yml` 放到 `/share/Container/sentry/`，然后：

```bash
cd /share/Container/sentry
sudo docker compose pull
sudo docker compose up -d
```

## 4. 访问

浏览器打开 `http://<NAS-IP>:15275`：

- 初始账号 `admin`
- 初始密码 `admin123!`，首次登录会强制改密。

QTS 防火墙需要放行 TCP `15275`。`12555` 是后端直连端口，只给前端代理用，不需要对外暴露，可在编排文件里删掉 `backend.ports` 那两行。

## 数据与备份

| NAS 目录 | 容器内 | 内容 |
| --- | --- | --- |
| `/share/Container/sentry/data` | `/app/data` | SQLite 数据库 |
| `/share/Container/sentry/config` | `/app/config` | 应用配置 |
| `/share/Apps/sentry` | `/app/output` | 录制产物（FLV / MP4 / 弹幕 / 封面） |
| `/share/Container/sentry/logs` | `/app/logs` | 运行日志 |

- `output`（`/share/Apps/sentry`）会持续增长，确认所在存储卷剩余空间足够（`df -h /share/Apps/sentry`），并留意系统默认的 30 天清理策略。
- 备份只需定期打包 `data` 与 `config`；`output` 按需备份。
- 升级：Container Station 里拉取新镜像后重建应用，或 SSH 执行 `sudo docker compose pull && sudo docker compose up -d`。

## 排查

- **首次启动前端反复重启**：后端首次启动要跑数据库迁移，等 10–30 秒即可；前端配置了 `restart: unless-stopped` 会自动恢复。`sudo docker ps` 看到 `sentry-backend` 为 `healthy`、`sentry-frontend` 为 `Up` 即正常。
- **拉取 ghcr.io 超时**：NAS 到 GitHub 的网络受限。给 NAS / Container Station 配代理，或在能联网的机器上 `docker pull` 后 `docker save` 成 tar，再用 Container Station 导入镜像。
- **端口冲突**：改映射左侧端口，例如 `"25275:80"`，同时放行防火墙。
- **ARM 机型**：不要用本编排，先改 `.github/workflows/docker-images.yml` 同时构建 `linux/amd64,linux/arm64`（后端 Dockerfile 已兼容 arm64 工具链），或联系维护者补 ARM 镜像。
