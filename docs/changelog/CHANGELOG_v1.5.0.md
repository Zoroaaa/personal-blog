# v1.5.0 发布说明

**版本号**: v1.5.0
**发布日期**: 2026-12-01
**数据库变更**: 新增 `post_schedules` 表（`database/schema-v1.5-scheduled-publish.sql`）

本版本聚焦「内容生产闭环」与「首屏性能」：新增 RSS / JSON Feed、定时发布、管理端数据导出、阅读历史管理；首页与文章页请求数减半；错误响应与前端文案统一；建立双端 vitest 地基。

---

## 新增

- **订阅源**：`GET /feed.xml`（RSS 2.0）与 `GET /feed.json`（JSON Feed 1.1），最近 20 篇公开文章，受 `feature_rss` 开关控制；页脚增加「RSS 订阅」入口，开关关闭时不渲染。
- **定时发布**：新增 `post_schedules` 表与 `/api/posts/:id/schedule` 的查询/设置/取消接口；Cron 每 15 分钟扫描到期项并自动发布。仅草稿可设置，手动改状态或删除文章会清除定时记录。
- **数据导出**：`GET /api/admin/export?type=posts|comments|all`，输出 JSON 附件；`all` 含用户（不含密码哈希）与站点配置，超过 10000 行时标记 `truncated`。
- **阅读历史管理**：支持删除单条（`DELETE /api/posts/reading-history/:id`）、一键清空（`DELETE /api/posts/reading-history`），前端提供「不再记录阅读历史」本机开关。
- **首页聚合接口**：`GET /api/home` 一次返回文章列表、分类、专栏、标签、热门与分页；辅助数据局部失败时返回空数组并标记 `degraded`，文章流不受影响。
- **文章详情聚合接口**：`GET /api/posts/:slug/detail` 一次返回正文、上下篇、推荐与评论数。
- **双端测试地基**：前端引入 vitest + jsdom + Testing Library；后端补齐 `postService` / `configService` / `scheduleService`、路由 401/404/403 与分页上限等契约测试。
- **主题 token 契约测试**：锁定 `--primary-rgb` 空格分隔格式与语义 token。

## 变更

- **首屏请求收敛**：首页 6 → 2 个请求，文章页 4 → 2 个请求；翻页/筛选仍走列表接口。
- **高亮按需加载**：markdown 语法包按语言动态 import，无代码块文章不下载高亮器。
- **未读轮询合并**：私信与通知未读共用单一定时器，页面隐藏暂停，请求 single-flight 去重。
- **推荐查询**：移除 `ORDER BY RANDOM()`，改为按热度取 Top 20 后在内存中打散。
- **错误响应统一**：路由不再手写 `errorResponse` / 状态码映射，业务失败统一抛 `AppError`，由 `index.ts` 的 `onError` 输出 `code` 与用户文案；前端按 `code` 映射中文提示。
- **配置加载失败显性化**：无本地缓存且配置请求失败时显示顶部提示条并支持重试，不再静默回落默认配置。
- **生产日志收敛**：关闭 `hono/logger`，4xx/5xx 仅记录最小定位字段。
- **页脚**：新增 RSS 订阅入口。

## 修复

- **主色透明度失效**：`--primary-rgb` 由逗号分隔改为空格分隔，修复 `hover:bg-primary/90`、`disabled:bg-primary/60` 等透明度类计算失败导致按钮变透明/白字不可见；同步清理 `index.css` 中重复的 primary 覆盖。
- **Rehype 高亮插件崩溃**：`rehypeHighlightPlugin` 改为 attacher 形态，修复文章页渲染崩溃。
- **错误状态码被压成 500**：业务错误（404/403/400）经 `appErrorFromResult` 保留真实状态码。
- **分页 `total` 虚高**：后台文章列表的列表与 count 共用同一过滤条件（含 status/keyword 与作者软删）。
- **热门文章 limit 无上限**：统一限制到 `POST_CONSTANTS.MAX_PAGE_SIZE`（50）。

## 测试

- `npm test` 现在执行：双端 typecheck → 主题检查 → 后端 vitest → 前端 vitest。
- CI（`deploy.yml`）新增主题检查，并在迁移前运行后端 vitest；前端 vitest 目前只在本地运行。

## 文档

- 重写 `README.md`、`docs/API.md`、`docs/ARCHITECTURE.md`、`docs/QUICKSTART.md`，校准到 v1.5.0 的实际命令、目录、接口与表结构。
- `docs/DEPLOYMENT.md` 补充 run_worker_first、Feed/站点地图验证与发布门禁步骤。
- `AGENTS.md` 更新版本、迁移顺序、cron 语义、测试覆盖描述，并新增文档规范。
- 删除已完成且描述已失效的一次性方案文档 `docs/UPGRADE_PLAN.md`、`docs/OPTIMIZATION_PLAN_v2.md`：其已完成项已由代码与本 changelog 覆盖，未完成风险已收敛到 `AGENTS.md` 第 8、10 节。

---

## 升级说明

1. 拉取代码后运行迁移（幂等重放，新增 `post_schedules`）：

   ```bash
   npm run migrate -- blog-db
   # 生产由 CI 执行；手动远程迁移需显式 --remote
   ```

2. 前端重新构建并部署：

   ```bash
   npm run deploy:manual
   ```

3. 如需启用 RSS，确认站点配置 `feature_rss` 未被关闭（不存在时默认开启）。

## 兼容性

- 数据库：新增表，无破坏性变更。
- API：新增接口；既有接口响应结构与路径未变。
- 运行时：Node 20+、Cloudflare Workers；`compatibility_date` 保持 `2024-01-01`。
