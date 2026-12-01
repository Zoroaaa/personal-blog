# v1.5.0 发布说明

**版本号**: v1.5.0
**发布日期**: 2026-12-01

**变更范围**: `d02376d..0df07e2`（48 个提交，v1.4.0 之后全部改动）
**数据库变更**: `schema-v1.4-refresh-tokens.sql`、`schema-v1.5-scheduled-publish.sql`（均为幂等增量表）

本版本是一次跨度较大的综合升级：完成单 Worker 同域部署与发布链路收口，补齐鉴权/限流/数据一致性短板，重做首屏性能与移动端体验，并新增 RSS、定时发布、数据导出、双端测试等能力。

---

## 重点关注

- **单 Worker 同域部署**：API 与 `frontend/dist` 由同一个 Worker 提供，落地一键部署按钮与唯一 CI 发布链路。
- **安全闭环**：Durable Object 原子限流、GitHub OAuth state、验证码防爆破、Token 撤销、上传白名单、开放重定向与存储型 XSS 修复、移除默认管理员。
- **登录会话升级**：Refresh Token 静默刷新，改密/重置/删号后撤销全部旧会话。
- **性能大幅收敛**：路由级懒加载；AdminPage 632KB→约 130KB，HomePage 161KB→41KB；首页与文章页请求数减半。
- **阅读体验补齐**：阅读进度、返回顶部、面包屑、搜索历史/高亮、目录折叠、图片灯箱、归档时间线、字号/行距、评论排序与折叠。
- **内容生产闭环**：RSS/JSON Feed、定时发布、管理端 JSON 导出、阅读历史单条删除/一键清空。

---

## 新增

### 内容与订阅

- **RSS 2.0 / JSON Feed 1.1**：`GET /feed.xml`、`GET /feed.json`，最近 20 篇公开文章，受 `feature_rss` 开关控制；页脚新增「RSS 订阅」入口，开关关闭时不渲染。
- **定时发布**：新增 `post_schedules` 表与 `/api/posts/:id/schedule` 查询/设置/取消接口；Cron 每 15 分钟扫描到期项并自动发布。仅草稿可设置，手动改状态或删除文章会清除定时记录。
- **管理端数据导出**：`GET /api/admin/export?type=posts|comments|all` 输出 JSON 附件；`all` 含用户（不含密码哈希）与站点配置，单表超过 10000 行标记 `truncated`。
- **阅读历史管理**：支持删除单条、一键清空，以及浏览器本机的「不再记录阅读历史」开关。
- **首页聚合接口**：`GET /api/home` 一次返回文章列表、分类、专栏、标签、热门与分页；辅助数据局部失败时返回空数组并标记 `degraded`。
- **文章详情聚合接口**：`GET /api/posts/:slug/detail` 一次返回正文、上下篇、推荐与评论数。

### 账号与会话

- **Refresh Token**：Access Token 2 小时、Refresh Token 7 天；前端 401 遇到 `TOKEN_EXPIRED` 时静默刷新并重放请求，刷新请求 single-flight。
- **Token 撤销**：修改密码、重置密码、删除账号时撤销该用户全部 Refresh Token，并把当前 Access Token 加入 KV 黑名单。
- **管理员引导**：移除默认管理员种子，改为 `ADMIN_EMAIL` 邮箱验证通过后注册即管理员；已存在账号不会被自动提权。

### 阅读与交互

- 阅读进度条、返回顶部、全站面包屑。
- 搜索页重写：页内搜索框、localStorage 搜索历史、关键词高亮、无结果时热门兜底。
- 首页排序（最新/最热/最多点赞）并与 URL 同步。
- 文章目录移动端折叠 + scroll spy。
- 分享本地化：微信二维码、微博，海外平台收进「更多」。
- 正文图片点击放大灯箱。
- 归档时间线（前端按月分组已有文章）。
- 阅读字号/行距设置。
- 评论最新/最热排序、深层回复折叠、根评论分页与「加载更多」。
- 收藏/点赞列表分页。
- 代码块复制按钮带「已复制/失败」态与 `execCommand` 降级；正文标签可点击进入分类/标签页。
- 统一空态/错误态/加载态组件；移动端导航调整，首页热门默认收起。
- 补齐 Tailwind `xs/lt` 断点，修复移动端列数失灵。

### 工程能力

- **双端 vitest**：后端 Node 环境 + 手写 D1/DO stub；前端 jsdom + Testing Library。
- **主题门禁**：`check-theme.sh` 扩展「主色替身渐变」规则，接入 `npm test` 与 CI；新增主色 token 契约测试。
- **AGENTS.md**：新增 AI coding agent 协作规范（命令、边界、硬约束、验证矩阵）。

---

## 安全与数据正确性

### 安全

