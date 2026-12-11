# Personal Blog

一个基于 Cloudflare 全栈技术构建的现代化个人博客系统：单个 Worker 同时托管 React SPA 与 Hono API，数据落在 D1 / KV / R2，定时任务与限流分别由 Cron 与 Durable Object 承担。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)
[![Version](https://img.shields.io/badge/version-1.5.0-green.svg)](https://github.com/Zoroaaa/personal-blog)
[![Cloudflare](https://img.shields.io/badge/Cloudflare-Workers-orange.svg)](https://workers.cloudflare.com/)

---

## 🔗 快速访问

| 资源类型 | 链接 | 备注 |
|---------|------|------|
| 📖 项目文档 | 👉 [zread](https://zread.ai/Zoroaaa/personal-blog) | 详细的项目说明和使用指南 |
| 🚀 在线体验 | 👉 [https://blog.wort.uk](https://blog.wort.uk) | 体验完整功能 |

## 效果图

<img width="1920" height="869" alt="image" src="https://github.com/user-attachments/assets/a6fc5062-d7e5-42e6-92cd-a3cf7dbae454" />
<img width="1920" height="869" alt="image" src="https://github.com/user-attachments/assets/e0dd9ccd-a209-43fe-a6e4-fa23d1e0434d" />
<img width="1920" height="869" alt="image" src="https://github.com/user-attachments/assets/dc0539fd-104c-4cc8-bd62-73b45f0ba475" />

---

## 项目概述

适合技术博主和内容创作者的个人博客：Markdown 写作、代码高亮、评论互动、用户系统、通知与私信、管理后台、SEO 与 RSS。

### 核心特性

- **现代化技术栈**：React 18 + TypeScript + Vite 7 + Tailwind CSS 3 + Zustand + Hono 4
- **单 Worker 同域部署**：前端静态资源（`frontend/dist`）与 `/api/*` 在同一个 Worker，无独立前端站点
- **内容管理**：文章、专栏、分类、标签、评论；置顶、上下篇、相关推荐、密码保护、软删除
- **用户系统**：邮箱注册/登录、邮箱验证码、密码重置、GitHub OAuth、Refresh Token
- **互动功能**：点赞、收藏、阅读历史（单条删除/一键清空/本机不再记录）、嵌套评论与 @提及；评论审核开关（待审核内容不公开、不计数、不通知）
- **搜索**：D1 FTS5 全文检索，支持中英文关键词
- **通知与私信**：站内通知中心、免打扰、每日/每周邮件汇总、私信会话与撤回
- **定时发布**：草稿可设置发布时间，Cron 每 15 分钟检查并自动发布
- **订阅与 SEO**：`/feed.xml`、`/feed.json`、`/sitemap.xml`，Worker 侧注入文章页 OG/meta
- **数据导出**：管理员导出 JSON 备份（文章 / 评论 / 全量）
- **主题系统**：亮/暗色、跟随系统、自定义主色、字体大小；颜色只允许语义 token
- **管理后台**：内容审核、用户管理、系统配置、系统通知、数据分析
- **质量门禁**：双端 `tsc --noEmit`、双端 vitest、主题检查脚本

---

## 技术架构

### 前端

| 技术 | 版本 | 用途 |
|------|------|------|
| React | 18.2 | UI 框架 |
| TypeScript | 5.2 | 类型安全 |
| Vite | 7.3 | 构建与开发服务器 |
| Tailwind CSS | 3.4 | 样式（语义 token） |
| Zustand | 4.4 | 客户端状态 |
| React Router | 6.21 | 路由（路由级懒加载） |
| react-markdown | 9.0 | Markdown 渲染 |
| highlight.js / lowlight | 11 / 3 | 代码高亮（按语言动态加载） |
| Vitest + jsdom + Testing Library | 5.1 | 单元测试 |

### 后端

| 技术 | 版本 | 用途 |
|------|------|------|
| Hono | 4.11 | Web 框架 |
| Cloudflare Workers | - | 运行时 |
| Cloudflare D1 | - | SQLite 数据库 |
| Cloudflare KV | - | 验证码、Token 黑名单、配置缓存 |
| Cloudflare R2 | - | 图片与附件存储 |
| Durable Object (`RateLimiter`) | - | 原子限流 |
| bcryptjs | 3.0 | 密码哈希 |
| Resend | - | 邮件发送 |

部署架构、请求链路与数据模型见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)。

---

## 快速开始

### 环境要求

- Node.js 20+
- npm 9+（本项目是 npm workspaces，**统一在仓库根安装依赖**）
- Cloudflare 账号（本地开发只需 Wrangler 登录）

### 1. 克隆并安装依赖

```bash
git clone https://github.com/Zoroaaa/personal-blog.git
cd personal-blog
npm ci
```

> 不要在 `frontend/` 或 `backend/` 里单独 `npm install`：会破坏 workspaces hoist，出现重复依赖。

### 2. 准备 Cloudflare 资源（首次）

```bash
wrangler login
wrangler d1 create blog-db          # 把返回的 database_id 填入 backend/wrangler.toml
wrangler kv namespace create CACHE  # 把返回的 id 填入 backend/wrangler.toml
wrangler r2 bucket create blog-storage
```

本地开发可先使用 `backend/wrangler.toml` 中已有的本地绑定；资源 ID 只在远程访问时必需。

### 3. 配置本地密钥

参考 [backend/.env.example](./backend/.env.example) 的变量清单，把实际值写入 `backend/.dev.vars`（已被 `.gitignore` 忽略）：

```ini
JWT_SECRET=至少32位随机串
# 可选
POST_PASSWORD_SECRET=
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
RESEND_API_KEY=
ADMIN_EMAIL=you@example.com
```

### 4. 初始化数据库

```bash
npm run migrate -- blog-db
```

脚本会按固定顺序幂等重放 `database/schema-v1.1-base.sql` → `v1.3` → `v1.4` → `v1.5`，可重复执行。

### 5. 启动开发服务器

```bash
npm run dev:backend   # Worker API，:8787
npm run dev           # 前端 Vite，:5173，/api 代理到 :8787
```

### 6. 设置管理员

项目不预置默认管理员。生产环境在注册**之前**配置 Secret `ADMIN_EMAIL`，该邮箱验证通过后注册即为 `admin`；本地无邮件服务时用 SQL 提权并重新登录：

```bash
wrangler d1 execute blog-db --config backend/wrangler.toml \
  --command="UPDATE users SET role='admin' WHERE email='you@example.com'"
```

完整步骤见 [docs/QUICKSTART.md](./docs/QUICKSTART.md) 与 [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md#管理员账号)。

---

## 常用命令

```bash
npm run dev                               # 前端 :5173（/api 代理到 :8787）
npm run dev:backend                       # 后端 wrangler dev :8787
npm run typecheck --workspace=backend     # 后端 tsc --noEmit
npm run typecheck --workspace=frontend    # 前端 tsc --noEmit
npm run test --workspace=backend          # 后端 vitest
npm run test --workspace=frontend         # 前端 vitest（jsdom）
npm test                                  # 双端 typecheck + 主题检查 + 双端 vitest
npm run build                             # 前端构建 → frontend/dist
npm run migrate -- blog-db                # 本地 D1 幂等迁移
cd frontend && bash check-theme.sh        # 主题合规检查
```

发布动作（`npm run deploy`、`--remote` 迁移、`wrangler deploy`）只由 CI 或维护者执行。

---

## 项目结构

```
personal-blog/
├── backend/                  # Hono API + Worker 入口
│   ├── src/
│   │   ├── index.ts          # 中间件、路由注册、全局错误映射、Cron
│   │   ├── routes/           # HTTP 入口（鉴权 → 校验 → service → 响应）
│   │   ├── services/         # 业务编排与 SQL
│   │   ├── repositories/     # 复杂查询
│   │   ├── middleware/       # auth / rateLimit / requestLogger
│   │   ├── durableObjects/   # RateLimiter
│   │   ├── utils/            # response / errors / cache / jwt / logger ...
│   │   └── config/           # 全局常量
│   └── wrangler.toml         # 线上实际配置（D1/KV/R2/DO/Cron/静态资源）
├── frontend/                 # React SPA
│   ├── src/
│   │   ├── pages/            # 路由级页面（懒加载）
│   │   ├── components/       # 可复用组件
│   │   ├── hooks/            # 数据编排
│   │   ├── stores/           # auth / theme / notification
│   │   └── utils/api.ts      # 唯一 API 客户端
│   ├── THEME_GUIDE.md        # 主题 token 规范
│   └── check-theme.sh        # 主题门禁
├── database/                 # 幂等重放的 schema（v1.1 → v1.3 → v1.4 → v1.5）
├── scripts/                  # migrate.sh / init.sh / guard-deploy.sh
├── docs/                     # 文档中心：README.md 索引 + API / 架构 / 部署 / 快速开始 / changelog
├── wrangler.toml             # 仅供 Deploy to Cloudflare 按钮读取
└── package.json              # workspaces 与根脚本
```

---

## API 与订阅

- REST API 基础路径：`/api`，统一响应 `{ success, data|error, message?, code?, timestamp }`
- 首页聚合：`GET /api/home`
- 文章详情聚合：`GET /api/posts/:slug/detail`
- RSS / JSON Feed：`GET /feed.xml`、`GET /feed.json`（受 `feature_rss` 开关控制）
- 站点地图：`GET /sitemap.xml`

完整接口、参数与错误码见 [docs/API.md](./docs/API.md)。

---

## 部署

本项目支持两种方式：

- **Deploy to Cloudflare 按钮**：读取根目录 `wrangler.toml` 创建新站点，由 Workers Builds 自行构建部署。
- **已有站点**：`backend/wrangler.toml` 是线上真实配置。push 到 `main` 后由 GitHub Actions 执行「双端 typecheck + 主题检查 + 后端 vitest → 生产 D1 迁移 → 调用 Workers Builds 部署钩子」，push 本身不触发自动部署。

手动应急部署必须构建前端后再上传：

```bash
npm run deploy:manual
```

详见 [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)。

---

## 文档

完整文档索引见 [docs/README.md](./docs/README.md)（按定位汇总，文档随代码实时更新）。常用直达：

| 文档 | 定位 |
|------|------|
| [docs/QUICKSTART.md](./docs/QUICKSTART.md) | 本地从零跑起来与首个管理员 |
| [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) | 架构、目录、数据模型、缓存与安全 |
| [docs/API.md](./docs/API.md) | 接口清单与请求/响应约定 |
| [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) | Cloudflare 资源、CI、域名与排障 |
| [docs/changelog/](./docs/changelog/) | 按版本记录的更新日志 |
| [AGENTS.md](./AGENTS.md) | 协作规范（命令、边界、硬约束） |

---

## 贡献

欢迎 Issue 与 Pull Request。提交前请至少运行：

```bash
npm test
npm run build
```

提交信息使用 Conventional Commits（中文描述），一个提交只解决一个问题。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。

---

**版本**: v1.5.0 | **更新日期**: 2026-12-01
