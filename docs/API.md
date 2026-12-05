# API 文档

Personal Blog 的 HTTP 接口参考。基础路径 `/api`；订阅源、站点地图与文章页 meta 注入由 Worker 直接输出，不带 `/api` 前缀。

**版本**: v1.5.0
**更新日期**: 2026-12-01

---

## 目录

- [通用约定](#通用约定)
- [认证](#认证)
- [文章](#文章)
- [首页聚合](#首页聚合)
- [评论](#评论)
- [分类与标签](#分类与标签)
- [专栏](#专栏)
- [用户](#用户)
- [通知](#通知)
- [私信](#私信)
- [管理后台](#管理后台)
- [站点配置](#站点配置)
- [上传](#上传)
- [统计](#统计)
- [订阅源 / SEO（非 /api）](#订阅源--seo非-api)

---

## 通用约定

### 请求

- `Content-Type: application/json`；上传接口为 `multipart/form-data`
- 认证：`Authorization: Bearer <access_token>`
- 密码保护文章解锁后，后续请求可带 `X-Post-Token: <post_token>`

### 响应

成功：

```json
{
  "success": true,
  "data": {},
  "message": "可选提示",
  "timestamp": "2026-12-01T00:00:00.000Z"
}
```

失败（由 `app.onError` 统一输出）：

```json
{
  "success": false,
  "error": "英文错误标识",
  "message": "面向用户的中文提示",
  "code": "VALIDATION_ERROR",
  "timestamp": "2026-12-01T00:00:00.000Z"
}
```

> `error` 是内部错误标识，前端展示请用 `code` 映射文案；不要把 `error` / 堆栈直接展示给用户。

### 错误码

| code | HTTP | 说明 |
|------|------|------|
| `UNAUTHORIZED` | 401 | 未登录或凭证无效 |
| `TOKEN_EXPIRED` | 401 | Access Token 过期，前端走静默刷新 |
| `FORBIDDEN` | 403 | 无权限 |
| `NOT_FOUND` | 404 | 资源不存在 |
| `VALIDATION_ERROR` | 400 | 参数校验失败 |
| `CONFLICT` | 409 | 唯一约束或状态冲突 |
| `RATE_LIMIT_EXCEEDED` | 429 | 触发限流 |
| `INTERNAL_ERROR` | 500 | 服务端错误 |
| `SERVICE_UNAVAILABLE` | 503 | 依赖不可用 |

### 分页

列表接口返回：

```json
{
  "pagination": { "page": 1, "limit": 10, "total": 42, "totalPages": 5 }
}
```

文章列表 `limit` 会被限制在 1–50（`POST_CONSTANTS.MAX_PAGE_SIZE`）。部分接口沿用 `{ posts, total, pagination }` 或 `{ items, pagination }`，以各接口说明为准。

---

## 认证

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| POST | `/api/auth/send-verification-code` | 否 | 发送邮箱验证码；`{ email, type }`，`type` 为 `register` / `reset_password` |
| POST | `/api/auth/reset-password` | 否 | 重置密码；`{ email, verificationCode, newPassword }` |
| POST | `/api/auth/register` | 否 | 注册；`{ username, email, password, displayName?, emailVerificationCode? }` |
| POST | `/api/auth/login` | 否 | 登录；`{ email, password }`，返回 `user` / `token` / `refreshToken` / `expiresIn` |
| GET | `/api/auth/github/state` | 否 | 下发一次性 OAuth `state`（5 分钟 10 次限流） |
| POST | `/api/auth/github` | 否 | GitHub 回调换取登录；`{ code, state }` |
| POST | `/api/auth/refresh` | 否 | 用 Refresh Token 换新 Access Token |
| POST | `/api/auth/logout` | 是 | 撤销当前 Token / Refresh Token |
| GET | `/api/auth/me` | 是 | 当前用户信息 |
| PUT | `/api/auth/profile` | 是 | 更新用户名、头像、简介等资料 |
| PUT | `/api/auth/password` | 是 | 修改密码；`{ currentPassword, newPassword }` |
| DELETE | `/api/auth/account` | 是 | 删除账号（软删）；需密码 / 邮箱验证码与确认字段 |

管理员不预置。`ADMIN_EMAIL` 指定的邮箱**验证通过后注册**才是 `admin`；已存在账号不会被自动提权。

---

## 文章

### 公开列表与详情

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/posts` | 否 | 已发布文章列表 |
| GET | `/api/posts/:slug` | 可选 | 文章详情（`X-Post-Token` 可解锁密码文章） |
| GET | `/api/posts/:slug/detail` | 可选 | 详情聚合：正文 + 相邻 + 推荐 + 评论数 |
| GET | `/api/posts/search` | 否 | 搜索；`q`、`page`、`limit`、`category`、`tag`、`sort`、`order`、`use_fts` |
| GET | `/api/posts/hot/list` | 否 | 热门文章；`limit` 默认 10 |
| GET | `/api/posts/:id/adjacent` | 否 | 上下篇：`{ prevPost, nextPost }` |
| GET | `/api/posts/:id/recommended` | 否 | 相关推荐；`{ posts }`，`limit` 默认 5 |
| GET | `/api/posts/:id/mentionable-users` | 否 | 可 @ 用户列表 |
| POST | `/api/posts/:id/verify-password` | 否 | 校验文章密码；成功返回 `{ verified, token, post }` |

`GET /api/posts` 查询参数：`page`、`limit`、`category`（slug）、`tag`（slug）、`author`（用户名）、`search`、`sortBy`（`published_at` / `view_count` / `like_count` / `comment_count`）、`order`（`asc` / `desc`）。

`GET /api/posts/:slug/detail` 响应：

```json
{
  "success": true,
  "data": {
    "post": { "id": 1, "title": "标题", "slug": "slug", "content": "Markdown", "comment_count": 5 },
    "adjacent": { "prevPost": { "id": 2, "title": "上一篇", "slug": "prev" }, "nextPost": null },
    "recommended": [{ "id": 3, "title": "推荐", "slug": "rec" }],
    "commentCount": 5
  }
}
```

- 详情页与 `GET /api/posts/:slug` 是 `view_count` 的唯一自增入口（`waitUntil`，每次成功读取 +1）。
- 密码文章在未解锁时只返回摘要，`adjacent` / `recommended` 为空，且不返回正文。
- 推荐为「按热度取 Top 20 后内存打散」，不使用 `ORDER BY RANDOM()`。

### 创作、定时与删除

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/posts/admin` | 管理员 | 后台列表；`page`、`limit`、`status`（draft/published/archived）、`keyword` |
| GET | `/api/posts/trash` | 管理员 | 回收站已软删文章列表 |
| GET | `/api/posts/admin/:id` | 登录 | 后台单篇（作者本人或管理员） |
| POST | `/api/posts` | 登录 | 创建文章，返回 `{ id, slug }`（201） |
| PUT | `/api/posts/:id` | 登录 | 更新文章（作者本人或管理员） |
| DELETE | `/api/posts/:id` | 管理员 | 软删除文章（移入回收站，保留 R2 附件以便恢复） |
| POST | `/api/posts/:id/restore` | 管理员 | 从回收站恢复已软删文章 |
| GET | `/api/posts/:id/revisions` | 登录 | 获取文章历史版本快照（作者本人或管理员，最多 20 条） |
| POST | `/api/posts/:id/revisions/:revisionId/restore` | 登录 | 恢复文章到指定历史版本 |
| GET | `/api/posts/:id/schedule` | 登录 | 查询定时发布：`{ scheduledPublishAt }` |
| PUT | `/api/posts/:id/schedule` | 登录 | 设置定时；`{ publishAt: "ISO 时间" }` |
| DELETE | `/api/posts/:id/schedule` | 登录 | 取消定时 |

定时发布规则：

- 仅 `draft` 文章可设置；`publishAt` 至少晚于当前时间 1 分钟；
- 重复设置覆盖原记录（`post_schedules.post_id` 为主键）；
- Cron 每 15 分钟扫描到期项，改为 `published`，`published_at` 取预定时间；
- 文章被改为非草稿或删除时，定时记录同步清除。

### 互动与阅读数据

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| POST | `/api/posts/:id/like` | 登录 | 点赞/取消点赞（toggle），返回 `{ liked, likeCount }` |
| POST | `/api/posts/:id/favorite` | 登录 | 收藏/取消收藏（toggle），返回 `{ favorited }` |
| POST | `/api/posts/:id/reading-progress` | 登录 | 记录进度；`{ readDurationSeconds, readPercentage }` |
| GET | `/api/posts/reading-history` | 登录 | 阅读历史：`{ items, pagination }` |
| DELETE | `/api/posts/reading-history/:id` | 登录 | 删除单条；不属于当前用户也返回 404 |
| DELETE | `/api/posts/reading-history` | 登录 | 清空；返回 `{ deleted }` |
| GET | `/api/posts/favorites` | 登录 | 收藏列表：`{ posts, total, pagination }` |
| GET | `/api/posts/likes` | 登录 | 点赞列表：`{ posts, total, pagination }` |

> 阅读历史的「不再记录」开关是浏览器本地偏好，不调用接口。

---

## 首页聚合

### `GET /api/home`

一次返回首页首屏需要的文章列表与筛选元数据，替代原来的 5 个独立请求。翻页/筛选仍走 `GET /api/posts`。

查询参数与 `GET /api/posts` 一致（`page`、`limit`、`category`、`tag`、`author`、`sortBy`、`order`）。

```json
{
  "success": true,
  "data": {
    "posts": [],
    "pagination": { "page": 1, "limit": 10, "total": 0, "totalPages": 0 },
    "categories": [],
    "columns": [],
    "tags": [],
    "hotPosts": [],
    "degraded": []
  }
}
```

- 文章列表失败 → 500，整页重试。
- 分类/专栏/标签/热门任一失败 → 该项返回空数组，并在 `degraded` 中标记（`categories` / `columns` / `tags` / `hotPosts`），文章流照常展示。

---

## 评论

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/comments` | 可选 | 评论列表；`postId`、`userId`、`page`、`limit`、`includeReplies` |
| POST | `/api/comments` | 登录 | 发表评论（1 分钟 5 条限流）；`{ postId, content, parentId?, replyToUserId? }` |
| DELETE | `/api/comments/:id` | 登录 | 删除评论（作者本人或管理员） |
| POST | `/api/comments/:id/like` | 登录 | 评论点赞 |

评论最多 5 层嵌套；`posts.comment_count` 由数据库触发器按 `approved AND deleted_at IS NULL` 维护。

发表评论响应包含审核状态：

```json
{
  "success": true,
  "data": { "id": 12, "status": "pending" },
  "message": "评论已提交，审核通过后展示"
}
```

- 站点配置 `comment_approval_required=true` 时新评论入库为 `pending`，不进入公开列表、不计入评论数、不发送回复/提及通知；
- 管理员在后台把状态改为 `approved` 后补计数并补发通知；
- 未开启审核时直接 `approved` 并立即通知。

---

## 分类与标签

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/categories` | 否 | 分类列表：`{ categories }` |
| GET | `/api/categories/:slug` | 否 | 分类详情 |
| GET | `/api/categories/:slug/posts` | 否 | 分类下文章 |
| POST | `/api/categories` | 管理员 | 创建分类 |
| PUT | `/api/categories/:id` | 管理员 | 更新分类 |
| DELETE | `/api/categories/:id` | 管理员 | 删除分类 |
| GET | `/api/categories/tags` | 否 | 标签列表：`{ tags }` |
| GET | `/api/categories/tags/:slug` | 否 | 标签详情 |
| GET | `/api/categories/tags/:slug/posts` | 否 | 标签下文章 |
| POST | `/api/categories/tags` | 管理员 | 创建标签 |
| PUT | `/api/categories/tags/:id` | 管理员 | 更新标签 |
| DELETE | `/api/categories/tags/:id` | 管理员 | 删除标签 |

> 标签挂在分类路由下（`/api/categories/tags`），没有独立的 `/api/tags`。

---

## 专栏

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/columns` | 否 | 专栏列表 |
| GET | `/api/columns/:slug` | 否 | 专栏详情 |
| GET | `/api/columns/:slug/posts` | 否 | 专栏下文章 |
| POST | `/api/columns` | 管理员 | 创建专栏 |
| PUT | `/api/columns/:id` | 管理员 | 更新专栏 |
| DELETE | `/api/columns/:id` | 管理员 | 删除专栏 |
| POST | `/api/columns/:id/refresh-stats` | 管理员 | 重算专栏统计 |

---

## 用户

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/users/search` | 否 | 按用户名查找；`username` |
| GET | `/api/users/:id` | 否 | 公开资料 |
| GET | `/api/users/:id/posts` | 否 | 该用户的公开文章 |

当前用户的收藏/点赞/评论走 `/api/posts/favorites`、`/api/posts/likes`、`/api/users/:id` 等既有接口；账号设置走 `/api/auth/*`。

---

## 通知

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/notifications` | 登录 | 通知列表；`type`、`isRead`、`page`、`limit` |
| GET | `/api/notifications/unread-count` | 登录 | 未读数 |
| GET | `/api/notifications/unread` | 登录 | 未读通知 |
| PUT | `/api/notifications/:id/read` | 登录 | 标记单条已读 |
| PUT | `/api/notifications/read-all` | 登录 | 全部已读 |
| DELETE | `/api/notifications/:id` | 登录 | 删除通知 |
| GET | `/api/notifications/carousel` | 否 | 首页轮播公告 |
| GET | `/api/users/notification-settings` | 登录 | 通知设置 |
| PUT | `/api/users/notification-settings` | 登录 | 更新通知设置（细粒度开关、免打扰时段、邮件汇总频率） |
| POST | `/api/admin/notifications/send` | 管理员 | 发送系统通知 |
| GET | `/api/admin/notifications/list` | 管理员 | 系统通知列表 |
| GET/POST | `/api/admin/notifications/system-notifications` | 管理员 | 查询 / 创建系统通知 |
| PUT/DELETE | `/api/admin/notifications/system-notifications/:id` | 管理员 | 更新 / 删除系统通知 |

---

## 私信

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| POST | `/api/messages` | 登录 | 发送；`{ recipientId, content?, subject?, replyToId?, messageType?, attachment*? }` |
| GET | `/api/messages/inbox` | 登录 | 收件箱 |
| GET | `/api/messages/outbox` | 登录 | 发件箱 |
| GET | `/api/messages/threads` | 登录 | 会话列表 |
| GET | `/api/messages/thread/:threadId` | 登录 | 会话消息 |
| GET | `/api/messages/:id` | 登录 | 单条消息 |
| PATCH | `/api/messages/:id/read` | 登录 | 单条已读 |
| PATCH | `/api/messages/threads/:threadId/read` | 登录 | 会话已读 |
| POST | `/api/messages/:id/recall` | 登录 | 撤回 |
| POST | `/api/messages/:id/resend` | 登录 | 重发 |
| GET | `/api/messages/unread/count` | 登录 | 未读消息数 |
| GET | `/api/messages/thread-id/:userId` | 登录 | 查找/创建与指定用户的会话 |
| GET | `/api/users/message-settings` | 登录 | 私信设置 |
| PUT | `/api/users/message-settings` | 登录 | 更新私信设置（陌生人限制等） |

发送私信有 1 分钟级限流；陌生人限制、收件人不存在、给自己发分别返回 403 / 404 / 400。

---

## 管理后台

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/admin/comments` | 评论列表（审核） |
| PUT | `/api/admin/comments/:id/status` | 审核评论 |
| DELETE | `/api/admin/comments/:id` | 删除评论 |
| GET | `/api/admin/users` | 用户列表 |
| PUT | `/api/admin/users/:id/status` | 修改用户状态 |
| PUT | `/api/admin/users/:id/role` | 修改角色 |
| DELETE | `/api/admin/users/:id` | 删除用户 |
| GET | `/api/admin/settings` | 系统设置 |
| GET | `/api/admin/export?type=posts\|comments\|all` | 导出 JSON 附件 |

导出说明：

- 响应头 `Content-Disposition: attachment`，文件名 `blog-export-<type>-<日期>.json`
- `posts`：文章 + 关联（`post_tags`、分类、标签、专栏）
- `comments`：全部评论（含软删，便于恢复）
- `all`：以上全部 + 用户（不含密码哈希）+ `site_config`
- 单表最多 10000 行，超出时顶层 `truncated: true`

---

## 站点配置

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/config` | 否 | 公开配置（站点名、主题、社交链接、`feature_*` 开关、页脚等） |
| GET | `/api/config/admin` | 管理员 | 全部配置，按分类分组 |
| PUT | `/api/config/:key` | 管理员 | 更新单个配置（写入后失效 KV 配置缓存） |
| PUT | `/api/config` | 管理员 | 批量更新配置 |

公开配置键见 `backend/src/routes/config.ts` 的 `PUBLIC_CONFIG_KEYS`。`feature_*` 不存在时默认开启；`feature_rss` 同时控制 `/feed.xml` 与 `/feed.json`；`comment_approval_required` 控制评论审核提示；`max_comment_length` 与 `posts_per_page` 同时下发给前端。`allow_html_comments` 已移除（评论始终按纯文本消毒）。

---

## 上传

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| POST | `/api/upload` | 登录 | 上传图片（`multipart/form-data`，字段 `file`） |
| POST | `/api/upload/file` | 登录 | 上传普通文件 |
| GET | `/api/upload/list` | 管理员 | 分页列出 R2 存储对象（支持 `prefix`/`cursor`/`limit`） |
| GET | `/api/upload/:filename` | 登录 | 获取文件信息（支持 `files/...` 多段路径） |
| DELETE | `/api/upload/:filename` | 登录 | 删除文件（支持 `files/...` 多段路径；无属主元数据仅限管理员） |
| GET | `/api/upload/limits/public` | 否 | 公开上传限制（类型、大小） |

上传会校验扩展名与文件魔数；公开访问统一走 `/api/media/*`，图片内联，其他附件强制 `Content-Disposition: attachment` 并带 `nosniff` 与沙箱 CSP。

---

## 统计

| 方法 | 路径 | 认证 | 说明 |
|------|------|------|------|
| GET | `/api/analytics` | 管理员 | 总览；`range=7d\|30d\|90d` |
| GET | `/api/analytics/stats` | 管理员 | 统计明细 |
| GET | `/api/analytics/hot-posts` | 否 | 热门文章（按浏览量） |
| GET | `/api/analytics/post/:id` | 管理员 | 单篇统计 |
| GET | `/api/analytics/users` | 管理员 | 用户统计 |
| POST | `/api/analytics/track` | 可选 | 记录浏览事件（只写 `view_history`，不自增 `view_count`） |

---

## 订阅源 / SEO（非 /api）

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/feed.xml` | RSS 2.0，最近 20 篇公开文章；`feature_rss` 关闭时 404 |
| GET | `/feed.json` | JSON Feed 1.1，同数据源；`feature_rss` 关闭时 404 |
| GET | `/sitemap.xml` | 站点地图（首页、归档、关于、分类/标签/专栏及公开文章） |
| GET | `/robots.txt` | 爬虫规则与 Sitemap 声明 |
| GET | `/posts/:slug` | Worker 读取文章 meta 后注入 SPA 壳 `<head>` |

`/feed.xml`、`/feed.json`、`/sitemap.xml`、`/posts/*` 在 `backend/wrangler.toml` 的 `run_worker_first` 中优先进入 Worker。Feed 不写 KV 缓存，`Cache-Control: public, max-age=600`。