- **限流改为 Durable Object 原子计数**：新增全局限流（300 次/分钟/IP）与登录、注册、验证码、评论、私信、上传、文章密码等独立阈值，替代 KV 非原子计数。
- **GitHub OAuth**：服务端签发一次性 `state`（KV nonce），回调消费后作废，堵登录 CSRF。
- **验证码防爆破**：单个验证码最多校验 5 次，超限作废；发送失败不再静默返回成功。
- **路由限流补接线**：`reset-password`、`refresh`、`verify-password`、`like`、`track` 等此前只在常量里定义的阈值正式生效。
- **存储型 XSS**：评论渲染接入 DOMPurify 白名单净化。
- **上传白名单**：移除 `text/html`、`text/javascript`、`text/css`，防止公开 R2 域直出可执行内容；保留扩展名与文件魔数校验。
- **开放重定向**：登录后的 `?redirect=` 统一经 `safeRedirectPath` 白名单化。
- **日志泄露**：删除登录处理器中会把响应（含 Token）打到控制台的调试日志。
- **邮件注入**：通知/汇总模板对用户内容做 HTML 转义，链接 href 做协议白名单。
- **部署守卫**：`guard-deploy.sh` 阻止把根 `wrangler.toml` 的占位资源 ID 部署到生产。
- **依赖清理**：审计修复并移除零引用的 eslint/@typescript-eslint 链，消除 minimatch 高危链。

### 数据正确性

- 修复 `notification_reads` 表从未创建但被 13 处 SQL 引用的问题，系统公告已读状态恢复；在 v1.3 schema 中幂等补表与索引。
- 修复 `view_history.referrer` 列不存在导致单篇分析 500 与埋点静默失败，废弃该无消费维度。
- `posts.view_count` 收敛为单一自增入口（详情页 `waitUntil`）；`/api/analytics/track` 只记浏览事件。
- 公开文章出口统一 `buildPostVisibilityWhere`，补齐相邻/推荐/热榜/收藏/历史/管理列表/FTS 曾漏掉的作者软删过滤。
- `users.post_count` / `comment_count` 废弃死列停止读取，用户文章/评论数改为子查询实时统计。
- 评论计数触发器补审核状态流转增减，软删仅 `approved` 才减，修复删除双减。
- 点赞与文章标签写入改用 `db.batch` 原子化。
- 修复 `deletePost` 因附件 key 丢 `files/` 前缀而删错对象。
- 删除未实现占位接口 `POST /api/config/:key/reset`；删除孤儿组件与 24 个零引用 service 函数。
- 删除账号三重复端点收敛为 `DELETE /api/auth/account`。

---

## 性能与 SEO

- **路由级代码分割**：所有页面 `lazy()`，页面代码移出首屏 bundle。
- **依赖瘦身**：`mammoth` / `jszip` 改为动态 import（仅导入 docx 时加载）；移除 `framer-motion`（轮播改 CSS 动画）。
  - AdminPage 632KB → 约 130KB
  - HomePage 161KB → 41KB
  - markdown 共享 chunk 340KB → 250KB（gzip 103KB → 77KB）
- **高亮按需加载**：弃用静态打包 lowlight 全集的 `rehype-highlight`，自建轻量插件只注册 15 种常用语言；后续进一步改为按语言动态 import，无代码块文章不加载高亮器。
- **请求聚合**：首页 6 → 2 个请求，文章页 4 → 2 个请求；首页辅助数据可局部降级。
- **未读轮询合并**：私信与通知未读共用单一定时器，页面隐藏暂停，请求 single-flight。
- **推荐查询**：移除 `ORDER BY RANDOM()`，改为热度 Top 20 后内存打散。
- **配置缓存**：新增 `configService`，feature 开关/配置读取带 KV TTL 缓存。
- **群发批量化**：批量读取用户设置 + `db.batch`（50/批），实时邮件 `waitUntil` 异步发送并限制并发 5。
- **外部调用超时**：Resend / GitHub 请求增加 10 秒超时，区分超时、网络错误与业务错误。
- **SEO**：`/posts/:slug` 由 Worker 出壳前注入 OG/canonical/article meta（不依赖 JS）；密码文章自动 `noindex`；新增 `/sitemap.xml` 与默认分享图；`run_worker_first` 让 API、文章页、sitemap、Feed 优先进 Worker。
- 生产关闭 `hono/logger`，4xx/5xx 只记录最小定位字段；裸 `console.*` 从 114 处收敛到 0，统一 `createModuleLogger`。

---

## 部署与基础设施

- **前后端合并为单个 Worker**：`/api/*` 与 `frontend/dist` 同域，删除独立前端站点配置与 `_redirects`。
- **唯一发布链路**：GitHub Actions 执行双端 typecheck → 主题检查 → 后端 vitest → 生产 D1 迁移 → Workers Builds 部署钩子；任一失败不部署。
- **CI 使用 `npm ci`** 并自动执行生产库迁移；补 deploy 守卫与迁移幂等重放。
- **Deploy to Cloudflare 按钮**：根 `wrangler.toml` 作为占位模板，`backend/wrangler.toml` 仍是线上真实配置。
- **Cron 收敛**：daily/weekly 定时任务合并为 `*/15 * * * *` 单触发器；修复 `scheduled` 未挂到 default export 导致 Cron 不触发。
- **自定义域名**：同步部署脚本、环境变量与文档。
- 迁移顺序固定为 v1.1 → v1.3 → v1.4 → v1.5，全部幂等可重放。

