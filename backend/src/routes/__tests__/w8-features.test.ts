/**
 * W8 新功能路由契约测试：RSS/JSON Feed、定时发布、数据导出、阅读历史删除
 *
 * 与 posts.test.ts 相同的取舍：走真实 Hono app（含全局中间件与错误映射），
 * 只 mock D1/KV，断言对外状态码、响应头与写库语句形状。
 */

import { describe, it, expect } from 'vitest';
import worker from '../../index';
import { generateAccessToken } from '../../utils/jwt';

const JWT_SECRET = 'test-secret-for-w8-tests';

interface QueryRecord {
  sql: string;
  params: any[];
}

interface MockOptions {
  feedRows?: any[];
  /** posts 表按 id 查询返回的行（null 模拟不存在） */
  postRow?: any | null;
  /** post_schedules 查询返回的行 */
  scheduleRow?: any | null;
  /** site_config 查询返回的行（控制 feature_rss 等开关） */
  configRow?: any | null;
  /** 文章导出等表格数据 */
  exportRows?: Record<string, any[]>;
  /** run() 的 meta.changes */
  changes?: number;
}

/** 手写 D1 stub：按 SQL 特征分派，记录 SQL 与绑定参数 */
function createMockDb(options: MockOptions = {}) {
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

          if (/ORDER BY p\.published_at DESC/.test(sql)) {
            return { results: options.feedRows ?? [] };
          }
          if (/SELECT \* FROM posts ORDER BY id/.test(sql)) {
            return { results: options.exportRows?.posts ?? [] };
          }
          if (/FROM post_tags/.test(sql)) {
            return { results: options.exportRows?.postTags ?? [] };
          }
          if (/FROM comments/.test(sql)) {
            return { results: options.exportRows?.comments ?? [] };
          }
          if (/FROM users/.test(sql)) {
            return { results: options.exportRows?.users ?? [] };
          }
          if (/FROM site_config/.test(sql)) {
            return { results: options.exportRows?.siteConfig ?? [] };
          }
          if (/FROM categories/.test(sql)) {
            return { results: [] };
          }
          if (/FROM tags/.test(sql)) {
            return { results: [] };
          }
          if (/FROM columns/.test(sql)) {
            return { results: [] };
          }
          return { results: [] };
        },
        async first() {
          queries.push({ sql, params });

          if (/FROM site_config/.test(sql)) {
            return options.configRow ?? null;
          }
          if (/FROM post_schedules/.test(sql)) {
            return options.scheduleRow ?? null;
          }
          if (/FROM posts/.test(sql)) {
            return options.postRow ?? null;
          }
          return null;
        },
        async run() {
          queries.push({ sql, params });
          return { success: true, meta: { changes: options.changes ?? 0 } };
        },
      };
      return stmt;
    },
    async batch(statements: any[]) {
      for (const statement of statements) {
        await statement.run();
      }
      return [];
    },
  };

  return db;
}

function createMockCache() {
  const store = new Map<string, string>();
  return {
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
    FRONTEND_URL: 'https://blog.example.com',
    STORAGE_PUBLIC_URL: 'https://cdn.example.com',
  } as any;
}

const executionCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as any;

async function request(path: string, env: any, init: RequestInit = {}) {
  const res = await worker.fetch(new Request(`https://blog.example.com${path}`, init), env, executionCtx);
  return res;
}

function tokenFor(userId: number, role: 'admin' | 'user' = 'user') {
  return generateAccessToken(JWT_SECRET, { userId, username: `user${userId}`, role }, 3600);
}

async function authHeader(userId: number, role: 'admin' | 'user' = 'user') {
  return { Authorization: `Bearer ${await tokenFor(userId, role)}` };
}

describe('GET /feed.xml 与 /feed.json', () => {
  const feedRows = [
    {
      slug: 'hello-world',
      title: 'Hello & World',
      summary: 'A <b>summary</b>',
      published_at: '2026-01-02T03:04:05.000Z',
      updated_at: '2026-01-03T00:00:00.000Z',
      author_name: 'Alice',
      category_name: 'Tech',
    },
  ];

  it('RSS 输出转义后的标题与文章链接', async () => {
    const res = await request('/feed.xml', createEnv(createMockDb({ feedRows })));

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('application/rss+xml');

    const xml = await res.text();
    expect(xml).toContain('Hello &amp; World');
    expect(xml).toContain('https://blog.example.com/posts/hello-world');
    expect(xml).toContain('<category>Tech</category>');
  });

  it('JSON Feed 输出 1.1 版本与条目', async () => {
    const res = await request('/feed.json', createEnv(createMockDb({ feedRows })));

    expect(res.status).toBe(200);
    const feed = (await res.json()) as any;
    expect(feed.version).toBe('https://jsonfeed.org/version/1.1');
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0].url).toBe('https://blog.example.com/posts/hello-world');
  });

  it('feature_rss 关闭时返回 404', async () => {
    const db = createMockDb({ feedRows, configRow: { value: 'false', type: 'boolean' } });
    const res = await request('/feed.xml', createEnv(db));

    expect(res.status).toBe(404);
  });
});

