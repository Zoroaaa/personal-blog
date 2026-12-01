# personal-blog 全局功能审计与优化方案 v2

> 2026-12-01 · 依据：全仓代码阅读 + `npm run build` 实测 + 单测清点
> 前置：[UPGRADE_PLAN.md](./UPGRADE_PLAN.md)（v1，W0-W4 已完成）已覆盖的安全闭环、计数收敛、bundle 三刀、Worker SEO、错误处理统一等**不再重复**。本方案只写 v1 之后仍然成立、且尚未被规划的问题。

---

## 0. 实测基线

| 维度 | 现状（本次实测） |
| --- | --- |
| 后端 | 15 个路由模块、21 个 service；`backend/src/index.ts` 统一挂载 |
| 前端 | 21 个页面、~90 个组件/hook；路由级 `lazy()` 已做（`App.tsx:29-49`） |
| 单测 | 6 个文件 62 用例：`utils` 5 个文件 + `emailVerificationService` 1 个；**routes/services/repositories 覆盖为 0** |
| 前端测试 | **0**，`frontend/package.json` 无 test 脚本、无 vitest/jsdom/RTL；无 eslint |
| 构建产物 | `index` 406KB(102KB gzip)、`github-dark` 251KB(77KB gzip)、`PostPage` 87KB(30KB gzip)、`AdminPage` 130KB(30KB gzip)、`jszip` 97KB(30KB gzip) |
| 文章页成本 | 首屏需 `index` + `PostPage` + `github-dark` ≈ 744KB raw / **209KB gzip**，再叠加 4 个 API 请求（`github-dark` chunk 实为 16 个 highlight.js 语法包，CSS 主题本身仅 1KB） |
| 数据库 | 20+ 表、FTS5（默认 tokenizer）、软删 + 触发器维护计数，索引覆盖较好 |

---

## 1. 审计结论（4 条，先回答「为什么」）

1. **功能不缺，缺「闭环」**：`feature_rss` 开关在 schema、`config.ts`、前端 `SiteConfig` 里都存在，但后端没有 `/feed` 端点（全仓 grep 仅有开关）；`feature_*` 开关只有 comments/like/search 真正被消费，分享/注册/RSS 是「点了没用」的假开关。
2. **体验短板集中在失败路径**：`AsyncState` 三态组件只有 3 个页面在用（`PostList/SearchPage/ArchivePage`），其余页面各写一套；`Toast` 虽已接入 15+ 页面，但 hooks 层（`useHomeData`/`usePostDetail`/`useSiteConfig`/`useMessageUnread`）仍用 `console.error` 吞错，用户看到空白或英文。
3. **性能剩余大头是「串行 + 重复」而不是包大小**：文章页必须先拿正文再拿 3 个附属请求；首页挂载即发 6 个请求；未读消息在 `useMessageUnread.ts:56` 和 `NotificationBadge.tsx:36` 两处各自轮询。
4. **质量门禁只护住了 utils**：62 个用例全是纯函数，`PostService`/`CommentService` 的可见性、分页、缓存失效零测试；前端任何改动靠人肉验证。「测试绿」不能推出「接口正确」，这也是本方案把测试体系单列一章的原因。

---

## 2. 功能优化（修现有缺陷，不动架构）

