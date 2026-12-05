/**
 * 评论相关路由（重构版）
 *
 * 功能：
 * - 获取评论列表（支持分页）
 * - 发表评论和回复
 * - 删除评论
 * - 点赞评论
 *
 * 错误处理约定：路由层不手写错误响应，业务失败统一抛 AppError（由 index.ts 的
 * onError 映射状态码与 code），避免 404/403 被压成 500、也避免英文 message 直接进 UI。
 *
 * @version 2.2.0
 * @author 博客系统
 * @created 2024-01-01
 * @refactored 2026-02-16
 */

import { Hono } from 'hono';
import { Env, Variables } from '../types';
import { successResponse } from '../utils/response';
import { appErrorFromResult } from '../utils/errors';
import { requireAuth, optionalAuth } from '../middleware/auth';
import { createLogger } from '../middleware/requestLogger';
import { safeParseInt, pathParam } from '../utils/validation';
import { isFeatureEnabled, getConfigValue } from '../services/configService';
import { CommentService } from '../services/commentService';
import { dispatchWebhook } from '../services/webhookService';
import { COMMENT_CONSTANTS, RATE_LIMIT_CONSTANTS } from '../config/constants';
import { rateLimit } from '../middleware/rateLimit';

export const commentRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

commentRoutes.get('/', optionalAuth, async (c) => {
  const logger = createLogger(c);

  try {
    const currentUser = c.get('user');

    const result = await CommentService.getCommentList(c.env.DB, {
      postId: c.req.query('postId'),
      userId: c.req.query('userId'),
      page: safeParseInt(c.req.query('page'), 1),
      limit: safeParseInt(c.req.query('limit'), COMMENT_CONSTANTS.DEFAULT_PAGE_SIZE),
      includeReplies: c.req.query('includeReplies') !== 'false'
    }, currentUser);

    if (!result.success) {
      throw appErrorFromResult(result.message || '获取评论失败', result.statusCode);
    }

    logger.info('Comments fetched successfully', {
      postId: c.req.query('postId'),
      count: result.comments?.length,
      page: result.pagination?.page
    });

    return c.json(successResponse({
      comments: result.comments,
      pagination: result.pagination
    }));
  } catch (error) {
    logger.error('Get comments error', error);
    throw error;
  }
});

commentRoutes.post('/', requireAuth, rateLimit({
  windowMs: 60 * 1000,
  maxRequests: 5,
  message: '1 分钟内最多发表 5 条评论'
}), async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const body = await c.req.json();

    const ip = c.req.header('CF-Connecting-IP') ||
               c.req.header('X-Forwarded-For')?.split(',')[0].trim() ||
               'unknown';
    const userAgent = c.req.header('User-Agent') || 'unknown';

    const result = await CommentService.createComment(
      c.env.DB,
      c.env,
      user.userId,
      user,
      body,
      ip,
      userAgent,
      isFeatureEnabled,
      getConfigValue
    );

    if (!result.success) {
      throw appErrorFromResult(result.message || '发表评论失败', result.statusCode);
    }

    logger.info('Comment created successfully', {
      commentId: result.comment?.id,
      postId: body.postId,
      parentId: body.parentId,
      userId: user.userId
    });

    try {
      c.executionCtx?.waitUntil(
        dispatchWebhook(c.env, 'comment.created', {
          commentId: result.comment?.id,
          postId: body.postId,
          userId: user.userId,
          status: result.comment?.status,
        })
      );
    } catch {
      // 测试环境无 executionCtx 时忽略
    }

    return c.json(successResponse({
      id: result.comment?.id,
      status: result.comment?.status
    }, result.message || '评论已提交'), 201);
  } catch (error) {
    logger.error('Create comment error', error);
    throw error;
  }
});

commentRoutes.delete('/:id', requireAuth, rateLimit({
  windowMs: 60 * 1000,
  maxRequests: 10,
  message: '删除评论过于频繁，请稍后再试'
}), async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const id = pathParam(c.req.param('id'), 'id');

    const result = await CommentService.deleteComment(c.env.DB, user.userId, user.role, id);

    if (!result.success) {
      throw appErrorFromResult(result.message || '删除评论失败', result.statusCode);
    }

    logger.info('Comment deleted successfully', {
      commentId: id,
      postId: result.comment?.postId,
      userId: user.userId
    });

    return c.json(successResponse({ deleted: true }, result.message || '评论已删除'));
  } catch (error) {
    logger.error('Delete comment error', error);
    throw error;
  }
});

commentRoutes.post('/:id/like', requireAuth, rateLimit({
  windowMs: 60 * 1000,
  maxRequests: 20,
  message: '点赞操作过于频繁，请稍后再试'
}), async (c) => {
  const logger = createLogger(c);

  try {
    const user = c.get('user');
    const commentId = parseInt(pathParam(c.req.param('id'), 'id'));

    const result = await CommentService.toggleLike(
      c.env.DB,
      c.env,
      user.userId,
      user,
      commentId,
      isFeatureEnabled
    );

    if (!result.success) {
      throw appErrorFromResult(result.message || '操作失败', result.statusCode);
    }

    logger.info('Comment like toggled', {
      commentId,
      userId: user.userId,
      liked: result.comment?.liked
    });

    return c.json(successResponse({ liked: result.comment?.liked }));
  } catch (error) {
    logger.error('Like comment error', error);
    throw error;
  }
});
