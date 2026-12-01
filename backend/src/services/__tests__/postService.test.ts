/**
 * PostService 列表类查询 — 可见性 / 筛选 / 分页回归测试
 *
 * 为什么用 SQL 录制型 stub：这些方法的正确性体现在「进了 SQL 的条件与参数」上，
 * 直接 mock 掉 service 只能测路由，测不出软删过滤漏写、count 条件漂移、limit 未收敛。
 * 本文件断言的是 SQL 结构契约，改查询时若破坏了可见性/一致性，测试会先失败。
 */

import { describe, it, expect } from 'vitest';
import { PostService } from '../postService';

interface QueryRecord {
  sql: string;
  params: any[];
}

/**
 * 记录每次 prepare/bind/all/first 的 SQL 与参数。
 * all 返回空结果（trigger 不了标签装配），count 用 first 返回 total。
 */
function createRecordingDb(total = 0) {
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
          return { results: [] };
        },
        async first() {
          queries.push({ sql, params });
          return { total };
        },
      };
      return stmt;
    },
  };

  return db;
}

const VISIBILITY_WHERE =
  'p.deleted_at IS NULL AND EXISTS (SELECT 1 FROM users au WHERE au.id = p.author_id AND au.deleted_at IS NULL)';

describe('PostService.getAdminPostList', () => {
  it('列表与 count 使用同一份筛选条件与参数（total 不虚高）', async () => {
    const db = createRecordingDb(7);

    const result = await PostService.getAdminPostList(db, {
      page: 2,
      limit: 20,
      status: 'draft',
      keyword: '  Bunny  ',
    });

    const listQuery = db.queries.find((q) => q.sql.includes('LIMIT ? OFFSET ?'))!;
    const countQuery = db.queries.find((q) => q.sql.includes('COUNT(*)'))!;

    for (const query of [listQuery, countQuery]) {
      expect(query.sql).toContain(VISIBILITY_WHERE);
      expect(query.sql).toContain('p.status = ?');
      expect(query.sql).toContain('p.title LIKE ?');
      // keyword 必须 trim 后再包 %
      expect(query.params).toContain('%Bunny%');
    }

    expect(countQuery.params).toEqual(['draft', '%Bunny%', '%Bunny%']);
    expect(listQuery.params).toEqual(['draft', '%Bunny%', '%Bunny%', 20, 20]);
    expect(result.pagination).toMatchObject({ page: 2, limit: 20, total: 7, totalPages: 1 });
  });

  it('page=0 / limit=1000 收敛为 1 / MAX_PAGE_SIZE', async () => {
    const db = createRecordingDb();

    const result = await PostService.getAdminPostList(db, { page: 0, limit: 1000 });

    expect(result.pagination).toMatchObject({ page: 1, limit: 50 });
    const listQuery = db.queries.find((q) => q.sql.includes('LIMIT ? OFFSET ?'))!;
    expect(listQuery.params).toEqual([50, 0]);
  });

  it('无筛选时也必须带软删 + 作者软删过滤', async () => {
    const db = createRecordingDb();

    await PostService.getAdminPostList(db, { page: 1, limit: 10 });

    const listQuery = db.queries.find((q) => q.sql.includes('LIMIT ? OFFSET ?'))!;
    expect(listQuery.sql).toContain(VISIBILITY_WHERE);
  });
});

describe('PostService.getPostList', () => {
  it('公开列表只取 published 且 visibility 为 public/password，并带可见性条件', async () => {
    const db = createRecordingDb();

    await PostService.getPostList(db, { page: 1, limit: 10 });

    const listQuery = db.queries.find((q) => q.sql.includes('LIMIT ? OFFSET ?'))!;
    const countQuery = db.queries.find((q) => q.sql.includes('COUNT(*)'))!;

    for (const query of [listQuery, countQuery]) {
      expect(query.sql).toContain("p.status = 'published'");
      expect(query.sql).toContain("p.visibility IN ('public', 'password')");
      expect(query.sql).toContain(VISIBILITY_WHERE);
    }
  });

  it('非法 sortBy 回落到 published_at（不把 query 原样拼进 ORDER BY）', async () => {
    const db = createRecordingDb();

    await PostService.getPostList(db, {
      page: 1,
      limit: 10,
      sortBy: 'id; DROP TABLE posts',
    });

    const listQuery = db.queries.find((q) => q.sql.includes('LIMIT ? OFFSET ?'))!;
    expect(listQuery.sql).toContain('p.published_at DESC');
    expect(listQuery.sql).not.toContain('DROP TABLE');
  });
});

