/**
 * configService 缓存行为 — 回归测试
 *
 * 为什么重要：feature_* 开关在评论/点赞/搜索热路径上每请求都要读，
 * 缓存失效若回归（不缓存负结果 / 写入端失效后仍读旧值），会直接表现为
 * 「后台改了开关不生效」或「配置查询打爆 D1」。
 */

import { describe, it, expect } from 'vitest';
import {
  isFeatureEnabled,
  getConfigValue,
  invalidateConfigCache,
} from '../configService';

/** site_config 行数据可变的 DB stub，记录查询次数 */
function createDb(row: { value: string; type: string } | null) {
  const state = {
    row,
    queryCount: 0,
  };

  const db = {
    prepare() {
      const stmt: any = {
        bind() {
          return stmt;
        },
        async first() {
          state.queryCount += 1;
          return state.row;
        },
      };
      return stmt;
    },
  };

  return { db, state };
}

function createEnv(db: any) {
  const store = new Map<string, string>();
  return {
    DB: db,
    CACHE: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
      delete: async (key: string) => {
        store.delete(key);
      },
    },
    _store: store,
  } as any;
}

describe('isFeatureEnabled', () => {
  it('首次查库，第二次命中缓存不再查库', async () => {
    const { db, state } = createDb({ value: 'true', type: 'boolean' });
    const env = createEnv(db);

    expect(await isFeatureEnabled(env, 'feature_comments')).toBe(true);
    expect(await isFeatureEnabled(env, 'feature_comments')).toBe(true);
    expect(state.queryCount).toBe(1);
  });

  it('配置为 false 时返回 false', async () => {
    const { db } = createDb({ value: 'false', type: 'boolean' });
    const env = createEnv(db);

    expect(await isFeatureEnabled(env, 'feature_rss')).toBe(false);
  });

  it('配置不存在时默认启用，且负结果也被缓存', async () => {
    const { db, state } = createDb(null);
    const env = createEnv(db);

    expect(await isFeatureEnabled(env, 'feature_missing')).toBe(true);
    expect(await isFeatureEnabled(env, 'feature_missing')).toBe(true);
    expect(state.queryCount).toBe(1);
  });

  it('invalidate 后重新查库并能读到新值', async () => {
    const { db, state } = createDb({ value: 'false', type: 'boolean' });
    const env = createEnv(db);

    expect(await isFeatureEnabled(env, 'feature_like')).toBe(false);

    // 模拟后台写入：DB 值变更 + 主动失效缓存
    state.row = { value: 'true', type: 'boolean' };
    await invalidateConfigCache(env, 'feature_like');

    expect(await isFeatureEnabled(env, 'feature_like')).toBe(true);
    expect(state.queryCount).toBe(2);
  });
});

describe('getConfigValue 类型解析', () => {
  it('按 type 解析 number / boolean / json，解析失败回落默认值', async () => {
    const cases: Array<{ row: any; expected: any }> = [
      { row: { value: '42', type: 'number' }, expected: 42 },
      { row: { value: 'true', type: 'boolean' }, expected: true },
      { row: { value: 'false', type: 'boolean' }, expected: false },
      { row: { value: '{"a":1}', type: 'json' }, expected: { a: 1 } },
      { row: { value: '{broken', type: 'json' }, expected: 'fallback' },
      { row: { value: 'hello', type: 'string' }, expected: 'hello' },
    ];

    for (const { row, expected } of cases) {
      const { db } = createDb(row);
      const env = createEnv(db);
      expect(await getConfigValue(env, 'some_key', 'fallback')).toEqual(expected);
    }
  });

  it('配置不存在时返回默认值', async () => {
    const { db } = createDb(null);
    const env = createEnv(db);

    expect(await getConfigValue(env, 'missing', 123)).toBe(123);
  });
});
