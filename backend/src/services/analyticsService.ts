/**
 * 数据分析服务
 *
 * 功能：
 * - 系统统计数据
 * - 热门文章统计
 * - 文章分析
 * - 用户统计
 * - 页面访问追踪
 *
 * @author 博客系统
 * @version 1.1.0
 * @created 2026-02-16
 * @updated 2026-02-18 - 添加类型安全
 */

import { safeParseInt } from '../utils/validation';
import { ANALYTICS_CONSTANTS } from '../config/constants';
import type { CountResult, SumResult, PostRow } from '../types/database';

export interface AnalyticsResult {
  success: boolean;
  data?: any;
  message?: string;
  statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503;
}

export class AnalyticsService {
  static async getOverview(db: any): Promise<AnalyticsResult> {
    const totalPostsResult = await db.prepare(
      'SELECT COUNT(*) as count FROM posts WHERE status = ? AND deleted_at IS NULL'
    ).bind('published').first() as CountResult | null;
    const totalPosts = totalPostsResult?.count || 0;

    const totalUsersResult = await db.prepare(
      'SELECT COUNT(*) as count FROM users WHERE status = ? AND deleted_at IS NULL'
    ).bind('active').first() as CountResult | null;
    const totalUsers = totalUsersResult?.count || 0;

    const totalCommentsResult = await db.prepare(
      'SELECT COUNT(*) as count FROM comments WHERE status = ? AND deleted_at IS NULL'
    ).bind('approved').first() as CountResult | null;
    const totalComments = totalCommentsResult?.count || 0;

    const totalViewsResult = await db.prepare(
      'SELECT SUM(view_count) as total FROM posts WHERE deleted_at IS NULL'
    ).first() as SumResult | null;
    const totalViews = totalViewsResult?.total || 0;

    const { results: recentPosts } = await db.prepare(`
      SELECT id, title, slug, published_at as createdAt
      FROM posts 
      WHERE status = 'published' AND deleted_at IS NULL
      ORDER BY published_at DESC 
      LIMIT 5
    `).all();

    const { results: recentComments } = await db.prepare(`
      SELECT c.id, c.content, c.created_at as createdAt,
             u.username, u.display_name as displayName, u.avatar_url as avatarUrl
      FROM comments c
      LEFT JOIN users u ON c.user_id = u.id
      WHERE c.status = 'approved' AND c.deleted_at IS NULL AND u.deleted_at IS NULL
      ORDER BY c.created_at DESC
      LIMIT 5
    `).all();

    const viewTrend = await this.getViewTrend(db, null, 7);

    return {
      success: true,
      data: {
        totalPosts,
        totalComments,
        totalUsers,
        totalViews,
        recentPosts,
        recentComments,
        viewTrend
      }
    };
  }

  static async getStats(db: any): Promise<AnalyticsResult> {
    const totalPostsResult = await db.prepare(
      'SELECT COUNT(*) as count FROM posts WHERE status = ? AND deleted_at IS NULL'
    ).bind('published').first() as CountResult | null;
    const totalPosts = totalPostsResult?.count || 0;

    const totalUsersResult = await db.prepare(
      'SELECT COUNT(*) as count FROM users WHERE status = ? AND deleted_at IS NULL'
    ).bind('active').first() as CountResult | null;
    const totalUsers = totalUsersResult?.count || 0;

    const totalCommentsResult = await db.prepare(
      'SELECT COUNT(*) as count FROM comments WHERE status = ? AND deleted_at IS NULL'
    ).bind('approved').first() as CountResult | null;
    const totalComments = totalCommentsResult?.count || 0;

    const totalViewsResult = await db.prepare(
      'SELECT SUM(view_count) as total FROM posts WHERE deleted_at IS NULL'
    ).first() as SumResult | null;
    const totalViews = totalViewsResult?.total || 0;

    const now = new Date();
    const todayUtcStart = `${now.toISOString().slice(0, 10)} 00:00:00`;

    const todayViewsResult = await db.prepare(`
      SELECT COUNT(*) as count FROM view_history WHERE created_at >= ?
    `).bind(todayUtcStart).first() as CountResult | null;
    const todayViews = todayViewsResult?.count || 0;

    const viewTrend = await this.getViewTrend(db, null, 7);

    const { results: categoryStats } = await db.prepare(`
      SELECT c.name, c.slug, c.post_count
      FROM categories c
      WHERE c.deleted_at IS NULL
      ORDER BY c.post_count DESC
    `).all();

    const { results: tagStats } = await db.prepare(`
      SELECT t.name, t.slug, t.post_count
      FROM tags t
      WHERE t.deleted_at IS NULL
      ORDER BY t.post_count DESC
      LIMIT 10
    `).all();

    return {
      success: true,
      data: {
        overview: {
          totalPosts,
          totalUsers,
          totalComments,
          totalViews,
          todayViews
        },
        viewTrend,
        categoryStats,
        tagStats
      }
    };
  }

