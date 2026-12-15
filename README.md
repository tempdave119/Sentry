# Sentry

Sentry 是面向抖音单平台的自动录播与弹幕值守工具：开播自动录制、自动转 MP4、直播实时预览（画面 + 弹幕同屏）、历史回放、分时段检测、Telegram / 邮件通知与按天清理，面向个人服务器 / NAS 24×7 运行，以 Docker + Web 交付。

## 当前状态

- 已完成：抖音单平台录制、弹幕采集、分时段检测、自动 MP4、30 天保留清理与回放保护、Telegram / 邮件通知。
- 已完成：Sentry 品牌、功能收口（导航/通知/设置/模板 UI/CLI/桌面/文档站清理）与平台插件化。
- 进行中：直播预览页与核心界面重做。
- 架构与路线见 [docs/sentry-architecture.md](docs/sentry-architecture.md)。

## 快速开始（Docker）

镜像由 GitHub Actions 构建并推送到 GHCR：

- `ghcr.io/tempdave119/sentry-backend:latest`
- `ghcr.io/tempdave119/sentry-frontend:latest`

服务器只需 Docker 与 Compose，无需源码和 Rust 工具链：

```bash
mkdir -p /opt/sentry && cd /opt/sentry

cat > .env <<EOF
API_PORT=12555
FRONTEND_PORT=15275
TZ=Asia/Shanghai
JWT_SECRET=$(openssl rand -hex 32)
SESSION_SECRET=$(openssl rand -hex 32)
EOF
chmod 600 .env
```

`docker-compose.yml` 使用两个 GHCR 镜像并挂载 `./data`、`./config`、`./output`、`./logs`；最小示例：

```yaml
name: sentry

services:
  backend:
    image: ghcr.io/tempdave119/sentry-backend:latest
    container_name: sentry-backend
    restart: unless-stopped
    ports:
      - "${API_PORT:-12555}:8080"
    volumes:
      - ./data:/app/data
      - ./config:/app/config
      - ./output:/app/output
      - ./logs:/app/logs
    environment:
      TZ: ${TZ:-Asia/Shanghai}
      RUST_LOG: ${RUST_LOG:-info}
      DATABASE_URL: sqlite:///app/data/rust-srec.db
      OUTPUT_DIR: /app/output
      API_PORT: "8080"
      API_BIND_ADDRESS: 0.0.0.0
      RUST_SREC_LOCALE: zh-CN
      JWT_SECRET: ${JWT_SECRET:?JWT_SECRET is required}
      JWT_ISSUER: sentry
      JWT_AUDIENCE: sentry-api
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:8080/api/health/live"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 10s

  frontend:
    image: ghcr.io/tempdave119/sentry-frontend:latest
    container_name: sentry-frontend
    restart: unless-stopped
    ports:
      - "${FRONTEND_PORT:-15275}:80"
    environment:
      TZ: ${TZ:-Asia/Shanghai}
      BACKEND_URL: http://backend:8080
      SESSION_SECRET: ${SESSION_SECRET:?SESSION_SECRET is required}
    depends_on:
      backend:
        condition: service_healthy

networks:
  default:
    name: sentry-network
```

启动：

```bash
docker compose pull
docker compose up -d
```

访问 `http://<服务器IP>:15275`：

- 初始账号：`admin`
- 初始密码：`admin123!`，首次登录会强制修改密码。

> `SESSION_SECRET` 必须至少 32 个字符；请使用 `.env` 保存密钥，不要用命令行短密钥覆盖。

## 使用方式

1. **主播**：添加抖音直播间 URL，启用后按检测计划自动值守并录制。
2. **分时段检测**：全局默认 + 房间级覆盖，格式如 `00:00-09:00=600, 09:00-13:00=300, 13:00-24:00=600`（单位秒，最低 60 秒）。
3. **录制与转 MP4**：直播结束自动转 MP4（保留源 FLV 可配置），产物进入历史回放。
4. **直播预览**：历史项目同款「画面 + 实时弹幕」预览页正在移植；当前播放器已具备基础弹幕能力。
5. **历史回放**：会话页按主播/时间查看输出并播放 MP4，弹幕 XML 可查看。
6. **通知**：通知页添加 Telegram / 邮件渠道，默认订阅开播、录制完成、下载错误、管道失败四类事件。
7. **存储清理**：默认保留 30 天，过期自动删除媒体文件；正在录制/回放的文件受保护。

## 本地开发

- 后端：`src/` 下 Rust workspace；`cargo test` / `cargo clippy`（详见 `src/rust-srec`）。
- 前端：`src/rust-srec/frontend`，`pnpm test`、`pnpm build`。
- 构建镜像：推送 `main` 触发 `.github/workflows/docker-images.yml`，或使用 `docker compose build`。
- 本地开发不要写真实凭据、token 或密钥进代码；`.env` 已忽略。

## 许可

Sentry 基于 rust-srec 的 MIT / Apache-2.0 许可代码演进；原始版权与许可文本保留在 `src/LICENSE-MIT`、`src/LICENSE-APACHE` 与 `src/NOTICE`。
