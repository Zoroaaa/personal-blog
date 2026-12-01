# 系统架构

Personal Blog 采用 Cloudflare 全栈：**单个 Worker（`blog`）同时承载 React SPA 静态资源与 Hono API**，同域部署；数据与基础设施由 D1 / KV / R2 / Durable Object / Cron 提供。

**版本**: v1.5.0
**更新日期**: 2026-12-01

---

## 整体架构

```
浏览器 / 爬虫
      │
      ▼
Cloudflare CDN（SSL、DDoS、缓存）
      │
      ▼
Worker: blog
  ├── 静态资源 frontend/dist（React SPA，路由级懒加载）
  ├── Hono API /api/*
  ├── SEO：/posts/* meta 注入、/sitemap.xml
  ├── Feed：/feed.xml、/feed.json
  ├── 媒体：/api/media/*（R2 私有桶代理）
  └── Cron */15 * * * *（定时发布 + 邮件汇总 + 每日清理）
      │
      ├── D1（业务数据）
      ├── KV（验证码、Token 黑名单、配置缓存）
      ├── R2（图片 / 附件）
      ├── Durable Object RateLimiter（原子限流）
      ├── Resend（邮件）
      └── GitHub OAuth（登录）
```

设计原则：

1. **同域单 Worker**：没有独立前端站点，API 与页面共用域名；生产不设置 `VITE_API_URL`。
2. **幂等数据库**：`database/*.sql` 全部可重复执行，`scripts/migrate.sh` 按固定顺序整套重放。
3. **约定优先**：统一响应、统一错误类、单一 API 客户端、语义化主题 token；能自动化的（typecheck、vitest、主题检查）不进文档靠人记。
4. **失败可降级**：首页聚合允许辅助数据局部失败；主数据（文章列表）失败才整页报错。

---

## 技术栈

### 前端

| 技术 | 版本 | 用途 |
|------|------|------|
| React | 18.2 | UI |
| TypeScript | 5.2 | 类型 |
| Vite | 7.3 | 构建 / dev server |
| Tailwind CSS | 3.4 | 样式（语义 token） |
| Zustand | 4.4 | auth / theme / notification |
| React Router | 6.21 | 路由 |
| react-markdown + remark-gfm | 9 / 4 | Markdown |
| highlight.js + lowlight | 11 / 3 | 代码高亮，按语言动态加载 |
| DOMPurify | 3.4 | HTML 消毒 |
| Vitest + jsdom + Testing Library | 5.1 | 单测 |

### 后端

| 技术 | 版本 | 用途 |
|------|------|------|
| Hono | 4.11 | HTTP 框架 |
| Workers | - | 运行时 |
| D1 | - | SQLite |
| KV | - | 短期缓存 / 黑名单 / 验证码 |
| R2 | - | 对象存储 |
| Durable Object | - | 限流计数器 |
| bcryptjs | 3.0 | 密码哈希（12 轮） |
| Resend | - | 邮件 |
| Vitest | 5.1 | 单测（Node 环境 + 手写 D1/DO stub） |

---

## 前端

### 目录

```
frontend/src/
├── pages/           # 路由级页面，全部 lazy()
│   ├── admin/SystemNotificationPage.tsx
│   └── ...
├── components/      # 通用组件 + home / post / post-editor / config 子目录
├── hooks/           # 数据编排（useHomeData、usePostDetail、useSiteConfig...）
├── stores/          # authStore、themeStore、notificationStore
├── utils/
│   ├── api.ts       # 唯一 API 客户端（Bearer、401 单飞刷新、统一解包）
│   ├── sanitizeHtml.ts
│   └── ...
└── App.tsx          # 路由 + 全局配置 + ErrorBoundary + ToastProvider
```

### 路由

| 路径 | 页面 |
|------|------|
| `/` | 首页 |
| `/archive` | 归档 |
| `/posts/:slug` | 文章详情 |
| `/search` | 搜索 |
| `/login` | 登录 / 注册 |
| `/admin`、`/admin/config`、`/admin/notifications` | 管理后台 |
| `/profile` | 个人中心 |
| `/reading-history` | 阅读历史 |
| `/account-settings` | 账号设置 |
| `/columns/:slug`、`/categories/:slug`、`/tags/:slug` | 专栏 / 分类 / 标签 |
| `/about` | 关于 |
| `/notifications`、`/notification-settings` | 通知中心 / 设置 |
| `/messages`、`/messages/new`、`/messages/:threadId` | 私信 |
| `*` | 404 |

### 状态与数据

- Zustand 只存客户端状态：`auth`（用户与会话）、`theme`（明暗/主色/字号）、`notification`（未读提示）。
- 服务端数据由 hooks 持有，不进全局 store；所有请求经 `utils/api.ts` 的 `apiRequest`。
- 401 处理区分 `TOKEN_EXPIRED`（静默刷新后重放）与其他未授权（回登录）。
- Markdown 渲染走 react-markdown；用户 HTML 必须经 `sanitizeHtml.ts`（DOMPurify）。

