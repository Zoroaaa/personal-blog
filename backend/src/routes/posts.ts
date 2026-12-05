/**
 * 文章相关路由（重构版）
 *
 * 功能：
 * - 文章列表查询
 * - 文章详情获取
 * - 文章CRUD操作
 * - 文章点赞/收藏
 * - 阅读历史/进度
 * - 搜索功能
 *
 * 错误处理约定：路由层不手写错误响应，业务失败统一抛 AppError（由 index.ts 的
 * onError 映射状态码与 code），避免 404/403 被压成 500、也避免英文 message 直接进 UI。
 *
 * @author 博客系统
 * @version 2.2.0
 * @created 2024-01-01
 * @refactored 2026-02-16
 */

import { Hono } from 'hono';
import type { Env, Variables } from '../types';
import { successResponse } from '../utils/response';
import { appErrorFromResult } from '../utils/errors';
import { requireAuth, requireAdmin, optionalAuth } from '../middleware/auth';
import { createLogger } from '../middleware/requestLogger';
import { rateLimit } from '../middleware/rateLimit';
import { isFeatureEnabled } from '../services/configService';
import { safeParseInt, pathParam } from '../utils/validation';
import { PostService } from '../services/postService';
import { dispatchWebhook } from '../services/webhookService';
import { ScheduleService } from '../services/scheduleService';
import { POST_CONSTANTS, RATE_LIMIT_CONSTANTS } from '../config/constants';

export const postRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

/**
 * 解析列表类接口的 limit：默认值由调用方给，硬上限统一走 MAX_PAGE_SIZE。
 * 为什么不在 service 里兜底就够：热榜/推荐这类接口的 limit 直接来自 query，
 * 之前 parseInt 后原样进 SQL，`?limit=100000` 会拖出全表。
 */
function parseLimit(raw: string | undefined, fallback: number): number {
  const parsed = safeParseInt(raw, fallback);
  return Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, parsed));
}

postRoutes.get('/', async (c) => {
  const logger = createLogger(c);

  try {
    const result = await PostService.getPostList(c.env.DB, {
      page: safeParseInt(c.req.query('page'), 1),
      limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE),
      category: c.req.query('category'),
      tag: c.req.query('tag'),
      author: c.req.query('author'),
      search: c.req.query('search'),
      sortBy: c.req.query('sortBy'),
      order: c.req.query('order') as 'asc' | 'desc'
    });

    if (!result.success) {
      throw appErrorFromResult(result.message || '获取文章列表失败', 500);
    }

    logger.info('Posts list fetched successfully', {
      count: result.posts?.length,
      total: result.pagination?.total
    });

    return c.json(successResponse({
      posts: result.posts,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Get posts error', error);
    throw error;
  }
});

postRoutes.get('/admin', requireAuth, requireAdmin, async (c) => {
  const logger = createLogger(c);

  try {
    const result = await PostService.getAdminPostList(c.env.DB, {
      page: safeParseInt(c.req.query('page'), 1),
      limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE),
      status: c.req.query('status'),
      keyword: c.req.query('keyword')
    });

    logger.info('Admin posts fetched successfully', {
      count: result.posts?.length,
      total: result.pagination?.total
    });

    return c.json(successResponse({
      posts: result.posts,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Get admin posts error', error);
    throw error;
  }
});

postRoutes.get('/trash', requireAuth, requireAdmin, async (c) => {
  const logger = createLogger(c);

  try {
    const result = await PostService.getTrashedPosts(c.env.DB, {
      page: safeParseInt(c.req.query('page'), 1),
      limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE),
    });

    return c.json(successResponse({
      posts: result.posts,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Get trashed posts error', error);
    throw error;
  }
});

postRoutes.post('/:id/restore', requireAuth, requireAdmin, async (c) => {
  const logger = createLogger(c);

  try {
    const id = pathParam(c.req.param('id'), 'id');
    const result = await PostService.restorePost(c.env.DB, id);

    if (!result.success) {
      throw appErrorFromResult(result.message || '恢复文章失败', result.statusCode ?? 404);
    }

    return c.json(successResponse({ restored: true }, result.message || '文章已恢复'));
  } catch (error) {
    logger.error('Restore post error', error);
    throw error;
  }
});

postRoutes.get('/:id/revisions', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const id = pathParam(c.req.param('id'), 'id');
    const user = c.get('user');
    const result = await PostService.getPostRevisions(c.env.DB, id, user.userId, user.role);

    if (!result.success) {
      throw appErrorFromResult(result.message || '获取历史版本失败', result.statusCode ?? 404);
    }

    return c.json(successResponse({ revisions: result.revisions }));
  } catch (error) {
    logger.error('Get post revisions error', error);
    throw error;
  }
});

postRoutes.post('/:id/revisions/:revisionId/restore', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const id = pathParam(c.req.param('id'), 'id');
    const revisionId = pathParam(c.req.param('revisionId'), 'revisionId');
    const user = c.get('user');
    const result = await PostService.restorePostRevision(c.env.DB, id, revisionId, user.userId, user.role);

    if (!result.success) {
      throw appErrorFromResult(result.message || '恢复历史版本失败', result.statusCode ?? 404);
    }

    return c.json(successResponse(result.data, result.message || '已恢复到历史版本'));
  } catch (error) {
    logger.error('Restore post revision error', error);
    throw error;
  }
});

postRoutes.get('/admin/:id', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const id = pathParam(c.req.param('id'), 'id');
    const user = c.get('user');

    const result = await PostService.getAdminPostDetail(c.env.DB, id, user.userId, user.role);

    if (!result.success) {
      throw appErrorFromResult(result.message || '文章不存在', result.statusCode ?? 404);
    }

    logger.info('Admin post fetched successfully', { id });

    return c.json(successResponse(result.post));
  } catch (error) {
    logger.error('Get admin post error', error);
    throw error;
  }
});

