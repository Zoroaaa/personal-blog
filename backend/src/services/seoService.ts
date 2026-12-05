/**
 * SEO 服务：文章页 meta 注入与站点地图
 *
 * 为什么在 Worker 侧做：前端是 SPA，OG/canonical 只靠客户端 useEffect 注入时，
 * 微信/微博等不执行 JS 的爬虫拿不到任何 meta，分享卡片必挂。
 * 单 Worker 同域托管静态资源，正好在出壳前把 meta 写进 index.html（比上 SSR 便宜一个量级）。
 */

/** 文章 SEO 所需的最小字段（避免整篇 content 进内存） */
export interface PostSeoMeta {
  slug: string;
  title: string;
  summary: string | null;
  description: string | null;
  coverImage: string | null;
  visibility: string;
  createdAt: string;
  updatedAt: string | null;
}

/** 站点级 SEO 配置（site_config 中与 meta 相关的键） */
export interface SiteSeoSettings {
  name?: string;
  description?: string;
  keywords?: string;
  author?: string;
  ogImage?: string;
  twitterCard?: string;
}

/** 只在 HTML <head> 里插值的字段必须转义，防止标题/摘要闭合标签注入 */
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 从 Markdown 摘要/正文提取纯文本描述（截 160 字） */
function buildDescription(meta: { summary: string | null; title: string }, content?: string | null): string {
  const source = meta.summary || content || '';
  const plain = source
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.slice(0, 160) || meta.title;
}