describe('PostService.getHotPosts', () => {
  it('热榜只取公开可见文章且 limit 用绑定参数', async () => {
    const db = createRecordingDb();

    const result = await PostService.getHotPosts(db, 50);

    const query = db.queries.find((q) => q.sql.includes('ORDER BY (view_count'))!;
    expect(query.sql).toContain("status = 'published'");
    expect(query.sql).toContain("visibility = 'public'");
    expect(query.sql).toContain(VISIBILITY_WHERE);
    expect(query.params).toEqual([50]);
    expect(result.posts).toEqual([]);
  });
});

/**
 * 推荐查询专用 stub：先给出当前文章的分类/专栏，再按来源返回候选行。
 * 记录 SQL 用于断言「不含 RANDOM()、池上限、排序字段」。
 */
function createRecommendationDb(currentPost: { id: number; category_id: number | null; column_id: number | null }, poolRows = 25) {
  const rows = Array.from({ length: poolRows }, (_, i) => ({
    id: i + 2,
    title: `post-${i}`,
    slug: `post-${i}`,
    view_count: poolRows - i,
    like_count: 0,
    published_at: '2026-01-01',
  }));

  const db = {
    queries: [] as QueryRecord[],
    prepare(sql: string) {
      let params: any[] = [];
      const stmt: any = {
        bind(...args: any[]) {
          params = args;
          return stmt;
        },
        async first() {
          db.queries.push({ sql, params });
          if (/FROM posts\s+WHERE id = \?/.test(sql)) return currentPost;
          return null;
        },
        async all() {
          db.queries.push({ sql, params });
          if (/FROM post_tags WHERE post_id = \?/.test(sql)) return { results: [{ tag_id: 1 }] };
          return { results: rows };
        },
      };
      return stmt;
    },
  };

  return db;
}

describe('PostService.getRecommendedPosts', () => {
  it('不再使用 ORDER BY RANDOM()，按热度取 Top 池后截断', async () => {
    const db = createRecommendationDb({ id: 1, category_id: 7, column_id: 3 });

    const result = await PostService.getRecommendedPosts(db, 1, 5);

    const candidateQueries = db.queries.filter((q) => q.sql.includes('LIMIT ?') && !q.sql.includes('FROM post_tags'));
    expect(candidateQueries.length).toBeGreaterThan(0);
    for (const query of candidateQueries) {
      expect(query.sql).not.toContain('RANDOM(');
      expect(query.sql).toContain('(p.view_count * 1 + p.like_count * 3) DESC');
      // 池上限 20（RECOMMENDED_POOL_SIZE），不是请求的 5
      expect(query.params[query.params.length - 1]).toBe(20);
    }

    expect(result.posts).toHaveLength(5);
    expect(new Set(result.posts!.map((p: any) => p.id)).size).toBe(5);
  });

  it('标签来源同样走热度排序且参数顺序为 [postId, ...tagIds, pool]', async () => {
    const db = createRecommendationDb({ id: 1, category_id: null, column_id: null });

    const result = await PostService.getRecommendedPosts(db, 1, 5);

    const tagQuery = db.queries.find((q) => q.sql.includes('EXISTS (') && q.sql.includes('post_tags'));
    expect(tagQuery).toBeTruthy();
    expect(tagQuery!.sql).not.toContain('RANDOM(');
    expect(tagQuery!.params).toEqual([1, 1, 20]);
    expect(result.posts).toHaveLength(5);
  });
});