---

## 重构

- 路由层收敛为「鉴权 → 校验 → service → 统一响应」，业务与 SQL 下沉 services。
- 新增 `repositories/postRepository.ts`，消除列表投影与标签装配重复。
- 统一响应与错误：路由不再手写 `errorResponse` / 状态码映射；业务失败统一抛 `AppError`，由 `onError` 输出 `code` 与用户文案；新增 `TokenExpiredError`，删除 `includes('expired')` 字符串匹配。
- 前端拆分：`EnhancedPostEditor` 拆为编排层 + 业务 hooks + 展示子组件；`PostPage` / `HomePage` / `ConfigPage` 拆为页面编排 + hooks + 组件。
- 通知接口从 8 个裸 `fetch` 并回 `apiRequest`，获得 401 静默刷新；管理后台评论/用户列表补分页。
- 文章数据访问层与类型定义对齐 schema，清理前后端映射漂移。

---

## 修复

- 密码文章验证成功后仍停留在密码输入页。
- 评论点赞/删除因 KV `expirationTtl` 小于 60 秒导致 500。
- 已点赞评论未展示红心激活状态。
- 线上通知接口因请求基址错误 404。
- `rehypeHighlightPlugin` 以 transformer 形态注册导致文章页渲染崩溃（改为 attacher 形态）。
- `--primary-rgb` 逗号分隔导致 `hover:bg-primary/90`、`disabled:bg-primary/60` 等透明度类失效、按钮变透明。
- 管理端群发通知漏传 `env`，邮件选项从未生效；`/send` 响应新增 `skippedCount`。
- 私信「收件人不存在/陌生人限制」被错压成 400。
- `SplitPreview` 与配置页 early return 导致的 Hooks 顺序违规。
- 失效的 jest/eslint 脚本与空转的根 `test`，改为真实 typecheck/vitest 门禁。
- 页脚、分享按钮、主题色与关于页细节修正。

---

## 测试与质量

- 后端 vitest：utils、`postService` / `configService` / `scheduleService`、路由 401/404/403、分页上限、Feed/导出等契约；当前 105 用例。
- 前端 vitest：apiRequest 401 单飞、错误文案映射、sanitizeHtml、markdown 高亮、主题 token、阅读历史偏好、Toast/AsyncState；当前 35 用例。
- `npm test` = 双端 typecheck + 主题检查 + 双端 vitest。
- CI 门禁：双端 typecheck + 主题检查 + 后端 vitest → 生产迁移 → 部署钩子；前端 vitest 目前仅在本地运行。
- 仍无 E2E 与真实 D1 集成测试，接口联调需手动 smoke。

---

## 文档

- 重写 `README.md`、`docs/API.md`、`docs/ARCHITECTURE.md`、`docs/QUICKSTART.md`，校准到 v1.5.0 的实际命令、目录、接口与表结构。
- `docs/DEPLOYMENT.md` 按单 Worker、部署钩子与 `run_worker_first` 重写，并补充 Feed/sitemap 验证与 CI 门禁顺序。
- `AGENTS.md` 新增协作规范并持续更新命令、迁移顺序、cron 语义、测试覆盖与文档规范。
- 修正 v1.2.0 / v1.3.0 历史变更记录中的重复条目。
- 删除已完成且现状描述失效的一次性方案文档 `docs/UPGRADE_PLAN.md`、`docs/OPTIMIZATION_PLAN_v2.md`：已完成项由代码与本 changelog 覆盖，未完成风险收敛到 `AGENTS.md` 第 8、10 节。

---

## 升级说明

1. 拉取代码后运行迁移（幂等重放，v1.4 新增 `refresh_tokens`，v1.5 新增 `post_schedules`）：

   ```bash
   npm run migrate -- blog-db
   # 生产由 CI 执行；手动远程迁移需显式 --remote
   ```

2. 重新构建并部署前端：

   ```bash
   npm run deploy:manual
   ```

3. 生产环境配置 `ADMIN_EMAIL`（注册前）与 `JWT_SECRET`；如需 RSS，确认 `feature_rss` 未被关闭。

## 兼容性

- 数据库：新增 `refresh_tokens`、`post_schedules`，补建 `notification_reads`；无破坏性删列（`view_history.referrer` 仅在代码层废弃）。
- API：新增接口；删除未实现的 `/api/config/:key/reset`；删除账号统一为 `DELETE /api/auth/account`；既有接口路径与响应结构保持。
- 运行时：Node 20+、Cloudflare Workers；`compatibility_date` 保持 `2024-01-01`。