/**
 * 定时发布：只对草稿生效，cron 到点后自动改 status=published。
 * 三条路由都要求作者本人或管理员（鉴权在 ScheduleService 内部，拿得到 author_id）。
 */
postRoutes.get('/:id/schedule', requireAuth, async (c) => {
  const user = c.get('user');
  const id = pathParam(c.req.param('id'), 'id');

  const result = await ScheduleService.getSchedule(c.env.DB, id, user.userId, user.role);

  if (!result.success) {
    throw appErrorFromResult(result.message || '获取定时发布失败', result.statusCode ?? 400);
  }

  return c.json(successResponse({ scheduledPublishAt: result.scheduledPublishAt ?? null }));
});

postRoutes.put('/:id/schedule', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const id = pathParam(c.req.param('id'), 'id');
    const body = await c.req.json().catch(() => ({}));

    const result = await ScheduleService.schedule(c.env.DB, id, user.userId, user.role, body?.publishAt);

    if (!result.success) {
      throw appErrorFromResult(result.message || '设置定时发布失败', result.statusCode ?? 400);
    }

    logger.info('Post scheduled', { postId: id, publishAt: result.scheduledPublishAt });

    return c.json(successResponse({ scheduledPublishAt: result.scheduledPublishAt }, '定时发布已设置'));
  } catch (error) {
    logger.error('Schedule post error', error);
    throw error;
  }
});

postRoutes.delete('/:id/schedule', requireAuth, async (c) => {
  const user = c.get('user');
  const id = pathParam(c.req.param('id'), 'id');

  const result = await ScheduleService.cancel(c.env.DB, id, user.userId, user.role);

  if (!result.success) {
    throw appErrorFromResult(result.message || '取消定时发布失败', result.statusCode ?? 400);
  }

  return c.json(successResponse({ scheduledPublishAt: null }, '已取消定时发布'));
});

