-- =============================================
-- Personal Blog System - 定时发布
-- =============================================
-- 版本: v1.5
-- 描述: 新增 post_schedules 表承载定时发布
-- =============================================
--
-- 为什么单独建表而不是给 posts 加列：
-- 1. posts.status 有 CHECK(status IN ('draft','published','archived'))，新增
--    'scheduled' 需要重建表，且 ALTER TABLE ADD COLUMN 在 D1 上不可幂等重放；
-- 2. 定时只对草稿有意义，一张 (post_id 主键, publish_at) 的旁路表足够，
--    cron 到点后把对应 posts 行改成 published 并删除该行即可。
-- =============================================

CREATE TABLE IF NOT EXISTS post_schedules (
    post_id INTEGER PRIMARY KEY,
    publish_at DATETIME NOT NULL,
    created_by INTEGER,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
);

-- cron 每 15 分钟按 publish_at 扫描到期项
CREATE INDEX IF NOT EXISTS idx_post_schedules_publish_at ON post_schedules(publish_at);

-- ============= 版本记录 =============

INSERT OR REPLACE INTO schema_version (version, description) VALUES
('1.5.0', 'Add post_schedules table for scheduled publishing');