describe('定时发布 /api/posts/:id/schedule', () => {
  const draftPost = { id: 7, author_id: 2, status: 'draft' };

  it('未登录返回 401', async () => {
    const res = await request('/api/posts/7/schedule', createEnv(createMockDb({ postRow: draftPost })));
    expect(res.status).toBe(401);
  });

  it('非作者返回 403', async () => {
    const res = await request('/api/posts/7/schedule', createEnv(createMockDb({ postRow: draftPost })), {
      headers: await authHeader(99),
    });
    expect(res.status).toBe(403);
  });

  it('过去的时间返回 400 且不写库', async () => {
    const db = createMockDb({ postRow: draftPost });
    const res = await request('/api/posts/7/schedule', createEnv(db), {
      method: 'PUT',
      headers: { ...(await authHeader(2)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ publishAt: new Date(Date.now() - 60_000).toISOString() }),
    });

    expect(res.status).toBe(400);
    expect(db.queries.some((q) => q.sql.includes('INSERT OR REPLACE INTO post_schedules'))).toBe(false);
  });

  it('未来时间写入 post_schedules 并回显 ISO 时间', async () => {
    const db = createMockDb({ postRow: draftPost });
    const publishAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();

    const res = await request('/api/posts/7/schedule', createEnv(db), {
      method: 'PUT',
      headers: { ...(await authHeader(2)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ publishAt }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.scheduledPublishAt).toBe(publishAt);

    const insert = db.queries.find((q) => q.sql.includes('INSERT OR REPLACE INTO post_schedules'));
    expect(insert).toBeTruthy();
    expect(insert!.params.slice(0, 2)).toEqual(['7', publishAt]);
  });

  it('非草稿不能定时', async () => {
    const db = createMockDb({ postRow: { id: 7, author_id: 2, status: 'published' } });
    const res = await request('/api/posts/7/schedule', createEnv(db), {
      method: 'PUT',
      headers: { ...(await authHeader(2)), 'Content-Type': 'application/json' },
      body: JSON.stringify({ publishAt: new Date(Date.now() + 3600_000).toISOString() }),
    });

    expect(res.status).toBe(400);
  });

  it('GET 返回当前定时时间', async () => {
    const db = createMockDb({
      postRow: draftPost,
      scheduleRow: { publish_at: '2026-12-05T10:00:00.000Z' },
    });

    const res = await request('/api/posts/7/schedule', createEnv(db), { headers: await authHeader(2) });

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.scheduledPublishAt).toBe('2026-12-05T10:00:00.000Z');
  });
});

describe('阅读历史删除', () => {
  it('DELETE /api/posts/reading-history 未登录 401', async () => {
    const res = await request('/api/posts/reading-history', createEnv(createMockDb()));
    expect(res.status).toBe(401);
  });

  it('DELETE /api/posts/reading-history 清空当前用户记录', async () => {
    const db = createMockDb({ changes: 3 });
    const res = await request('/api/posts/reading-history', createEnv(db), {
      method: 'DELETE',
      headers: await authHeader(5),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.data.deleted).toBe(3);

    const del = db.queries.find((q) => q.sql.startsWith('DELETE FROM reading_history WHERE user_id = ?'));
    expect(del).toBeTruthy();
  });

  it('单条删除带 user_id 作用域，删不到返回 404', async () => {
    const db = createMockDb({ changes: 0 });
    const res = await request('/api/posts/reading-history/42', createEnv(db), {
      method: 'DELETE',
      headers: await authHeader(5),
    });

    expect(res.status).toBe(404);

    const del = db.queries.find((q) => q.sql.includes('DELETE FROM reading_history WHERE id = ?'));
    expect(del!.sql).toContain('AND user_id = ?');
    expect(del!.params).toEqual(['42', 5]);
  });
});

describe('GET /api/admin/export', () => {
  it('未登录返回 401', async () => {
    const res = await request('/api/admin/export?type=all', createEnv(createMockDb()));
    expect(res.status).toBe(401);
  });

  it('不支持的 type 返回 400', async () => {
    const res = await request('/api/admin/export?type=nope', createEnv(createMockDb()), {
      headers: await authHeader(1, 'admin'),
    });
    expect(res.status).toBe(400);
  });

  it('管理员导出返回附件头与可还原的 JSON', async () => {
    const db = createMockDb({
      exportRows: {
        posts: [{ id: 1, title: 'Hello', content: '# hi' }],
        postTags: [{ post_id: 1, tag_id: 2 }],
        comments: [{ id: 1, post_id: 1, content: 'nice' }],
        users: [{ id: 1, username: 'admin' }],
        siteConfig: [{ key: 'site_name', value: 'My Blog', type: 'string' }],
      },
    });

    const res = await request('/api/admin/export?type=all', createEnv(db), {
      headers: await authHeader(1, 'admin'),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Disposition')).toContain('attachment');

    const data = (await res.json()) as any;
    expect(data.format).toBe('personal-blog-export');
    expect(data.posts).toHaveLength(1);
    expect(data.postTags).toHaveLength(1);
    expect(data.comments).toHaveLength(1);
    expect(data.users).toHaveLength(1);
  });
});
