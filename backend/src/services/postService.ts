/**
 * 文章服务
 *
 * 功能：
 * - 文章列表查询
 * - 文章详情获取
 * - 文章CRUD操作
 * - 文章点赞/收藏
 * - 阅读历史/进度
 * - 搜索功能
 * - 密码验证
 *
 * @author 博客系统
 * @version 1.1.0
 * @created 2026-02-16
 * @updated 2026-02-18 - 文章密码 Token 使用独立密钥
 */

import bcrypt from 'bcryptjs';
import { createModuleLogger } from '../utils/logger';

const logger = createModuleLogger('post');
import { generateToken, asSecret, asJWTToken, verifyToken } from '../utils/jwt';
import {
  validateLength,
  sanitizeInput,
  sanitizeMarkdown,
  generateSlug,
  safeParseInt
} from '../utils/validation';
import { SoftDeleteHelper } from '../utils/softDeleteHelper';
import { createInteractionNotification } from './notificationService';
import { isInteractionSubtypeEnabled } from './notificationSettingsService';
import {
  AUTH_CONSTANTS,
  POST_CONSTANTS,
  NOTIFICATION_PREVIEW_CONSTANTS,
  POST_PASSWORD_TOKEN_CONSTANTS,
  VALIDATION_CONSTANTS,
} from '../config/constants';
import type { 
  PostRow, 
  PostDetailRow, 
  PostBasicRow,
  CountResult,
  TotalResult,
  TagRow,
  LikeStatusRow,
  FavoriteStatusRow
} from '../types/database';
import {
  POST_LIST_COLUMNS,
  attachTagsToPosts,
  fetchTagsForPost,
} from '../repositories/postRepository';

function getPostPasswordSecret(env: any): string {
  return env.POST_PASSWORD_SECRET || env.JWT_SECRET;
}

export interface PostListQuery {
  page?: number;
  limit?: number;
  category?: string;
  tag?: string;
  author?: string;
  search?: string;
  sortBy?: string;
  order?: 'asc' | 'desc';
}

/**
 * 后台文章列表查询。与公开列表分开的原因：后台要能看草稿/归档并按关键词检索，
 * 公开列表永远只返回 published，混用一个类型容易让筛选条件从后台漏到前台。
 */
export interface AdminPostListQuery {
  page?: number;
  limit?: number;
  /** draft / published / archived；其它值按「全部」处理 */
  status?: string;
  /** 只匹配标题与摘要：正文 LIKE 代价高，且后台列表不展示正文 */
  keyword?: string;
}

export interface CreatePostRequest {
  title: string;
  content: string;
  summary?: string;
  categoryId?: number;
  columnId?: number;
  tags?: number[];
  coverImage?: string;
  status?: 'draft' | 'published';
  visibility?: 'public' | 'private' | 'password';
  password?: string;
  isPinned?: boolean;
  pinOrder?: number;
}

export interface UpdatePostRequest {
  title?: string;
  content?: string;
  summary?: string;
  categoryId?: number | null;
  columnId?: number | null;
  tags?: number[];
  coverImage?: string | null;
  status?: 'draft' | 'published';
  visibility?: 'public' | 'private' | 'password';
  password?: string;
  isPinned?: boolean;
  pinOrder?: number;
}

export interface SearchResult {
  success: boolean;
  posts?: any[];
  total?: number;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  message?: string;
  statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503;
}

