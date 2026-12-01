/**
 * ScheduleService.publishDue 单测（cron 核心逻辑）
 *
 * 这里锁的是「到点后写什么、不写什么」：published_at 必须取预定时间、
 * 定时行必须清掉，且没有到期项时不能产生写操作。
 */

import { describe, it, expect } from 'vitest';
import { ScheduleService } from '../scheduleService';

function createMockDb(dueRows: any[]) {
  const queries: { sql: string; params: any[] }[] = [];
  const batches: any[][] = [];

  const db = {
    queries,
    batches,
    prepare(sql: string) {
      let params: any[] = [];
      const stmt: any = {
        sql,
        params,
        bind(...args: any[]) {
          params = args;
          stmt.params = params;
          return stmt;
        },
        async run() {
          queries.push({ sql, params });
          return { success: true, meta: {} };
        },
        async all() {
          queries.push({ sql, params });
          return { results: dueRows };
        },
      };
      return stmt;
    },
    async batch(statements: any[]) {
      batches.push(statements);
      return [];
    },
  };

  return db;
}

describe('ScheduleService.publishDue', () => {
  it('无到期项时不执行 batch', async () => {
    const db = createMockDb([]);
    const count = await ScheduleService.publishDue(db, new Date('2026-12-01T00:00:00.000Z'));

    expect(count).toBe(0);
    expect(db.batches).toHaveLength(0);
    // 仍会清理失效定时行（手动发布/删除文章留下的残留）
    expect(db.queries.some((q) => q.sql.includes('DELETE FROM post_schedules'))).toBe(true);
  });

  it('到期项按预定时间发布并删除定时行', async () => {
    const publishAt = '2026-12-01T00:00:00.000Z';
    const db = createMockDb([{ post_id: 9, publish_at: publishAt }]);

    const count = await ScheduleService.publishDue(db, new Date('2026-12-01T00:15:00.000Z'));

    expect(count).toBe(1);
    expect(db.batches).toHaveLength(1);

    const statements = db.batches[0];
    expect(statements).toHaveLength(2);

    const update = statements[0];
    expect(update.sql).toContain("status = 'published'");
    expect(update.params).toEqual([publishAt, 9]);

    const del = statements[1];
    expect(del.sql).toContain('DELETE FROM post_schedules');
    expect(del.params).toEqual([9]);
  });
});