  static async getHotPosts(db: any, limit: number, days: number): Promise<AnalyticsResult> {
    const timeRange = new Date();
    timeRange.setDate(timeRange.getDate() - days);

    const { results } = await db.prepare(`
      SELECT p.id, p.title, p.slug, p.view_count, p.like_count, p.comment_count,
             p.published_at, p.cover_image,
             u.username as author_name, u.display_name as author_display_name
      FROM posts p
      LEFT JOIN users u ON p.author_id = u.id
      WHERE p.status = 'published' AND p.visibility = 'public' AND p.deleted_at IS NULL AND u.deleted_at IS NULL
        AND p.published_at >= ?
      ORDER BY p.view_count DESC, p.like_count DESC
      LIMIT ?
    `).bind(timeRange.toISOString(), limit).all();

    return {
      success: true,
      data: {
        hotPosts: results,
        limit,
        days
      }
    };
  }

  static async getPostAnalytics(db: any, postId: string): Promise<AnalyticsResult> {
    if (!postId) {
      return {
        success: false,
        message: 'Invalid post ID',
        statusCode: 400
      };
    }

    const post = await db.prepare(
      'SELECT id, title, slug FROM posts WHERE id = ? AND deleted_at IS NULL'
    ).bind(postId).first() as Pick<PostRow, 'id' | 'title' | 'slug'> | null;

    if (!post) {
      return {
        success: false,
        message: 'Post not found',
        statusCode: 404
      };
    }

    const { results: postStats } = await db.prepare(`
      SELECT p.view_count, p.like_count, p.comment_count, p.created_at, p.published_at,
             COUNT(DISTINCT vh.user_id) as unique_visitors
      FROM posts p
      LEFT JOIN view_history vh ON vh.post_id = p.id
      WHERE p.id = ?
      GROUP BY p.id
    `).bind(postId).all();

    const viewTrend = await this.getViewTrend(db, postId, 7);

    // 流量来源（referrer）维度已废弃：view_history 表从未建立 referrer 列，
    // 该查询历史上必然抛 "no such column: referrer"，导致整个单篇分析接口 500。
    // 在任何 schema 版本里都没有该字段，前端也没有消费 referrerStats，故直接移除。
    // 若将来要恢复来源统计，需先在 schema 中加列并同步前端展示。

    return {
      success: true,
      data: {
        post: {
          id: post.id,
          title: post.title,
          slug: post.slug
        },
        stats: postStats[0] || {},
        viewTrend
      }
    };
  }

  static async getUserAnalytics(db: any, limit: number): Promise<AnalyticsResult> {
    // 不读 users.post_count/comment_count（schema 里的死列，无维护触发器恒为 0），
    // 与 userService.getUserProfile 一致用子查询实时统计，口径对齐避免排序漂移。
    const { results } = await db.prepare(`
      SELECT u.id, u.username, u.display_name, u.email, u.avatar_url,
             (SELECT COUNT(*) FROM posts WHERE author_id = u.id AND status = 'published' AND deleted_at IS NULL) as post_count,
             (SELECT COUNT(*) FROM comments WHERE user_id = u.id AND deleted_at IS NULL) as comment_count,
             u.created_at, u.last_login_at
      FROM users u
      WHERE u.status = 'active' AND u.deleted_at IS NULL
      ORDER BY (post_count + comment_count) DESC
      LIMIT ?
    `).bind(limit).all();

    return {
      success: true,
      data: {
        users: results,
        limit
      }
    };
  }

  static async trackView(db: any, postId: string, userId: number | null, ip: string, _referrer?: string | null): Promise<AnalyticsResult> {
    // _referrer 保留为可选参数以兼容调用方签名，但不再写入：
    // view_history 表没有 referrer 列，历史上的 INSERT 会抛 "no such column" 使埋点静默失败。
    if (!postId) {
      return {
        success: false,
        message: 'postId is required for tracking',
        statusCode: 400
      };
    }

    const post = await db.prepare(
      "SELECT id FROM posts WHERE id = ? AND status = 'published' AND visibility != 'private' AND deleted_at IS NULL"
    ).bind(postId).first();

    if (!post) {
      return {
        success: false,
        message: 'Post not found',
        statusCode: 404
      };
    }

    await db.prepare(`
      INSERT INTO view_history (post_id, user_id, ip_address, created_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    `).bind(postId, userId, ip).run();

    return {
      success: true,
      data: { tracked: true }
    };
  }

  private static async getViewTrend(db: any, postId: string | null, days: number): Promise<any[]> {
    const startDate = new Date();
    startDate.setUTCDate(startDate.getUTCDate() - (days - 1));
    const startUtc = `${startDate.toISOString().slice(0, 10)} 00:00:00`;

    const sql = postId
      ? `SELECT date(created_at) as day, COUNT(*) as count
         FROM view_history
         WHERE post_id = ? AND created_at >= ?
         GROUP BY date(created_at)`
      : `SELECT date(created_at) as day, COUNT(*) as count
         FROM view_history
         WHERE created_at >= ?
         GROUP BY date(created_at)`;

    const { results } = postId
      ? await db.prepare(sql).bind(postId, startUtc).all()
      : await db.prepare(sql).bind(startUtc).all();

    const countByDay = new Map<string, number>();
    for (const row of (results || []) as Array<{ day: string; count: number }>) {
      if (row.day) {
        countByDay.set(row.day, row.count || 0);
      }
    }

    const viewTrend = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = new Date();
      date.setUTCDate(date.getUTCDate() - i);
      const dayKey = date.toISOString().slice(0, 10);
      viewTrend.push({
        date: dayKey,
        views: countByDay.get(dayKey) || 0
      });
    }

    return viewTrend;
  }
}