| # | 问题 | 证据 | 做法 | 优先级 |
| --- | --- | --- | --- | --- |
| 2.1 | 错误信息是英文，直接显示给中文用户 | `routes/posts.ts:61`、`routes/posts.ts:85` 等绝大多数路由返回英文 `message`（仅少数如限流提示是中文）；`api.ts:139` 直接 `new Error(data.error \|\| data.message)`；`PostList.tsx:53` 原样渲染 | 见第 7 章「错误链路」 | P0 |
| 2.2 | 管理后台文章列表无法筛选，文章多了找不到 | `api.ts:444-453` 只接受 `page/limit`；`postService.ts:291-307` 固定 `ORDER BY created_at DESC`，无 status/keyword 条件 | 后端 `getAdminPostList` 增加 `status/keyword/category` 可选条件（复用列表查询的 WHERE 拼接），前端加筛选条 | P0 |
| 2.3 | 热门文章接口 limit 无上限 | `routes/posts.ts:490` 直接 `parseInt(limit)`；`postService.ts:1557` 原样 `LIMIT ?` | 路由层 `Math.min(MAX_PAGE_SIZE, ...)`，与其它列表一致 | P0 |
| 2.4 | 推荐文章用 `ORDER BY RANDOM()` | `postService.ts:1520`（专栏候选）、同函数标签分支 | 改为按 `view_count*1 + like_count*3` 取 Top N 后前端打散，或 `RANDOM()` 前先用索引过滤出 20 条再随机 | P1 |
| 2.5 | 首页分类/专栏/标签加载失败静默 | `useHomeData.ts:70-72 / 84-86 / 98-100` 只有 `console.error`，筛选栏直接空着 | 失败时保留上次结果并给一次 toast（可关闭），不要静默 | P1 |
| 2.6 | 站点配置加载失败静默回落默认配置 | `useSiteConfig.ts:357-378` 失败后用 `DEFAULT_CONFIG`（站点名变成「我的博客」、主色变回蓝色） | 已有 localStorage 缓存则用缓存；无缓存时显示骨架并给提示，不要假装成功 | P0 |
| 2.7 | 文章不存在时错误文案混杂 | `usePostDetail.ts:81` `throw new Error(response.error || '文章不存在')` | 按 404/403/500 分流：404 走「文章不存在」空态页，而不是红色「加载失败」 | P1 |
| 2.8 | 中文搜索退化为 3 列 `LIKE` | `postService.ts:435-436` 检测到中文就 `LIKE`，`posts_fts` 用默认 tokenizer 不切中文 | 短期：接受现状但加「结果可能不精确」说明并保留排序；中期见 4.4 | P2 |
| 2.9 | 分页查询复制 4 份（v1 遗留） | `postService.ts:181-274`、`291-315` 等 | 抽 `buildListQuery` helper，顺带统一 count 条件 | P2 |

---

## 3. 功能增强（已有功能做深）

| # | 能力 | 现状 | 增强点 |
| --- | --- | --- | --- |
| 3.1 | 搜索 | 已有关键词高亮（`highlight.tsx`）、历史记录、空结果兜底（`SearchPage.tsx:252-322`） | 命中正文时返回「上下文片段」（现在 `SearchPage.tsx:353` 只显示 summary，关键词在正文里会出现「明明命中却看不出为什么」）；中文查询时提示「语义为模糊匹配」 |
| 3.2 | 文章详情 | 正文 + 目录 + 阅读进度 + 推荐/相邻（4 个请求） | 合并为 `GET /posts/:slug/detail` 一次返回 adjacent+recommended+commentCount，见 6.2 |
| 3.3 | 通知 | 轮询 30s，双通道 | 合并为单一轮询；`document.hidden` 时暂停；数字变化才触发重渲染 |
| 3.4 | 私信 | 撤回/重发/免打扰/附件已有 | 会话内搜索、按未读筛选；`messageService` 的列表已有分页 |
| 3.5 | 阅读历史 | 只有列表（`ReadingHistoryPage`） | 单条删除 + 一键清空 + 「不记录阅读历史」开关（后端已有 `reading_history` 表，加 DELETE 端点即可） |
| 3.6 | 管理后台 | 7 个 tab（文章/分类/标签/专栏/评论/用户/分析） | 评论审核加「批量通过/拒绝」；用户列表加邮箱/状态筛选；操作后局部刷新而非整页重拉 |
| 3.7 | 编辑器 | 自动保存、草稿、导入 docx、SEO 助手 | 发布前检查清单（标题长度/封面/摘要/标签缺失提示）；保存冲突提示（多标签页同一篇） |
| 3.8 | 邮件汇总 | `digestService` 已有每日/每周 | 邮件内加「一键退订」链接（当前后端无 unsubscribe 路由，只有设置页），降低投诉率 |

---

## 4. 新功能建议（按 ROI 排序）

