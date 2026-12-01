/**
 * Feed 服务：RSS 2.0 与 JSON Feed
 *
 * 为什么放 Worker 侧：与 /sitemap.xml 一致，由 Worker 直接产出 XML/JSON，
 * 不经过 SPA 壳，阅读器与聚合器拿到的是稳定结构而不是 index.html。
 *
 * 只输出公开已发布文章，正文用摘要（后端没有 markdown→HTML 渲染链路，
 * 塞原始 Markdown 进 <description> 会破坏阅读器排版）。
 * 不做 KV 缓存：列表查询只取最近 20 条，缓存失效点（发文章/改可见性）分散在
 * 多个写入路径，漏一个就会出现「发了文章订阅源还是旧的」，得不偿失。
 */

import { buildPostVisibilityWhere } from './postService';

export interface FeedPost {
  slug: string;
  title: string;
  summary: string | null;
  published_at: string | null;
  updated_at: string | null;
  author_name: string | null;
  category_name: string | null;
}

export interface FeedSiteInfo {
  name: string;
  description: string;
}

/** Feed 是 XML/JSON 双出口，字段必须转义，避免标题里的 & < " 破坏文档结构 */
function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function postUrl(baseUrl: string, slug: string): string {
  return `${baseUrl}/posts/${encodeURIComponent(slug)}`;
}

/** 公开文章按发布时间倒序；可见性条件与列表/搜索共用同一份软删过滤 */
const LATEST_POSTS_SQL = `
  SELECT p.slug, p.title, p.summary, p.published_at, p.updated_at,
         u.display_name AS author_name, c.name AS category_name
  FROM posts p
  LEFT JOIN users u ON p.author_id = u.id
  LEFT JOIN categories c ON p.category_id = c.id
  WHERE p.status = 'published' AND p.visibility = 'public' AND ${buildPostVisibilityWhere('p')}
  ORDER BY p.published_at DESC
  LIMIT ?
`;

export class FeedService {
  static async getLatestPosts(db: any, limit: number = 20): Promise<FeedPost[]> {
    const { results } = await db.prepare(LATEST_POSTS_SQL).bind(limit).all();
    return (results || []) as FeedPost[];
  }

  static buildRssXml(posts: FeedPost[], baseUrl: string, site: FeedSiteInfo): string {
    const items = posts.map((post) => {
      const url = postUrl(baseUrl, post.slug);
      const pubDate = post.published_at || post.updated_at;
      return [
        '<item>',
        `<title>${escapeXml(post.title)}</title>`,
        `<link>${escapeXml(url)}</link>`,
        `<guid isPermaLink="true">${escapeXml(url)}</guid>`,
        pubDate ? `<pubDate>${new Date(pubDate).toUTCString()}</pubDate>` : '',
        `<description>${escapeXml(post.summary || post.title)}</description>`,
        post.category_name ? `<category>${escapeXml(post.category_name)}</category>` : '',
        '</item>',
      ].filter(Boolean).join('');
    });

    return [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
      '<channel>',
      `<title>${escapeXml(site.name)}</title>`,
      `<link>${escapeXml(baseUrl)}</link>`,
      `<description>${escapeXml(site.description || site.name)}</description>`,
      '<language>zh-CN</language>',
      `<lastBuildDate>${new Date().toUTCString()}</lastBuildDate>`,
      `<atom:link href="${escapeXml(baseUrl)}/feed.xml" rel="self" type="application/rss+xml"/>`,
      ...items,
      '</channel>',
      '</rss>',
    ].join('\n');
  }

  static buildJsonFeed(posts: FeedPost[], baseUrl: string, site: FeedSiteInfo): string {
    const feed = {
      version: 'https://jsonfeed.org/version/1.1',
      title: site.name,
      home_page_url: baseUrl,
      feed_url: `${baseUrl}/feed.json`,
      description: site.description || site.name,
      items: posts.map((post) => {
        const url = postUrl(baseUrl, post.slug);
        const pubDate = post.published_at || post.updated_at;
        return {
          id: url,
          url,
          title: post.title,
          summary: post.summary || post.title,
          ...(pubDate ? { date_published: new Date(pubDate).toISOString() } : {}),
          ...(post.author_name ? { authors: [{ name: post.author_name }] } : {}),
          ...(post.category_name ? { tags: [post.category_name] } : {}),
        };
      }),
    };
    return JSON.stringify(feed, null, 2);
  }
}