export class SeoService {
  /** 按 slug 取公开文章的 SEO 元信息；密码/草稿/已删文章返回 null（不出 meta） */
  static async getPostSeoMeta(db: any, slug: string): Promise<PostSeoMeta | null> {
    // D1 行是蛇形列名，与对外的 PostSeoMeta（驼峰）分开建模
    interface RawRow {
      slug: string;
      title: string;
      summary: string | null;
      content: string | null;
      cover_image: string | null;
      visibility: string;
      created_at: string;
      updated_at: string | null;
    }
    const row = await db
      .prepare(
        `SELECT p.slug, p.title, p.summary, p.content, p.cover_image, p.visibility, p.created_at, p.updated_at
         FROM posts p
         LEFT JOIN users u ON p.author_id = u.id
         LEFT JOIN columns col ON p.column_id = col.id
         WHERE p.slug = ? AND p.status = 'published' AND p.deleted_at IS NULL
           AND p.visibility IN ('public', 'password')
           AND (u.id IS NULL OR u.deleted_at IS NULL)
           AND (col.id IS NULL OR col.status = 'active')`
      )
      .bind(slug)
      .first() as RawRow | null;

    if (!row) return null;

    return {
      slug: row.slug,
      title: row.title,
      summary: row.summary,
      // content 只用于生成 description，不对外返回
      description: buildDescription(row, row.content),
      coverImage: row.cover_image,
      visibility: row.visibility,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /**
   * 生成注入 <head> 的 meta 标签串。
   *
   * 站点级字段来自 site_config（site_name/site_description/site_keywords/
   * site_author/site_og_image/site_twitter_card），不能写死：爬虫不执行 JS，
   * 若只靠前端 SEO 组件，后台配置的站点名/分享图对分享卡片完全无效。
   */
  static buildHeadTags(
    meta: PostSeoMeta | null,
    baseUrl: string,
    site: SiteSeoSettings = {}
  ): string {
    const siteName = site.name || '个人博客';
    const url = meta ? `${baseUrl}/posts/${encodeURIComponent(meta.slug)}` : baseUrl;
    const title = meta ? `${meta.title} - ${siteName}` : siteName;
    const description = meta?.description || site.description || '个人博客';
    const image = meta?.coverImage || site.ogImage || `${baseUrl}/default-og-image.png`;
    const twitterCard = site.twitterCard || 'summary_large_image';

    // 密码保护文章不进搜索引擎（内容摘要仍可显示在分享卡片，但不收录）
    const robots = meta && meta.visibility !== 'public' ? '<meta name="robots" content="noindex,nofollow">' : '';

    return [
      `<title>${escapeHtml(title)}</title>`,
      `<meta name="description" content="${escapeHtml(description)}">`,
      site.keywords ? `<meta name="keywords" content="${escapeHtml(site.keywords)}">` : '',
      site.author ? `<meta name="author" content="${escapeHtml(site.author)}">` : '',
      `<link rel="canonical" href="${escapeHtml(url)}">`,
      `<meta property="og:site_name" content="${escapeHtml(siteName)}">`,
      `<meta property="og:title" content="${escapeHtml(meta?.title || title)}">`,
      `<meta property="og:description" content="${escapeHtml(description)}">`,
      `<meta property="og:type" content="${meta ? 'article' : 'website'}">`,
      `<meta property="og:url" content="${escapeHtml(url)}">`,
      `<meta property="og:image" content="${escapeHtml(image)}">`,
      `<meta name="twitter:card" content="${escapeHtml(twitterCard)}">`,
      `<meta name="twitter:title" content="${escapeHtml(meta?.title || title)}">`,
      `<meta name="twitter:description" content="${escapeHtml(description)}">`,
      meta ? `<meta property="article:published_time" content="${escapeHtml(meta.createdAt)}">` : '',
      meta && meta.updatedAt ? `<meta property="article:modified_time" content="${escapeHtml(meta.updatedAt)}">` : '',
      robots,
    ]
      .filter(Boolean)
      .join('');
  }

  /** 生成站点地图（首页 + 静态页 + 分类/标签/专栏 + 公开文章，上限 5000 条） */
  static async buildSitemapXml(db: any, baseUrl: string): Promise<string> {
    const [postsRes, categoriesRes, tagsRes, columnsRes] = await Promise.all([
      db
        .prepare(
          `SELECT p.slug, p.updated_at FROM posts p
           LEFT JOIN users u ON p.author_id = u.id
           LEFT JOIN columns col ON p.column_id = col.id
           WHERE p.status = 'published' AND p.deleted_at IS NULL AND p.visibility = 'public'
             AND (u.id IS NULL OR u.deleted_at IS NULL)
             AND (col.id IS NULL OR col.status = 'active')
           ORDER BY COALESCE(p.updated_at, p.created_at) DESC
           LIMIT 5000`
        )
        .all(),
      db.prepare('SELECT slug FROM categories WHERE deleted_at IS NULL LIMIT 500').all(),
      db.prepare('SELECT slug FROM tags WHERE deleted_at IS NULL LIMIT 500').all(),
      db.prepare("SELECT slug FROM columns WHERE status = 'active' AND deleted_at IS NULL LIMIT 500").all(),
    ]);

    const urls: string[] = [
      `<url><loc>${baseUrl}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`,
      `<url><loc>${baseUrl}/archive</loc><changefreq>daily</changefreq><priority>0.7</priority></url>`,
      `<url><loc>${baseUrl}/about</loc><priority>0.5</priority></url>`,
    ];

    for (const row of categoriesRes?.results || []) {
      urls.push(`<url><loc>${baseUrl}/categories/${encodeURIComponent(row.slug)}</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>`);
    }

    for (const row of tagsRes?.results || []) {
      urls.push(`<url><loc>${baseUrl}/tags/${encodeURIComponent(row.slug)}</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>`);
    }

    for (const row of columnsRes?.results || []) {
      urls.push(`<url><loc>${baseUrl}/columns/${encodeURIComponent(row.slug)}</loc><changefreq>weekly</changefreq><priority>0.6</priority></url>`);
    }

    for (const row of postsRes?.results || []) {
      const lastmod = row.updated_at ? `\n  <lastmod>${escapeHtml(String(row.updated_at).slice(0, 10))}</lastmod>` : '';
      urls.push(`<url><loc>${baseUrl}/posts/${encodeURIComponent(row.slug)}</loc>${lastmod}<priority>0.8</priority></url>`);
    }

    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`;
  }
}
