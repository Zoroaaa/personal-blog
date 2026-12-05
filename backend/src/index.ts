/**
 * 博客系统后端API - 主入口文件
 * 
 * @author 博客系统
 * @version 1.5.0
 * @created 2024-01-01
 * @updated 2026-02-18 - 优化环境变量验证逻辑
 */

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { logger } from 'hono/logger';

import { authRoutes } from './routes/auth';
import { postRoutes } from './routes/posts';
import { commentRoutes } from './routes/comments';
import { categoryRoutes } from './routes/categories';
import { columnRoutes } from './routes/columns';
import { uploadRoutes } from './routes/upload';
import { analyticsRoutes } from './routes/analytics';
import { adminRoutes } from './routes/admin';
import { configRoutes } from './routes/config';
import { notificationRoutes } from './routes/notifications';
import { adminNotificationRoutes } from './routes/adminNotifications';
import { messageRoutes } from './routes/messages';
import { homeRoutes } from './routes/home';
import { userRoutes } from './routes/users';
import { userNotificationSettingsRoutes } from './routes/users/notificationSettings';
import { messageSettingsRoutes } from './routes/users/messageSettings';
import { SeoService } from './services/seoService';
import { FeedService } from './services/feedService';
import { ScheduleService } from './services/scheduleService';
import { isFeatureEnabled, getConfigValue } from './services/configService';

import { requestLogger } from './middleware/requestLogger';
import { rateLimit } from './middleware/rateLimit';

import type { Env, ApiResponse } from './types';

import { getAllowedOrigins, getBaseUrl, APP_CONSTANTS, RATE_LIMIT_CONSTANTS } from './config/constants';
import { isAppError, UnauthorizedError, TokenExpiredError, ForbiddenError, NotFoundError, ValidationError, ConflictError, RateLimitError, ServiceUnavailableError } from './utils/errors';
import { createModuleLogger } from './utils/logger';

const appLogger = createModuleLogger('config');
// 系统级日志：健康检查 / CORS / cron 等非请求上下文统一走这里。
// 不能叫 logger——hono/logger 的请求日志中间件已占用该名（app.use('*', logger())）
const sysLogger = createModuleLogger('app');

export type { Env, ApiResponse } from './types';

const app = new Hono<{ Bindings: Env }>();

let envValidated = false;
let envValidationPassed = false;

function validateEnv(env: Env): { valid: boolean; error?: string } {
  if (!env.DB) {
    return { valid: false, error: 'DB is not configured' };
  }
  if (!env.STORAGE) {
    return { valid: false, error: 'STORAGE is not configured' };
  }
  if (!env.JWT_SECRET) {
    return { valid: false, error: 'JWT_SECRET is not configured' };
  }
  return { valid: true };
}

app.use('*', async (c, next) => {
  if (APP_CONSTANTS.SKIP_ENV_CHECK_PATHS.includes(c.req.path)) {
    return next();
  }

  if (!envValidated) {
    const result = validateEnv(c.env);
    envValidated = true;
    envValidationPassed = result.valid;
    
    if (!result.valid) {
      appLogger.error('环境变量验证失败', result.error);
    }
  }

  if (!envValidationPassed) {
    return c.json<ApiResponse>({
      success: false,
      error: 'Server configuration error',
      message: 'The server is not properly configured. Please contact the administrator.',
      timestamp: new Date().toISOString()
    }, 500);
  }
  
  await next();
});

// ============= 全局中间件 =============

// 1. 请求日志
// hono/logger 与 requestLogger 输出重叠，生产环境关掉前者（每个请求省两行日志）；
// 开发环境保留，本地调试时能看到「进入 → 完成」两行。env 只在请求期可见，故按请求判断。
const honoRequestLogger = logger();
app.use('*', (c, next) => {
  if (c.env?.ENVIRONMENT === 'development') {
    return honoRequestLogger(c, next);
  }
  return next();
});
app.use('*', requestLogger);