function escapeFts5Query(query: string): string {
  if (!query || typeof query !== 'string') {
    return '';
  }

  const trimmed = query.trim();
  const barewordPattern = /^[\w\u0080-\uFFFF]+$/;

  if (barewordPattern.test(trimmed)) {
    return trimmed;
  }

  const escaped = trimmed.replace(/"/g, '""');
  return `"${escaped}"`;
}

function extractImageUrls(content: string): string[] {
  const urls: string[] = [];
  const markdownRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
  let match;
  while ((match = markdownRegex.exec(content)) !== null) {
    urls.push(match[2]);
  }
  const htmlRegex = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
  while ((match = htmlRegex.exec(content)) !== null) {
    urls.push(match[1]);
  }
  return urls;
}

/**
 * 从 URL 提取 R2 对象 key（storage.delete 的入参）。
 *
 * key 形态由 uploadService.generateFilename 决定：
 * - 图片：`${timestamp}-${rand}.${ext}`（根级，如 1730000000000-a1b2c3d4.png）
 * - 附件：`files/${timestamp}-${rand}.${ext}`（带 files/ 前缀，如 files/1730000000000-a1b2c3d4.pdf）
 * key 必须整体保留、不能截断 files/ 前缀：URL 里 files/ 是 key 的组成部分而非路径噪音，
 * 截掉后 storage.delete('xxx.pdf') 与真实 key 'files/xxx.pdf' 对不上——附件删不掉，
 * 还可能误删根级同名对象（删错 key）。故 files/ 前缀与末段文件名一起返回。
 */
function extractFilenameFromUrl(url: string): string | null {
  const keyFromPath = (path: string): string | null => {
    const segments = path.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    if (!last) return null;
    return segments[segments.length - 2] === 'files' ? `files/${last}` : last;
  };
  try {
    return keyFromPath(new URL(url).pathname);
  } catch {
    return keyFromPath(url.split('?')[0]);
  }
}

/**
 * 「公开可见文章」的统一软删过滤条件：文章未软删，且作者未软删。
 *
 * 为什么必须统一：列表/相邻/推荐/热榜/后台各查询原先各自手写 WHERE 片段，
 * 漏掉作者软删过滤会让被删作者的文章从公开出口漏出，列表与 count 条件不一致
 * 会让分页 total 虚高。所有对外可见的文章查询都用这个函数拼条件，禁止再手写。
 * 用 EXISTS 而非 JOIN：调用方不一定 join users（相邻/推荐/热榜就没有 join），两种场景都适用。
 */
export function buildPostVisibilityWhere(alias: string = 'p'): string {
  return `${alias}.deleted_at IS NULL AND EXISTS (SELECT 1 FROM users au WHERE au.id = ${alias}.author_id AND au.deleted_at IS NULL)`;
}

/**
 * 推荐候选池大小。推荐只需要 5 条，取 20 条足以保证「每次看着不一样」，
 * 再大只是把排序成本转移到 D1（原 ORDER BY RANDOM() 的代价就在这里）。
 */
const RECOMMENDED_POOL_SIZE = 20;

/** Fisher-Yates 原地打散；推荐结果的随机性从 SQL 移到内存，避免全表随机排序。 */
function shuffleInPlace<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export class PostService {
  static async getPostList(
    db: any,
    query: PostListQuery
  ): Promise<{ success: boolean; posts?: any[]; pagination?: any; message?: string }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || POST_CONSTANTS.DEFAULT_PAGE_SIZE));
    let category = (query.category === 'null' || !query.category) ? undefined : query.category;
    let tag = (query.tag === 'null' || !query.tag) ? undefined : query.tag;
    const author = query.author;
    const search = query.search;
    const sortBy = query.sortBy || 'published_at';
    const order = query.order === 'asc' ? 'ASC' : 'DESC';
    const offset = (page - 1) * limit;

    const allowedSortFields = ['published_at', 'view_count', 'like_count', 'comment_count', 'created_at'];
    const finalSortBy = allowedSortFields.includes(sortBy) ? sortBy : 'published_at';

    let sql = `
      SELECT ${POST_LIST_COLUMNS}, p.visibility, p.is_pinned, p.pin_order
      FROM posts p
      LEFT JOIN users u ON p.author_id = u.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN columns col ON p.column_id = col.id
      WHERE p.status = 'published' AND p.visibility IN ('public', 'password') AND ${buildPostVisibilityWhere('p')}
      AND (col.status IS NULL OR col.status != 'hidden')
    `;

    const params: any[] = [];

    if (category) {
      sql += ` AND c.slug = ? AND c.deleted_at IS NULL`;
      params.push(category);
    }

    if (tag) {
      sql += ` AND p.id IN (
        SELECT pt.post_id FROM post_tags pt
        JOIN tags t ON pt.tag_id = t.id
        WHERE t.slug = ? AND t.deleted_at IS NULL
      )`;
      params.push(tag);
    }

    if (author) {
      sql += ` AND u.username = ?`;
      params.push(author);
    }

    if (search) {
      const searchTerm = `%${search}%`;
      sql += ` AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)`;
      params.push(searchTerm, searchTerm, searchTerm);
    }

    sql += ` ORDER BY p.is_pinned DESC, p.pin_order ASC, p.${finalSortBy} ${order} LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const { results } = await db.prepare(sql).bind(...params).all();

    let countSql = `SELECT COUNT(*) as total FROM posts p
                    LEFT JOIN categories c ON p.category_id = c.id
                    LEFT JOIN users u ON p.author_id = u.id
                    LEFT JOIN columns col ON p.column_id = col.id
                    WHERE p.status = 'published' AND p.visibility IN ('public', 'password') AND ${buildPostVisibilityWhere('p')}
                    AND (col.status IS NULL OR col.status != 'hidden')`;
    const countParams: any[] = [];

    if (category) {
      countSql += ' AND c.slug = ? AND c.deleted_at IS NULL';
      countParams.push(category);
    }

    if (tag) {
      countSql += ` AND p.id IN (
        SELECT pt.post_id FROM post_tags pt
        JOIN tags t ON pt.tag_id = t.id
        WHERE t.slug = ? AND t.deleted_at IS NULL
      )`;
      countParams.push(tag);
    }

    if (author) {
      countSql += ' AND u.username = ?';
      countParams.push(author);
    }

    if (search) {
      const searchTerm = `%${search}%`;
      countSql += ' AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)';
      countParams.push(searchTerm, searchTerm, searchTerm);
    }

    const countResult = await db.prepare(countSql).bind(...countParams).first() as TotalResult | null;
    const total = countResult?.total || 0;

    const postsWithTags = await attachTagsToPosts(db, results);

    return {
      success: true,
      posts: postsWithTags,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async getAdminPostList(
    db: any,
    query: AdminPostListQuery
  ): Promise<{ success: boolean; posts?: any[]; pagination?: any }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || POST_CONSTANTS.DEFAULT_PAGE_SIZE));
    const offset = (page - 1) * limit;

    // status 走白名单：非法值不能拼进 SQL，也不能被当成「全部」静默兜底给前端造成误导
    const allowedStatuses = ['draft', 'published', 'archived'];
    const status = query.status && allowedStatuses.includes(query.status) ? query.status : undefined;
    const keyword = query.keyword?.trim();

    // 列表与 count 共用同一份 where + 参数，避免筛选后分页 total 虚高
    let where = buildPostVisibilityWhere('p');
    const filterParams: any[] = [];

    if (status) {
      where += ' AND p.status = ?';
      filterParams.push(status);
    }

    if (keyword) {
      const searchTerm = `%${keyword}%`;
      where += ' AND (p.title LIKE ? OR p.summary LIKE ?)';
      filterParams.push(searchTerm, searchTerm);
    }

    const { results } = await db.prepare(`
      SELECT ${POST_LIST_COLUMNS}, p.status, p.updated_at
      FROM posts p
      LEFT JOIN users u ON p.author_id = u.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN columns col ON p.column_id = col.id
      WHERE ${where}
      ORDER BY p.created_at DESC
      LIMIT ? OFFSET ?
    `).bind(...filterParams, limit, offset).all();

    // count 必须与列表查询同一份条件（含筛选），否则被删作者/筛选结果会让分页 total 虚高。
    const countResult = await db.prepare(
      `SELECT COUNT(*) as total FROM posts p WHERE ${where}`
    ).bind(...filterParams).first() as TotalResult | null;
    const total = countResult?.total || 0;

    const postsWithTags = await attachTagsToPosts(db, results);

    return {
      success: true,
      posts: postsWithTags,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async getAdminPostDetail(
    db: any,
    postId: string,
    userId: number,
    userRole: string
  ): Promise<{ success: boolean; post?: any; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    const post = await db.prepare(`
      SELECT p.*,
             u.username as author_username,
             u.display_name as author_name,
             u.avatar_url as author_avatar,
             u.bio as author_bio,
             c.name as category_name,
             c.slug as category_slug,
             c.color as category_color,
             c.icon as category_icon,
             col.id as column_id,
             col.name as column_name,
             col.slug as column_slug
      FROM posts p
      LEFT JOIN users u ON p.author_id = u.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN columns col ON p.column_id = col.id
      WHERE p.id = ?
    `).bind(postId).first() as (PostRow & {
      author_username?: string;
      author_name?: string;
      author_avatar?: string | null;
      author_bio?: string | null;
      category_name?: string;
      category_slug?: string;
      category_color?: string;
      category_icon?: string;
      column_name?: string;
      column_slug?: string;
    }) | null;

    if (!post) {
      return {
        success: false,
        message: 'The requested post does not exist',
        statusCode: 404
      };
    }

    if (post.author_id !== userId && userRole !== 'admin') {
      return {
        success: false,
        message: 'You do not have permission to view this post',
        statusCode: 403
      };
    }

    const tags = await fetchTagsForPost(db, post.id);

    return {
      success: true,
      post: {
        ...post,
        tags
      }
    };
  }

  static async searchPosts(
    db: any,
    env: any,
    query: {
      q?: string;
      category?: string;
      tag?: string;
      page?: number;
      limit?: number;
      sort?: string;
      order?: string;
      useFts?: boolean;
    },
    isFeatureEnabled: (env: any, feature: string) => Promise<boolean>
  ): Promise<SearchResult> {
    const isSearchEnabled = await isFeatureEnabled(env, 'feature_search');
    if (!isSearchEnabled) {
      return {
        success: false,
        message: '搜索功能已关闭',
        statusCode: 403
      };
    }

    const q = query.q;
    let category = (query.category === 'null' || !query.category) ? undefined : query.category;
    let tag = (query.tag === 'null' || !query.tag) ? undefined : query.tag;
    const useFts = query.useFts !== false;
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || POST_CONSTANTS.DEFAULT_PAGE_SIZE));
    const sort = query.sort || 'published_at';
    const order = query.order === 'asc' ? 'ASC' : 'DESC';
    const offset = (page - 1) * limit;

    const allowedSortFields = ['published_at', 'view_count', 'like_count', 'comment_count', 'relevance'];
    const finalSortBy = allowedSortFields.includes(sort) ? sort : 'published_at';

    let sql: string;
    let params: any[] = [];

    const trimmedQ = (q || '').trim();
    const hasChinese = /[\u4e00-\u9fa5]/.test(trimmedQ);
    // trigram 分词要求至少 3 个字符；1-2 个汉字仍走 LIKE 回退，>= 3 个汉字走 posts_fts_trigram
    const useTrigramFts = hasChinese && useFts && trimmedQ.length >= 3;
    const useUnicodeFts = !hasChinese && useFts && trimmedQ.length > 0;
    const shouldUseFts = useTrigramFts || useUnicodeFts;
    const ftsTable = useTrigramFts ? 'posts_fts_trigram' : 'posts_fts';
    const escapedQuery = shouldUseFts
      ? (useTrigramFts ? `"${trimmedQ.replace(/"/g, '""')}"` : escapeFts5Query(trimmedQ))
      : '';

    if (shouldUseFts) {
      sql = `
        SELECT ${POST_LIST_COLUMNS}, ${ftsTable}.rank as search_rank
        FROM ${ftsTable}
        JOIN posts p ON ${ftsTable}.rowid = p.id
        LEFT JOIN users u ON p.author_id = u.id
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN columns col ON p.column_id = col.id
        WHERE ${ftsTable} MATCH ? AND p.status = 'published' AND p.visibility = 'public' AND p.deleted_at IS NULL AND u.deleted_at IS NULL
      `;
      params.push(escapedQuery);
    } else {
      sql = `
        SELECT ${POST_LIST_COLUMNS}
        FROM posts p
        LEFT JOIN users u ON p.author_id = u.id
        LEFT JOIN columns col ON p.column_id = col.id
        LEFT JOIN categories c ON p.category_id = c.id
        WHERE p.status = 'published' AND p.visibility = 'public' AND p.deleted_at IS NULL AND u.deleted_at IS NULL
      `;

      if (q) {
        const searchTerm = `%${q}%`;
        sql += ` AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)`;
        params.push(searchTerm, searchTerm, searchTerm);
      }
    }

    if (category) {
      sql += ` AND c.slug = ? AND c.deleted_at IS NULL`;
      params.push(category);
    }

    if (tag) {
      sql += ` AND p.id IN (
        SELECT pt.post_id FROM post_tags pt
        JOIN tags t ON pt.tag_id = t.id
        WHERE t.slug = ? AND t.deleted_at IS NULL
      )`;
      params.push(tag);
    }

    if (finalSortBy === 'relevance' && q) {
      if (shouldUseFts) {
        sql += ` ORDER BY ${ftsTable}.rank ASC, p.published_at DESC LIMIT ? OFFSET ?`;
      } else {
        sql += ` ORDER BY 
          CASE 
            WHEN p.title LIKE ? THEN 0
            WHEN p.summary LIKE ? THEN 1
            WHEN p.content LIKE ? THEN 2
            ELSE 3
          END, p.published_at DESC LIMIT ? OFFSET ?`;
        const searchTerm = `%${q}%`;
        params.push(searchTerm, searchTerm, searchTerm);
      }
      params.push(limit, offset);
    } else {
      const sortField = finalSortBy === 'relevance' ? 'published_at' : finalSortBy;
      sql += ` ORDER BY p.${sortField} ${order} LIMIT ? OFFSET ?`;
      params.push(limit, offset);
    }

    const { results } = await db.prepare(sql).bind(...params).all();

    let countSql: string;
    let countParams: any[] = [];

    if (shouldUseFts) {
      countSql = `
        SELECT COUNT(*) as total
        FROM ${ftsTable}
        JOIN posts p ON ${ftsTable}.rowid = p.id
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN users u ON p.author_id = u.id
        WHERE ${ftsTable} MATCH ? AND p.status = 'published' AND p.visibility = 'public' AND p.deleted_at IS NULL AND u.deleted_at IS NULL
      `;
      countParams.push(escapedQuery);
    } else {
      countSql = `SELECT COUNT(*) as total FROM posts p
                  LEFT JOIN categories c ON p.category_id = c.id
                  LEFT JOIN users u ON p.author_id = u.id
                  WHERE p.status = 'published' AND p.visibility = 'public' AND p.deleted_at IS NULL AND u.deleted_at IS NULL`;

      if (q) {
        const searchTerm = `%${q}%`;
        countSql += ' AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)';
        countParams.push(searchTerm, searchTerm, searchTerm);
      }
    }

    if (category) {
      countSql += ' AND c.slug = ? AND c.deleted_at IS NULL';
      countParams.push(category);
    }

    if (tag) {
      countSql += ` AND p.id IN (
        SELECT pt.post_id FROM post_tags pt
        JOIN tags t ON pt.tag_id = t.id
        WHERE t.slug = ? AND t.deleted_at IS NULL
      )`;
      countParams.push(tag);
    }

    const countResult = await db.prepare(countSql).bind(...countParams).first() as TotalResult | null;
    const total = countResult?.total || 0;

    const postsWithTags = await attachTagsToPosts(db, results);

    return {
      success: true,
      posts: postsWithTags,
      total,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async getPostBySlug(
    db: any,
    env: any,
    slug: string,
    currentUser: any,
    postToken?: string
  ): Promise<{ success: boolean; post?: any; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503; requiresPassword?: boolean }> {
    const post = await db.prepare(`
      SELECT p.*,
             u.username as author_username,
             u.display_name as author_name,
             u.avatar_url as author_avatar,
             u.bio as author_bio,
             c.name as category_name,
             c.slug as category_slug,
             c.color as category_color,
             c.icon as category_icon,
             col.id as column_id,
             col.name as column_name,
             col.slug as column_slug
      FROM posts p
      LEFT JOIN users u ON p.author_id = u.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN columns col ON p.column_id = col.id
      WHERE p.slug = ? AND ${buildPostVisibilityWhere('p')} AND (u.id IS NULL OR u.deleted_at IS NULL)
    `).bind(slug).first() as (PostRow & {
      author_username?: string;
      author_name?: string;
      author_avatar?: string | null;
      author_bio?: string | null;
      category_name?: string;
      category_slug?: string;
      category_color?: string;
      category_icon?: string;
      column_name?: string;
      column_slug?: string;
    }) | null;

    if (!post) {
      return {
        success: false,
        message: 'The requested post does not exist or is not published',
        statusCode: 404
      };
    }

    const isAuthor = currentUser && currentUser.userId === post.author_id;
    const isAdmin = currentUser && currentUser.role === 'admin';

    if (post.visibility === 'private' && !isAuthor && !isAdmin) {
      return {
        success: false,
        message: 'This post is private and only accessible by the author',
        statusCode: 403
      };
    }

    if (post.visibility === 'password') {
      // 携带有效访问令牌时返回完整内容，否则要求输入密码
      const hasValidToken = postToken
        ? await PostService.verifyPostToken(env, postToken, post.id)
        : false;

      if (!hasValidToken) {
        return {
          success: true,
          requiresPassword: true,
          post: {
            id: post.id,
            title: post.title,
            slug: post.slug,
            summary: post.summary,
            cover_image: post.cover_image,
            visibility: post.visibility,
            requires_password: true,
            author_username: post.author_username,
            author_name: post.author_name,
            author_avatar: post.author_avatar,
            category_name: post.category_name,
            category_slug: post.category_slug,
            category_color: post.category_color,
            published_at: post.published_at,
            created_at: post.created_at
          }
        };
      }
    }

    const tags = await fetchTagsForPost(db, post.id);

    let isLiked = false;
    let isFavorited = false;

    if (currentUser) {
      const [like, fav] = await Promise.all([
        db.prepare('SELECT id FROM likes WHERE user_id = ? AND post_id = ?').bind(currentUser.userId, post.id).first(),
        db.prepare('SELECT id FROM favorites WHERE user_id = ? AND post_id = ?').bind(currentUser.userId, post.id).first()
      ]);
      isLiked = !!like;
      isFavorited = !!fav;
    }

    return {
      success: true,
      post: {
        ...post,
        tags,
        isLiked,
        isFavorited
      }
    };
  }

  static async verifyPostPassword(
    db: any,
    env: any,
    postId: string,
    password: string
  ): Promise<{ success: boolean; token?: string; post?: any; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    if (!password) {
      return {
        success: false,
        message: 'Password is required',
        statusCode: 400
      };
    }

    const post = await db.prepare(
      `SELECT id, visibility, password_hash, title, slug
       FROM posts
       WHERE id = ? AND visibility = 'password' AND status = 'published' AND deleted_at IS NULL`
    ).bind(postId).first() as { id: number; visibility: string; password_hash: string | null; title: string; slug: string } | null;

    if (!post) {
      return {
        success: false,
        message: 'The requested post does not exist or is not password-protected',
        statusCode: 404
      };
    }

    if (!post.password_hash) {
      return {
        success: false,
        message: 'This post is marked as password-protected but no password is set',
        statusCode: 500
      };
    }

    const isValid = await bcrypt.compare(password, post.password_hash);

    if (!isValid) {
      return {
        success: false,
        message: 'The password you entered is incorrect',
        statusCode: 401
      };
    }

    const token = await generateToken(asSecret(getPostPasswordSecret(env)), {
      postId: post.id,
      type: 'post_password_access',
      expiresIn: '24h'
    });

    return {
      success: true,
      token,
      post: {
        id: post.id,
        title: post.title,
        slug: post.slug
      }
    };
  }

  static async verifyPostToken(
    env: any,
    token: string,
    postId: number
  ): Promise<boolean> {
    try {
      const decoded = await verifyToken(asJWTToken(token), asSecret(getPostPasswordSecret(env)));
      return decoded && 'postId' in decoded && decoded.postId === postId && decoded.type === 'post_password_access';
    } catch {
      return false;
    }
  }

  static async createPost(
    db: any,
    userId: number,
    body: CreatePostRequest
  ): Promise<{ success: boolean; postId?: number; slug?: string; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    let { title, content, summary, categoryId, columnId, tags, coverImage, status, visibility, password, isPinned, pinOrder } = body;

    if (!title || !content) {
      return {
        success: false,
        message: 'Title and content are required',
        statusCode: 400
      };
    }

    title = sanitizeInput(title);
    content = sanitizeMarkdown(content);
    summary = summary ? sanitizeInput(summary) : '';

    const titleError = validateLength(title, POST_CONSTANTS.MIN_TITLE_LENGTH, POST_CONSTANTS.MAX_TITLE_LENGTH, 'Title');
    if (titleError) {
      return {
        success: false,
        message: titleError,
        statusCode: 400
      };
    }

    const contentError = validateLength(content, POST_CONSTANTS.MIN_CONTENT_LENGTH, POST_CONSTANTS.MAX_CONTENT_LENGTH, 'Content');
    if (contentError) {
      return {
        success: false,
        message: contentError,
        statusCode: 400
      };
    }

    const slug = generateSlug(title);
    const readingTime = Math.ceil(content.length / POST_CONSTANTS.READING_SPEED);

    const finalVisibility = visibility || 'public';
    if (finalVisibility === 'password' && !password) {
      return {
        success: false,
        message: 'Password is required for password-protected posts',
        statusCode: 400
      };
    }

    if (columnId) {
      const columnExists = await db.prepare(
        'SELECT id FROM columns WHERE id = ? AND status = ? AND deleted_at IS NULL'
      ).bind(columnId, 'active').first();

      if (!columnExists) {
        return {
          success: false,
          message: 'The specified column does not exist or is not active',
          statusCode: 400
        };
      }
    }

    let passwordHash = null;
    if (finalVisibility === 'password' && password) {
      passwordHash = await bcrypt.hash(password, AUTH_CONSTANTS.BCRYPT_ROUNDS);
    }

    const finalStatus = status || 'draft';
    const finalIsPinned = isPinned ? 1 : 0;
    const finalPinOrder = pinOrder || 0;
    
    const result = await db.prepare(`
      INSERT INTO posts (
        title, slug, content, summary, author_id, category_id, column_id,
        cover_image, status, visibility, password_hash, reading_time,
        published_at, created_at, updated_at, is_pinned, pin_order
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)
    `).bind(
      title,
      slug,
      content,
      summary,
      userId,
      categoryId || null,
      columnId || null,
      coverImage || null,
      finalStatus,
      finalVisibility,
      passwordHash,
      readingTime,
      finalStatus === 'published' ? new Date().toISOString() : null,
      finalIsPinned,
      finalPinOrder
    ).run();

    if (!result.success) {
      return {
        success: false,
        message: 'Failed to create post',
        statusCode: 500
      };
    }

    const postId = result.meta.last_row_id;

    if (tags && Array.isArray(tags) && tags.length > 0) {
      const uniqueTagIds = [...new Set(tags.filter(id => id != null))];
      if (uniqueTagIds.length > 0) {
        await db.batch(
          uniqueTagIds.map((tagId) =>
            db.prepare('INSERT OR IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)').bind(postId, tagId)
          )
        );
      }
    }

    return {
      success: true,
      postId,
      slug
    };
  }

  static async updatePost(
    db: any,
    userId: number,
    userRole: string,
    postId: string,
    body: UpdatePostRequest
  ): Promise<{ success: boolean; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    let { title, content, summary, categoryId, columnId, tags, coverImage, status, visibility, password, isPinned, pinOrder } = body;

    const post = await db.prepare(
      'SELECT * FROM posts WHERE id = ? AND deleted_at IS NULL'
    ).bind(postId).first() as PostRow | null;

    if (!post) {
      return {
        success: false,
        message: 'Post not found',
        statusCode: 404
      };
    }

    if (post.author_id !== userId && userRole !== 'admin') {
      return {
        success: false,
        message: 'You do not have permission to edit this post',
        statusCode: 403
      };
    }

    if (title) {
      title = sanitizeInput(title);
      const titleError = validateLength(title, POST_CONSTANTS.MIN_TITLE_LENGTH, POST_CONSTANTS.MAX_TITLE_LENGTH, 'Title');
      if (titleError) {
        return {
          success: false,
          message: titleError,
          statusCode: 400
        };
      }
    }

    if (content) {
      content = sanitizeMarkdown(content);
      const contentError = validateLength(content, POST_CONSTANTS.MIN_CONTENT_LENGTH, POST_CONSTANTS.MAX_CONTENT_LENGTH, 'Content');
      if (contentError) {
        return {
          success: false,
          message: contentError,
          statusCode: 400
        };
      }
    }

    if (summary !== undefined) {
      summary = sanitizeInput(summary);
    }

    if (columnId !== undefined && columnId !== null) {
      const columnExists = await db.prepare(
        'SELECT id FROM columns WHERE id = ? AND status = ? AND deleted_at IS NULL'
      ).bind(columnId, 'active').first();

      if (!columnExists) {
        return {
          success: false,
          message: 'The specified column does not exist or is not active',
          statusCode: 400
        };
      }
    }

    const readingTime = content ? Math.ceil(content.length / POST_CONSTANTS.READING_SPEED) : post.reading_time;

    // 局部更新未传 visibility 时沿用原值，避免误清空 password_hash 导致密码校验报 500
    const effectiveVisibility = visibility || post.visibility;
    let passwordHash = post.password_hash;
    if (effectiveVisibility === 'password') {
      if (password) {
        passwordHash = await bcrypt.hash(password, AUTH_CONSTANTS.BCRYPT_ROUNDS);
      } else if (!post.password_hash) {
        return {
          success: false,
          message: 'Password is required for password-protected posts',
          statusCode: 400
        };
      }
    } else {
      passwordHash = null;
    }

    const finalIsPinned = isPinned !== undefined ? (isPinned ? 1 : 0) : post.is_pinned;
    const finalPinOrder = pinOrder !== undefined ? pinOrder : (post.pin_order || 0);

    const statements = [
      db.prepare(`
        UPDATE posts
        SET title = ?, content = ?, summary = ?, category_id = ?, column_id = ?,
            cover_image = ?, status = ?, visibility = ?, password_hash = ?,
            reading_time = ?, published_at = ?, updated_at = CURRENT_TIMESTAMP,
            is_pinned = ?, pin_order = ?
        WHERE id = ?
      `).bind(
        title || post.title,
        content || post.content,
        summary !== undefined ? summary : post.summary,
        categoryId !== undefined ? categoryId : post.category_id,
        columnId !== undefined ? columnId : post.column_id,
        coverImage !== undefined ? coverImage : post.cover_image,
        status || post.status,
        visibility || post.visibility,
        passwordHash,
        readingTime,
        (status === 'published' && !post.published_at) ? new Date().toISOString() : post.published_at,
        finalIsPinned,
        finalPinOrder,
        postId
      )
    ];

    // 手动改成非草稿后原定时失效：删掉定时行，前端「已定时」状态即时消失；
    // cron 的残留清理只是兜底（覆盖历史数据与异常路径）
    if (status && status !== 'draft') {
      statements.push(
        db.prepare('DELETE FROM post_schedules WHERE post_id = ?').bind(postId)
      );
    }

    if (tags && Array.isArray(tags)) {
      const newTagIds = [...new Set(tags.filter(id => id != null))];
      const { results: existingTags } = await db.prepare(
        'SELECT tag_id FROM post_tags WHERE post_id = ?'
      ).bind(postId).all() as { results: { tag_id: number }[] };
      const existingTagIds = existingTags.map((t) => t.tag_id);

      const tagsToAdd = newTagIds.filter(id => !existingTagIds.includes(id));
      const tagsToRemove = existingTagIds.filter((id: number) => !newTagIds.includes(id));

      for (const tagId of tagsToRemove) {
        statements.push(
          db.prepare('DELETE FROM post_tags WHERE post_id = ? AND tag_id = ?').bind(postId, tagId)
        );
      }

      for (const tagId of tagsToAdd) {
        statements.push(
          db.prepare('INSERT OR IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)').bind(postId, tagId)
        );
      }
    }

    await db.batch(statements);

    // 正文或标题有变更时保存旧版本快照（最多保留最近 20 个版本）
    if ((title && title !== post.title) || (content && content !== post.content)) {
      try {
        await db.prepare(`
          INSERT INTO post_revisions (post_id, title, content, summary, edited_by)
          VALUES (?, ?, ?, ?, ?)
        `).bind(postId, post.title, post.content, post.summary ?? null, userId).run();
        await db.prepare(`
          DELETE FROM post_revisions
          WHERE post_id = ? AND id NOT IN (
            SELECT id FROM post_revisions WHERE post_id = ? ORDER BY created_at DESC, id DESC LIMIT 20
          )
        `).bind(postId, postId).run();
      } catch {
        // 历史版本写入失败不影响主更新流程（兼容尚未建表的测试环境）
      }
    }

    return {
      success: true,
      message: 'Post updated successfully'
    };
  }

  static async deletePost(
    db: any,
    storage: any,
    postId: string
  ): Promise<{ success: boolean; imagesDeleted?: number; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    const post = await db.prepare(
      'SELECT slug, cover_image, content FROM posts WHERE id = ? AND deleted_at IS NULL'
    ).bind(postId).first() as { slug: string; cover_image: string | null; content: string } | null;

    if (!post) {
      return {
        success: false,
        message: 'Post not found',
        statusCode: 404
      };
    }

    const imagesToDelete: string[] = [];

    if (post.cover_image) {
      const coverFilename = extractFilenameFromUrl(post.cover_image);
      if (coverFilename) {
        imagesToDelete.push(coverFilename);
      }
    }

    if (post.content) {
      const imageUrls = extractImageUrls(post.content);
      for (const url of imageUrls) {
        const filename = extractFilenameFromUrl(url);
        if (filename && !imagesToDelete.includes(filename)) {
          imagesToDelete.push(filename);
        }
      }
    }

    await SoftDeleteHelper.softDelete(db, 'posts', postId);

    // 软删保留 R2 图片/附件以支持回收站恢复；仅在永久删除（permanentDeletePost）时物理清理对象
    return {
      success: true,
      imagesDeleted: 0,
      message: 'Post moved to trash'
    };
  }

  static async getTrashedPosts(
    db: any,
    query: { page?: number; limit?: number }
  ): Promise<{ success: boolean; posts: any[]; pagination: any }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || POST_CONSTANTS.DEFAULT_PAGE_SIZE));
    const offset = (page - 1) * limit;

    const [{ results }, countResult] = await Promise.all([
      db.prepare(`
        SELECT p.id, p.title, p.slug, p.status, p.visibility, p.deleted_at, p.updated_at,
               u.username as author_name, u.display_name as author_display_name,
               c.name as category_name
        FROM posts p
        LEFT JOIN users u ON p.author_id = u.id
        LEFT JOIN categories c ON p.category_id = c.id
        WHERE p.deleted_at IS NOT NULL
        ORDER BY p.deleted_at DESC
        LIMIT ? OFFSET ?
      `).bind(limit, offset).all(),
      db.prepare('SELECT COUNT(*) as total FROM posts WHERE deleted_at IS NOT NULL').first() as Promise<TotalResult | null>,
    ]);

    const total = countResult?.total || 0;
    return {
      success: true,
      posts: results || [],
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async restorePost(
    db: any,
    postId: string
  ): Promise<{ success: boolean; message?: string; statusCode?: 200 | 404 }> {
    const post = await db.prepare(
      'SELECT id FROM posts WHERE id = ? AND deleted_at IS NOT NULL'
    ).bind(postId).first();

    if (!post) {
      return {
        success: false,
        message: 'Trashed post not found',
        statusCode: 404
      };
    }

    await SoftDeleteHelper.restore(db, 'posts', postId);

    return {
      success: true,
      message: 'Post restored successfully'
    };
  }

  static async getPostRevisions(
    db: any,
    postId: string,
    userId: number,
    userRole: string
  ): Promise<{ success: boolean; revisions?: any[]; message?: string; statusCode?: 200 | 403 | 404 }> {
    const post = await db.prepare(
      'SELECT id, author_id FROM posts WHERE id = ? AND deleted_at IS NULL'
    ).bind(postId).first() as { id: number; author_id: number } | null;

    if (!post) {
      return { success: false, message: 'Post not found', statusCode: 404 };
    }
    if (post.author_id !== userId && userRole !== 'admin') {
      return { success: false, message: 'You do not have permission to view revisions', statusCode: 403 };
    }

    const { results } = await db.prepare(`
      SELECT r.id, r.post_id, r.title, r.summary, r.edited_by, r.created_at,
             u.username as editor_username, u.display_name as editor_display_name
      FROM post_revisions r
      LEFT JOIN users u ON r.edited_by = u.id
      WHERE r.post_id = ?
      ORDER BY r.created_at DESC, r.id DESC
      LIMIT 20
    `).bind(postId).all();

    return { success: true, revisions: results || [] };
  }

  static async restorePostRevision(
    db: any,
    postId: string,
    revisionId: string,
    userId: number,
    userRole: string
  ): Promise<{ success: boolean; data?: { title: string; content: string; summary: string | null }; message?: string; statusCode?: 200 | 403 | 404 }> {
    const post = await db.prepare(
      'SELECT id, author_id, title, content, summary FROM posts WHERE id = ? AND deleted_at IS NULL'
    ).bind(postId).first() as { id: number; author_id: number; title: string; content: string; summary: string | null } | null;

    if (!post) {
      return { success: false, message: 'Post not found', statusCode: 404 };
    }
    if (post.author_id !== userId && userRole !== 'admin') {
      return { success: false, message: 'You do not have permission to restore revisions', statusCode: 403 };
    }

    const revision = await db.prepare(
      'SELECT id, title, content, summary FROM post_revisions WHERE id = ? AND post_id = ?'
    ).bind(revisionId, postId).first() as { id: number; title: string; content: string; summary: string | null } | null;

    if (!revision) {
      return { success: false, message: 'Revision not found', statusCode: 404 };
    }

    // 恢复前先将当前版本保留一条快照，避免误恢复丢失最新内容
    await db.prepare(`
      INSERT INTO post_revisions (post_id, title, content, summary, edited_by)
      VALUES (?, ?, ?, ?, ?)
    `).bind(postId, post.title, post.content, post.summary ?? null, userId).run();

    await db.prepare(`
      UPDATE posts
      SET title = ?, content = ?, summary = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).bind(revision.title, revision.content, revision.summary ?? null, postId).run();

    return {
      success: true,
      data: { title: revision.title, content: revision.content, summary: revision.summary },
      message: 'Revision restored successfully'
    };
  }

  static async toggleLike(
    db: any,
    env: any,
    userId: number,
    user: any,
    postId: string,
    isFeatureEnabled: (env: any, feature: string) => Promise<boolean>
  ): Promise<{ success: boolean; liked?: boolean; likeCount?: number; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    const isLikeEnabled = await isFeatureEnabled(env, 'feature_like');
    if (!isLikeEnabled) {
      return {
        success: false,
        message: '点赞功能已关闭',
        statusCode: 403
      };
    }

    const post = await db.prepare(
      "SELECT id, slug, author_id, visibility FROM posts WHERE id = ? AND status = 'published' AND deleted_at IS NULL"
    ).bind(postId).first() as { id: number; slug: string; author_id: number; visibility: string } | null;

    if (!post || (post.visibility === 'private' && post.author_id !== userId && user?.role !== 'admin')) {
      return {
        success: false,
        message: 'Post not found',
        statusCode: 404
      };
    }

    const existing = await db.prepare(
      'SELECT id FROM likes WHERE user_id = ? AND post_id = ?'
    ).bind(userId, postId).first();

    let liked = false;

    if (existing) {
      await db.batch([
        db.prepare('DELETE FROM likes WHERE id = ?').bind(existing.id),
        db.prepare('UPDATE posts SET like_count = MAX(0, like_count - 1) WHERE id = ?').bind(postId)
      ]);
      liked = false;
    } else {
      await db.batch([
        db.prepare('INSERT OR IGNORE INTO likes (user_id, post_id) VALUES (?, ?)').bind(userId, postId),
        db.prepare('UPDATE posts SET like_count = like_count + 1 WHERE id = ?').bind(postId)
      ]);
      liked = true;

      try {
        const postInfo = await db.prepare(
          'SELECT author_id, title, slug FROM posts WHERE id = ?'
        ).bind(postId).first() as { author_id: number; title: string; slug: string } | null;

        if (postInfo && postInfo.author_id !== userId) {
          const isEnabled = await isInteractionSubtypeEnabled(
            db,
            postInfo.author_id,
            'like'
          );

          if (isEnabled) {
            await createInteractionNotification(db, {
              userId: postInfo.author_id,
              subtype: 'like',
              title: `${user.displayName || user.username} 赞了你的文章《${postInfo.title}》`,
              relatedData: {
                postId: parseInt(postId),
                postTitle: postInfo.title,
                postSlug: postInfo.slug,
                senderId: userId,
                senderName: user.displayName || user.username,
                senderAvatar: user.avatarUrl,
              },
            }, env);
          }
        }
      } catch (notifyError) {
        logger.error('Send like notification error:', notifyError);
      }
    }

    const updated = await db.prepare('SELECT like_count FROM posts WHERE id = ?').bind(postId).first() as { like_count: number } | null;
    const likeCount = updated?.like_count ?? 0;

    return {
      success: true,
      liked,
      likeCount
    };
  }

  static async toggleFavorite(
    db: any,
    env: any,
    userId: number,
    user: any,
    postId: string
  ): Promise<{ success: boolean; favorited?: boolean; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    const post = await db.prepare(
      "SELECT id, author_id, visibility FROM posts WHERE id = ? AND status = 'published' AND deleted_at IS NULL"
    ).bind(postId).first() as { id: number; author_id: number; visibility: string } | null;
    if (!post || (post.visibility === 'private' && post.author_id !== userId && user?.role !== 'admin')) {
      return {
        success: false,
        message: 'Post not found',
        statusCode: 404
      };
    }

    const existing = await db.prepare(
      'SELECT id FROM favorites WHERE user_id = ? AND post_id = ?'
    ).bind(userId, postId).first();

    let favorited: boolean;
    if (existing) {
      await db.prepare('DELETE FROM favorites WHERE id = ?').bind(existing.id).run();
      favorited = false;
    } else {
      await db.prepare('INSERT INTO favorites (user_id, post_id) VALUES (?, ?)').bind(userId, postId).run();
      favorited = true;

      try {
        const postInfo = await db.prepare(
          'SELECT author_id, title, slug FROM posts WHERE id = ?'
        ).bind(postId).first() as { author_id: number; title: string; slug: string } | null;

        if (postInfo && postInfo.author_id !== userId) {
          const isEnabled = await isInteractionSubtypeEnabled(
            db,
            postInfo.author_id,
            'favorite'
          );

          if (isEnabled) {
            await createInteractionNotification(db, {
              userId: postInfo.author_id,
              subtype: 'favorite',
              title: `${user.displayName || user.username} 收藏了你的文章《${postInfo.title}》`,
              relatedData: {
                postId: parseInt(postId),
                postTitle: postInfo.title,
                postSlug: postInfo.slug,
                senderId: userId,
                senderName: user.displayName || user.username,
                senderAvatar: user.avatarUrl,
              },
            }, env);
          }
        }
      } catch (notifyError) {
        logger.error('Send favorite notification error:', notifyError);
      }
    }

    return {
      success: true,
      favorited
    };
  }

  static async recordReadingProgress(
    db: any,
    userId: number,
    postId: string,
    readDurationSeconds: number,
    readPercentage: number
  ): Promise<{ success: boolean; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    const post = await db.prepare('SELECT id FROM posts WHERE id = ? AND status = ? AND visibility = ? AND deleted_at IS NULL')
      .bind(postId, 'published', 'public').first() as { id: number } | null;

    if (!post) {
      return {
        success: false,
        message: 'Post not found',
        statusCode: 404
      };
    }

    const existing = await db.prepare(
      'SELECT read_duration_seconds, read_percentage FROM reading_history WHERE user_id = ? AND post_id = ?'
    ).bind(userId, postId).first() as { read_duration_seconds: number; read_percentage: number } | null;

    if (existing) {
      const duration = Math.max(existing.read_duration_seconds || 0, readDurationSeconds);
      const percentage = Math.max(existing.read_percentage || 0, readPercentage);
      await db.prepare(`
        UPDATE reading_history SET last_read_at = CURRENT_TIMESTAMP, read_duration_seconds = ?, read_percentage = ?
        WHERE user_id = ? AND post_id = ?
      `).bind(duration, percentage, userId, postId).run();
    } else {
      await db.prepare(`
        INSERT INTO reading_history (user_id, post_id, first_read_at, last_read_at, read_duration_seconds, read_percentage)
        VALUES (?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, ?, ?)
      `).bind(userId, postId, readDurationSeconds, readPercentage).run();
    }

    return {
      success: true
    };
  }

  static async getLikedPosts(
    db: any,
    userId: number,
    query: PostListQuery
  ): Promise<{ success: boolean; posts?: any[]; pagination?: any }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || POST_CONSTANTS.DEFAULT_PAGE_SIZE));
    const offset = (page - 1) * limit;

    const { results } = await db.prepare(`
      SELECT ${POST_LIST_COLUMNS}
      FROM posts p
      JOIN likes l ON p.id = l.post_id
      LEFT JOIN users u ON p.author_id = u.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN columns col ON p.column_id = col.id
      WHERE l.user_id = ? AND p.status = 'published' AND p.visibility = 'public' AND p.deleted_at IS NULL AND u.deleted_at IS NULL
      ORDER BY l.created_at DESC
      LIMIT ? OFFSET ?
    `).bind(userId, limit, offset).all();

    const countResult = await db.prepare(`
      SELECT COUNT(*) as total FROM posts p
      JOIN likes l ON p.id = l.post_id
      LEFT JOIN users u ON p.author_id = u.id
      WHERE l.user_id = ? AND p.status = 'published' AND p.visibility = 'public' AND p.deleted_at IS NULL AND u.deleted_at IS NULL
    `).bind(userId).first() as TotalResult | null;

    const total = countResult?.total || 0;

    return {
      success: true,
      posts: results,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async getReadingHistory(
    db: any,
    userId: number,
    query: PostListQuery
  ): Promise<{ success: boolean; items?: any[]; pagination?: any }> {
    const page = Math.max(1, query.page || 1);
    const limit = Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || POST_CONSTANTS.DEFAULT_PAGE_SIZE));
    const offset = (page - 1) * limit;

    const { results } = await db.prepare(`
      SELECT rh.id, rh.post_id, rh.first_read_at, rh.last_read_at, rh.read_duration_seconds, rh.read_percentage,
             p.title, p.slug, p.summary, p.cover_image, p.view_count, p.like_count, p.comment_count, p.reading_time, p.published_at,
             u.username as author_name, u.display_name as author_display_name, u.avatar_url as author_avatar,
             c.name as category_name, c.slug as category_slug, c.color as category_color,
             col.name as column_name, col.slug as column_slug
      FROM reading_history rh
      JOIN posts p ON p.id = rh.post_id
      LEFT JOIN users u ON p.author_id = u.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN columns col ON p.column_id = col.id
      WHERE rh.user_id = ? AND p.status = 'published' AND p.visibility = 'public' AND ${buildPostVisibilityWhere('p')}
      ORDER BY rh.last_read_at DESC
      LIMIT ? OFFSET ?
    `).bind(userId, limit, offset).all();

    // count 与列表同一份可见性条件，避免漏掉作者软删过滤导致 total 虚高
    const countResult = await db.prepare(
      `SELECT COUNT(*) as total FROM reading_history rh JOIN posts p ON p.id = rh.post_id WHERE rh.user_id = ? AND p.status = ? AND p.visibility = ? AND ${buildPostVisibilityWhere('p')}`
    ).bind(userId, 'published', 'public').first() as TotalResult | null;
    const total = countResult?.total || 0;

    return {
      success: true,
      items: results,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  /**
   * 删除单条阅读历史。where 带 user_id，防止猜到别人的记录 id 删除他人数据。
   * 记录不存在/不属于当前用户都返回 404，不区分——避免暴露他人记录是否存在。
   */
  static async deleteReadingHistoryItem(
    db: any,
    userId: number,
    historyId: string
  ): Promise<{ success: boolean; message?: string; statusCode?: 200 | 204 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    const result = await db
      .prepare('DELETE FROM reading_history WHERE id = ? AND user_id = ?')
      .bind(historyId, userId)
      .run();

    if (!(result?.meta?.changes ?? 0)) {
      return { success: false, message: 'Reading history record not found', statusCode: 404 };
    }
    return { success: true };
  }

  /** 清空当前用户的全部阅读历史；返回实际删除行数 */
  static async clearReadingHistory(db: any, userId: number): Promise<{ success: boolean; deleted: number }> {
    const result = await db.prepare('DELETE FROM reading_history WHERE user_id = ?').bind(userId).run();
    return { success: true, deleted: result?.meta?.changes ?? 0 };
  }

  static async getFavorites(
    db: any,
    userId: number,
    query: PostListQuery
  ): Promise<{ success: boolean; posts?: any[]; pagination?: any }> {    const page = Math.max(1, query.page || 1);
    const limit = Math.min(POST_CONSTANTS.MAX_PAGE_SIZE, Math.max(1, query.limit || POST_CONSTANTS.DEFAULT_PAGE_SIZE));
    const offset = (page - 1) * limit;

    const { results } = await db.prepare(`
      SELECT ${POST_LIST_COLUMNS}
      FROM posts p
      JOIN favorites f ON p.id = f.post_id
      LEFT JOIN users u ON p.author_id = u.id
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN columns col ON p.column_id = col.id
      WHERE f.user_id = ? AND p.status = 'published' AND p.visibility = 'public' AND ${buildPostVisibilityWhere('p')}
      ORDER BY f.created_at DESC
      LIMIT ? OFFSET ?
    `).bind(userId, limit, offset).all();

    // count 与列表同一份可见性条件，避免漏掉作者软删过滤导致 total 虚高
    const countResult = await db.prepare(
      `SELECT COUNT(*) as total FROM favorites f JOIN posts p ON p.id = f.post_id WHERE f.user_id = ? AND p.status = ? AND p.visibility = ? AND ${buildPostVisibilityWhere('p')}`
    ).bind(userId, 'published', 'public').first() as TotalResult | null;
    const total = countResult?.total || 0;

    return {
      success: true,
      posts: results,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  static async getMentionableUsers(
    db: any,
    postId: number
  ): Promise<{ success: boolean; users?: any[]; message?: string; statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503 }> {
    if (isNaN(postId)) {
      return {
        success: false,
        message: '无效的文章ID',
        statusCode: 400
      };
    }

    const post = await db.prepare(
      'SELECT id FROM posts WHERE id = ? AND status = ? AND deleted_at IS NULL'
    ).bind(postId, 'published').first();

    if (!post) {
      return {
        success: false,
        message: '文章不存在',
        statusCode: 404
      };
    }

    const users = await db.prepare(
      `SELECT DISTINCT u.id, u.username, u.display_name, u.avatar_url
       FROM users u
       WHERE u.id IN (
         SELECT author_id FROM posts WHERE id = ?
         UNION
         SELECT user_id FROM comments WHERE post_id = ? AND status = 'approved'
       )
       AND u.status = 'active'
       ORDER BY u.display_name ASC
       LIMIT 20`
    ).bind(postId, postId).all() as { results: { id: number; username: string; display_name: string; avatar_url: string | null }[] };

    const formattedUsers = (users.results || []).map((user) => ({
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      avatarUrl: user.avatar_url,
    }));

    return {
      success: true,
      users: formattedUsers
    };
  }

  static async getAdjacentPosts(
    db: any,
    postId: number
  ): Promise<{ success: boolean; prevPost?: any; nextPost?: any }> {
    const currentPost = await db.prepare(
      'SELECT id, published_at FROM posts WHERE id = ? AND status = ? AND visibility = ? AND deleted_at IS NULL'
    ).bind(postId, 'published', 'public').first() as { id: number; published_at: string | null } | null;

    if (!currentPost) {
      return { success: false };
    }

    const prevPost = await db.prepare(`
      SELECT id, title, slug, cover_image
      FROM posts p
      WHERE status = 'published' AND visibility = 'public' AND ${buildPostVisibilityWhere('p')}
        AND published_at < ?
      ORDER BY published_at DESC
      LIMIT 1
    `).bind(currentPost.published_at).first() as { id: number; title: string; slug: string; cover_image: string | null } | null;

    const nextPost = await db.prepare(`
      SELECT id, title, slug, cover_image
      FROM posts p
      WHERE status = 'published' AND visibility = 'public' AND ${buildPostVisibilityWhere('p')}
        AND published_at > ?
      ORDER BY published_at ASC
      LIMIT 1
    `).bind(currentPost.published_at).first() as { id: number; title: string; slug: string; cover_image: string | null } | null;

    return {
      success: true,
      prevPost: prevPost || null,
      nextPost: nextPost || null
    };
  }

  /**
   * 推荐文章：先按「热度」取每个候选来源的 Top N，再在内存里打散后截断。
   *
   * 为什么不再用 ORDER BY RANDOM()：RANDOM() 让 SQLite 无法在 LIMIT 时用有界排序，
   * 必须对候选集逐行求随机值后再全量排序；文章量变大后每次详情页都要付这份成本。
   * 改成「按热度表达式排序 + LIMIT」后走 Top-N 有界排序，再在 JS 里打散，
   * 随机性保持不变（每次请求结果不同）。
   * RECOMMENDED_POOL_SIZE 决定打散池大小：太小推荐会重复，太大又把排序成本吃回来。
   */
  static async getRecommendedPosts(
    db: any,
    postId: number,
    limit: number = 5
  ): Promise<{ success: boolean; posts?: any[] }> {
    const currentPost = await db.prepare(`
      SELECT id, category_id, column_id
      FROM posts
      WHERE id = ? AND status = 'published' AND visibility = 'public' AND deleted_at IS NULL
    `).bind(postId).first() as { id: number; category_id: number | null; column_id: number | null } | null;

    if (!currentPost) {
      return { success: false };
    }

    const tagResult = await db.prepare(`
      SELECT tag_id FROM post_tags WHERE post_id = ?
    `).bind(postId).all() as { results: { tag_id: number }[] };
    const tagIds = (tagResult.results || []).map((t) => t.tag_id);

    // 池大小至少覆盖请求量，且不超过列表上限，避免 ?limit=100000 拉全表
    const poolSize = Math.min(
      POST_CONSTANTS.MAX_PAGE_SIZE,
      Math.max(limit, RECOMMENDED_POOL_SIZE)
    );
    const scoreOrder = 'ORDER BY (p.view_count * 1 + p.like_count * 3) DESC, p.published_at DESC';

    let candidates: any[] = [];

    if (currentPost.column_id) {
      const columnPosts = await db.prepare(`
        SELECT id, title, slug, summary, cover_image, view_count, like_count, published_at
        FROM posts p
        WHERE p.column_id = ? AND p.id != ? AND p.status = 'published' AND p.visibility = 'public' AND ${buildPostVisibilityWhere('p')}
        ${scoreOrder} LIMIT ?
      `).bind(currentPost.column_id, postId, poolSize).all() as { results: any[] };
      candidates = candidates.concat(shuffleInPlace(columnPosts.results || []));
    }

    if (tagIds.length > 0 && candidates.length < limit) {
      // 用 EXISTS 代替 JOIN + DISTINCT：DISTINCT 下 ORDER BY 热度表达式在部分 SQLite
      // 版本会要求表达式出现在结果列里，EXISTS 既保证一篇文章一行，也不影响排序。
      const tagPosts = await db.prepare(`
        SELECT p.id, p.title, p.slug, p.summary, p.cover_image, p.view_count, p.like_count, p.published_at
        FROM posts p
        WHERE p.id != ? AND p.status = 'published' AND p.visibility = 'public' AND ${buildPostVisibilityWhere('p')}
          AND EXISTS (
            SELECT 1 FROM post_tags pt
            WHERE pt.post_id = p.id AND pt.tag_id IN (${tagIds.map(() => '?').join(',')})
          )
        ${scoreOrder} LIMIT ?
      `).bind(postId, ...tagIds, poolSize).all() as { results: any[] };
      candidates = candidates.concat(shuffleInPlace(tagPosts.results || []));
    }

    if (currentPost.category_id && candidates.length < limit) {
      const categoryPosts = await db.prepare(`
        SELECT id, title, slug, summary, cover_image, view_count, like_count, published_at
        FROM posts p
        WHERE p.category_id = ? AND p.id != ? AND p.status = 'published' AND p.visibility = 'public' AND ${buildPostVisibilityWhere('p')}
        ${scoreOrder} LIMIT ?
      `).bind(currentPost.category_id, postId, poolSize).all() as { results: any[] };
      candidates = candidates.concat(shuffleInPlace(categoryPosts.results || []));
    }

    const uniquePosts = candidates.filter((post, index, self) =>
      index === self.findIndex(p => p.id === post.id)
    ).slice(0, limit);

    return {
      success: true,
      posts: uniquePosts
    };
  }

  static async getHotPosts(
    db: any,
    limit: number = 10
  ): Promise<{ success: boolean; posts?: any[] }> {
    const { results } = await db.prepare(`
      SELECT id, title, slug, summary, cover_image, view_count, like_count, comment_count, published_at
      FROM posts p
      WHERE status = 'published' AND visibility = 'public' AND ${buildPostVisibilityWhere('p')}
      ORDER BY (view_count * 1 + like_count * 3 + comment_count * 5) DESC, published_at DESC
      LIMIT ?
    `).bind(limit).all();

    return {
      success: true,
      posts: results || []
    };
  }

  static async incrementViewCount(db: any, postId: number): Promise<void> {
    try {
      await db.prepare(
        'UPDATE posts SET view_count = view_count + 1 WHERE id = ?'
      ).bind(postId).run();
    } catch (error) {
      logger.error('Failed to increment view count:', error);
    }
  }
}