### 主题

颜色只使用语义 token（`bg-background`、`text-foreground`、`bg-card`、`border-border`、`bg-muted`、`text-muted-foreground`、`bg-primary` 等）。主色以 `--primary-rgb` 空格分隔通道配合 `rgb(var(--primary-rgb) / <alpha-value>)`，保证透明度修饰类可用。硬编码色由 `frontend/check-theme.sh` 拦截，例外行需标 `// THEME-OK`。详见 [THEME_GUIDE.md](../frontend/THEME_GUIDE.md)。

---

## 后端

### 目录

```
backend/src/
├── index.ts                 # 中间件、路由注册、onError、Cron、Feed/SEO/媒体
├── routes/                  # HTTP 入口：鉴权 → 校验 → service → 响应
│   ├── home.ts              # 首页聚合
│   ├── posts.ts             # 文章、搜索、互动、定时、阅读历史
│   ├── auth.ts              # 注册/登录/OAuth/Refresh/账号
│   ├── admin.ts             # 后台管理 + 导出
│   ├── ...
│   └── users/               # 通知设置、私信设置
├── services/                # 业务编排 + 大部分 SQL
│   ├── postService.ts
│   ├── configService.ts     # 配置读取 / feature 开关 / KV 缓存
│   ├── scheduleService.ts   # 定时发布
│   ├── feedService.ts       # RSS / JSON Feed
│   ├── seoService.ts        # sitemap / meta
│   ├── exportService.ts     # 管理端导出
│   ├── digestService.ts     # 邮件汇总
│   └── ...
├── repositories/            # 复杂查询（postRepository）
├── middleware/              # auth / rateLimit / requestLogger
├── durableObjects/          # RateLimiter
├── utils/                   # response / errors / jwt / cache / logger / validation ...
└── config/constants.ts      # 全局常量
```

### 请求流水线

```
env 校验 → 请求日志 → CORS → 全局限流（300 次/分钟/IP）
        → 路由级鉴权（requireAuth / requireAdmin）
        → 参数校验（utils/validation.ts）
        → service / repository
        → successResponse(...) 或抛 AppError
        → app.onError 统一映射状态码与 code
```

- `index.ts` 的 `app.onError` 是唯一错误出口；路由不手写错误状态码映射。
- 业务错误抛 `utils/errors.ts` 的 `AppError` 子类；service 结果对象由 `appErrorFromResult` 转换。
- 日志统一 `createModuleLogger('模块')`，不新增裸 `console.*`。

### 定时任务（Cron `*/15 * * * *`）

1. `ScheduleService.publishDue`：发布到期的定时文章；
2. `processDigestQueue`：处理 daily / weekly 邮件汇总到期项；
3. 每天 08:00 UTC 那次额外清理过期 Refresh Token 与 30 天前已发送的汇总队列项。

---

## 数据库

### 表清单（`database/schema-v1.1-base.sql` → `v1.3` → `v1.4` → `v1.5`）

共 23 张表（含 FTS5 虚拟表与 `schema_version`）：

| 表 | 用途 |
|----|------|
| `users` | 用户（`deleted_at` 软删） |
| `oauth_tokens` | OAuth 令牌 |
| `categories` / `tags` / `columns` | 分类 / 标签 / 专栏 |
| `posts` | 文章（内容、状态、置顶、密码、计数） |
| `posts_fts` | FTS5 全文索引（触发器维护） |
| `post_tags` | 文章-标签 |
| `comments` | 评论（嵌套、审核、软删） |
| `likes` | 文章 / 评论点赞 |
| `favorites` | 收藏 |
| `view_history` | 浏览事件 |
| `reading_history` | 阅读历史与进度 |
| `site_config` | 站点配置（含 `feature_*` 开关） |
| `notifications` | 系统公告与互动通知 |
| `notification_reads` | 系统公告逐用户已读回执 |
| `notification_settings` | 通知设置 |
| `messages` | 私信 |
| `message_settings` | 私信设置 |
| `email_digest_queue` | 邮件汇总队列 |
| `refresh_tokens` | Refresh Token（哈希存储、可撤销） |
| `post_schedules` | 定时发布（`post_id` 主键） |
| `schema_version` | 迁移版本记录 |

### 迁移

| 顺序 | 文件 | 内容 |
|------|------|------|
| 1 | `schema-v1.1-base.sql` | 基础表、触发器、FTS、配置种子 |
| 2 | `schema-v1.3-notification-messaging.sql` | 通知、通知设置、私信、汇总队列 |
| 3 | `schema-v1.4-refresh-tokens.sql` | Refresh Token |
| 4 | `schema-v1.5-scheduled-publish.sql` | `post_schedules` |

规则：

- 所有语句必须幂等（`IF NOT EXISTS` / `INSERT OR IGNORE` / `INSERT OR REPLACE`）；
- 新文件必须登记进 `scripts/migrate.sh`，顺序不可调换；
- 本地运行 `npm run migrate -- blog-db` 至少两遍验证可重放；远程迁移只由 CI 执行。

