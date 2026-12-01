/**
 * 阅读历史页面
 * 
 * 功能：
 * - 显示用户的阅读历史记录
 * - 支持分页加载、单条删除、一键清空
 * - 「不记录阅读历史」本机开关（关闭后前端不再上报进度）
 * 
 * @author 博客系统
 * @version 1.1.0
 */

import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { api } from '../utils/api';
import { transformReadingHistoryList } from '../utils/apiTransformer';
import { isReadingHistoryEnabled, setReadingHistoryEnabled } from '../utils/readingHistoryPref';
import type { ReadingHistoryItem } from '../types';
import { format } from 'date-fns';
import { useToast } from '../components/Toast';
import { SEO } from '../components/SEO';

function formatDate(date: any, formatStr: string = 'yyyy-MM-dd HH:mm'): string {
  if (!date) return '未知时间';
  
  try {
    const dateObj = typeof date === 'string' ? new Date(date) : date;
    
    if (isNaN(dateObj.getTime())) {
      return '未知时间';
    }
    
    return format(dateObj, formatStr);
  } catch (error) {
    return '未知时间';
  }
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

export function ReadingHistoryPage() {
  const { user } = useAuthStore();
  const { showError, showSuccess } = useToast();
  
  const [history, setHistory] = useState<ReadingHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);
  const [recordEnabled, setRecordEnabled] = useState(isReadingHistoryEnabled());
  const [deleting, setDeleting] = useState(false);
  const limit = 20;

  useEffect(() => {
    if (user) {
      loadHistory();
    }
  }, [user]);

  const loadHistory = async (pageNum: number = 1) => {
    try {
      setLoading(true);
      const response = await api.getReadingHistory({ 
        page: pageNum.toString(), 
        limit: limit.toString() 
      });
      
      if (response.success && response.data) {
        const items = transformReadingHistoryList(response.data.items || []);
        if (pageNum === 1) {
          setHistory(items);
        } else {
          setHistory(prev => [...prev, ...items]);
        }
        setHasMore(items.length === limit);
        setPage(pageNum);
      }
    } catch (error) {
      console.error('Failed to load reading history:', error);
      showError('加载阅读历史失败');
    } finally {
      setLoading(false);
    }
  };

  const loadMore = () => {
    if (!loading && hasMore) {
      loadHistory(page + 1);
    }
  };

  // 单条删除：删掉后本地移除，不整页重拉（保持分页状态）
  const handleDelete = async (item: ReadingHistoryItem) => {
    if (!confirm('确定删除这条阅读历史吗？')) return;
    try {
      await api.deleteReadingHistoryItem(item.id);
      setHistory(prev => prev.filter(h => h.id !== item.id));
      showSuccess('已删除');
    } catch (err) {
      console.error('Failed to delete reading history:', err);
      showError('删除失败，请稍后重试');
    }
  };

  // 一键清空
  const handleClearAll = async () => {
    if (!confirm('确定清空全部阅读历史吗？此操作不可撤销。')) return;
    try {
      setDeleting(true);
      await api.clearReadingHistory();
      setHistory([]);
      setHasMore(false);
      showSuccess('阅读历史已清空');
    } catch (err) {
      console.error('Failed to clear reading history:', err);
      showError('清空失败，请稍后重试');
    } finally {
      setDeleting(false);
    }
  };

  const handleToggleRecord = (enabled: boolean) => {
    setRecordEnabled(enabled);
    setReadingHistoryEnabled(enabled);
    showSuccess(enabled ? '已开启记录阅读历史' : '已停止记录阅读历史');
  };

  if (!user) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <p className="text-muted-foreground mb-4">请先登录查看阅读历史</p>
          <Link to="/login" className="text-primary hover:underline">
            去登录
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      <SEO 
        title="阅读历史" 
        description="查看您的阅读历史记录"
      />
      
      <div className="min-h-screen bg-background">
        <div className="max-w-4xl mx-auto px-4 py-8">
          {/* 页面标题与操作 */}
          <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold text-foreground">阅读历史</h1>
              <p className="text-muted-foreground mt-1">您浏览过的文章记录</p>
            </div>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={recordEnabled}
                  onChange={(e) => handleToggleRecord(e.target.checked)}
                  className="w-4 h-4 rounded border-border"
                />
                记录阅读历史
              </label>
              {history.length > 0 && (
                <button
                  onClick={handleClearAll}
                  disabled={deleting}
                  className="px-4 py-2 text-sm border border-border rounded-lg text-foreground hover:bg-muted transition-colors disabled:opacity-50"
                >
                  {deleting ? '清空中...' : '清空全部'}
                </button>
              )}
            </div>
          </div>

          {/* 历史列表 */}
          {loading && history.length === 0 ? (
            <div className="flex items-center justify-center py-20">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
          ) : history.length === 0 ? (
            <div className="text-center py-20">
              <svg className="w-16 h-16 mx-auto text-muted-foreground/30 mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6.253v13m0-13C10.832 5.477 9.246 5 7.5 5S4.168 5.477 3 6.253v13C4.168 18.477 5.754 18 7.5 18s3.332.477 4.5 1.253m0-13C13.168 5.477 14.754 5 16.5 5c1.747 0 3.332.477 4.5 1.253v13C19.832 18.477 18.247 18 16.5 18c-1.746 0-3.332.477-4.5 1.253" />
              </svg>
              <p className="text-muted-foreground">暂无阅读历史</p>
              <Link to="/" className="text-primary hover:underline mt-2 inline-block">
                去浏览文章
              </Link>
            </div>
          ) : (
            <>
              <div className="space-y-4">
                {history.map((item) => (
                  <div
                    key={item.id}
                    className="relative bg-card border border-border rounded-lg hover:shadow-md transition-all group"
                  >
                    <Link
                      to={`/posts/${item.slug}`}
                      className="block p-4 pr-12"
                    >
                      <div className="flex gap-4">
                        {item.coverImage && (
                          <div className="flex-shrink-0 w-24 h-16 rounded overflow-hidden">
                            <img
                              src={item.coverImage}
                              alt={item.title}
                              loading="lazy"
                              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                            />
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <h3 className="font-medium text-foreground group-hover:text-primary transition-colors line-clamp-1">
                            {item.title || '文章已删除'}
                          </h3>
                          {item.summary && (
                            <p className="text-sm text-muted-foreground line-clamp-2 mt-1">
                              {item.summary}
                            </p>
                          )}
                          <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                            <span className="flex items-center gap-1">
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                              </svg>
                              阅读于 {formatDate(item.lastReadAt)}
                            </span>
                            {item.readDurationSeconds != null && item.readDurationSeconds > 0 && (
                              <span className="flex items-center gap-1">
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                                </svg>
                                时长 {formatDuration(item.readDurationSeconds)}
                              </span>
                            )}
                            {item.readPercentage && item.readPercentage > 0 && (
                              <span className="flex items-center gap-1">
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                                </svg>
                                进度 {Math.round(item.readPercentage)}%
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </Link>
                    <button
                      onClick={() => handleDelete(item)}
                      aria-label={`删除阅读记录：${item.title || '文章已删除'}`}
                      title="删除这条记录"
                      className="absolute top-2 right-2 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>

              {/* 加载更多 */}
              {hasMore && (
                <div className="text-center mt-8">
                  <button
                    onClick={loadMore}
                    disabled={loading}
                    className="px-6 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90 transition-opacity disabled:opacity-50"
                  >
                    {loading ? '加载中...' : '加载更多'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}
