/**
 * 管理员服务
 *
 * 功能：
 * - 评论管理（审核/删除）
 * - 用户管理（列表、状态、角色、删除）
 * - 系统设置
 *
 * @author 博客系统
 * @version 1.0.0
 * @created 2026-02-16
 */

import { SoftDeleteHelper } from '../utils/softDeleteHelper';
import { AUTH_CONSTANTS, PAGINATION_CONSTANTS, DATABASE_CONSTANTS, COMMENT_STATUS_CONSTANTS } from '../config/constants';
import { RefreshTokenService } from './refreshTokenService';
import { getConfigValue, isFeatureEnabled } from './configService';
import type { TotalResult } from '../types/database';

export interface AdminCommentListQuery {
  page?: number;
  limit?: number;
  status?: string;
  postId?: string;
  includeDeleted?: boolean;
}

export interface AdminUserListQuery {
  page?: number;
  limit?: number;
  role?: string;
  status?: string;
  includeDeleted?: boolean;
}

export interface AdminResult {
  success: boolean;
  data?: any;
  message?: string;
  statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503;
}

export class AdminService {
  static async getComments(
    db: any,
    query: AdminCommentListQuery
  ): Promise<AdminResult> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(PAGINATION_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || PAGINATION_CONSTANTS.DEFAULT_PAGE_SIZE));
    const status = query.status || 'all';
    const postId = query.postId;
    const includeDeleted = query.includeDeleted || false;
    const offset = (page - 1) * limit;

    let sql = `
      SELECT c.*,
             u.username, u.display_name, u.avatar_url,
             p.title as post_title, p.slug as post_slug
      FROM comments c
      JOIN users u ON c.user_id = u.id
      LEFT JOIN posts p ON c.post_id = p.id
      WHERE 1=1
    `;

    const params: any[] = [];

    if (!includeDeleted) {
      sql += ' AND c.deleted_at IS NULL AND u.deleted_at IS NULL';
    }

    if (status !== 'all') {
      sql += ' AND c.status = ?';
      params.push(status);
    }

    if (postId) {
      sql += ' AND c.post_id = ?';
      params.push(postId);
    }

    sql += ' ORDER BY c.created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const { results } = await db.prepare(sql).bind(...params).all();

    let countSql = `
      SELECT COUNT(*) as total FROM comments c
      JOIN users u ON c.user_id = u.id
      WHERE 1=1
    `;
    const countParams: any[] = [];

    if (!includeDeleted) {
      countSql += ' AND c.deleted_at IS NULL AND u.deleted_at IS NULL';
    }

    if (status !== 'all') {
      countSql += ' AND c.status = ?';
      countParams.push(status);
    }

    if (postId) {
      countSql += ' AND c.post_id = ?';
      countParams.push(postId);
    }

    const countResult = await db.prepare(countSql).bind(...countParams).first() as TotalResult | null;
    const total = countResult?.total || 0;

    return {
      success: true,
      data: {
        comments: results,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      }
    };
  }

  static async updateCommentStatus(
    db: any,
    commentId: string,
    status: string
  ): Promise<AdminResult> {
    if (!COMMENT_STATUS_CONSTANTS.STATUSES.includes(status as any)) {
      return {
        success: false,
        message: `Status must be one of: ${COMMENT_STATUS_CONSTANTS.STATUSES.join(', ')}`,
        statusCode: 400
      };
    }

    const comment = await db.prepare(
      'SELECT id, post_id, status FROM comments WHERE id = ?'
    ).bind(commentId).first() as { id: number; post_id: number; status: string } | null;

    if (!comment) {
      return {
        success: false,
        message: 'Comment not found',
        statusCode: 404
      };
    }

    await db.prepare(
      'UPDATE comments SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ).bind(status, commentId).run();

    return {
      success: true,
      // previousStatus 供路由判断是否需要补发「审核通过」通知，避免重复发送
      data: { updated: true, postId: comment.post_id, previousStatus: comment.status, status }
    };
  }

  static async deleteComment(
    db: any,
    commentId: string
  ): Promise<AdminResult> {
    const comment = await db.prepare(
      'SELECT id, post_id FROM comments WHERE id = ?'
    ).bind(commentId).first() as { id: number; post_id: number } | null;

    if (!comment) {
      return {
        success: false,
        message: 'Comment not found',
        statusCode: 404
      };
    }

    await SoftDeleteHelper.softDelete(db, 'comments', commentId);

    return {
      success: true,
      data: { deleted: true, postId: comment.post_id }
    };
  }

  static async getUsers(
    db: any,
    query: AdminUserListQuery
  ): Promise<AdminResult> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(PAGINATION_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || PAGINATION_CONSTANTS.DEFAULT_PAGE_SIZE));
    const role = query.role || 'all';
    const status = query.status || 'all';
    const includeDeleted = query.includeDeleted || false;
    const offset = (page - 1) * limit;

    let sql = `
      SELECT u.id, u.username, u.email, u.display_name, u.avatar_url, u.bio,
             u.role, u.status, u.oauth_provider, u.oauth_id,
             u.created_at, u.updated_at, u.last_login_at, u.deleted_at
      FROM users u
      WHERE 1=1
    `;

    const params: any[] = [];

    if (!includeDeleted) {
      sql += ' AND u.deleted_at IS NULL';
    }

    if (role !== 'all') {
      sql += ' AND u.role = ?';
      params.push(role);
    }

    if (status !== 'all') {
      sql += ' AND u.status = ?';
      params.push(status);
    }

    sql += ' ORDER BY u.created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const { results } = await db.prepare(sql).bind(...params).all();

    let countSql = `
      SELECT COUNT(*) as total FROM users u
      WHERE 1=1
    `;
    const countParams: any[] = [];

    if (!includeDeleted) {
      countSql += ' AND u.deleted_at IS NULL';
    }

    if (role !== 'all') {
      countSql += ' AND u.role = ?';
      countParams.push(role);
    }

    if (status !== 'all') {
      countSql += ' AND u.status = ?';
      countParams.push(status);
    }

    const countResult = await db.prepare(countSql).bind(...countParams).first() as TotalResult | null;
    const total = countResult?.total || 0;

    return {
      success: true,
      data: {
        users: results,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      }
    };
  }

  static async updateUserStatus(
    db: any,
    userId: string,
    status: string,
    currentUserId: number,
    cache?: any
  ): Promise<AdminResult> {
    if (!DATABASE_CONSTANTS.USER_STATUSES.includes(status as any)) {
      return {
        success: false,
        message: `Status must be one of: ${DATABASE_CONSTANTS.USER_STATUSES.join(', ')}`,
        statusCode: 400
      };
    }

    const user = await db.prepare(
      'SELECT id, username FROM users WHERE id = ?'
    ).bind(userId).first() as { id: number; username: string } | null;

    if (!user) {
      return {
        success: false,
        message: 'User not found',
        statusCode: 404
      };
    }

    if (userId === currentUserId.toString()) {
      return {
        success: false,
        message: 'You cannot change your own account status',
        statusCode: 403
      };
    }

    await db.prepare(
      'UPDATE users SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ).bind(status, userId).run();

    // 非活跃状态立即撤销全部 Refresh Token，并写入 KV 短时吊销标记阻断未过期的 Access Token
    if (status !== 'active') {
      await RefreshTokenService.revokeAllUserTokens(db, Number(userId));
      if (cache) {
        await cache.put(`user:disabled:${userId}`, '1', { expirationTtl: AUTH_CONSTANTS.JWT_ACCESS_TOKEN_EXPIRY });
      }
    } else if (cache) {
      await cache.delete(`user:disabled:${userId}`);
    }

    return {
      success: true,
      data: { updated: true, username: user.username }
    };
  }

  static async updateUserRole(
    db: any,
    userId: string,
    role: string
  ): Promise<AdminResult> {
    if (!DATABASE_CONSTANTS.ROLES.includes(role as any)) {
      return {
        success: false,
        message: `Role must be one of: ${DATABASE_CONSTANTS.ROLES.join(', ')}`,
        statusCode: 400
      };
    }

    const user = await db.prepare(
      'SELECT id, username FROM users WHERE id = ?'
    ).bind(userId).first() as { id: number; username: string } | null;

    if (!user) {
      return {
        success: false,
        message: 'User not found',
        statusCode: 404
      };
    }

    await db.prepare(
      'UPDATE users SET role = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?'
    ).bind(role, userId).run();

    return {
      success: true,
      data: { updated: true, username: user.username }
    };
  }

  static async deleteUser(
    db: any,
    userId: string,
    currentUserId: number,
    cache?: any
  ): Promise<AdminResult> {
    const user = await db.prepare(
      'SELECT id, username FROM users WHERE id = ?'
    ).bind(userId).first() as { id: number; username: string } | null;

    if (!user) {
      return {
        success: false,
        message: 'User not found',
        statusCode: 404
      };
    }

    if (userId === currentUserId.toString()) {
      return {
        success: false,
        message: 'You cannot delete your own account',
        statusCode: 403
      };
    }

    await SoftDeleteHelper.softDelete(db, 'users', userId);
    await RefreshTokenService.revokeAllUserTokens(db, Number(userId));
    if (cache) {
      await cache.put(`user:disabled:${userId}`, '1', { expirationTtl: AUTH_CONSTANTS.JWT_ACCESS_TOKEN_EXPIRY });
    }

    return {
      success: true,
      data: { deleted: true, username: user.username }
    };
  }

  static async getSettings(env: any): Promise<AdminResult> {
    const [siteName, comments, like, registration, rss, search] = await Promise.all([
      getConfigValue(env, 'site_name', 'Personal Blog'),
      isFeatureEnabled(env, 'feature_comments'),
      isFeatureEnabled(env, 'feature_like'),
      isFeatureEnabled(env, 'feature_registration'),
      isFeatureEnabled(env, 'feature_rss'),
      isFeatureEnabled(env, 'feature_search'),
    ]);

    const settings = {
      siteName: String(siteName || 'Personal Blog'),
      environment: env.ENVIRONMENT || 'development',
      features: {
        comments,
        like,
        registration,
        rss,
        search,
      }
    };

    return {
      success: true,
      data: { settings }
    };
  }

  static async getDigestQueueFailures(db: any, limit: number = 50): Promise<AdminResult> {
    const safeLimit = Math.min(100, Math.max(1, limit));
    try {
      const { results } = await db.prepare(`
        SELECT q.id, q.user_id, q.notification_id, q.digest_type, q.scheduled_at,
               q.retry_count, q.error_message, q.created_at,
               u.username, u.email, n.title as notification_title
        FROM email_digest_queue q
        LEFT JOIN users u ON q.user_id = u.id
        LEFT JOIN notifications n ON q.notification_id = n.id
        WHERE q.is_sent = 0 AND COALESCE(q.retry_count, 0) > 0
        ORDER BY q.scheduled_at DESC
        LIMIT ?
      `).bind(safeLimit).all();

      return {
        success: true,
        data: { items: results || [] }
      };
    } catch {
      // 兼容早期线上表缺少 retry_count / error_message 或队列未初始化的场景，避免管理端报错 500
      try {
        const { results } = await db.prepare(`
          SELECT q.id, q.user_id, q.notification_id, q.digest_type, q.scheduled_at,
                 0 as retry_count, NULL as error_message, q.created_at,
                 u.username, u.email, n.title as notification_title
          FROM email_digest_queue q
          LEFT JOIN users u ON q.user_id = u.id
          LEFT JOIN notifications n ON q.notification_id = n.id
          WHERE q.is_sent = 0
          ORDER BY q.scheduled_at DESC
          LIMIT ?
        `).bind(safeLimit).all();

        return {
          success: true,
          data: { items: results || [] }
        };
      } catch {
        return {
          success: true,
          data: { items: [] }
        };
      }
    }
  }

  static async retryDigestQueueItem(db: any, id: string): Promise<AdminResult> {
    const existing = await db.prepare(
      'SELECT id FROM email_digest_queue WHERE id = ? AND is_sent = 0'
    ).bind(id).first();

    if (!existing) {
      return {
        success: false,
        message: 'Digest queue item not found or already sent',
        statusCode: 404
      };
    }

    await db.prepare(
      'UPDATE email_digest_queue SET retry_count = 0, error_message = NULL, scheduled_at = CURRENT_TIMESTAMP WHERE id = ?'
    ).bind(id).run();

    return {
      success: true,
      data: { retried: true }
    };
  }
}
