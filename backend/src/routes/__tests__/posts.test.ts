/**
 * 文章路由契约测试 — 走真实 Hono app（index.ts 的 onError / 中间件链）
 *
 * 为什么不用 service mock：这里要锁的是「路由 + 中间件 + 全局错误映射」的对外契约，
 * 例如 404/403 必须原样映射而不是被压成 500、分页参数必须在进 SQL 前收敛。
 * 因此只 mock D1（手写 stub），service 与 onError 都跑真实代码。
 *
 * 约束：这里断言的状态码 / code 是前端错误处理依赖的契约（见 utils/errorMessages.ts），
 * 改动等于改契约，必须先改本测试。
 */

import { describe, it, expect } from 'vitest';
import worker from '../../index';
import { generateAccessToken } from '../../utils/jwt';

// JWT_SECRET 不能包含 '.'（verifyToken 用它区分「密钥格式错误」）
const JWT_SECRET = 'test-secret-for-route-tests';

interface QueryRecord {
  sql: string;
  params: any[];
}

interface MockDbOptions {
  /** 列表 SELECT 返回的行 */
  listRows?: any[];
  /** COUNT(*) 返回的 total */
  total?: number;
  /** 热榜 SELECT 返回的行 */
  hotRows?: any[];
  /** 按 slug 查询详情时返回的行（null 模拟不存在） */
  postBySlug?: any | null;
  /** 命中该正则的查询直接抛错，用于验证首页聚合的局部降级 */
  failWhen?: RegExp;
}

/**
 * 手写 D1 stub：按 SQL 特征分派返回，并记录每次查询的 SQL 与绑定参数，
 * 供测试断言「分页上限、筛选条件是否真的进了 SQL」。
 */
