/**
 * 用户可见的错误文案映射。
 *
 * 为什么需要：后端 message 长期是英文诊断信息（如 "Failed to fetch posts"），
 * 直接渲染等于把实现细节丢给用户。这里按 code > status > 中文 message > 兜底
 * 的顺序产出文案；英文 message 一律不透出。
 *
 * 约束：纯函数、不依赖 api.ts（api.ts 反过来引用它），避免循环依赖。
 */

const CODE_MESSAGES: Record<string, string> = {
  TOKEN_EXPIRED: '登录已过期，请重新登录',
  UNAUTHORIZED: '请先登录后再操作',
  FORBIDDEN: '没有权限执行此操作',
  NOT_FOUND: '内容不存在或已被删除',
  VALIDATION_ERROR: '提交的内容不符合要求，请检查后重试',
  CONFLICT: '操作与现有数据冲突，请刷新后重试',
  RATE_LIMIT_EXCEEDED: '操作太频繁，请稍后再试',
  INTERNAL_ERROR: '服务器开小差了，请稍后重试',
  SERVICE_UNAVAILABLE: '服务暂时不可用，请稍后重试',
};

const STATUS_MESSAGES: Record<number, string> = {
  400: '请求参数有误，请检查后重试',
  401: '登录已过期，请重新登录',
  403: '没有权限执行此操作',
  404: '内容不存在或已被删除',
  409: '操作与现有数据冲突，请刷新后重试',
  413: '文件太大，请压缩后再上传',
  415: '不支持的文件类型',
  429: '操作太频繁，请稍后再试',
  500: '服务器开小差了，请稍后重试',
  502: '网关异常，请稍后重试',
  503: '服务暂时不可用，请稍后重试',
};

/** 是否包含中文：只有中文 message 才允许直接展示（后端已有部分中文业务提示） */
const CJK_PATTERN = /[\u4e00-\u9fa5]/;

interface ErrorLike {
  code?: string;
  status?: number;
  message?: string;
}

/**
 * 把任意错误转成一句可展示的中文。
 *
 * @param error 错误对象 / 形如 { code, status, message } 的结构 / 字符串
 * @param fallback 无可用信息时的兜底文案
 */
export function getUserErrorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (!error) return fallback;

  if (typeof error === 'string') {
    return CJK_PATTERN.test(error) ? error : fallback;
  }

  const candidate = error as ErrorLike;

  if (candidate.code && CODE_MESSAGES[candidate.code]) {
    return CODE_MESSAGES[candidate.code];
  }

  if (candidate.status && STATUS_MESSAGES[candidate.status]) {
    return STATUS_MESSAGES[candidate.status];
  }

  if (candidate.message && CJK_PATTERN.test(candidate.message)) {
    return candidate.message;
  }

  return fallback;
}