// 2. CORS配置 (修复: 使用环境变量替代硬编码)
app.use('*', (c, next) => {
  // 获取允许的源
  const allowedOriginsList = getAllowedOrigins(c.env);
  const requestOrigin = new URL(c.req.url).origin;
  const baseUrl = getBaseUrl(c.env, requestOrigin);

  // 应用CORS中间件
  const corsMiddleware = cors({
    origin: (origin) => {
      // 如果没有origin（服务器端请求或直接访问），使用基础URL
      if (!origin) {
        return baseUrl;
      }

      // 检查是否在白名单中
      if (allowedOriginsList.includes(origin)) {
        return origin;
      }

      // 开发环境允许localhost的任意端口
      if (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
        return origin;
      }

      // 生产环境检查域名是否匹配基域名
      try {
        const url = new URL(origin);
        const baseUrlObj = new URL(baseUrl);
        // 检查是否为同一个域名或其子域名
        if (c.env.FRONTEND_URL && (url.hostname === baseUrlObj.hostname || url.hostname.endsWith('.' + baseUrlObj.hostname))) {
          return origin;
        }
      } catch (error) {
        sysLogger.error('Invalid origin URL:', origin);
      }

      // 默认返回基础URL（拒绝跨域）
      return baseUrl;
    },
    credentials: true,
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
    allowHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Request-ID', 'X-Post-Token'],
    exposeHeaders: ['X-Total-Count', 'X-Page', 'X-Per-Page', 'Content-Length'],
    maxAge: 86400, // 24小时
  });

  return corsMiddleware(c, next);
});

// 3. 全局限流（兜底）——按 IP 每分钟 300 次
//    跳过 CORS 预检 OPTIONS 与健康检查端点；更严格的路由级限流在各自路由内注册
app.use('*', rateLimit({
  windowMs: RATE_LIMIT_CONSTANTS.WINDOW_1_MINUTE,
  maxRequests: RATE_LIMIT_CONSTANTS.GLOBAL_MAX_REQUESTS,
  skip: (c) => c.req.method === 'OPTIONS' || ['/health', '/api/health'].includes(c.req.path)
}));



// ============= 根路径和健康检查 =============

/**
 * GET /
 * 根路径 - API信息
 */
app.get('/', (c) => {
  return c.json<ApiResponse>({
    success: true,
    data: {
      name: 'Personal Blog API',
      version: APP_CONSTANTS.API_VERSION,
      description: 'Modern blog system built with Cloudflare Workers',
      status: 'operational',
      timestamp: new Date().toISOString(),
      endpoints: {
        health: '/health',
        apiHealth: '/api/health',
        api: '/api/*',
        docs: '/api/docs'
      },
      features: [
        'User Authentication (Password & GitHub OAuth)',
        'Post Management (CRUD with Markdown)',
        'Comment System (Nested replies)',
        'Like System',
        'Categories & Tags',
        'Image Upload (R2)',
        'Caching (KV)'
      ]
    }
  });
});

/**
 * GET /health
 * 健康检查端点 - 检查所有服务状态
 * 修复: 增强错误处理和日志
 */
app.get('/health', async (c) => {
  const services = {
    database: 'unknown',
    cache: 'unknown',
    storage: 'unknown'
  };

  // 检查数据库连接
  try {
    if (c.env.DB) {
      await c.env.DB.prepare('SELECT 1').first();
      services.database = 'healthy';
    } else {
      services.database = 'not configured';
      sysLogger.error('Database binding not found');
    }
  } catch (error) {
    services.database = 'unhealthy';
    sysLogger.error('Database health check failed:', error);
  }

  // 检查KV缓存（可选）
  if (c.env.CACHE) {
    try {
      await c.env.CACHE.get('health-check');
      services.cache = 'healthy';
    } catch (error) {
      services.cache = 'unhealthy';
      sysLogger.error('Cache health check failed:', error);
    }
  } else {
    services.cache = 'not configured';
  }

  // 检查R2存储
  try {
    if (c.env.STORAGE) {
      // R2的head对不存在的对象会返回null，这是正常的
      await c.env.STORAGE.head('health-check');
      services.storage = 'healthy';
    } else {
      services.storage = 'not configured';
      sysLogger.error('Storage binding not found');
    }
  } catch (error) {
    // R2的head对不存在的对象会返回null，这是正常的
    services.storage = 'healthy';
  }

  // 检查环境变量配置
  const envCheck = {
    jwt_secret: !!c.env.JWT_SECRET,
    github_oauth: !!(c.env.GITHUB_CLIENT_ID && c.env.GITHUB_CLIENT_SECRET),
    frontend_url: !!c.env.FRONTEND_URL,
    storage_url: !!c.env.STORAGE_PUBLIC_URL
  };

  // 只有数据库和存储必须健康，缓存是可选的
  const { cache: _, ...requiredServices } = services;
  const allHealthy = Object.values(requiredServices).every(status => status === 'healthy');

  return c.json<ApiResponse>({
    success: allHealthy,
    data: {
      status: allHealthy ? 'healthy' : 'degraded',
      timestamp: new Date().toISOString(),
      environment: c.env?.ENVIRONMENT || 'unknown',
      version: APP_CONSTANTS.API_VERSION,
      services,
      config: envCheck,
      uptime: Date.now()
    }
  }, allHealthy ? 200 : 503);
});

