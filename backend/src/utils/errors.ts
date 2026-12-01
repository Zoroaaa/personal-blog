/**
 * 自定义错误类
 *
 * 用于替代字符串匹配的错误处理方式
 *
 * @author 博客系统
 * @version 1.0.0
 * @created 2026-02-18
 */

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly isOperational: boolean;

  constructor(message: string, statusCode: number, code: string, isOperational: boolean = true) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = isOperational;
    this.name = this.constructor.name;
  }
}

export class UnauthorizedError extends AppError {
  constructor(message: string = 'Unauthorized') {
    super(message, 401, 'UNAUTHORIZED');
  }
}

/**
 * Token 过期。与 UnauthorizedError 分开成类的目的：
 * 前端 401 处理要区分「过期→静默刷新」与「无效→重新登录」，靠 code 而非 message 字符串匹配。
 */
export class TokenExpiredError extends AppError {
  constructor(message: string = 'Token expired') {
    super(message, 401, 'TOKEN_EXPIRED');
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string = 'Forbidden') {
    super(message, 403, 'FORBIDDEN');
  }
}

export class NotFoundError extends AppError {
  constructor(message: string = 'Not found') {
    super(message, 404, 'NOT_FOUND');
  }
}

export class ValidationError extends AppError {
  constructor(message: string = 'Validation error') {
    super(message, 400, 'VALIDATION_ERROR');
  }
}

export class ConflictError extends AppError {
  constructor(message: string = 'Conflict') {
    super(message, 409, 'CONFLICT');
  }
}

export class RateLimitError extends AppError {
  constructor(message: string = 'Too many requests') {
    super(message, 429, 'RATE_LIMIT_EXCEEDED');
  }
}

export class InternalError extends AppError {
  constructor(message: string = 'Internal server error') {
    super(message, 500, 'INTERNAL_ERROR', false);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message: string = 'Service unavailable') {
    super(message, 503, 'SERVICE_UNAVAILABLE', false);
  }
}

/**
 * 把 service 层 `{ success: false, message, statusCode }` 的结果转成 AppError。
 *
 * 为什么需要：service 仍以结果对象报告失败，路由层若继续手写
 * `c.json(errorResponse(...), 500)`，要么把业务错（404/403/400）统一压成 500，
 * 要么每个路由复制一遍状态码映射，最终绕过 index.ts 的 onError 统一出口。
 * 路由层只抛这个函数产出的错误，用户文案与 code 由 onError 决定。
 */
export function appErrorFromResult(message: string, statusCode?: number, code?: string): AppError {
  switch (statusCode) {
    case 400:
      return new ValidationError(message);
    case 401:
      return new UnauthorizedError(message);
    case 403:
      return new ForbiddenError(message);
    case 404:
      return new NotFoundError(message);
    case 409:
      return new ConflictError(message);
    case 429:
      return new RateLimitError(message);
    case 500:
      return new InternalError(message);
    case 503:
      return new ServiceUnavailableError(message);
    default:
      return new AppError(message, statusCode ?? 400, code ?? 'BAD_REQUEST');
  }
}

export function isError(error: unknown): error is Error {
  return error instanceof Error;
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export function getErrorStatusCode(error: unknown): number {
  if (isAppError(error)) {
    return error.statusCode;
  }
  return 500;
}

export function getErrorCode(error: unknown): string {
  if (isAppError(error)) {
    return error.code;
  }
  return 'INTERNAL_ERROR';
}
