/**
 * 前端API工具(优化版)
 * 
 * 功能:
 * - 统一的API请求封装
 * - 完善的错误处理
 * - 使用TypeScript类型
 * - 自动token管理
 * 
 * 优化内容:
 * 1. 使用完整的TypeScript类型定义
 * 2. 改进错误处理和用户提示
 * 3. 添加请求拦截器
 * 4. 添加响应拦截器
 * 5. 统一API响应格式处理
 * 6. 添加githubLogin方法和getConfig方法
 * 
 * @author 博客系统
 * @version 2.1.0
 * @created 2024-01-01
 */

import type {
  ApiResponse,
  User,
  Post,
  PostListItem,
  ReadingHistoryItem,
  Comment,
  Category,
  Tag,
  Column,
  CreatePostRequest,
  UpdatePostRequest,
  CreateCommentRequest,
  LoginRequest,
  RegisterRequest,
  UpdateProfileRequest,
  UploadResponse,
  PostQueryParams,
  CommentQueryParams
} from '../types';
import { useAuthStore } from '../stores/authStore';
import { getUserErrorMessage } from './errorMessages';

// ============= 配置 =============

const API_URL = import.meta?.env?.VITE_API_URL || '/api';
const isDevelopment = import.meta?.env?.DEV;

// ============= 错误类型 =============

/**
 * 结构化 API 错误。
 *
 * 为什么不再裸抛 Error：调用方需要区分「401 会话失效」「429 限流」「网络断开」，
 * 也需要把后端 code 映射成中文文案。status=0 表示请求未到达服务器（网络/超时）。
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requestId?: string | null;

  constructor(message: string, status: number, code?: string, requestId?: string | null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}


// ============= 核心请求函数 =============

/**
 * 统一的API请求函数
 *
 * @param endpoint 接口路径
 * @param options fetch 配置
 * @param _retried 内部使用：标记该请求是否已因 401 重试过，防止死循环
 */
export async function apiRequest<T = any>(
  endpoint: string,
  options: RequestInit = {},
  _retried = false
): Promise<ApiResponse<T>> {
  // 获取token
  const token = getAuthToken();
  
  // 构建headers
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  
  // 构建完整URL
  const url = `${API_URL}${endpoint}`;
  
  // 开发环境日志
  if (isDevelopment) {
    console.log('API Request:', {
      method: options.method || 'GET',
      url,
      hasAuth: !!token
    });
  }
  
  try {
    // 发送请求
    const response = await fetch(url, {
      ...options,
      headers,
      credentials: 'include',
    });
    
    // 开发环境日志
    if (isDevelopment) {
      console.log('API Response:', {
        status: response.status,
        statusText: response.statusText,
        url
      });
    }
    
    // 处理204 No Content
    if (response.status === 204) {
      return {
        success: true,
        data: null as T
      };
    }
    
    // 解析JSON响应
    let data: ApiResponse<T>;
    try {
      data = await response.json();
    } catch (e) {
      throw new ApiError('服务器返回的数据格式不正确，请稍后重试', response.status);
    }

    const requestId = response.headers.get('X-Request-ID');

    // 处理HTTP错误
    if (!response.ok) {
      // Token过期：先尝试静默刷新一次，成功后重试原请求，失败再登出
      if (response.status === 401 && !_retried && endpoint !== '/auth/refresh') {
        const newToken = await getRefreshedToken();
        if (newToken) {
          return apiRequest<T>(endpoint, options, true);
        }
        handleUnauthorized();
        throw new ApiError('登录已过期，请重新登录', 401, 'TOKEN_EXPIRED', requestId);
      }

      // 刷新接口本身返回 401，或重试后仍 401：登出
      if (response.status === 401) {
        handleUnauthorized();
      }

      // 文案优先取 code/status 映射；后端英文 message 只作为最后的结构化输入，不透出
      throw new ApiError(
        getUserErrorMessage({
          status: response.status,
          code: data.code,
          // 后端 message 只在是中文时才被采用（见 errorMessages），英文诊断信息不会进 UI
          message: data.message || data.error,
        }),
        response.status,
        data.code,
        requestId
      );
    }
    
    return data;
    
  } catch (error) {
    // 已结构化的错误直接透传，避免二次包装
    if (error instanceof ApiError) {
      throw error;
    }

    // 超时/主动取消（AbortController）
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError('请求超时，请稍后重试', 0);
    }

    // 网络错误
    if (error instanceof TypeError && error.message === 'Failed to fetch') {
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      throw new ApiError(
        offline ? '当前网络不可用，请检查网络连接' : '无法连接到服务器，请检查网络连接',
        0
      );
    }
    
    // 其他错误
    throw error;
  }
}

