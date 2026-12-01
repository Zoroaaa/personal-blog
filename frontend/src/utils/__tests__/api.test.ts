/**
 * apiRequest — 错误结构化与 401 单飞刷新回归测试
 *
 * 为什么重要：
 * - 401 并发时若不「单飞」，会同时发起多次 refresh，后端 refresh token 轮换后
 *   其余请求全部失效（刷新风暴）；
 * - 错误若不包装成 ApiError，页面只能拿到英文 message，无法按 status/code 分流。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { apiRequest, ApiError } from '../api';

function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function setStoredAuth(token: string, refreshToken: string | null) {
  localStorage.setItem(
    'auth-storage',
    JSON.stringify({ state: { token, refreshToken }, version: 0 })
  );
}

describe('apiRequest 错误结构化', () => {
  beforeEach(() => {
    localStorage.clear();
    setStoredAuth('old-token', null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('非 2xx 抛 ApiError，文案走中文映射并携带 requestId', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          { success: false, error: 'Post not found' },
          404,
          { 'X-Request-ID': 'req-404' }
        )
      )
    );

    const error = await apiRequest('/posts/not-exist').catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 404,
      requestId: 'req-404',
      message: '内容不存在或已被删除',
    });
  });

  it('网络断开抛 status=0 的 ApiError，而不是裸 TypeError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });

    const error = await apiRequest('/posts').catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(0);
    expect(error.message).toContain('网络');

    Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
  });

  it('并发 401 共用一次刷新，成功后用新 token 重试', async () => {
    setStoredAuth('old-token', 'refresh-1');

    let refreshCount = 0;
    let postCount = 0;
    const retriedAuthHeaders: Array<string | null> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: any, init?: RequestInit) => {
        const url = String(input);

        if (url.endsWith('/auth/refresh')) {
          refreshCount += 1;
          return jsonResponse({
            success: true,
            data: { token: 'new-token', refreshToken: 'refresh-2', expiresIn: 3600 },
          });
        }

        postCount += 1;
        if (postCount <= 2) {
          return jsonResponse({ success: false, error: 'Token expired', code: 'TOKEN_EXPIRED' }, 401);
        }

        const headers = (init?.headers || {}) as Record<string, string>;
        retriedAuthHeaders.push(headers.Authorization ?? null);
        return jsonResponse({ success: true, data: { ok: true } });
      })
    );

    const [first, second] = await Promise.all([
      apiRequest('/posts'),
      apiRequest('/posts'),
    ]);

    expect(refreshCount).toBe(1);
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    // 重试请求必须携带刷新后的 token，否则会再次 401 死循环
    expect(retriedAuthHeaders).toEqual(['Bearer new-token', 'Bearer new-token']);
  });
});
