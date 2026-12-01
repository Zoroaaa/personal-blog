/**
 * 定时发布服务
 *
 * 数据落在 post_schedules(post_id PK, publish_at)，posts.status 保持 draft，
 * 由 cron（每 15 分钟）扫描到期项后改成 published。
 *
 * 为什么不在 posts 上加 'scheduled' 状态：status 有 CHECK 约束，改约束要重建表，
 * 且 D1 的 ALTER TABLE ADD COLUMN 无法幂等重放（见 database/schema-v1.5）。
 *
 * 权限：作者本人或管理员；只允许给草稿定时，已发布/归档文章定时没有语义。
 */

/** 定时时间至少要晚于当前 1 分钟：避免「点了就跑」把定时当成立即发布 */
const MIN_LEAD_MS = 60 * 1000;

interface EditablePost {
  id: number;
  author_id: number;
  status: string;
}

/** 与其它 service 一致的结果对象：路由层用 appErrorFromResult 映射成 HTTP 错误 */
export interface ScheduleResult {
  success: boolean;
  message?: string;
  statusCode?: 200 | 201 | 400 | 401 | 403 | 404 | 409 | 500 | 503;
  scheduledPublishAt?: string | null;
}

export class ScheduleService {
  /** 校验文章存在且当前用户可编辑，返回该文章行（内部用） */
  private static async findEditablePost(
    db: any,
    postId: number | string,
    userId: number,
    role: string
  ): Promise<{ ok: true; post: EditablePost } | { ok: false; result: ScheduleResult }> {
    const post = await db
      .prepare('SELECT id, author_id, status FROM posts WHERE id = ? AND deleted_at IS NULL')
      .bind(postId)
      .first() as EditablePost | null;

    if (!post) {
      return { ok: false, result: { success: false, message: 'Article does not exist', statusCode: 404 } };
    }
    if (post.author_id !== userId && role !== 'admin') {
      return { ok: false, result: { success: false, message: 'You do not have permission to schedule this article', statusCode: 403 } };
    }
    return { ok: true, post };
  }

  static async getSchedule(
    db: any,
    postId: number | string,
    userId: number,
    role: string
  ): Promise<ScheduleResult> {
    const check = await this.findEditablePost(db, postId, userId, role);
    if (!check.ok) return check.result;

    const row = await db
      .prepare('SELECT publish_at FROM post_schedules WHERE post_id = ?')
      .bind(postId)
      .first() as { publish_at: string } | null;

    return { success: true, scheduledPublishAt: row?.publish_at ?? null };
  }

  static async schedule(
    db: any,
    postId: number | string,
    userId: number,
    role: string,
    publishAtRaw: unknown
  ): Promise<ScheduleResult> {
    const check = await this.findEditablePost(db, postId, userId, role);
    if (!check.ok) return check.result;

    if (check.post.status !== 'draft') {
      return { success: false, message: 'Only draft articles can be scheduled', statusCode: 400 };
    }

    const publishAt = typeof publishAtRaw === 'string' ? new Date(publishAtRaw) : new Date(NaN);
    if (Number.isNaN(publishAt.getTime())) {
      return { success: false, message: 'Invalid scheduled publish time', statusCode: 400 };
    }
    if (publishAt.getTime() < Date.now() + MIN_LEAD_MS) {
      return { success: false, message: 'Scheduled time must be at least 1 minute in the future', statusCode: 400 };
    }

    // 同一篇文章只保留一个定时（重新设置即覆盖），post_id 是主键所以用 REPLACE
    const publishAtIso = publishAt.toISOString();
    await db
      .prepare(
        `INSERT OR REPLACE INTO post_schedules (post_id, publish_at, created_by, created_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)`
      )
      .bind(postId, publishAtIso, userId)
      .run();

    return { success: true, scheduledPublishAt: publishAtIso };
  }

  static async cancel(
    db: any,
    postId: number | string,
    userId: number,
    role: string
  ): Promise<ScheduleResult> {
    const check = await this.findEditablePost(db, postId, userId, role);
    if (!check.ok) return check.result;

    await db.prepare('DELETE FROM post_schedules WHERE post_id = ?').bind(postId).run();
    return { success: true, scheduledPublishAt: null };
  }

  /**
   * cron 调用：把到期的草稿改成已发布，并清掉对应定时行。
   * 返回本次发布数量，供 cron 日志输出。
   *
   * 先清理「已不是草稿/已软删」的残留行：作者手动发布或删除文章时，
   * 定时行可能还留着（updatePost 会删，但历史数据/异常路径兜底）。
   */
  static async publishDue(db: any, now: Date = new Date()): Promise<number> {
    await db.prepare(
      `DELETE FROM post_schedules
       WHERE post_id NOT IN (SELECT id FROM posts WHERE status = 'draft' AND deleted_at IS NULL)`
    ).run();

    const due = await db
      .prepare(
        `SELECT ps.post_id, ps.publish_at
         FROM post_schedules ps
         JOIN posts p ON p.id = ps.post_id
         WHERE ps.publish_at <= ? AND p.status = 'draft' AND p.deleted_at IS NULL`
      )
      .bind(now.toISOString())
      .all() as { results?: { post_id: number; publish_at: string }[] };

    const rows = due.results || [];
    if (rows.length === 0) return 0;

    const statements: any[] = [];
    for (const row of rows) {
      // published_at 用预定的发布时间而不是 cron 执行时间，保证排序与「计划的时间」一致
      statements.push(
        db.prepare(
          `UPDATE posts SET status = 'published', published_at = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'draft'`
        ).bind(row.publish_at, row.post_id)
      );
      statements.push(db.prepare('DELETE FROM post_schedules WHERE post_id = ?').bind(row.post_id));
    }

    await db.batch(statements);
    return rows.length;
  }
}