postRoutes.get('/search', async (c) => {
  const logger = createLogger(c);

  try {
    const result = await PostService.searchPosts(
      c.env.DB,
      c.env,
      {
        q: c.req.query('q'),
        category: c.req.query('category'),
        tag: c.req.query('tag'),
        page: safeParseInt(c.req.query('page'), 1),
        limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE),
        sort: c.req.query('sort'),
        order: c.req.query('order'),
        useFts: c.req.query('use_fts') !== 'false'
      },
      isFeatureEnabled
    );

    if (!result.success) {
      throw appErrorFromResult(result.message || '搜索失败', result.statusCode ?? 500);
    }

    logger.info('Search completed successfully', {
      query: c.req.query('q'),
      count: result.posts?.length,
      total: result.total
    });

    return c.json(successResponse({
      posts: result.posts,
      total: result.total,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Search error', error);
    throw error;
  }
});

postRoutes.get('/likes', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const result = await PostService.getLikedPosts(c.env.DB, user.userId, {
      page: safeParseInt(c.req.query('page'), 1),
      limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE)
    });

    logger.info('User liked posts fetched successfully', {
      userId: user.userId,
      count: result.posts?.length,
      total: result.pagination?.total
    });

    return c.json(successResponse({
      posts: result.posts,
      total: result.pagination?.total,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Get liked posts error', error);
    throw error;
  }
});

postRoutes.get('/reading-history', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const result = await PostService.getReadingHistory(c.env.DB, user.userId, {
      page: safeParseInt(c.req.query('page'), 1),
      limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE)
    });

    return c.json(successResponse({
      items: result.items,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Get reading history error', error);
    throw error;
  }
});

// 注意：这两条 DELETE 必须注册在 DELETE /:id（管理员删除文章）之前，
// 否则 DELETE /api/posts/reading-history 会被 /:id 先匹配、当成删除 id=reading-history 的文章。
postRoutes.delete('/reading-history/:id', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const historyId = pathParam(c.req.param('id'), 'id');

    const result = await PostService.deleteReadingHistoryItem(c.env.DB, user.userId, historyId);

    if (!result.success) {
      throw appErrorFromResult(result.message || '记录不存在', result.statusCode ?? 404);
    }

    return c.json(successResponse({ deleted: true }));
  } catch (error) {
    logger.error('Delete reading history item error', error);
    throw error;
  }
});

postRoutes.delete('/reading-history', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const result = await PostService.clearReadingHistory(c.env.DB, user.userId);

    logger.info('Reading history cleared', { userId: user.userId, deleted: result.deleted });

    return c.json(successResponse({ deleted: result.deleted }));
  } catch (error) {
    logger.error('Clear reading history error', error);
    throw error;
  }
});

postRoutes.get('/favorites', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const result = await PostService.getFavorites(c.env.DB, user.userId, {
      page: safeParseInt(c.req.query('page'), 1),
      limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE)
    });

    return c.json(successResponse({
      posts: result.posts,
      total: result.pagination?.total,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Get favorites error', error);
    throw error;
  }
});

postRoutes.get('/:slug', optionalAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const slug = pathParam(c.req.param('slug'), 'slug');
    const currentUser = c.get('user');
    const postToken = c.req.header('X-Post-Token');

    const result = await PostService.getPostBySlug(c.env.DB, c.env, slug, currentUser, postToken);

    if (!result.success) {
      throw appErrorFromResult(result.message || '文章不存在', result.statusCode ?? 404);
    }

    const postId = (result.post as { id: number }).id;

    if (result.requiresPassword) {
      const { results: tags } = await c.env.DB.prepare(`
        SELECT t.id, t.name, t.slug, t.post_count
        FROM tags t
        JOIN post_tags pt ON t.id = pt.tag_id
        WHERE pt.post_id = ?
      `).bind(postId).all();

      return c.json(successResponse({
        ...result.post,
        tags
      }));
    }

    // view_count 唯一自增入口：详情页每次成功取文 +1（analytics/track 只记 view_history 事件，不重复计数）
    c.executionCtx.waitUntil(
      PostService.incrementViewCount(c.env.DB, postId)
    );

    logger.info('Post fetched successfully', { slug, postId });

    return c.json(successResponse(result.post));
  } catch (error) {
    logger.error('Get post error', error);
    throw error;
  }
});

/**
 * 文章详情聚合：正文 + 相邻文章 + 推荐 + 评论数。
 *
 * 为什么单独开端点而不是改 `GET /posts/:slug`：旧端点被 SEO/RSS/第三方直接读取，
 * 改响应形状会破坏契约；详情页本来还要再发 adjacent/recommended 两个请求，
 * 聚合后首屏从 4 个请求降到 2 个（评论列表仍分页独立请求）。
 * 密码文章不返回相邻/推荐，避免从附属数据里泄露未解锁内容的存在。
 */