/**
 * 获取认证token
 */
function getAuthToken(): string | null {
  return getAuthState()?.token || null;
}

/**
 * 获取refresh token
 */
function getRefreshToken(): string | null {
  return getAuthState()?.refreshToken || null;
}

/**
 * 从持久化的 auth-storage 读取认证状态
 */
function getAuthState(): { token?: string | null; refreshToken?: string | null } | null {
  try {
    const storage = localStorage.getItem('auth-storage');
    if (!storage) return null;
    
    const parsed = JSON.parse(storage);
    return parsed.state || null;
  } catch (e) {
    console.error('Failed to parse auth storage:', e);
    return null;
  }
}

// 单飞：并发 401 时共用一个刷新 Promise，避免刷新风暴
let refreshPromise: Promise<string | null> | null = null;

/**
 * 执行一次静默刷新（内部函数，注意单飞复用）
 */
async function performRefresh(): Promise<string | null> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) return null;

  try {
    // 直接用 fetch，避免走 apiRequest 触发 401 重试路径
    const response = await fetch(`${API_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ refreshToken }),
    });

    if (!response.ok) return null;

    const json = await response.json() as ApiResponse<{
      token: string;
      refreshToken?: string;
      expiresIn?: number;
    }>;

    const data = json?.data;
    if (!json?.success || !data?.token) return null;

    // 刷新后后端会轮换 refresh token，需同步更新
    useAuthStore.getState().setTokens(data.token, data.refreshToken ?? null, data.expiresIn);

    return data.token;
  } catch (e) {
    if (isDevelopment) {
      console.warn('Token refresh failed:', e);
    }
    return null;
  }
}

/**
 * 单飞刷新入口：同一时刻只触发一次刷新，其余请求复用同一个 Promise
 */
function getRefreshedToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = performRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/**
 * 处理未授权错误
 */
function handleUnauthorized(): void {
  // 清空认证状态（zustand persist 会同步写回 auth-storage）
  useAuthStore.getState().logout();
  localStorage.removeItem('auth-storage');
  
  // 跳转到登录页(如果不在登录页)
  if (!window.location.pathname.includes('/login')) {
    window.location.href = '/login?redirect=' + encodeURIComponent(window.location.pathname);
  }
}

// ============= API方法集合 =============

export const api = {
  // ============= 通用请求方法 =============

  /**
   * 通用GET请求
   */
  get: <T = any>(endpoint: string) => apiRequest<T>(endpoint),

  /**
   * 通用POST请求
   */
  post: <T = any>(endpoint: string, data?: any) =>
    apiRequest<T>(endpoint, {
      method: 'POST',
      body: data ? JSON.stringify(data) : undefined,
    }),

  /**
   * 通用PUT请求
   */
  put: <T = any>(endpoint: string, data?: any) =>
    apiRequest<T>(endpoint, {
      method: 'PUT',
      body: data ? JSON.stringify(data) : undefined,
    }),

  /**
   * 通用DELETE请求
   */
  delete: <T = any>(endpoint: string) =>
    apiRequest<T>(endpoint, {
      method: 'DELETE',
    }),

  /**
   * 通用PATCH请求
   */
  patch: <T = any>(endpoint: string, data?: any) =>
    apiRequest<T>(endpoint, {
      method: 'PATCH',
      body: data ? JSON.stringify(data) : undefined,
    }),

  // ============= 健康检查 =============

  /**
   * 健康检查
   */
  health: () => apiRequest<{ status: string; version: string }>('/health'),
  
  // ============= 认证相关 =============
  
  /**
   * 用户注册
   */
  register: (data: RegisterRequest) => 
    apiRequest<{ user: User; token: string; refreshToken?: string; expiresIn?: number }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 用户登录
   */
  login: (data: LoginRequest) => 
    apiRequest<{ user: User; token: string; refreshToken?: string; expiresIn?: number }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 用户登出
   */
  logout: () => 
    apiRequest<{ loggedOut: boolean }>('/auth/logout', { 
      method: 'POST' 
    }),
  
  /**
   * 获取当前用户信息
   */
  getMe: () => 
    apiRequest<{ user: User }>('/auth/me'),
  
  /**
   * 更新用户资料
   */
  updateProfile: (data: UpdateProfileRequest) =>
    apiRequest<{ user: User }>('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  
  /**
   * 修改密码（可选邮箱验证码，当后端启用 Resend 时必填）
   */
  changePassword: (data: { currentPassword: string; newPassword: string; emailVerificationCode?: string }) =>
    apiRequest<{ success: boolean }>('/auth/password', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  
  /**
   * 通过邮箱验证码重置密码（忘记密码）
   */
  resetPassword: (data: { email: string; verificationCode: string; newPassword: string }) =>
    apiRequest<{ reset: boolean }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  /**
   * 获取 GitHub OAuth state（一次性 nonce，发起授权前调用）
   */
  getGithubOAuthState: () =>
    apiRequest<{ state: string }>('/auth/github/state'),

  /**
   * GitHub OAuth登录（state 必须原样带回，后端校验后才消费 code）
   */
  githubLogin: (code: string, state: string) =>
    apiRequest<{ user: User; token: string; refreshToken?: string; expiresIn?: number }>('/auth/github', {
      method: 'POST',
      body: JSON.stringify({ code, state }),
    }),
  
  /**
   * 获取配置信息
   */
  getConfig: () =>
    apiRequest<Record<string, any>>('/config'),
  
  /**
   * 更新配置项
   */
  updateConfig: (key: string, value: any) =>
    apiRequest<{ key: string; value: any }>(`/config/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    }),
  
  /**
   * 批量更新配置
   */
  batchUpdateConfig: (configs: Record<string, any>) =>
    apiRequest<{ updated: number; failed: number }>('/config', {
      method: 'PUT',
      body: JSON.stringify({ configs }),
    }),
  
  /**
   * 获取所有配置(管理员)
   */
  getAdminConfig: () =>
    apiRequest<{ config: Record<string, any[]>; total: number }>('/config/admin'),
  
  // 已移除 getStorageConfig：调用 /config/storage，后端从未注册该路由，
  // 且无任何前端调用方。存储公开域名由 useSiteConfig 从站点配置读取。

  // ============= 文章相关 =============
  
  /**
   * 获取文章列表
   */
  getPosts: (params?: PostQueryParams, signal?: AbortSignal) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{ 
      posts: PostListItem[]; 
      pagination: { page: number; limit: number; total: number; totalPages: number } 
    }>(`/posts${query}`, { signal });
  },

  /**
   * 首页聚合数据：文章列表 + 分类 + 专栏 + 标签 + 热门
   *
   * 首屏用它替代 5 个独立请求（配合 useSiteConfig 的 config 请求，首页共 2 个请求）；
   * 翻页 / 切换筛选仍走 getPosts，避免重复拉取低频变化的筛选元数据。
   */
  getHome: (params?: PostQueryParams, signal?: AbortSignal) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: PostListItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
      categories: Category[];
      columns: Column[];
      tags: Tag[];
      hotPosts: PostListItem[];
      /** 辅助数据（categories/columns/tags/hotPosts）中降级为空的块，用于提示一次 */
      degraded?: string[];
    }>(`/home${query}`, { signal });
  },
  
  /**
   * 获取文章详情
   */
  getPost: (slug: string, postToken?: string) => 
    apiRequest<Post>(`/posts/${slug}`, {
      headers: postToken ? { 'X-Post-Token': postToken } : undefined
    }),

  /**
   * 获取文章详情（聚合版：正文 + 相邻 + 推荐 + 评论数）
   *
   * 详情页首屏用它替代 getPost + getAdjacentPosts + getRecommendedPosts 三个串行请求；
   * 密码文章只返回摘要 + requires_password，相邻/推荐为空。
   */
  getPostDetail: (slug: string, postToken?: string) =>
    apiRequest<{
      post: Post;
      adjacent: { prevPost: PostListItem | null; nextPost: PostListItem | null };
      recommended: PostListItem[];
      commentCount: number;
    }>(`/posts/${slug}/detail`, {
      headers: postToken ? { 'X-Post-Token': postToken } : undefined
    }),
  
  /**
 * 通过ID获取文章详情(用于编辑)
 */
  getPostById: (id: number) => 
    apiRequest<Post>(`/posts/admin/${id}`),
  
  /**
   * 获取所有文章列表(用于管理后台)
   */
  getAdminPosts: (params?: {
    page?: string;
    limit?: string;
    status?: string;
    keyword?: string;
  }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: PostListItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/posts/admin${query}`);
  },
  
  /**
   * 创建文章
   */
  createPost: (data: CreatePostRequest) => 
    apiRequest<{ id: number; slug: string }>('/posts', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 更新文章
   */
  updatePost: (id: number, data: UpdatePostRequest) => 
    apiRequest<{ updated: boolean }>(`/posts/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  
  /**
   * 删除文章
   */
  deletePost: (id: number) => 
    apiRequest<{ deleted: boolean }>(`/posts/${id}`, {
      method: 'DELETE',
    }),

  /**
   * 查询定时发布（作者/管理员）
   */
  getTrashedPosts: (params?: { page?: string; limit?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: any[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/posts/trash${query}`);
  },

  restorePost: (id: number) =>
    apiRequest<{ restored: boolean }>(`/posts/${id}/restore`, {
      method: 'POST',
    }),

  getPostRevisions: (postId: number) =>
    apiRequest<{
      revisions: Array<{
        id: number;
        post_id: number;
        title: string;
        summary: string | null;
        edited_by: number | null;
        created_at: string;
        editor_username?: string | null;
        editor_display_name?: string | null;
      }>;
    }>(`/posts/${postId}/revisions`),

  restorePostRevision: (postId: number, revisionId: number) =>
    apiRequest<{ title: string; content: string; summary: string | null }>(
      `/posts/${postId}/revisions/${revisionId}/restore`,
      { method: 'POST' }
    ),

  getPostSchedule: (id: number) =>
    apiRequest<{ scheduledPublishAt: string | null }>(`/posts/${id}/schedule`),

  /**
   * 设置定时发布（仅草稿，publishAt 用 ISO 字符串）
   */
  setPostSchedule: (id: number, publishAt: string) =>
    apiRequest<{ scheduledPublishAt: string | null }>(`/posts/${id}/schedule`, {
      method: 'PUT',
      body: JSON.stringify({ publishAt }),
    }),

  /**
   * 取消定时发布
   */
  cancelPostSchedule: (id: number) =>
    apiRequest<{ scheduledPublishAt: null }>(`/posts/${id}/schedule`, {
      method: 'DELETE',
    }),

  /**
   * 验证文章密码
   */
  verifyPostPassword: (postId: number, password: string) =>
    apiRequest<{ verified: boolean; token: string; post: { id: number; title: string; slug: string } }>(`/posts/${postId}/verify-password`, {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  
  /**
   * 点赞/取消点赞文章（返回最新 likeCount 便于前端实时更新）
   */
  likePost: (id: number) => 
    apiRequest<{ liked: boolean; likeCount?: number }>(`/posts/${id}/like`, {
      method: 'POST',
    }),
  
  /**
   * 记录阅读进度（需要认证）
   */
  postReadingProgress: (postId: number, data: { readDurationSeconds?: number; readPercentage?: number }) =>
    apiRequest<{ updated: boolean }>(`/posts/${postId}/reading-progress`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 获取阅读历史列表（需要认证）
   */
  getReadingHistory: (params?: { page?: string; limit?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      items: ReadingHistoryItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/posts/reading-history${query}`);
  },

  /**
   * 删除单条阅读历史（需要认证）
   */
  deleteReadingHistoryItem: (historyId: number) =>
    apiRequest<{ deleted: boolean }>(`/posts/reading-history/${historyId}`, {
      method: 'DELETE',
    }),

  /**
   * 清空阅读历史（需要认证）
   */
  clearReadingHistory: () =>
    apiRequest<{ deleted: number }>('/posts/reading-history', {
      method: 'DELETE',
    }),
  
  /**
   * 收藏/取消收藏文章（需要认证）
   */
  toggleFavorite: (postId: number) =>
    apiRequest<{ favorited: boolean }>(`/posts/${postId}/favorite`, {
      method: 'POST',
    }),
  
  /**
   * 获取用户收藏的文章列表（需要认证）
   */
  getFavorites: (params?: { page?: string; limit?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: PostListItem[];
      total: number;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/posts/favorites${query}`);
  },
  
  /**
   * 发送邮箱验证码（注册/忘记密码传 email+type；改密/删号需登录传 type=password 或 delete）
   */
  sendVerificationCode: (data: { email?: string; type: 'register' | 'password' | 'delete' | 'forgot_password' }) =>
    apiRequest<{ sent: boolean }>('/auth/send-verification-code', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 获取用户点赞的文章列表
   */
  getLikedPosts: (params?: {
    page?: string;
    limit?: string;
  }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: PostListItem[];
      total: number;
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/posts/likes${query}`);
  },
  
  /**
   * 搜索文章
   * @param params 搜索参数
   * @param params.q 搜索关键词（支持FTS5语法：AND, OR, "短语", 前缀*）
   * @param params.category 分类slug过滤
   * @param params.tag 标签slug过滤
   * @param params.page 页码
   * @param params.limit 每页数量
   * @param params.sort 排序方式（published_at, view_count, like_count, comment_count, relevance）
   * @param params.use_fts 是否使用FTS5全文搜索（默认true）
   */
  searchPosts: (params: {
    q?: string;
    category?: string;
    tag?: string;
    page?: string;
    limit?: string;
    sort?: string;
    use_fts?: string;
  }) => {
    const filteredParams = Object.fromEntries(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== '')
    );
    const query = new URLSearchParams(filteredParams as any).toString();
    return apiRequest<{
      posts: PostListItem[];
      total: number;
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/posts/search?${query}`);
  },
  
  // ============= 评论相关 =============
  
  /**
   * 获取评论列表
   */
  getComments: (params: CommentQueryParams) => {
    const query = new URLSearchParams(params as any).toString();
    return apiRequest<{ 
      comments: Comment[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/comments?${query}`);
  },
  
  /**
   * 发表评论
   */
  createComment: (data: CreateCommentRequest) => 
    apiRequest<{ id: number; status: 'approved' | 'pending' }>('/comments', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 删除评论
   */
  deleteComment: (id: number) => 
    apiRequest<{ deleted: boolean }>(`/comments/${id}`, {
      method: 'DELETE',
    }),
  
  /**
   * 点赞/取消点赞评论
   */
  likeComment: (id: number) =>
    apiRequest<{ liked: boolean }>(`/comments/${id}/like`, {
      method: 'POST',
    }),
  
  // ============= 分类和标签 =============
  
  /**
   * 获取所有分类
   */
  getCategories: (params?: { page?: string; limit?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{ categories: Category[] }>(`/categories${query}`);
  },

  /**
   * 获取分类详情
   */
  getCategory: (slug: string) =>
    apiRequest<Category>(`/categories/${slug}`),

  /**
   * 获取分类下的文章列表
   */
  getCategoryPosts: (slug: string, params?: { page?: string; limit?: string; sortBy?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: PostListItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/categories/${slug}/posts${query}`);
  },
  
  /**
   * 创建分类
   */
  createCategory: (data: {
    name: string;
    slug?: string;
    description?: string;
    icon?: string;
    color?: string;
    displayOrder?: number;
  }) => 
    apiRequest<{ id: number; slug: string }>('/categories', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 更新分类
   */
  updateCategory: (id: number, data: {
    name?: string;
    description?: string;
    icon?: string;
    color?: string;
    displayOrder?: number;
  }) => 
    apiRequest<{ updated: boolean }>(`/categories/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  
  /**
   * 删除分类
   */
  deleteCategory: (id: number) => 
    apiRequest<{ deleted: boolean }>(`/categories/${id}`, {
      method: 'DELETE',
    }),
  
  /**
   * 获取所有标签
   */
  getTags: (params?: { page?: string; limit?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{ tags: Tag[] }>(`/categories/tags${query}`);
  },

  /**
   * 获取标签详情
   */
  getTag: (slug: string) =>
    apiRequest<Tag>(`/categories/tags/${slug}`),

  /**
   * 获取标签下的文章列表
   */
  getTagPosts: (slug: string, params?: { page?: string; limit?: string; sortBy?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: PostListItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/categories/tags/${slug}/posts${query}`);
  },
  
  /**
   * 创建标签
   */
  createTag: (data: {
    name: string;
    slug?: string;
    description?: string;
    color?: string;
  }) => 
    apiRequest<{ id: number; slug: string }>('/categories/tags', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  
  /**
   * 更新标签
   */
  updateTag: (id: number, data: {
    name?: string;
    description?: string;
    color?: string;
  }) => 
    apiRequest<{ updated: boolean }>(`/categories/tags/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  
  /**
   * 删除标签
   */
  deleteTag: (id: number) => 
    apiRequest<{ deleted: boolean }>(`/categories/tags/${id}`, {
      method: 'DELETE',
    }),

  // ============= 专栏相关 =============

  /**
   * 获取专栏列表
   */
  getColumns: (params?: { page?: string; limit?: string; author?: string; sortBy?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      columns: import('../types').Column[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/columns${query}`);
  },

  /**
   * 获取专栏详情
   */
  getColumn: (slug: string) =>
    apiRequest<import('../types').Column>(`/columns/${slug}`),

  /**
   * 获取专栏下的文章列表
   */
  getColumnPosts: (slug: string, params?: { page?: string; limit?: string; sortBy?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      posts: PostListItem[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/columns/${slug}/posts${query}`);
  },

  /**
   * 创建专栏
   */
  createColumn: (data: import('../types').CreateColumnRequest) =>
    apiRequest<{ id: number; slug: string }>('/columns', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  /**
   * 更新专栏
   */
  updateColumn: (id: number, data: import('../types').UpdateColumnRequest) =>
    apiRequest<{ updated: boolean }>(`/columns/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  /**
   * 删除专栏
   */
  deleteColumn: (id: number) =>
    apiRequest<{ deleted: boolean }>(`/columns/${id}`, {
      method: 'DELETE',
    }),

  /**
   * 刷新专栏统计数据
   */
  refreshColumnStats: (id: number) =>
    apiRequest<{
      postCount: number;
      totalViewCount: number;
      totalLikeCount: number;
      totalFavoriteCount: number;
      totalCommentCount: number;
    }>(`/columns/${id}/refresh-stats`, {
      method: 'POST',
    }),

  // ============= 文件上传 =============
  
  /**
   * 上传图片
   */
  uploadImage: async (file: File): Promise<ApiResponse<UploadResponse>> => {
    const formData = new FormData();
    formData.append('file', file);
    
    const token = getAuthToken();
    const headers: Record<string, string> = {};
    
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    
    try {
      const response = await fetch(`${API_URL}/upload`, {
        method: 'POST',
        headers,
        body: formData,
        credentials: 'include',
      });
      
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          getUserErrorMessage({ status: response.status, code: error.code, message: error.message || error.error }),
          response.status,
          error.code,
          response.headers.get('X-Request-ID')
        );
      }
      
      return await response.json();
      
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
      throw new Error('上传失败');
    }
  },
  
  /**
   * 上传文件（通用，支持更多文件类型）
   */
  uploadFile: async (file: File): Promise<ApiResponse<UploadResponse>> => {
    const formData = new FormData();
    formData.append('file', file);

    const token = getAuthToken();
    const headers: Record<string, string> = {};

    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    try {
      const response = await fetch(`${API_URL}/upload/file`, {
        method: 'POST',
        headers,
        body: formData,
        credentials: 'include',
      });

      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new ApiError(
          getUserErrorMessage({ status: response.status, code: error.code, message: error.message || error.error }),
          response.status,
          error.code,
          response.headers.get('X-Request-ID')
        );
      }

      return await response.json();

    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
      throw new Error('上传失败');
    }
  },

  /**
   * 删除文件
   */
  deleteFile: (filename: string) =>
    apiRequest<{ deleted: boolean }>(`/upload/${filename}`, {
      method: 'DELETE',
    }),
  
  // ============= 管理后台相关 =============
  
  /**
   * 获取评论管理列表
   */
  listUploadedFiles: (params?: { prefix?: string; cursor?: string; limit?: string }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      files: Array<{
        filename: string;
        url: string;
        size: number;
        etag?: string;
        uploadedAt?: string;
        contentType?: string;
        uploadedBy?: string;
        originalName?: string;
      }>;
      truncated: boolean;
      cursor: string | null;
    }>(`/upload/list${query}`);
  },

  getAdminComments: (params?: {
    page?: string;
    limit?: string;
    status?: string;
  }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      comments: Comment[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/admin/comments${query}`);
  },
  
  /**
   * 更新评论状态
   */
  updateCommentStatus: (id: number, status: 'approved' | 'pending' | 'rejected' | 'deleted') =>
    apiRequest<{ updated: boolean }>(`/admin/comments/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    }),
  
  /**
   * 获取用户管理列表
   */
  getAdminUsers: (params?: {
    page?: string;
    limit?: string;
    role?: string;
  }) => {
    const query = params ? '?' + new URLSearchParams(params as any).toString() : '';
    return apiRequest<{
      users: User[];
      pagination: { page: number; limit: number; total: number; totalPages: number }
    }>(`/admin/users${query}`);
  },
  
  /**
   * 更新用户角色
   */
  updateUserRole: (id: number, role: 'admin' | 'user') =>
    apiRequest<{ updated: boolean }>(`/admin/users/${id}/role`, {
      method: 'PUT',
      body: JSON.stringify({ role }),
    }),
  
  /**
   * 更新用户状态
   */
  updateUserStatus: (id: number, status: 'active' | 'suspended' | 'deleted') =>
    apiRequest<{ updated: boolean }>(`/admin/users/${id}/status`, {
      method: 'PUT',
      body: JSON.stringify({ status }),
    }),
  
  /**
   * 删除用户（软删除）
   */
  deleteUser: (id: number) =>
    apiRequest<{ deleted: boolean }>(`/admin/users/${id}`, {
      method: 'DELETE',
    }),
  
  /**
   * 获取系统统计数据
   */
  getDigestQueueFailures: () =>
    apiRequest<{
      items: Array<{
        id: number;
        user_id: number;
        digest_type: string;
        scheduled_at: string;
        retry_count: number;
        error_message: string | null;
        username?: string | null;
        email?: string | null;
        notification_title?: string | null;
      }>;
    }>('/admin/digest-queue'),

  retryDigestQueueItem: (id: number) =>
    apiRequest<{ retried: boolean }>(`/admin/digest-queue/${id}/retry`, {
      method: 'POST',
    }),

  getAnalytics: () =>
    apiRequest<{
      totalPosts: number;
      totalComments: number;
      totalUsers: number;
      totalViews: number;
      recentPosts: PostListItem[];
      recentComments: Comment[];
      viewTrend: Array<{
        date: string;
        views: number;
      }>;
    }>('/analytics'),
  
  /**
   * 获取热门文章
   */
  getHotPosts: (limit?: number) =>
    apiRequest<{ posts: PostListItem[] }>(`/posts/hot/list?limit=${limit || 5}`),

  /**
   * 获取相邻文章（上一篇/下一篇）
   */
  getAdjacentPosts: (postId: number) =>
    apiRequest<{ prevPost: PostListItem | null; nextPost: PostListItem | null }>(`/posts/${postId}/adjacent`),

  /**
   * 获取推荐文章
   */
  getRecommendedPosts: (postId: number, limit?: number) =>
    apiRequest<{ posts: PostListItem[] }>(`/posts/${postId}/recommended?limit=${limit || 5}`),
  
  // 已移除 getSystemSettings / updateSystemSettings：
  // 后端只有 GET /admin/settings 且前端无任何调用方；PUT /admin/settings 从未实现。

  /**
   * 删除账号（可选邮箱验证码，当后端启用 Resend 时必填）
   * 唯一端点 DELETE /auth/account（历史上的 /auth/delete 重复端点已收敛）
   */
  deleteAccount: (password: string, emailVerificationCode?: string) =>
    apiRequest<{ deleted: boolean }>('/auth/account', {
      method: 'DELETE',
      body: JSON.stringify({
        password,
        confirmation: 'DELETE',
        ...(emailVerificationCode ? { emailVerificationCode } : {}),
      }),
    }),

  searchUser: (username: string) =>
    apiRequest<{ user: { id: number; username: string; displayName: string; avatarUrl?: string; bio?: string } | null }>(`/users/search?username=${encodeURIComponent(username)}`),

  getUserProfile: (userId: number) =>
    apiRequest<{ user: { id: number; username: string; displayName: string; avatarUrl?: string; bio?: string; createdAt: string; postCount: number; commentCount: number } }>(`/users/${userId}`),

  // ============= 私信相关 =============

  getThreads: (page?: number, limit?: number) => {
    const params = new URLSearchParams();
    if (page) params.append('page', String(page));
    if (limit) params.append('limit', String(limit));
    const query = params.toString() ? `?${params.toString()}` : '';
    return apiRequest<{
      threads: Array<{
        threadId: string;
        otherUserId: number;
        otherUsername: string;
        otherName: string;
        otherAvatar?: string;
        lastMessage: string;
        lastMessageAt: string;
        unreadCount: number;
        totalMessages: number;
      }>;
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/messages/threads${query}`);
  },

  getThreadMessages: (threadId: string, page?: number, limit?: number) => {
    const params = new URLSearchParams();
    params.append('page', String(page || 1));
    params.append('limit', String(limit || 20));
    return apiRequest<{
      messages: any[];
      pagination: { page: number; limit: number; total: number; totalPages: number };
    }>(`/messages/thread/${threadId}?${params.toString()}`);
  },

  sendMessage: (data: {
    recipientId: number;
    content: string;
    subject?: string;
    replyToId?: number;
    messageType?: 'text' | 'image' | 'attachment' | 'mixed';
    attachmentUrl?: string;
    attachmentFilename?: string;
    attachmentSize?: number;
    attachmentMimeType?: string;
  }) =>
    apiRequest<any>('/messages', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  recallMessage: (messageId: number) =>
    apiRequest<{ recalled: boolean }>(`/messages/${messageId}/recall`, {
      method: 'POST',
    }),

  resendMessage: (messageId: number, data: {
    content: string;
    messageType?: 'text' | 'image' | 'attachment' | 'mixed';
    attachmentUrl?: string;
    attachmentFilename?: string;
    attachmentSize?: number;
    attachmentMimeType?: string;
  }) =>
    apiRequest<any>(`/messages/${messageId}/resend`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  markThreadAsRead: (threadId: string) =>
    apiRequest<{ count: number }>(`/messages/threads/${threadId}/read`, {
      method: 'PATCH',
    }),

  getUnreadMessageCount: () =>
    apiRequest<{ count: number }>('/messages/unread/count'),

  getThreadId: (userId: number) =>
    apiRequest<{ threadId: string }>(`/messages/thread-id/${userId}`),

  getMessageSettings: () =>
    apiRequest<{
      id?: number;
      userId: number;
      emailNotification: boolean;
      respectDnd: boolean;
      allowStrangers: boolean;
      createdAt?: string;
      updatedAt?: string;
    }>('/users/message-settings'),

  updateMessageSettings: (data: {
    emailNotification?: boolean;
    respectDnd?: boolean;
    allowStrangers?: boolean;
  }) =>
    apiRequest<{
      id?: number;
      userId: number;
      emailNotification: boolean;
      respectDnd: boolean;
      allowStrangers: boolean;
    }>('/users/message-settings', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  /**
   * 导出全站数据（管理员）。返回 Blob 由调用方触发下载。
   * 不复用 apiRequest：它按 JSON 解包，这里需要保留响应头并直接拿二进制流。
   */
  exportData: async (type: 'posts' | 'comments' | 'all' = 'all'): Promise<Blob> => {
    const token = getAuthToken();
    const response = await fetch(`${API_URL}/admin/export?type=${type}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new ApiError(body?.message || '导出失败', response.status, body?.code, body?.requestId);
    }
    return response.blob();
  },
};

// ============= 辅助函数 =============

/**
 * 测试API连接
 */
export async function testApiConnection(): Promise<{
  success: boolean;
  message: string;
  details?: any;
}> {
  try {
    const response = await api.health();
    
    return {
      success: response.success,
      message: response.success ? 'API连接成功' : 'API返回错误',
      details: response.data
    };
  } catch (error) {
    return {
      success: false,
      message: '无法连接到API服务器',
      details: error instanceof Error ? error.message : String(error)
    };
  }
}

/**
 * 检查是否已登录
 */
export function isAuthenticated(): boolean {
  return !!getAuthToken();
}

/**
 * 获取当前用户(从localStorage)
 */
export function getCurrentUser(): User | null {
  try {
    const storage = localStorage.getItem('auth-storage');
    if (!storage) return null;
    
    const parsed = JSON.parse(storage);
    return parsed.state?.user || null;
  } catch (e) {
    return null;
  }
}

// ============= 导出 =============

export default api;