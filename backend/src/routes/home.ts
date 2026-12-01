/**
 * 首页聚合路由
 *
 * 为什么存在：首页首屏需要「文章列表 + 分类 + 专栏 + 标签 + 热门」五份数据，
 * 分开请求在弱网/移动端是五次往返（还要叠加站点配置）。这里一次返回，
 * 前端首屏只发 config + home 两个请求；翻页/切换筛选仍走 GET /api/posts，
 * 避免每次翻页都重复拉分类/标签这类低频变化的数据。
 *
 * 降级策略（W5 的恢复）：文章列表是主数据，失败才整页报错；
 * 分类/专栏/标签/热门是辅助筛选数据，单个失败时返回空数组并在 degraded 里标记，
 * 前端提示一次但文章流照常展示——「文章出来了但筛选栏空着」比整页打不开好。
 *
 * 只读聚合，错误统一抛给 index.ts 的 onError 映射。
 */

import { Hono } from 'hono';
import type { Env, Variables } from '../types';
import { successResponse } from '../utils/response';
import { createLogger } from '../middleware/requestLogger';
import { safeParseInt } from '../utils/validation';
import { POST_CONSTANTS } from '../config/constants';
import { PostService } from '../services/postService';
import { CategoryService, TagService } from '../services/categoryService';
import { ColumnService } from '../services/columnService';

export const homeRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

/**
 * 首页侧栏专栏数量上限。首页只做筛选入口，不需要分页；
 * 100 与旧版前端 `getColumns({ limit: '100' })` 保持一致。
 */
const HOME_COLUMNS_LIMIT = 100;

/** 首页热门文章条数，与旧版 `getHotPosts(10)` 一致 */
const HOME_HOT_POSTS_LIMIT = 10;

homeRoutes.get('/', async (c) => {
  const logger = createLogger(c);

  try {
    // 文章列表必须成功；辅助数据各自兜底为 null，避免一条坏查询拖垮整个首页
    const [postList, categories, columns, tags, hotPosts] = await Promise.all([
      PostService.getPostList(c.env.DB, {
        page: safeParseInt(c.req.query('page'), 1),
        limit: safeParseInt(c.req.query('limit'), POST_CONSTANTS.DEFAULT_PAGE_SIZE),
        category: c.req.query('category'),
        tag: c.req.query('tag'),
        author: c.req.query('author'),
        sortBy: c.req.query('sortBy'),
        order: c.req.query('order') as 'asc' | 'desc',
      }),
      CategoryService.getCategories(c.env.DB).catch(() => null),
      ColumnService.getColumns(c.env.DB, { page: 1, limit: HOME_COLUMNS_LIMIT }).catch(() => null),
      TagService.getTags(c.env.DB).catch(() => null),
      PostService.getHotPosts(c.env.DB, HOME_HOT_POSTS_LIMIT).catch(() => null),
    ]);

    if (!postList.success) {
      throw new Error(postList.message || '获取文章列表失败');
    }

    // 记录哪几块辅助数据降级了，前端据此只提示一次，不影响文章流
    const degraded: string[] = [];
    if (!categories) degraded.push('categories');
    if (!columns) degraded.push('columns');
    if (!tags) degraded.push('tags');
    if (!hotPosts) degraded.push('hotPosts');

    if (degraded.length > 0) {
      logger.warn('Home aggregate partially degraded', { degraded });
    } else {
      logger.info('Home aggregate fetched', { count: postList.posts?.length });
    }

    return c.json(successResponse({
      posts: postList.posts,
      pagination: postList.pagination,
      categories: categories?.data?.categories ?? [],
      columns: columns?.data?.columns ?? [],
      tags: tags?.data?.tags ?? [],
      hotPosts: hotPosts?.posts ?? [],
      degraded,
    }));
  } catch (error) {
    logger.error('Get home aggregate error', error);
    throw error;
  }
});
