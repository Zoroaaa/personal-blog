# 快速开始

从克隆到本地跑起来的最短路径。生产部署见 [DEPLOYMENT.md](./DEPLOYMENT.md)。

**版本**: v1.5.0
**更新日期**: 2026-12-01

---

## 环境要求

| 软件 | 要求 |
|------|------|
| Node.js | 20+ |
| npm | 9+（项目是 npm workspaces，统一在仓库根安装） |
| Cloudflare 账号 | 本地开发只需 `wrangler login` |
| Git | 任意较新版本 |

第三方服务（均可选）：

- Resend：邮箱验证码、通知邮件、每日/每周汇总
- GitHub OAuth：GitHub 登录

---

## 1. 安装依赖

```bash
git clone https://github.com/Zoroaaa/personal-blog.git
cd personal-blog
npm ci
```

> 不要在 `frontend/` 或 `backend/` 单独安装依赖：唯一锁文件是仓库根的 `package-lock.json`，子目录安装会破坏 workspaces hoist。

---

## 2. 登录 Wrangler

```bash
npx wrangler login
```

---

## 3. 创建 Cloudflare 资源

首次部署或需要使用远程资源时：

```bash
npx wrangler d1 create blog-db
npx wrangler kv namespace create CACHE
npx wrangler r2 bucket create blog-storage
```

把返回的 `database_id` / KV `id` 填入 [backend/wrangler.toml](../backend/wrangler.toml)。本地 `wrangler dev` 默认使用本地模拟的 D1/KV/R2，不填远程 ID 也能开发。

---

## 4. 配置本地密钥

[backend/.env.example](../backend/.env.example) 是变量清单模板。实际值写入 `backend/.dev.vars`（已被 `.gitignore` 忽略）：

```ini
JWT_SECRET=至少32位随机串

# 以下均可选
POST_PASSWORD_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
RESEND_API_KEY=
ADMIN_EMAIL=you@example.com
```

生成 JWT 密钥：

```bash
openssl rand -base64 32
```

前端通常不需要环境变量：`vite.config.ts` 已把 `/api` 代理到 `http://localhost:8787`。仅在指向独立后端域名时才设置 `VITE_API_URL`。

---

## 5. 初始化数据库

```bash
npm run migrate -- blog-db
```

脚本按顺序幂等重放 `database/` 下的 schema（v1.1 → v1.3 → v1.4 → v1.5），可重复执行。验证：

```bash
npx wrangler d1 execute blog-db --config backend/wrangler.toml \
  --command="SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

---

## 6. 启动开发服务器

```bash
npm run dev:backend   # Worker API → http://localhost:8787
npm run dev           # 前端 Vite → http://localhost:5173
```

打开 `http://localhost:5173`，`/api/*` 会自动代理到 8787。

---

## 7. 设置管理员

项目**不预置默认管理员**，也不会把第一个注册用户设为管理员。

- **生产**：在注册**之前**配置 Secret `ADMIN_EMAIL`（逗号分隔、不区分大小写）。该邮箱验证通过后注册即为 `admin`。需要 `RESEND_API_KEY` 才能完成邮箱验证。
- **本地**（无邮件服务）：注册普通账号后改库提权，然后**退出并重新登录**：

```bash
npx wrangler d1 execute blog-db --config backend/wrangler.toml \
  --command="UPDATE users SET role='admin' WHERE email='you@example.com'"
```

访问 `/admin` 验证。

---

## 8. 常用开发命令

```bash
npm run typecheck --workspace=backend
npm run typecheck --workspace=frontend
npm run test --workspace=backend
npm run test --workspace=frontend
npm test                      # 双端 typecheck + 主题检查 + 双端 vitest
npm run build                 # 前端构建 → frontend/dist
cd frontend && bash check-theme.sh
```

单文件测试（在对应 workspace 目录下）：

```bash
npx vitest run src/utils/__tests__/validation.test.ts
```

---

## 9. 功能验证清单

- [ ] 首页文章列表、分类/专栏/标签筛选
- [ ] 文章详情：目录、上下篇、相关推荐、阅读进度
- [ ] Markdown 与代码高亮（无代码块时不加载高亮器）
- [ ] 注册/登录、GitHub 登录（如配置）
- [ ] 点赞、收藏、阅读历史（单条删除 / 一键清空）
- [ ] 评论（嵌套 5 层）、@提及
- [ ] 通知中心、免打扰、私信
- [ ] 管理后台：文章 CRUD、定时发布、评论审核、用户管理、配置、数据导出
- [ ] 主题：亮/暗、跟随系统、主色、字号
- [ ] `/feed.xml`、`/feed.json`、`/sitemap.xml`
- [ ] 密码保护文章：`POST /api/posts/:id/verify-password` 解锁

---

## 常见问题

### 数据库迁移失败

- 确认在仓库根执行，脚本默认读取 `backend/wrangler.toml`；
- 确认 `database/` 下四个 schema 文件都在，且 `scripts/migrate.sh` 的执行列表未被改动；
- 本地库名与命令参数一致（示例为 `blog-db`）。

### 图片上传失败

```bash
npx wrangler r2 bucket list
```

确认 `backend/wrangler.toml` 的 `bucket_name` 与实际桶一致；本地开发确认 R2 绑定已加载。

### 邮件发送失败

1. 确认 `RESEND_API_KEY` 已配置；
2. 生产环境 Resend 需验证发件域名；
3. 确认 `FRONTEND_URL` 正确（邮件链接由它拼接）。

### GitHub 登录失败

- OAuth App 的 **Authorization callback URL** 指向博客前端的 `/login`（不是 `/api/auth/github/callback`）；
- 检查 `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`；
- 回调流程为前端先取 `/api/auth/github/state`，再用 `code + state` POST `/api/auth/github`。

### 前端请求 404 / 跨域

- 本地确认 `npm run dev:backend` 已启动，Vite 代理指向 8787；
- 生产同域部署，**不要**设置 `VITE_API_URL`；
- 深链刷新返回 JSON 404 时，检查 `backend/wrangler.toml` 的 `not_found_handling` 与 `compatibility_flags`。

### 主题设置不生效

清除站点 localStorage 后重试；改 UI 颜色后运行 `bash check-theme.sh`，硬编码色会被拦截。

### 定时发布没有生效

- 只有 `draft` 文章能设置定时，且 `publishAt` 至少晚于当前时间 1 分钟；
- Cron 每 15 分钟检查一次，本地 `wrangler dev` 不会自动触发 Cron，可在管理后台手动发布验证；
- 生产用 `npx wrangler tail --config backend/wrangler.toml` 观察 scheduled 日志。

---

## 下一步

- [API 文档](./API.md)
- [架构说明](./ARCHITECTURE.md)
- [部署指南](./DEPLOYMENT.md)