| # | 功能 | 为什么值得做 | 成本 |
| --- | --- | --- | --- |
| 4.1 | **RSS / Atom + JSON Feed** | `feature_rss` 开关已存在但无端点，属于「承诺未兑现」；`SeoService` 已有 sitemap 生成可复用；个人博客的核心分发渠道 | 低：新增 `routes/feed.ts` + `SeoService.buildRssXml`，注册到 `index.ts`，`<head>` 加 `<link rel="alternate">` |
| 4.2 | **定时发布** | `posts.status` 有 CHECK 约束只允许 draft/published/archived（`schema-v1.1-base.sql:170`），cron 已每 15 分钟跑一次可复用 | 中：新建 `schema-v1.5-scheduled-publish.sql`，建独立表 `post_schedules(post_id PK, publish_at)`（避免 `ALTER ADD COLUMN` 不可幂等），cron 扫描到期项后改 `status='published'` |
| 4.3 | **数据导出 / 备份** | 当前文章、评论、图片全在 D1/R2，无导出入口；个人博客最怕「迁移/误删」 | 中：`GET /api/admin/export?type=posts\|comments\|all` 返回 JSON/Markdown zip，R2 存临时对象 |
| 4.4 | **中文检索升级** | 现为 `LIKE '%词%'`（`postService.ts:461-463`），数据量大后全表扫描 | 高：写入时用 `Intl.Segmenter` 预分词写入独立 FTS 表（不换主表），查询走该表 |
| 4.5 | **文章版本历史** | 编辑器有自动保存，但覆盖式更新，误删无回滚 | 中：`post_revisions` 表 + 更新前快照，管理端可 diff/回滚 |
| 4.6 | **访问统计细化** | `view_history` 已存 `ip_address`（`schema-v1.1-base.sql:328-337`）可算 UV，但无来源字段；raw IP 落库也有隐私成本 | 低-中：新表或新列存 `referrer` + `ip_hash`，analytics 页加来源 Top N |
| 4.7 | **图片处理** | 上传原图直出，文章页大图拖慢 LCP | 中：Workers 侧 `fetch` 图片 + `?w=` 生成缩放（或接 Cloudflare Images），先做懒加载与尺寸 |

> 排序理由：4.1/4.2/4.3 都是「已有基础设施上补一个端点」，能立刻兑现配置承诺；4.4/4.5 才需要新表与新写入路径，放后面。

---

## 5. 前端 UI 优化

| # | 问题 | 证据 | 做法 |
| --- | --- | --- | --- |
| 5.1 | 三态组件覆盖率低 | 仅 3 个页面引用 `AsyncState`（`PostList.tsx:8`、`SearchPage.tsx:22`、`ArchivePage.tsx:16`）；后台表格、消息页、通知页各自手写 loading | 统一到 `LoadingState/ErrorState/EmptyState`，先改 6 个高频页 |
| 5.2 | 文章详情无骨架屏 | `PostPage.tsx:83-92` 加载时只有一个 spinner | 正文骨架（标题/段落条）+ 侧栏骨架，减少布局跳动 |
| 5.3 | 错误态样式不一致 | `PostPage.tsx:94-108` 手写红色错误块，与列表页 `ErrorState` 两套视觉 | 统一用 `ErrorState`，并给它补可选 `secondaryAction`（返回首页/刷新） |
| 5.4 | 表单错误不可定位 | 编辑器只在顶部给一条错误（`EnhancedPostEditor.tsx:203-220`） | 字段级错误 + 聚焦第一个错误字段 |
| 5.5 | hooks 层错误用户无感知 | `Toast` 已用于 15+ 页面，但 `useHomeData.ts:70-145`、`usePostDetail.ts:106-119`、`useMessageUnread.ts:25-27` 仍只 `console.error` | 数据层错误统一走回调上报给页面，由页面决定 toast 还是空态；成功操作补 toast |
| 5.6 | 无障碍零散 | `Toast` 已有 `role="alert"`（`Toast.tsx:160`），但 `LoadingState` 无 `aria-live`，大量纯图标按钮无 `aria-label` | 加载/空态补 `role="status"`；图标按钮补 `aria-label`；焦点可见环统一 |
| 5.7 | 正文图片无尺寸 | Markdown `img` 组件未设宽高（`PostContent.tsx` 渲染链路） | 渲染时给 `loading="lazy"` + `decoding="async"`，容器 `aspect-ratio` 兜底 CLS |
| 5.8 | 移动端操作条拥挤 | `PostActionsBar` 与底部导航在小屏叠加 | 小屏改为吸底一行 + 次要操作收进「更多」 |

---

## 6. 运行流畅度优化

### 6.1 前端