postRoutes.get('/:slug/detail', optionalAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const slug = pathParam(c.req.param('slug'), 'slug');
    const currentUser = c.get('user');
    const postToken = c.req.header('X-Post-Token');

    const result = await PostService.getPostBySlug(c.env.DB, c.env, slug, currentUser, postToken);

    if (!result.success) {
      throw appErrorFromResult(result.message || '文章不存在', result.statusCode ?? 404);
    }

    const post = result.post as { id: number; comment_count?: number };

    if (result.requiresPassword) {
      const { results: tags } = await c.env.DB.prepare(`
        SELECT t.id, t.name, t.slug, t.post_count
        FROM tags t
        JOIN post_tags pt ON t.id = pt.tag_id
        WHERE pt.post_id = ?
      `).bind(post.id).all();

      return c.json(successResponse({
        post: { ...result.post, tags },
        adjacent: { prevPost: null, nextPost: null },
        recommended: [],
        commentCount: 0,
      }));
    }

    // view_count 仍只在这里自增一次，与 GET /posts/:slug 保持同一入口语义
    c.executionCtx.waitUntil(PostService.incrementViewCount(c.env.DB, post.id));

    const [adjacent, recommended] = await Promise.all([
      PostService.getAdjacentPosts(c.env.DB, post.id),
      PostService.getRecommendedPosts(c.env.DB, post.id, 5),
    ]);

    logger.info('Post detail fetched successfully', { slug, postId: post.id });

    return c.json(successResponse({
      post: result.post,
      adjacent: {
        prevPost: adjacent.prevPost ?? null,
        nextPost: adjacent.nextPost ?? null,
      },
      recommended: recommended.posts ?? [],
      commentCount: post.comment_count ?? 0,
    }));
  } catch (error) {
    logger.error('Get post detail error', error);
    throw error;
  }
});

postRoutes.post('/', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const body = await c.req.json();

    const result = await PostService.createPost(c.env.DB, user.userId, body);

    if (!result.success) {
      throw appErrorFromResult(result.message || '创建文章失败', result.statusCode ?? 400);
    }

    logger.info('Post created successfully', {
      postId: result.postId,
      slug: result.slug,
      userId: user.userId
    });

    return c.json(successResponse({
      id: result.postId,
      slug: result.slug
    }, '文章已创建'), 201);
  } catch (error) {
    logger.error('Create post error', error);
    throw error;
  }
});

postRoutes.put('/:id', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const id = pathParam(c.req.param('id'), 'id');
    const body = await c.req.json();

    const result = await PostService.updatePost(c.env.DB, user.userId, user.role, id, body);

    if (!result.success) {
      throw appErrorFromResult(result.message || '更新文章失败', result.statusCode ?? 400);
    }

    logger.info('Post updated successfully', { postId: id, userId: user.userId });

    try {
      c.executionCtx?.waitUntil(
        dispatchWebhook(c.env, body?.status === 'published' ? 'post.published' : 'post.updated', {
          postId: id,
          title: body?.title,
          status: body?.status,
          userId: user.userId,
        })
      );
    } catch {
      // 测试环境无 executionCtx 时忽略
    }

    return c.json(successResponse({ updated: true }, result.message || '文章已更新'));
  } catch (error) {
    logger.error('Update post error', error);
    throw error;
  }
});

postRoutes.delete('/:id', requireAuth, requireAdmin, async (c) => {
  const logger = createLogger(c);

  try {
    const id = pathParam(c.req.param('id'), 'id');

    const result = await PostService.deletePost(c.env.DB, c.env.STORAGE, id);

    if (!result.success) {
      throw appErrorFromResult(result.message || '删除文章失败', result.statusCode ?? 404);
    }

    logger.info('Post deleted successfully', {
      postId: id,
      imagesDeleted: result.imagesDeleted
    });

    return c.json(successResponse({
      deleted: true,
      imagesDeleted: result.imagesDeleted
    }, result.message || '文章已删除'));
  } catch (error) {
    logger.error('Delete post error', error);
    throw error;
  }
});

postRoutes.post('/:id/like',
  rateLimit({
    windowMs: RATE_LIMIT_CONSTANTS.WINDOW_1_MINUTE,
    maxRequests: RATE_LIMIT_CONSTANTS.LIKE_MAX_REQUESTS,
    message: '1 分钟内最多点赞 20 次'
  }),
  requireAuth,
  async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const postId = pathParam(c.req.param('id'), 'id');

    const result = await PostService.toggleLike(c.env.DB, c.env, user.userId, user, postId, isFeatureEnabled);

    if (!result.success) {
      throw appErrorFromResult(result.message || '点赞失败', result.statusCode ?? 400);
    }

    logger.info('Post like toggled', { postId, userId: user.userId, liked: result.liked });

    return c.json(successResponse({ liked: result.liked, likeCount: result.likeCount }));
  } catch (error) {
    logger.error('Like post error', error);
    throw error;
  }
});