### 计数与软删

- `users.post_count` / `users.comment_count` 是**废弃死列**（无维护触发器），代码禁止读取；用户文章/评论数用子查询实时统计。
- `posts.comment_count` / `comments.reply_count` 由触发器维护，口径为 `status='approved' AND deleted_at IS NULL`。
- `posts.view_count` 唯一自增入口：文章详情读取成功后的 `waitUntil`；`/api/analytics/track` 只写 `view_history`。
- 公开文章出口统一经 `postService.buildPostVisibilityWhere`（文章与作者均未软删），列表与 `count` 同条件。

---

## 缓存

KV 只用于必要场景（额度有限），清单维护在 `utils/cache.ts` 文件头：

| Key | 用途 | TTL |
|-----|------|-----|
| `blacklist:{token}` | 登出后的 Token 黑名单 | 与 Refresh Token 一致（7 天） |
| `email_verify:{type}:{email}` | 邮箱验证码 | 600 秒 |
| `email_verify_rate:{email}` | 验证码发送频率 | 3600 秒 |
| `site_config:{key}` | 站点配置 / feature 开关 | 60 秒（写配置时主动失效） |

Feed、文章列表、热门文章等**不做 KV 缓存**，避免发文章后长时间不更新。缓存读写一律经 `safeGetCache` / `safePutCache` / `safeDeleteCache`，KV 未绑定时安全退化。

---

## 安全

| 措施 | 实现 |
|------|------|
| 密码 | bcrypt 12 轮 |
| Access Token | JWT，2 小时；`TOKEN_EXPIRED` 触发前端静默刷新 |
| Refresh Token | 7 天，哈希入库，可撤销；每日清理过期项 |
| 登出 | Access Token 进 KV 黑名单，Refresh Token 撤销 |
| GitHub OAuth | 一次性 `state`（KV，10 分钟），防登录 CSRF |
| 邮箱验证码 | 6 位，10 分钟；单码最多校验 5 次，超限作废；发送有频率限制 |
| 限流 | Durable Object `RateLimiter` 原子计数：全局 300 次/分钟/IP，登录/注册/验证码/评论/私信/上传/文章密码各有独立阈值 |
| 上传 | 扩展名 + 文件魔数校验；大小阈值来自 `site_config` |
| 文件访问 | `/api/media/*` 代理私有 R2；图片内联，其他附件强制下载，`nosniff` + `CSP: sandbox` |
| SQL | 全部参数化查询 |
| XSS | React 转义 + DOMPurify 消毒用户 HTML |
| 软删 | 查询统一过滤已删数据，避免从统计、搜索、Feed 漏出 |

`RateLimiter` 的类名、`[[migrations]] tag = "v1"`、`RATE_LIMITER` 绑定与 Cron 表达式上线后不可变更。

---

## 性能设计

- **路由级懒加载**：所有页面 `lazy()`，按访问加载 chunk。
- **高亮按需加载**：markdown 语法包按语言动态 import；无代码块文章不下载高亮器。
- **首屏请求聚合**：首页 `GET /api/home`（6 → 2 个请求，含配置）；文章页 `GET /api/posts/:slug/detail`（4 → 2 个）。
- **未读轮询合并**：私信与通知未读共用单一定时器，页面隐藏暂停，请求 single-flight 去重。
- **推荐查询**：热度 Top 20 后内存打散，移除 `ORDER BY RANDOM()`。
- **生产日志**：关闭 `hono/logger`，4xx/5xx 只记录最小定位字段。

---

## 测试与质量门禁

| 层级 | 内容 |
|------|------|
| 类型 | 双端 `tsc --noEmit` |
| 主题 | `frontend/check-theme.sh` 拦截硬编码色与主色替身渐变 |
| 后端单测 | `backend/src/**/__tests__`：utils、`postService` / `configService` / `scheduleService`、路由 401/404/403 与分页上限；D1/DO 用手写 stub |
| 前端单测 | `frontend/src/**/__tests__`：apiRequest 401 单飞、错误文案映射、sanitizeHtml、markdown 插件、主题 token、Toast / AsyncState |
| CI | `.github/workflows/deploy.yml`：双端 typecheck → 主题检查 → 后端 vitest → 生产 D1 迁移 → 部署钩子 |

前端 vitest 目前只在本地 `npm test` 运行，未加入 CI。项目仍无 E2E 与真实 D1 集成测试，接口联调需手动 smoke。

---

## 扩展约定

- 新路由文件必须在 `backend/src/index.ts` 注册；长业务与 SQL 下沉 `services` / `repositories`。
- 新响应结构必须走 `successResponse` / `errorResponse`，新错误必须用 `AppError` 子类。
- 新前端请求必须走 `utils/api.ts`，不要在组件里裸写 `fetch`。
- 新增颜色只能用语义 token；新增主题相关规则同步 `THEME_GUIDE.md`。
- 新增数据库文件必须更新 `scripts/migrate.sh`、本文档表清单与 `docs/API.md`（如涉及接口）。