| # | 问题 | 证据 | 做法 |
| --- | --- | --- | --- |
| 6.1.1 | 文章页 209KB gzip JS | 构建实测：`index` 102KB + `PostPage` 30KB + `github-dark` 77KB。后者是 `markdownPlugins.ts:10-24` 静态注册的 16 个 highlight.js 语法包（CSS 主题只有 1KB） | 语言包改为「基础 6 种静态 + 其余按语言动态 import」；或降级为不高亮的纯代码块，文章页可少下 70KB+ |
| 6.1.2 | 首页一次挂 6 个请求 | `useHomeData.ts:151-170`：config→posts/categories/columns/tags/hot | 合并 `GET /api/home`（列表 + 分类 + 专栏 + 标签 + 热门）一次返回；或至少并发化并加 60s 内存缓存 |
| 6.1.3 | 文章页串行请求 | `usePostDetail.ts:91-95` 先正文，`:122-127` 再 adjacent+recommended；评论另起 | `/posts/:slug/detail` 一次返回正文+相邻+推荐+评论数（评论列表仍分页独立） |
| 6.1.4 | 未读轮询双份 | `useMessageUnread.ts:56` 30s；`NotificationBadge.tsx:36` 另起 | 统一为一个 hook + `document.hidden` 暂停 + 指数退避 |
| 6.1.5 | 无路由预取 | `App.tsx:29-49` 只有 lazy，无 prefetch | hover/进入视口时预取文章详情 chunk；首页卡片 `onMouseEnter` 预取 `/posts/:slug` 数据 |
| 6.1.6 | 长列表无虚拟化 | 归档页一次性渲染全部 | 先分页/加载更多；真过千条再上虚拟列表 |

### 6.2 后端

| # | 问题 | 证据 | 做法 |
| --- | --- | --- | --- |
| 6.2.1 | 三层日志重复 | `index.ts:95` `hono/logger()` + `requestLogger` + 每个路由 `logger.info` | 生产关掉 `hono/logger()`，路由成功日志降为采样或删除 |
| 6.2.2 | 4xx/5xx 全量 JSON 落日志 | `requestLogger.ts:89-97` 每个 4xx/5xx 打印完整对象 | 只记 `requestId/status/duration/path`，stack 仅 5xx |
| 6.2.3 | `RANDOM()` 推荐查询 | `postService.ts:1520` | 先按索引取 Top 20 再随机 |
| 6.2.4 | 列表接口无上限 | `routes/posts.ts:490`、`getHotPosts` | 统一 `MAX_PAGE_SIZE` 校验 |
| 6.2.5 | 配置读取已缓存但调用分散 | `configService.ts:44-70` | 保持现状；把 `isFeatureEnabled` 调用集中到 service，别再往 routes 里加 |
| 6.2.6 | 详情页 view_count 已单入口 | `routes/posts.ts:250-253` `waitUntil` | 保持，勿再加计数入口 |

---

## 7. 错误提醒优化（P0，单独设计）

目标：**用户永远看到中文、可执行的一句话；开发者能从响应里拿到可定位的 code + requestId。**

1. **后端：稳定错误码，不把英文 message 当用户文案**
   - `utils/errors.ts` 的 `AppError` 已带 `code`；给常用错误补枚举（如 `POST_NOT_FOUND`、`UNAUTHORIZED`、`VALIDATION_FAILED`、`RATE_LIMITED`）。
   - `index.ts:454-519` 的 `onError` 继续统一映射；路由里 40 处 `catch → c.json(errorResponse('Failed to ...'))` 按 v1 W4 遗留逐模块改成 `throw`（先改 posts/comments 两个高频模块）。
   - 响应里带上 `X-Request-ID`（`requestLogger.ts:46` 已生成），前端错误面板显示后 6 位便于报障。

2. **前端：`api.ts` 抛结构化错误，不再抛裸 `Error(英文)`**
   - 新增 `ApiError extends Error { status; code; requestId; }`（`utils/api.ts:139` 处构造）。
   - 建 `utils/errorMessages.ts`：`code/status → 中文文案` 映射，兜底「操作失败，请稍后重试」。映射表至少覆盖：401/403/404/409/429/500/网络断开/超时/JSON 解析失败。
   - `api.ts:144-152` 的 `Failed to fetch` 分支扩展为 `AbortError`（超时）与离线（`navigator.onLine === false`）两种文案。

3. **页面：三层反馈**
   - 页面级：列表/详情用 `ErrorState`（已有），文案来自映射表。
   - 操作级：写操作统一 `showToast('success' | 'error', 映射后文案)`，替换 `console.error`。
   - 字段级：表单校验返回 `fields: { title: '标题不能为空' }`，输入框下方红字 + 聚焦。

4. **必须改的具体位置**
   - `frontend/src/utils/api.ts:122-152`（错误构造与本地化）
   - `frontend/src/hooks/useHomeData.ts:70-145`（静默 catch → 上报）
   - `frontend/src/hooks/useSiteConfig.ts:357-378`（失败回落改为缓存优先 + 提示）
   - `frontend/src/hooks/usePostDetail.ts:81-85`（404 与 500 分流）
   - `backend/src/routes/posts.ts`、`comments.ts`（去 try/catch 模板，抛 AppError）

