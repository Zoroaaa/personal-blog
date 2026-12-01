/**
 * 请求日志中间件
 *
 * 功能：
 * - 为每个请求生成 requestId（写入 X-Request-ID）
 * - 记录响应状态与耗时，4xx/5xx 保留最小可定位字段
 * - 开发环境额外输出请求明细
 *
 * @version 2.1.0
 * @author 博客系统
 * @created 2024-01-01
 */

import { Context, Next } from 'hono';
import { Env, Variables } from '../types';

// 定义应用上下文类型
type AppContext = Context<{ Bindings: Env; Variables: Variables }>;

/**
 * 生成唯一请求ID
 */
function generateRequestId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 15)}`;
}

/**
 * 获取客户端IP
 */
function getClientIP(c: Context): string {
  return c.req.header('CF-Connecting-IP') || 
         c.req.header('X-Forwarded-For')?.split(',')[0].trim() ||
         c.req.header('X-Real-IP') ||
         'unknown';
}

/**
 * 请求日志中间件
 *
 * 降噪原则（W7）：
 * - 生产环境成功请求不打印逐条日志（hono/logger 已在此环境关闭），只有 4xx/5xx 留痕；
 * - 4xx/5xx 只记 requestId/method/path/status/duration，不落 query/IP/UA 全量对象，
 *   stack 只随 5xx 异常输出，避免日志体积被污染；
 * - 开发环境保留完整信息，便于本地排查。
 */
export async function requestLogger(c: AppContext, next: Next) {
  // 生成请求ID
  const requestId = generateRequestId();
  c.set('requestId', requestId);
  c.header('X-Request-ID', requestId);

  // 记录请求开始时间
  const startTime = Date.now();
  const isDev = c.env?.ENVIRONMENT === 'development';

  // 开发环境记录请求开始（单行，避免多行 JSON 淹没控制台）
  if (isDev) {
    console.log(`[request] ${c.req.method} ${c.req.path}`, {
      requestId,
      query: c.req.query(),
      ip: getClientIP(c),
    });
  }

  try {
    // 执行请求
    await next();

    // 计算响应时间
    const duration = Date.now() - startTime;
    const status = c.res.status;
    const user = c.get('user');

    // 根据状态码使用不同的日志级别；成功请求只在开发环境输出
    if (status >= 500) {
      console.error(JSON.stringify({
        level: 'error',
        requestId,
        method: c.req.method,
        path: c.req.path,
        status,
        duration: `${duration}ms`,
        userId: user?.userId,
      }));
    } else if (status >= 400) {
      console.warn(JSON.stringify({
        level: 'warn',
        requestId,
        method: c.req.method,
        path: c.req.path,
        status,
        duration: `${duration}ms`,
      }));
    } else if (isDev) {
      console.log(`[request] ${c.req.method} ${c.req.path} -> ${status} (${duration}ms)`, {
        requestId,
        userId: user?.userId,
      });
    }
  } catch (error) {
    // 记录错误（仅异常路径带 stack）
    const duration = Date.now() - startTime;
    console.error(JSON.stringify({
      level: 'error',
      requestId,
      method: c.req.method,
      path: c.req.path,
      status: 500,
      duration: `${duration}ms`,
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }));

    // 重新抛出错误，让全局错误处理器处理
    throw error;
  }
}

/**
 * 结构化日志工具类
 *
 * info/debug 只在 verbose（开发环境）输出：路由层的「成功日志」在线上就是每个请求一行，
 * 与 requestLogger 重复且淹没真正的错误；warn/error 始终输出。
 */
export class Logger {
  private context: Record<string, any>;
  private verbose: boolean;

  constructor(context: Record<string, any> = {}, verbose: boolean = true) {
    this.context = context;
    this.verbose = verbose;
  }

  /**
   * 添加上下文信息
   */
  with(key: string, value: any): Logger {
    return new Logger({ ...this.context, [key]: value }, this.verbose);
  }

  /**
   * 记录信息级别日志
   */
  info(message: string, data?: any) {
    if (this.verbose) {
      this.log('INFO', message, data);
    }
  }

  /**
   * 记录警告级别日志
   */
  warn(message: string, data?: any) {
    this.log('WARN', message, data);
  }

  /**
   * 记录错误级别日志
   */
  error(message: string, error?: any) {
    this.log('ERROR', message, {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined
    });
  }

  /**
   * 记录调试级别日志
   */
  debug(message: string, data?: any) {
    if (this.verbose) {
      this.log('DEBUG', message, data);
    }
  }

  /**
   * 内部日志方法
   */
  private log(level: string, message: string, data?: any) {
    const logEntry = {
      level,
      message,
      timestamp: new Date().toISOString(),
      ...this.context,
      ...data
    };

    // 开发环境缩进便于阅读，生产环境单行 JSON 节省日志体积
    const payload = this.verbose
      ? JSON.stringify(logEntry, null, 2)
      : JSON.stringify(logEntry);

    // 根据级别选择console方法
    switch (level) {
      case 'ERROR':
        console.error(payload);
        break;
      case 'WARN':
        console.warn(payload);
        break;
      case 'DEBUG':
        console.debug(payload);
        break;
      default:
        console.log(payload);
    }
  }
}

/**
 * 创建带上下文的Logger实例
 */
export function createLogger(c: AppContext): Logger {
  const requestId = c.get('requestId');
  const user = c.get('user');

  return new Logger({
    requestId,
    userId: user?.userId,
    path: c.req.path,
    method: c.req.method
  }, c.env?.ENVIRONMENT === 'development');
}

/**
 * 使用示例：
 * 
 * // 在路由中使用
 * const logger = createLogger(c);
 * logger.info('Creating new post', { title: post.title });
 * 
 * try {
 *   // ... 业务逻辑
 * } catch (error) {
 *   logger.error('Failed to create post', error);
 *   throw error;
 * }
 * 
 * // 添加额外上下文
 * logger
 *   .with('postId', postId)
 *   .with('action', 'update')
 *   .info('Post updated successfully');
 */