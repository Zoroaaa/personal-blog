/**
 * 数据导出服务（管理员）
 *
 * 目的：个人博客的数据全部在 D1 里，提供一份可离线保存、可据此重建站点的 JSON。
 * 只导出 JSON 不导出 zip：后端没有 zip 依赖，Markdown 单篇文件可以从前端自己拆，
 * 而 JSON 保留了关系的完整性（post_tags / category / column 关联）。
 *
 * 导出内容包含 users（不含 password_hash / 敏感 token 表），用于还原作者归属。
 * 分批读取：D1 单次结果集有大小限制，文章正文较多时一次性 SELECT * 容易撑爆。
 */

export type ExportType = 'posts' | 'comments' | 'all';

/** 单批读取行数。太大会撑爆 D1 结果集，太小会拉长导出时间 */
const EXPORT_PAGE_SIZE = 100;
/** 最多翻页数（1 万行），防止异常数据导致死循环；触发时标记 truncated */
const MAX_EXPORT_PAGES = 100;

interface FetchAllResult {
  rows: any[];
  truncated: boolean;
}

/**
 * 分批读取整表。要求传入的 SQL 不带 LIMIT/OFFSET（由这里追加），
 * 且必须以稳定的排序列结尾，否则翻页可能重复/漏行。
 */
async function fetchAll(db: any, sql: string): Promise<FetchAllResult> {
  const rows: any[] = [];

  for (let page = 0; page < MAX_EXPORT_PAGES; page++) {
    const { results } = await db
      .prepare(`${sql} LIMIT ? OFFSET ?`)
      .bind(EXPORT_PAGE_SIZE, page * EXPORT_PAGE_SIZE)
      .all();

    const batch = (results || []) as any[];
    rows.push(...batch);
    if (batch.length < EXPORT_PAGE_SIZE) {
      return { rows, truncated: false };
    }
  }

  return { rows, truncated: true };
}

export class ExportService {
  static async exportData(db: any, type: ExportType): Promise<Record<string, any>> {
    const data: Record<string, any> = {
      format: 'personal-blog-export',
      version: 1,
      type,
      exportedAt: new Date().toISOString(),
      truncated: false,
    };

    if (type === 'posts' || type === 'all') {
      const posts = await fetchAll(
        db,
        `SELECT id, title, slug, summary, content, cover_image, author_id, category_id, column_id,
                status, visibility, view_count, like_count, comment_count, reading_time,
                is_pinned, pin_order, published_at, created_at, updated_at, deleted_at
         FROM posts
         ORDER BY id`
      );
      // 还原时必须带上 taxonomy 与关联表，否则文章无法挂回分类/专栏/标签
      const postTags = await fetchAll(db, 'SELECT post_id, tag_id FROM post_tags ORDER BY post_id, tag_id');
      const categories = await fetchAll(db, 'SELECT * FROM categories ORDER BY id');
      const tags = await fetchAll(db, 'SELECT * FROM tags ORDER BY id');
      const columns = await fetchAll(db, 'SELECT * FROM columns ORDER BY id');

      data.posts = posts.rows;
      data.postTags = postTags.rows;
      data.categories = categories.rows;
      data.tags = tags.rows;
      data.columns = columns.rows;
      data.truncated = posts.truncated || postTags.truncated;
    }

    if (type === 'comments' || type === 'all') {
      const comments = await fetchAll(db, 'SELECT * FROM comments ORDER BY id');
      data.comments = comments.rows;
      data.truncated = data.truncated || comments.truncated;
    }

    if (type === 'all') {
      const users = await fetchAll(
        db,
        'SELECT id, username, email, display_name, avatar_url, bio, role, status, created_at FROM users ORDER BY id'
      );
      const siteConfig = await fetchAll(db, 'SELECT key, value, type, category, description FROM site_config ORDER BY key');

      data.users = users.rows;
      data.siteConfig = siteConfig.rows;
      data.truncated = data.truncated || users.truncated || siteConfig.truncated;
    }

    return data;
  }
}