5. **验收**：断网、401 过期、404 文章、429 限流、500 五种场景，界面均出现中文且带下一步动作；控制台无未捕获 Promise。

---

## 8. 测试体系建立

现状：后端 62 个用例集中在 utils 纯函数与 emailVerificationService 的纯逻辑，路由/业务层为 0；前端 0；CI 只有 typecheck + vitest + theme。建议按「零新依赖 → 少量新依赖 → 可选」推进。

### L1 后端契约测试（**零新依赖，先做**）

- Hono 支持 `app.request('/api/posts?page=1')` 直调，不需要起服务、不需要 D1 真库。
- 覆盖路由层：鉴权 401/403、分页边界（page=0、limit=1000）、软删过滤、错误码映射、`/posts/:slug` 密码分支。
- 放 `backend/src/routes/__tests__/*.test.ts`；mock `c.env.DB` 用现有手写 stub（与 `utils/__tests__` 风格一致）。
- 价值：v1 修过的「计数/可见性/错误归类」从此有回归锁。

### L2 后端 service 单测

- 优先 `PostService.buildPostVisibilityWhere`、`getAdminPostList` 分页、`configService` 缓存失效、`authService` refresh 轮转。
- 目标覆盖率：`services/` ≥ 50%，`utils/` 保持；`routes/` 由 L1 覆盖。
- 命令沿用 `npm run test --workspace=backend`，CI 已有。

### L3 前端测试（需新增 3 个 dev 依赖）

- `vitest + jsdom + @testing-library/react`（前端当前完全无测试框架，这一步必须引依赖，理由充分）。
- 首批 8 个用例：`apiRequest` 401 单飞刷新、`ApiError` 文案映射、`useSiteConfig` 缓存命中/失效、`useHomeData` 错误上报、`AsyncState` 三态渲染、`markdownRenderer` 复制、`Toast` 队列、`useMessageUnread` 暂停。
- `frontend/package.json` 加 `test`，根 `npm test` 纳入。

### L4 E2E 冒烟（可选，nightly）

- Playwright 5 条：首页加载出文章 → 点进详情 → 登录 → 发评论 → 后台改状态。
- 只在 `schedule` 触发，不阻塞部署，避免 Flaky。

### L5 门禁与数据

- CI 保持「typecheck + 单测」为硬门禁；新增覆盖率报告为**告警**不阻塞（先跑起来）。
- `migrate.sh` 本地跑两遍验证幂等（AGENTS.md 已要求），可在 CI 加一步 `migrate --local` 两遍，防新 schema 不可重放。

---

## 9. 路线图

| 波次 | 内容 | 验收 |
| --- | --- | --- |
| **W5 止血（P0）** | 2.1 错误链路 + 2.2 后台筛选 + 2.3 limit 上限 + 2.6 配置失败提示 + 5.5 toast 接入 | 五类错误场景中文可读；后台可按状态/关键词查文章 |
| **W6 测试地基** | L1 契约测试 + L3 前端 vitest + CI 纳入 | `npm test` 覆盖 routes 与前端；新增用例失败会挡住 PR |
| **W7 性能** | 6.1.1 代码主题瘦身 + 6.1.2/6.1.3 聚合端点 + 6.1.4 轮询合并 + 6.2.1 日志降噪 | 文章页 gzip JS 降 30%+；首页请求 6→2；文章页 4→2 |
| **W8 新功能** | 4.1 RSS + 4.2 定时发布 + 4.3 导出 + 3.5 阅读历史管理 | RSS 可被阅读器订阅；定时到点自动发布；导出可还原 |
| **W9 可选** | 4.4 中文分词、4.5 版本历史、L4 E2E | 按实际文章量决定，不提前做 |

每波收尾统一跑：`npm test`、`npm run build`、`cd frontend && bash check-theme.sh`，动 schema 时 `npm run migrate -- blog-db` 跑两遍。

---

## 10. 明确不做（防过度工程）

| 不做 | 为什么 |
| --- | --- |
| 引入 react-query / SWR | 现有 hooks + 聚合端点已能解决 80% 重复请求；引库要重写 ~15 个 hook，收益不匹配 |
| 上 SSR / Next | SEO 已由 Worker 注入 meta 解决（v1 W3.2），换框架是重写 |
| WebSocket 实时通知 | 个人博客量级，轮询合并后足够；DO 已有，但运维成本大于收益 |
| 一次性重构全部路由的错误处理 | 40 处模板改动量太大且难审；按模块渐进 |
| 中文分词立即上线 | 新表 + 写入链路，先看 4.1/4.3 的收益 |