function createMockDb(options: MockDbOptions = {}) {
  const queries: QueryRecord[] = [];

  const db = {
    queries,
    prepare(sql: string) {
      let params: any[] = [];
      const stmt: any = {
        bind(...args: any[]) {
          params = args;
          return stmt;
        },
        async all() {
          queries.push({ sql, params });

          if (options.failWhen && options.failWhen.test(sql)) {
            throw new Error('mock D1 query failed');
          }

          // 热榜：ORDER BY (view_count * 1 + ...)
          if (/ORDER BY \(view_count\s*\*\s*1/.test(sql)) {
            return { results: options.hotRows ?? [] };
          }

          // 列表 / 后台列表 / 标签装配
          if (/COUNT\(\*\)/i.test(sql)) {
            return { results: [] };
          }
          return { results: options.listRows ?? [] };
        },
        async first() {
          queries.push({ sql, params });

          if (/COUNT\(\*\)/i.test(sql)) {
            return { total: options.total ?? 0 };
          }
          // 详情查询：WHERE p.slug = ?
          if (/WHERE p\.slug = \?/.test(sql)) {
            return options.postBySlug ?? null;
          }
          return null;
        },
        async run() {
          queries.push({ sql, params });
          return { success: true, meta: {} };
        },
      };
      return stmt;
    },
  };

  return db;
}

/** 内存 KV stub，满足黑名单 / 配置缓存读取 */
function createMockCache() {
  const store = new Map<string, string>();
  return {
    _store: store,
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  };
}

function createEnv(db: any) {
  return {
    DB: db,
    CACHE: createMockCache(),
    STORAGE: { delete: async () => {}, head: async () => null },
    JWT_SECRET,
    ENVIRONMENT: 'test',
    FRONTEND_URL: 'http://localhost:5173',
    STORAGE_PUBLIC_URL: 'https://cdn.example.com',
  } as any;
}

const executionCtx = {
  waitUntil: () => {},
  passThroughOnException: () => {},
} as any;

async function request(path: string, env: any, init: RequestInit = {}) {
  const res = await worker.fetch(
    new Request(`https://blog.example.com${path}`, init),
    env,
    executionCtx
  );
  // 响应体的具体形状随用例变化，测试里按 any 断言，避免逐处窄化
  const body: any = await res.json().catch(() => null);
  return { res, body };
}

async function adminToken() {
  return generateAccessToken(JWT_SECRET, { userId: 1, username: 'admin', role: 'admin' }, 3600);
}

describe('GET /api/posts 列表分页边界', () => {
  it('page/limit 越界时在进 SQL 前被收敛到合法范围', async () => {
    const db = createMockDb({ total: 0 });
    const { res } = await request('/api/posts?page=0&limit=1000', createEnv(db));

    expect(res.status).toBe(200);

    // 最后一条带 LIMIT 的列表查询，绑定参数末尾是 [limit, offset]
    const listQuery = db.queries.find(
      (q) => q.sql.includes('LIMIT ? OFFSET ?') && /FROM posts p/.test(q.sql)
    );
    expect(listQuery).toBeTruthy();
    const [limit, offset] = listQuery!.params.slice(-2);
    expect(limit).toBe(50); // POST_CONSTANTS.MAX_PAGE_SIZE
    expect(offset).toBe(0); // page=0 归一为 1
  });
});

describe('GET /api/posts/admin 鉴权与筛选', () => {
  it('未携带 token 返回 401', async () => {
    const db = createMockDb();
    const { res, body } = await request('/api/posts/admin', createEnv(db));

    expect(res.status).toBe(401);
    expect(body.success).toBe(false);
  });

  it('status/keyword 进入列表与 count 的同名筛选条件', async () => {
    const db = createMockDb({ total: 0 });
    const token = await adminToken();

    const { res } = await request(
      '/api/posts/admin?status=draft&keyword=Bunny&page=2&limit=20',
      createEnv(db),
      { headers: { Authorization: `Bearer ${token}` } }
    );

    expect(res.status).toBe(200);

    const statusQueries = db.queries.filter((q) => q.sql.includes('p.status = ?'));
    const keywordQueries = db.queries.filter((q) => q.sql.includes('p.title LIKE ?'));
    // 列表与 count 各一次，保证筛选后 total 不虚高
    expect(statusQueries).toHaveLength(2);
    expect(keywordQueries).toHaveLength(2);

    const listQuery = db.queries.find(
      (q) => q.sql.includes('LIMIT ? OFFSET ?') && q.sql.includes("p.created_at DESC")
    );
    expect(listQuery!.params).toEqual(['draft', '%Bunny%', '%Bunny%', 20, 20]);
  });

  it('非法 status 不能拼进 SQL（白名单兜底为不过滤）', async () => {
    const db = createMockDb({ total: 0 });
    const token = await adminToken();

    await request('/api/posts/admin?status=deleted', createEnv(db), {
      headers: { Authorization: `Bearer ${token}` },
    });

    expect(db.queries.some((q) => q.sql.includes('p.status = ?'))).toBe(false);
  });
});

describe('GET /api/posts/:slug 错误码映射', () => {
  it('文章不存在返回 404 + NOT_FOUND，而不是 500', async () => {
    const db = createMockDb({ postBySlug: null });
    const { res, body } = await request('/api/posts/not-exist', createEnv(db));

    expect(res.status).toBe(404);
    expect(body.code).toBe('NOT_FOUND');
    expect(body.success).toBe(false);
  });

  it('私有文章对匿名用户返回 403 + FORBIDDEN', async () => {
    const db = createMockDb({
      postBySlug: { id: 9, slug: 'private-post', visibility: 'private', author_id: 2 },
    });
    const { res, body } = await request('/api/posts/private-post', createEnv(db));

    expect(res.status).toBe(403);
    expect(body.code).toBe('FORBIDDEN');
  });
});

describe('GET /api/posts/hot/list limit 上限', () => {
  it('limit=1000 被收敛为 MAX_PAGE_SIZE', async () => {
    const db = createMockDb({ hotRows: [] });
    const { res } = await request('/api/posts/hot/list?limit=1000', createEnv(db));

    expect(res.status).toBe(200);
    const hotQuery = db.queries.find((q) => q.sql.includes('ORDER BY (view_count'));
    expect(hotQuery!.params).toEqual([50]);
  });

  it('limit 缺省使用 10', async () => {
    const db = createMockDb({ hotRows: [] });
    await request('/api/posts/hot/list', createEnv(db));

    const hotQuery = db.queries.find((q) => q.sql.includes('ORDER BY (view_count'));
    expect(hotQuery!.params).toEqual([10]);
  });
});

describe('GET /api/home 首页聚合', () => {
  it('一次返回文章列表与筛选元数据，列表 limit 仍收敛', async () => {
    const db = createMockDb({ total: 0 });
    const { res, body } = await request('/api/home?limit=1000', createEnv(db));

    expect(res.status).toBe(200);
    expect(Array.isArray(body.data.posts)).toBe(true);
    expect(Array.isArray(body.data.categories)).toBe(true);
    expect(Array.isArray(body.data.columns)).toBe(true);
    expect(Array.isArray(body.data.tags)).toBe(true);
    expect(Array.isArray(body.data.hotPosts)).toBe(true);
    expect(body.data.pagination).toBeDefined();

    const listQuery = db.queries.find(
      (q) => q.sql.includes('LIMIT ? OFFSET ?') && /FROM posts p/.test(q.sql)
    );
    expect(listQuery).toBeTruthy();
    expect(listQuery!.params.slice(-2)).toEqual([50, 0]);
  });

  it('辅助数据部分失败时仍返回文章列表，并在 degraded 中标记', async () => {
    const db = createMockDb({ total: 0, failWhen: /FROM categories/ });
    const { res, body } = await request('/api/home', createEnv(db));

    expect(res.status).toBe(200);
    expect(Array.isArray(body.data.posts)).toBe(true);
    expect(body.data.categories).toEqual([]);
    expect(body.data.degraded).toContain('categories');
    // 其它辅助数据不受影响
    expect(body.data.degraded).not.toContain('tags');
  });
});

describe('GET /api/posts/:slug/detail 详情聚合', () => {
  it('返回 post + adjacent + recommended + commentCount', async () => {
    const db = createMockDb({
      postBySlug: { id: 9, slug: 'hello', visibility: 'public', author_id: 2, comment_count: 3 },
    });
    const { res, body } = await request('/api/posts/hello/detail', createEnv(db));

    expect(res.status).toBe(200);
    expect(body.data.post.slug).toBe('hello');
    expect(body.data.adjacent).toEqual({ prevPost: null, nextPost: null });
    expect(body.data.recommended).toEqual([]);
    expect(body.data.commentCount).toBe(3);
  });

  it('文章不存在时与单篇接口一致返回 404 + NOT_FOUND', async () => {
    const db = createMockDb({ postBySlug: null });
    const { res, body } = await request('/api/posts/not-exist/detail', createEnv(db));

    expect(res.status).toBe(404);
    expect(body.code).toBe('NOT_FOUND');
  });
});