postRoutes.post('/:id/reading-progress', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const postId = pathParam(c.req.param('id'), 'id');
    const body = await c.req.json().catch(() => ({}));

    const result = await PostService.recordReadingProgress(
      c.env.DB,
      user.userId,
      postId,
      Math.max(0, safeParseInt(body.readDurationSeconds, 0)),
      Math.min(100, Math.max(0, safeParseInt(body.readPercentage, 0)))
    );

    if (!result.success) {
      throw appErrorFromResult(result.message || '记录阅读进度失败', result.statusCode ?? 404);
    }

    logger.info('Reading progress recorded', { postId, userId: user.userId });

    return c.json(successResponse({ updated: true }));
  } catch (error) {
    logger.error('Reading progress error', error);
    throw error;
  }
});

postRoutes.post('/:id/favorite', requireAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const postId = pathParam(c.req.param('id'), 'id');

    const result = await PostService.toggleFavorite(c.env.DB, c.env, user.userId, user, postId);

    if (!result.success) {
      throw appErrorFromResult(result.message || '收藏失败', result.statusCode ?? 404);
    }

    logger.info('Post favorite toggled', { postId, userId: user.userId, favorited: result.favorited });

    return c.json(successResponse({ favorited: result.favorited }));
  } catch (error) {
    logger.error('Favorite post error', error);
    throw error;
  }
});

postRoutes.get('/:id/mentionable-users', async (c) => {
  const logger = createLogger(c);

  try {
    const postId = parseInt(pathParam(c.req.param('id'), 'id'));

    const result = await PostService.getMentionableUsers(c.env.DB, postId);

    if (!result.success) {
      throw appErrorFromResult(result.message || '获取可@用户列表失败', result.statusCode ?? 404);
    }

    logger.info('Mentionable users fetched', { postId, count: result.users?.length });

    return c.json(successResponse({ users: result.users }));
  } catch (error) {
    logger.error('Get mentionable users error', error);
    throw error;
  }
});

postRoutes.get('/:id/adjacent', async (c) => {
  const logger = createLogger(c);

  try {
    const postId = parseInt(pathParam(c.req.param('id'), 'id'));

    const result = await PostService.getAdjacentPosts(c.env.DB, postId);

    if (!result.success) {
      throw appErrorFromResult('相邻文章不存在', 404);
    }

    return c.json(successResponse({
      prevPost: result.prevPost,
      nextPost: result.nextPost
    }));
  } catch (error) {
    logger.error('Get adjacent posts error', error);
    throw error;
  }
});

postRoutes.get('/:id/recommended', async (c) => {
  const logger = createLogger(c);

  try {
    const postId = parseInt(pathParam(c.req.param('id'), 'id'));
    const limit = parseLimit(c.req.query('limit'), 5);

    const result = await PostService.getRecommendedPosts(c.env.DB, postId, limit);

    if (!result.success) {
      throw appErrorFromResult('推荐文章不存在', 404);
    }

    return c.json(successResponse({ posts: result.posts }));
  } catch (error) {
    logger.error('Get recommended posts error', error);
    throw error;
  }
});

postRoutes.get('/hot/list', async (c) => {
  const logger = createLogger(c);

  try {
    const limit = parseLimit(c.req.query('limit'), 10);

    const result = await PostService.getHotPosts(c.env.DB, limit);

    return c.json(successResponse({ posts: result.posts }));
  } catch (error) {
    logger.error('Get hot posts error', error);
    throw error;
  }
});

postRoutes.post('/:id/verify-password',
  rateLimit({
    windowMs: RATE_LIMIT_CONSTANTS.WINDOW_15_MINUTES,
    maxRequests: RATE_LIMIT_CONSTANTS.PASSWORD_VERIFY_MAX_REQUESTS,
    message: '15 分钟内最多尝试验证文章密码 10 次'
  }),
  async (c) => {
  const logger = createLogger(c);

  try {
    const postId = pathParam(c.req.param('id'), 'id');
    const body = await c.req.json();
    const { password } = body;

    const result = await PostService.verifyPostPassword(c.env.DB, c.env, postId, password);

    if (!result.success) {
      throw appErrorFromResult(result.message || '密码错误', result.statusCode ?? 400);
    }

    logger.info('Password verification successful', { postId });

    return c.json(successResponse({
      verified: true,
      token: result.token,
      post: result.post
    }, '密码正确'));
  } catch (error) {
    logger.error('Password verification error', error);
    throw error;
  }
});
