-- =============================================
-- Personal Blog System - 中文全文检索 (FTS5 trigram)
-- =============================================
-- 版本: v1.6
-- 描述: 新增 posts_fts_trigram 虚表与同步触发器，支持 3 字符及以上中文 FTS5 检索
-- =============================================
--
-- 为什么新增旁路虚表而非重建 posts_fts：
-- 1. 幂等重放要求脚本可安全重复执行，避免每次部署 DROP/重建虚表；
-- 2. 英文/词边界检索继续走 posts_fts（unicode61），中文 >= 3 字符走 posts_fts_trigram。
-- =============================================

CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts_trigram USING fts5(
    title,
    content,
    tokenize='trigram'
);

-- 幂等回填：仅索引尚未进入 posts_fts_trigram 的文章
INSERT OR REPLACE INTO posts_fts_trigram(rowid, title, content)
SELECT id, title, content FROM posts
WHERE id NOT IN (SELECT rowid FROM posts_fts_trigram);

CREATE TRIGGER IF NOT EXISTS trg_posts_fts_trigram_insert
AFTER INSERT ON posts
BEGIN
    INSERT INTO posts_fts_trigram(rowid, title, content)
    VALUES (NEW.id, NEW.title, NEW.content);
END;

CREATE TRIGGER IF NOT EXISTS trg_posts_fts_trigram_update
AFTER UPDATE ON posts
BEGIN
    UPDATE posts_fts_trigram
    SET title = NEW.title,
        content = NEW.content
    WHERE rowid = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS trg_posts_fts_trigram_delete
AFTER DELETE ON posts
BEGIN
    DELETE FROM posts_fts_trigram WHERE rowid = OLD.id;
END;

-- ============= 版本记录 =============

INSERT OR REPLACE INTO schema_version (version, description) VALUES
('1.6.0', 'Add posts_fts_trigram virtual table for CJK full-text search');