/**
 * GET /api/health
 * API专用健康检查
 */
app.get('/api/health', (c) => {
  return c.json<ApiResponse>({
    success: true,
    data: {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      version: APP_CONSTANTS.API_VERSION
    }
  });
});

// ============= API路由注册 =============

/**
 * 认证相关路由
 */
app.route('/api/auth', authRoutes);

/**
 * 首页聚合路由（文章列表 + 分类 + 专栏 + 标签 + 热门一次返回）
 */
app.route('/api/home', homeRoutes);

/**
 * 文章相关路由
 */
app.route('/api/posts', postRoutes);

/**
 * 评论相关路由
 */
app.route('/api/comments', commentRoutes);

/**
 * 分类和标签路由
 */
app.route('/api/categories', categoryRoutes);

/**
 * 专栏路由
 */
app.route('/api/columns', columnRoutes);

/**
 * 文件上传路由
 */
app.route('/api/upload', uploadRoutes);

// R2 不必开启公开域名。主动内容只允许下载，不能在博客源内执行。
app.get('/api/media/*', async (c) => {
  const path = new URL(c.req.url).pathname.slice('/api/media/'.length);
  const key = path.split('/').map((part) => {
    try { return decodeURIComponent(part); } catch { return ''; }
  }).join('/');
  if (!/^(?:files\/)?\d+-[a-z0-9]{8}\.[^/\\]+$/i.test(key)) return c.notFound();

  const object = await c.env.STORAGE.get(key);
  if (!object) return c.notFound();
  const type = object.httpMetadata?.contentType ?? '';
  const inline = !key.startsWith('files/') && ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(type);
  return new Response(object.body, {
    headers: {
      'Content-Type': inline ? type : 'application/octet-stream',
      'Content-Disposition': inline ? 'inline' : 'attachment',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

/**
 * 数据分析路由
 */
app.route('/api/analytics', analyticsRoutes);

/**
 * 管理后台路由
 */
app.route('/api/admin', adminRoutes);

/**
 * 配置路由
 */
app.route('/api/config', configRoutes);

/**
 * 通知路由
 */
app.route('/api/notifications', notificationRoutes);

/**
 * 管理员通知路由
 */
app.route('/api/admin/notifications', adminNotificationRoutes);

/**
 * 私信路由
 */
app.route('/api/messages', messageRoutes);

/**
 * 用户通知设置路由（标准RESTful API位置）
 * 注意：必须在 userRoutes 之前注册，否则 /:id 会匹配 /notification-settings
 */
app.route('/api/users/notification-settings', userNotificationSettingsRoutes);

/**
 * 用户私信设置路由
 */
app.route('/api/users/message-settings', messageSettingsRoutes);

app.route('/api/users', userRoutes);

// ============= SEO：站点地图与文章页 meta 注入 =============
// 为什么在 Worker 侧：SPA 的客户端 meta 注入对不执行 JS 的爬虫无效（微信/微博分享卡片拿不到 OG）。
// /posts/* 与 /sitemap.xml 在 wrangler.toml 的 run_worker_first 里优先到 Worker，其余导航仍走静态资源。

app.get('/sitemap.xml', async (c) => {
  const baseUrl = (c.env.FRONTEND_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  const xml = await SeoService.buildSitemapXml(c.env.DB, baseUrl);
  return c.body(xml, 200, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
  });
});

app.get('/robots.txt', (c) => {
  const baseUrl = (c.env.FRONTEND_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  const body = [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /api/',
    `Sitemap: ${baseUrl}/sitemap.xml`,
  ].join('\n');
  return c.text(body, 200, {
    'Cache-Control': 'public, max-age=86400',
  });
});

// ============= RSS / JSON Feed =============
// feature_rss 关闭时返回 404（与前端配置开关保持一致）；
// 不做 KV 缓存，避免发文章后订阅源长时间不更新（见 feedService 文件头）。

app.get('/feed.xml', async (c) => {
  if (!(await isFeatureEnabled(c.env, 'feature_rss'))) {
    return c.text('RSS feed is disabled', 404);
  }
  const baseUrl = (c.env.FRONTEND_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  const [siteName, siteDescription, posts] = await Promise.all([
    getConfigValue(c.env, 'site_name', '个人博客'),
    getConfigValue(c.env, 'site_description', ''),
    FeedService.getLatestPosts(c.env.DB, 20),
  ]);
  const xml = FeedService.buildRssXml(posts, baseUrl, {
    name: String(siteName),
    description: String(siteDescription),
  });
  return c.body(xml, 200, {
    'Content-Type': 'application/rss+xml; charset=utf-8',
    'Cache-Control': 'public, max-age=600',
  });
});

app.get('/feed.json', async (c) => {
  if (!(await isFeatureEnabled(c.env, 'feature_rss'))) {
    return c.text('JSON feed is disabled', 404);
  }
  const baseUrl = (c.env.FRONTEND_URL || new URL(c.req.url).origin).replace(/\/$/, '');
  const [siteName, siteDescription, posts] = await Promise.all([
    getConfigValue(c.env, 'site_name', '个人博客'),
    getConfigValue(c.env, 'site_description', ''),
    FeedService.getLatestPosts(c.env.DB, 20),
  ]);
  const json = FeedService.buildJsonFeed(posts, baseUrl, {
    name: String(siteName),
    description: String(siteDescription),
  });
  return c.body(json, 200, {
    'Content-Type': 'application/feed+json; charset=utf-8',
    'Cache-Control': 'public, max-age=600',
  });
});

app.get('/posts/:slug', async (c) => {
  const slug = c.req.param('slug');
  const baseUrl = (c.env.FRONTEND_URL || new URL(c.req.url).origin).replace(/\/$/, '');

  // 查得到 meta 就注入（公开/密码文章）；查不到也放行 SPA 壳，交给前端 404 页
  const [meta, siteName, siteDescription, siteKeywords, siteAuthor, siteOgImage, siteTwitterCard] = await Promise.all([
    SeoService.getPostSeoMeta(c.env.DB, slug).catch(() => null),
    getConfigValue(c.env, 'site_name', '个人博客'),
    getConfigValue(c.env, 'site_description', ''),
    getConfigValue(c.env, 'site_keywords', ''),
    getConfigValue(c.env, 'site_author', ''),
    getConfigValue(c.env, 'site_og_image', ''),
    getConfigValue(c.env, 'site_twitter_card', 'summary_large_image'),
  ]);

  const shellResp = await c.env.ASSETS.fetch(new Request(new URL('/index.html', c.req.url)));
  if (!shellResp.ok) {
    return c.notFound();
  }
  const html = await shellResp.text();
  const headTags = SeoService.buildHeadTags(meta, baseUrl, {
    name: String(siteName),
    description: String(siteDescription),
    keywords: String(siteKeywords),
    author: String(siteAuthor),
    ogImage: String(siteOgImage),
    twitterCard: String(siteTwitterCard),
  });

  return c.html(html.replace('<head>', `<head>${headTags}`), 200, {
    // 已发布文章 5 分钟边缘缓存；未命中（走 SPA 404）短缓存
    'Cache-Control': meta ? 'public, max-age=300' : 'public, max-age=60',
  });
});

// ============= 错误处理 =============

/**
 * 404 处理 - 未找到的路由
 */
app.notFound((c) => {
  const path = c.req.path;
  const method = c.req.method;
  
  return c.json<ApiResponse>({
    success: false,
    error: 'Not Found',
    message: `The endpoint ${method} ${path} does not exist`,
    data: {
      path,
      method,
      availableEndpoints: [
        'GET /',
        'GET /health',
        'GET /api/health',
        'POST /api/auth/register',
        'POST /api/auth/login',
        'GET /api/posts',
        'GET /api/posts/:slug',
        'GET /api/comments',
        'GET /api/categories',
        'POST /api/upload'
      ]
    },
    timestamp: new Date().toISOString()
  }, 404);
});

/**
 * 全局错误处理
 * 使用自定义错误类替代字符串匹配
 */
app.onError((err, c) => {
  const errorLogger = createModuleLogger('error');
  errorLogger.error(`请求错误: ${c.req.method} ${c.req.path} - ${err.message}`);

  const isDevelopment = c.env?.ENVIRONMENT === 'development' || false;

  let statusCode = 500;
  let errorMessage = 'Internal server error';
  let userFacingMessage = 'An unexpected error occurred. Please try again later.';
  let errorCode = 'INTERNAL_ERROR';

  if (isAppError(err)) {
    statusCode = err.statusCode;
    errorMessage = err.message;
    errorCode = err.code;
    
    switch (err.constructor) {
      case UnauthorizedError:
        userFacingMessage = 'Authentication failed. Please log in again.';
        break;
      case TokenExpiredError:
        // 过期单独给文案：前端按 code=TOKEN_EXPIRED 走静默刷新，用户提示语义不同
        userFacingMessage = 'Your session has expired. Please log in again.';
        break;
      case ForbiddenError:
        userFacingMessage = 'You do not have permission to access this resource.';
        break;
      case NotFoundError:
        userFacingMessage = 'The requested resource was not found.';
        break;
      case ValidationError:
        userFacingMessage = 'The request contains invalid data. Please check your input.';
        break;
      case ConflictError:
        userFacingMessage = 'The requested operation conflicts with existing data.';
        break;
      case RateLimitError:
        userFacingMessage = 'Too many requests. Please try again later.';
        break;
      case ServiceUnavailableError:
        userFacingMessage = 'Service temporarily unavailable. Please try again later.';
        break;
      default:
        userFacingMessage = err.message;
    }
  }
  // 历史 else if (err.message.includes('expired')) 分支已删：
  // verifyToken 现抛 TokenExpiredError（见 utils/jwt.ts），由上方 switch 统一映射

  const responseData: any = {
    success: false,
    error: errorMessage,
    message: userFacingMessage,
    code: errorCode,
    timestamp: new Date().toISOString()
  };

  if (isDevelopment) {
    responseData.data = {
      name: err.name,
      message: err.message,
      stack: err.stack
    };
  }

  return c.json<ApiResponse>(responseData, statusCode as any);
});

// ============= 导出 =============

// 导入响应工具函数
import { successResponse, errorResponse } from './utils/response';

// 导入邮件汇总服务
import { processDigestQueue, cleanupSentDigestItems } from './services/digestService';
// 导入 Refresh Token 清理服务
import { RefreshTokenService } from './services/refreshTokenService';

// 导出 Durable Object 类（限流原子计数器），供 wrangler 绑定引用
export { RateLimiter } from './durableObjects/RateLimiter';

const scheduled: ExportedHandlerScheduledHandler<Env> = async (event, env, ctx) => {
  sysLogger.info('Scheduled task triggered at:', new Date().toISOString());
  sysLogger.info('Cron:', event.cron);

  const now = new Date();
  // 每 15 分钟触发，只在 8:00 那次做每日清理，避免重复删除
  const isDailyCleanup = now.getUTCHours() === 8 && now.getUTCMinutes() < 15;

  try {
    // 定时发布先跑：不依赖邮件队列，越早执行越接近预定发布时间
    const publishedCount = await ScheduleService.publishDue(env.DB);
    if (publishedCount > 0) {
      sysLogger.info(`Scheduled publishing: ${publishedCount} post(s) published`);
    }

    // 汇总队列按 scheduled_at 到期时间驱动，两类都扫一遍，未到期项不会被发送
    for (const digestType of ['daily', 'weekly'] as const) {
      const result = await processDigestQueue(env.DB, env, digestType);
      sysLogger.info(`${digestType} digest result:`, result);
    }

    if (isDailyCleanup) {
      const cleanedTokens = await RefreshTokenService.cleanupExpiredTokens(env.DB);
      if (cleanedTokens > 0) {
        sysLogger.info(`Cleaned up ${cleanedTokens} expired refresh tokens`);
      }

      await cleanupSentDigestItems(env.DB, 30);

      // 清理超过 90 天的原始访问明细，控制 D1 view_history 行数增长
      await env.DB.prepare(
        "DELETE FROM view_history WHERE created_at < datetime('now', '-90 days')"
      ).run();
    }
  } catch (error) {
    sysLogger.error('Scheduled task error:', error);
  }
};

// Cloudflare Modules 格式只识别 default export 上的事件处理器；
// 具名导出 scheduled 不会被绑定，cron 触发会报 "Handler does not export a scheduled() function"
export default {
  fetch: app.fetch,
  scheduled,
};

// 重新导出响应工具函数，保持向后兼容
export { successResponse, errorResponse };

