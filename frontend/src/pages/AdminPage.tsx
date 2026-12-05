/**
 * 管理后台页面
 * 
 * 功能：
 * - 文章管理（创建、编辑、删除文章）
 * - 分类管理（添加、编辑、删除分类）
 * - 标签管理（添加、编辑、删除标签）
 * - 专栏管理（添加、编辑、删除专栏）
 * - 评论管理（审核、删除评论）
 * - 用户管理（修改用户角色、删除用户）
 * - 数据分析（查看网站统计数据）
 *
 * @author 博客系统
 * @version 1.0.0
 * @created 2024-01-01
 */

import { useState, useEffect } from 'react';
import { Pagination } from '../components/home/Pagination';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';

// 定义有效的标签页列表
const VALID_ADMIN_TABS = ['posts', 'categories', 'tags', 'columns', 'comments', 'users', 'media', 'analytics'] as const;
type ValidAdminTab = typeof VALID_ADMIN_TABS[number];
import { api } from '../utils/api';
// 导入新增的组件
import { CategoryManager } from '../components/CategoryManager';
import { TagManager } from '../components/TagManager';
import { ColumnManager } from '../components/ColumnManager';
import { EnhancedPostEditor } from '../components/EnhancedPostEditor';
import { transformPost, transformCommentList, transformUserList } from '../utils/apiTransformer';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/common/ConfirmDialog';

// 定义管理后台的标签页类型 - 添加 categories, tags 和 columns
type AdminTab = 'posts' | 'comments' | 'users' | 'media' | 'analytics' | 'categories' | 'tags' | 'columns';

// 定义评论状态类型
type CommentStatus = 'approved' | 'pending' | 'rejected';

// 定义用户角色类型
type UserRole = 'admin' | 'user';

// 定义用户状态类型
type UserStatus = 'active' | 'suspended' | 'deleted';

export function AdminPage() {
  const { user } = useAuthStore();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { showSuccess, showError } = useToast();
  const confirm = useConfirm();

  // 从URL参数获取当前标签页
  const getTabFromUrl = (): AdminTab => {
    const tab = searchParams.get('tab');
    return VALID_ADMIN_TABS.includes(tab as ValidAdminTab) ? (tab as AdminTab) : 'posts';
  };

  // 当前活动的标签页
  const [activeTab, setActiveTab] = useState<AdminTab>(getTabFromUrl());
  
  // 文章创建状态
  // 注：_loading/_error 仅取用 setter（作为请求中/失败标志），值未被渲染
  const [_loading, setLoading] = useState(false);
  const [_error, setError] = useState('');
  const [editingPostId, setEditingPostId] = useState<number | null>(null);
  
  // 文章列表状态
  const [posts, setPosts] = useState<any[]>([]);
  const [postsLoading, setPostsLoading] = useState(false);
  const [postsError, setPostsError] = useState('');
  const [showCreateForm, setShowCreateForm] = useState(false);

  // 数据导出：管理员把 D1 数据导出为 JSON 备份（文章/评论/全部）
  const [exportType, setExportType] = useState<'posts' | 'comments' | 'all'>('all');
  const [exporting, setExporting] = useState(false);

  // 文章筛选：status 走后端白名单过滤；keyword 只在点搜索/回车时提交，避免每次输入都打 D1
  const [postStatus, setPostStatus] = useState<'all' | 'draft' | 'published' | 'archived'>('all');
  const [postKeywordInput, setPostKeywordInput] = useState('');
  const [postKeyword, setPostKeyword] = useState('');
  const [postViewMode, setPostViewMode] = useState<'active' | 'trash'>('active');
  const [trashedPosts, setTrashedPosts] = useState<any[]>([]);
  const [trashedLoading, setTrashedLoading] = useState(false);

  // 媒体管理状态
  const [mediaFiles, setMediaFiles] = useState<any[]>([]);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaCursor, setMediaCursor] = useState<string | null>(null);
  const [mediaTruncated, setMediaTruncated] = useState(false);
  
  // 评论管理状态
  const [comments, setComments] = useState<any[]>([]);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState('');
  const [commentsPage, setCommentsPage] = useState(1);
  const [commentsTotalPages, setCommentsTotalPages] = useState(1);
  
  // 用户管理状态
  const [users, setUsers] = useState<any[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [usersError, setUsersError] = useState('');
  const [usersPage, setUsersPage] = useState(1);
  const [usersTotalPages, setUsersTotalPages] = useState(1);
  
  // 数据分析状态
  const [analytics, setAnalytics] = useState<any>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState('');
  const [digestQueue, setDigestQueue] = useState<any[]>([]);
  const [digestLoading, setDigestLoading] = useState(false);
  
  // 当URL参数变化时，同步更新activeTab状态
  useEffect(() => {
    const tabFromUrl = getTabFromUrl();
    if (tabFromUrl !== activeTab) {
      setActiveTab(tabFromUrl);
    }
  }, [searchParams]);

  // 检查权限
  if (!user || user.role !== 'admin') {
    return (
      <div className="max-w-4xl mx-auto px-4 py-12">
        <div className="text-center">
          <h1 className="text-2xl font-bold mb-4">无权限访问</h1>
          <button
            onClick={() => navigate('/')}
            className="text-primary hover:underline"
          >
            返回首页
          </button>
        </div>
      </div>
    );
  }
  
  // 处理编辑文章
  useEffect(() => {
    const editPostId = searchParams.get('edit');
    if (editPostId) {
      loadPostForEdit(parseInt(editPostId));
    }
  }, [searchParams]);
  
  // 加载文章列表
  useEffect(() => {
    if (activeTab === 'posts' && !showCreateForm) {
      if (postViewMode === 'trash') {
        loadTrashedPosts();
      } else {
        loadPosts();
      }
    } else if (activeTab === 'media') {
      loadMediaFiles();
    } else if (activeTab === 'analytics') {
      loadDigestQueue();
    }
  }, [activeTab, showCreateForm, postStatus, postKeyword, postViewMode]);
  
  // 加载文章详情用于编辑
  const loadPostForEdit = async (postId: number) => {
    try {
      setLoading(true);
      // setError('');
      
      const response = await api.getPostById(postId);
      if (response.success && response.data) {
        setEditingPostId(postId);
        setShowCreateForm(true);
      }
    } catch (err: any) {
      setError(err.message || '加载文章失败');
    } finally {
      setLoading(false);
    }
  };
  
  // 加载文章列表
  const loadPosts = async () => {
    try {
      setPostsLoading(true);
      setPostsError('');
      
      const response = await api.getAdminPosts({
        limit: '100',
        ...(postStatus !== 'all' ? { status: postStatus } : {}),
        ...(postKeyword ? { keyword: postKeyword } : {}),
      });
      if (response.success && response.data) {
        const transformedPosts = (response.data.posts || []).map((post: any) => transformPost(post));
        setPosts(transformedPosts);
      }
    } catch (err: any) {
      setPostsError(err.message || '加载文章列表失败');
    } finally {
      setPostsLoading(false);
    }
  };
  
  // 删除文章
  const handleDeletePost = async (postId: number) => {
    const confirmed = await confirm({ title: '移入回收站', message: '确定要删除这篇文章吗？删除后可在回收站恢复。', danger: true });
    if (!confirmed) return;
    
    try {
      setLoading(true);
      // 先从本地状态中移除该文章，立即更新UI
      setPosts(prevPosts => prevPosts.filter(post => post.id !== postId));
      // 然后发送删除请求
      await api.deletePost(postId);
      showSuccess('文章删除成功');
    } catch (err: any) {
      // 如果删除失败，重新加载列表以恢复正确的状态
      await loadPosts();
      setError(err.message || '删除失败');
      showError(err.message || '删除失败');
    } finally {
      setLoading(false);
    }
  };
  
  // 加载评论数据（翻页时也重新拉取）
  useEffect(() => {
    if (activeTab === 'comments') {
      loadComments(commentsPage);
    }
  }, [activeTab, commentsPage]);

  // 加载用户数据（翻页时也重新拉取）
  useEffect(() => {
    if (activeTab === 'users') {
      loadUsers(usersPage);
    }
  }, [activeTab, usersPage]);
  
  // 加载分析数据
  useEffect(() => {
    if (activeTab === 'analytics') {
      loadAnalytics();
    }
  }, [activeTab]);
  

  
  // 加载评论（分页：此前写死 page=1&limit=10，超过 10 条的评论永远无法管理）
  const loadComments = async (page: number = commentsPage) => {
    setCommentsLoading(true);
    setCommentsError('');
    try {
      const response = await api.getAdminComments({ page: String(page), limit: '10' });
      setComments(transformCommentList(response.data?.comments || []));
      setCommentsPage(response.data?.pagination?.page || page);
      setCommentsTotalPages(response.data?.pagination?.totalPages || 1);
    } catch (err: any) {
      setCommentsError(err.message || '加载评论失败');
    } finally {
      setCommentsLoading(false);
    }
  };

  // 加载用户（分页，理由同上）
  const loadUsers = async (page: number = usersPage) => {
    setUsersLoading(true);
    setUsersError('');
    try {
      const response = await api.getAdminUsers({ page: String(page), limit: '10' });
      setUsers(transformUserList(response.data?.users || []));
      setUsersPage(response.data?.pagination?.page || page);
      setUsersTotalPages(response.data?.pagination?.totalPages || 1);
    } catch (err: any) {
      setUsersError(err.message || '加载用户失败');
    } finally {
      setUsersLoading(false);
    }
  };
  
  // 加载分析数据
  const loadAnalytics = async () => {
    setAnalyticsLoading(true);
    setAnalyticsError('');
    try {
      const response = await api.getAnalytics();
      setAnalytics(response.data);
    } catch (err: any) {
      setAnalyticsError(err.message || '加载分析数据失败');
    } finally {
      setAnalyticsLoading(false);
    }
  };
  

  
  // 更新评论状态
  const updateCommentStatus = async (id: number, status: CommentStatus) => {
    try {
      await api.updateCommentStatus(id, status);
      loadComments();
    } catch (err: any) {
      setCommentsError(err.message || '更新评论状态失败');
    }
  };
  
  // 更新用户角色
  const updateUserRole = async (id: number, role: UserRole) => {
    try {
      await api.updateUserRole(id, role);
      loadUsers();
    } catch (err: any) {
      setUsersError(err.message || '更新用户角色失败');
    }
  };
  
  // 更新用户状态
  const updateUserStatus = async (id: number, status: UserStatus) => {
    try {
      await api.updateUserStatus(id, status);
      loadUsers();
    } catch (err: any) {
      setUsersError(err.message || '更新用户状态失败');
    }
  };
  
  // 软删除用户
  const softDeleteUser = async (id: number) => {
    const confirmed = await confirm({ title: '软删除用户', message: '确定要删除该用户吗？此操作为软删除，用户数据将保留。', danger: true });
    if (!confirmed) return;
    try {
      setUsersLoading(true);
      await api.deleteUser(id);
      setUsers(prevUsers => prevUsers.filter(user => user.id !== id));
      showSuccess('用户已软删除');
    } catch (err: any) {
      setUsersError(err.message || '删除失败');
      showError(err.message || '删除失败');
    } finally {
      setUsersLoading(false);
    }
  };

  // 导出备份：后端返回 JSON 附件，这里转成 blob 触发浏览器下载
  const handleExport = async () => {
    try {
      setExporting(true);
      const blob = await api.exportData(exportType);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `blog-export-${exportType}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showSuccess('导出文件已开始下载');
    } catch (err: any) {
      showError(err?.message || '导出失败');
    } finally {
      setExporting(false);
    }
  };

  const loadTrashedPosts = async () => {
    try {
      setTrashedLoading(true);
      const res = await api.getTrashedPosts({ page: '1', limit: '50' });
      if (res.success && res.data) {
        setTrashedPosts(res.data.posts || []);
      }
    } catch (err: any) {
      showError(err?.message || '加载回收站失败');
    } finally {
      setTrashedLoading(false);
    }
  };

  const handleRestorePost = async (postId: number) => {
    try {
      await api.restorePost(postId);
      setTrashedPosts((prev) => prev.filter((p) => p.id !== postId));
      showSuccess('文章已从回收站恢复');
    } catch (err: any) {
      showError(err?.message || '恢复文章失败');
    }
  };

  const loadMediaFiles = async (cursor?: string | null) => {
    try {
      setMediaLoading(true);
      const res = await api.listUploadedFiles({
        limit: '50',
        ...(cursor ? { cursor } : {}),
      });
      if (res.success && res.data) {
        const files = res.data.files || [];
        setMediaFiles((prev) => (cursor ? [...prev, ...files] : files));
        setMediaTruncated(Boolean(res.data.truncated));
        setMediaCursor(res.data.cursor || null);
      }
    } catch (err: any) {
      showError(err?.message || '加载媒体列表失败');
    } finally {
      setMediaLoading(false);
    }
  };

  const handleDeleteMedia = async (filename: string) => {
    const confirmed = await confirm({
      title: '删除媒体文件',
      message: `确定永久删除 R2 文件「${filename}」吗？引用此文件的文章将无法加载。`,
      danger: true,
    });
    if (!confirmed) return;
    try {
      await api.deleteFile(filename);
      setMediaFiles((prev) => prev.filter((f) => f.filename !== filename));
      showSuccess('文件已删除');
    } catch (err: any) {
      showError(err?.message || '删除文件失败');
    }
  };

  const loadDigestQueue = async () => {
    try {
      setDigestLoading(true);
      const res = await api.getDigestQueueFailures();
      if (res.success && res.data) {
        setDigestQueue(res.data.items || []);
      }
    } catch {
    } finally {
      setDigestLoading(false);
    }
  };

  const handleRetryDigest = async (id: number) => {
    try {
      await api.retryDigestQueueItem(id);
      setDigestQueue((prev) => prev.filter((item) => item.id !== id));
      showSuccess('已重置重试状态，下次定时任务将重新投递');
    } catch (err: any) {
      showError(err?.message || '重置失败');
    }
  };

  // 渲染不同的标签页内容
  const renderTabContent = () => {
    switch (activeTab) {
      case 'posts':
        return (
          <div className="space-y-6">
            <div className="flex justify-between items-center">
              <div className="flex items-center gap-3">
                <h2 className="text-2xl font-bold text-foreground">文章管理</h2>
                <div className="inline-flex rounded-lg border border-border bg-muted p-0.5 text-sm">
                  <button
                    type="button"
                    onClick={() => setPostViewMode('active')}
                    className={`px-3 py-1 rounded-md transition-colors ${postViewMode === 'active' ? 'bg-card text-foreground shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    全部文章
                  </button>
                  <button
                    type="button"
                    onClick={() => setPostViewMode('trash')}
                    className={`px-3 py-1 rounded-md transition-colors ${postViewMode === 'trash' ? 'bg-card text-foreground shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    回收站
                  </button>
                </div>
              </div>
              <button
                onClick={() => {
                  setShowCreateForm(true);
                  setEditingPostId(null);
                }}
                className="px-6 py-2 bg-primary text-white rounded-lg hover:bg-primary/90"
              >
                新建文章
              </button>
            </div>
            
            {showCreateForm ? (
              <div>
                <div className="flex justify-end mb-4">
                  <button
                    onClick={() => {
                      setShowCreateForm(false);
                      setEditingPostId(null);
                    }}
                    className="text-muted-foreground hover:text-foreground"
                  >
                    ✕ 关闭
                  </button>
                </div>
                <EnhancedPostEditor
                  postId={editingPostId || undefined}
                  onSave={() => {
                    setShowCreateForm(false);
                    setEditingPostId(null);
                    loadPosts();
                  }}
                  onCancel={() => {
                    setShowCreateForm(false);
                    setEditingPostId(null);
                  }}
                />
              </div>
            ) : (
              <div>
                {postViewMode === 'trash' ? (
                  <div>
                    {trashedLoading ? (
                      <div className="text-center py-8">
                        <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                        <p className="mt-2 text-muted-foreground">加载回收站中...</p>
                      </div>
                    ) : trashedPosts.length === 0 ? (
                      <div className="text-center py-12 bg-muted rounded-lg">
                        <p className="text-muted-foreground">回收站为空</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {trashedPosts.map((post) => (
                          <div key={post.id} className="flex flex-wrap items-center justify-between gap-4 border border-border rounded-lg p-4 bg-card">
                            <div className="min-w-0 flex-1">
                              <h3 className="text-base font-semibold text-foreground truncate">{post.title}</h3>
                              <p className="text-xs text-muted-foreground mt-1">
                                删除时间：{post.deleted_at ? new Date(post.deleted_at).toLocaleString() : '未知'}
                                {post.category_name ? ` · 分类：${post.category_name}` : ''}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRestorePost(post.id)}
                              className="px-4 py-1.5 text-sm rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
                            >
                              恢复文章
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                {/* 筛选条：文章多起来后只按创建时间倒序一屏 100 条无法定位，先补状态+关键词两个维度 */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    setPostKeyword(postKeywordInput.trim());
                  }}
                  className="flex flex-wrap items-center gap-3 mb-4"
                >
                  <select
                    value={postStatus}
                    onChange={(e) => setPostStatus(e.target.value as typeof postStatus)}
                    aria-label="按状态筛选文章"
                    className="px-3 py-2 border border-border rounded-lg bg-background text-foreground text-sm"
                  >
                    <option value="all">全部状态</option>
                    <option value="published">已发布</option>
                    <option value="draft">草稿</option>
                    <option value="archived">已归档</option>
                  </select>
                  <input
                    type="search"
                    value={postKeywordInput}
                    onChange={(e) => setPostKeywordInput(e.target.value)}
                    placeholder="搜索标题或摘要"
                    aria-label="搜索文章标题或摘要"
                    className="flex-1 min-w-[180px] px-3 py-2 border border-border rounded-lg bg-background text-foreground text-sm"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 bg-primary text-white rounded-lg text-sm hover:bg-primary/90"
                  >
                    搜索
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPostKeywordInput('');
                      setPostKeyword('');
                      setPostStatus('all');
                    }}
                    className="px-4 py-2 border border-border rounded-lg text-sm text-foreground hover:bg-muted"
                  >
                    重置
                  </button>
                </form>

                {postsLoading ? (
                  <div className="text-center py-8">
                    <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                    <p className="mt-2 text-muted-foreground">加载中...</p>
                  </div>
                ) : postsError ? (
                  <div className="bg-destructive/10 border border-destructive/20 rounded-lg p-4 text-destructive">
                    {postsError}
                  </div>
                ) : posts.length === 0 ? (
                  <div className="text-center py-12 bg-muted rounded-lg">
                    <p className="text-muted-foreground">
                      {postStatus !== 'all' || postKeyword ? '没有符合筛选条件的文章' : '还没有任何文章'}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {posts.map((post) => (
                      <div
                        key={post.id}
                        className="border border-border rounded-lg p-4 hover:shadow-md transition-shadow"
                      >
                        <div className="flex justify-between items-start">
                          <div className="flex-1">
                            <h3 className="text-lg font-semibold text-foreground mb-2">
                              {post.title}
                            </h3>
                            {post.summary && (
                              <p className="text-sm text-muted-foreground mb-2 line-clamp-2">
                                {post.summary}
                              </p>
                            )}
                            <div className="flex flex-wrap gap-4 text-sm text-muted-foreground">
                              <span className={`px-2 py-1 rounded ${
                                post.status === 'published' 
                                  ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400' 
                                  : 'bg-muted text-foreground dark:bg-card dark:text-muted-foreground'
                              }`}>
                                {post.status === 'published'
                                  ? '已发布'
                                  : post.status === 'archived'
                                    ? '已归档'
                                    : '草稿'}
                              </span>
                              {post.categoryName && (
                                <span className="flex items-center gap-1">
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
                                  </svg>
                                  {post.categoryName}
                                </span>
                              )}
                              {post.tags && post.tags.length > 0 && (
                                <span className="flex items-center gap-1">
                                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 20l4-16m2 16l4-16M6 9h14M4 15h14" />
                                  </svg>
                                  {post.tags.map((tag: any) => tag.name).join(', ')}
                                </span>
                              )}
                              <span>{post.viewCount || 0} 次浏览</span>
                              <span>{post.createdAt ? new Date(post.createdAt).toLocaleDateString() : '未知日期'}</span>
                            </div>
                          </div>
                          <div className="flex gap-2 ml-4">
                            <button
                              onClick={() => loadPostForEdit(post.id)}
                              className="px-3 py-1 text-sm text-primary hover:bg-primary/10 rounded"
                            >
                              编辑
                            </button>
                            <button
                              onClick={() => handleDeletePost(post.id)}
                              className="px-3 py-1 text-sm text-destructive hover:bg-destructive/10 rounded"
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                  </>
                )}
              </div>
            )}
          </div>
        );
      case 'categories':
        return <CategoryManager />;
      
      case 'tags':
        return <TagManager />;

      case 'columns':
        return <ColumnManager />;

      case 'comments':
        return (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold mb-4">评论管理</h2>
            
            {commentsError && (
              <div className="mb-4 p-3 bg-destructive/10 border border-destructive/20 text-destructive rounded">
                {commentsError}
              </div>
            )}
            
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-border">
                <thead className="bg-muted">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      ID
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      内容
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      用户
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      文章
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      状态
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-card divide-y divide-border">
                  {commentsLoading ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-4 text-center">
                        加载中...
                      </td>
                    </tr>
                  ) : comments.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-6 py-4 text-center">
                        暂无评论
                      </td>
                    </tr>
                  ) : (
                    comments.map((comment) => (
                      <tr key={comment.id}>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-muted-foreground">
                          {comment.id}
                        </td>
                        <td className="px-6 py-4 text-sm text-foreground">
                          {comment.content.substring(0, 50)}{comment.content.length > 50 ? '...' : ''}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-muted-foreground">
                          {comment.user?.username || comment.username || '未知用户'}
                        </td>
                        <td className="px-6 py-4 text-sm text-muted-foreground">
                          {comment.postTitle || comment.post?.title || '未知文章'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <select
                            aria-label="评论状态"
                            value={comment.status}
                            onChange={(e) => updateCommentStatus(comment.id, e.target.value as CommentStatus)}
                            className={`border border-border bg-card rounded px-2 py-1 text-sm ${
                              comment.status === 'pending' ? 'text-yellow-600' :
                              comment.status === 'rejected' ? 'text-red-600' : ''
                            }`}
                          >
                            <option value="approved">已批准</option>
                            <option value="pending">待审核</option>
                            <option value="rejected">已拒绝</option>
                          </select>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                          <button
                            onClick={async () => {
                              const confirmed = await confirm({ title: '删除评论', message: '确定要删除该评论吗？此操作为软删除。', danger: true });
                              if (!confirmed) return;
                              try {
                                await api.deleteComment(comment.id);
                                setComments(prevComments => prevComments.filter(c => c.id !== comment.id));
                                showSuccess('评论已删除');
                              } catch (error: any) {
                                setCommentsError(error.message || '删除失败');
                                showError('删除失败');
                              }
                            }}
                            className="text-red-600 hover:text-red-700"
                          >
                            删除
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <Pagination
              page={commentsPage}
              totalPages={commentsTotalPages}
              onPageChange={(p) => setCommentsPage(p)}
            />
          </div>
        );

      case 'users':
        return (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold mb-4">用户管理</h2>
            
            {usersError && (
              <div className="mb-4 p-3 bg-destructive/10 border border-destructive/20 text-destructive rounded">
                {usersError}
              </div>
            )}
            
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-border">
                <thead className="bg-muted">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      ID
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      用户名
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      邮箱
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      角色
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      状态
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      注册时间
                    </th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-muted-foreground uppercase tracking-wider">
                      操作
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-card divide-y divide-border">
                  {usersLoading ? (
                    <tr>
                      <td colSpan={7} className="px-6 py-4 text-center">
                        加载中...
                      </td>
                    </tr>
                  ) : users.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-6 py-4 text-center">
                        暂无用户
                      </td>
                    </tr>
                  ) : (
                    users.map((userItem) => (
                      <tr key={userItem.id}>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-muted-foreground">
                          {userItem.id}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-foreground">
                          {userItem.username}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-muted-foreground">
                          {userItem.email}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <select
                            aria-label="用户角色"
                            value={userItem.role}
                            onChange={(e) => updateUserRole(userItem.id, e.target.value as UserRole)}
                            className="border border-border bg-card rounded px-2 py-1 text-sm"
                          >
                            <option value="user">普通用户</option>
                            <option value="admin">管理员</option>
                          </select>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap">
                          <select
                            aria-label="用户状态"
                            value={userItem.status || 'active'}
                            onChange={(e) => updateUserStatus(userItem.id, e.target.value as UserStatus)}
                            className={`border border-border bg-card rounded px-2 py-1 text-sm ${
                              userItem.status === 'suspended' ? 'text-yellow-600' : 
                              userItem.status === 'deleted' ? 'text-red-600' : ''
                            }`}
                          >
                            <option value="active">活跃</option>
                            <option value="suspended">暂停</option>
                          </select>
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm text-muted-foreground">
                          {userItem.createdAt ? new Date(userItem.createdAt).toLocaleString() : '未知'}
                        </td>
                        <td className="px-6 py-4 whitespace-nowrap text-sm font-medium">
                          <button
                            onClick={() => softDeleteUser(userItem.id)}
                            className="text-red-600 hover:text-red-700"
                          >
                            删除
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <Pagination
              page={usersPage}
              totalPages={usersTotalPages}
              onPageChange={(p) => setUsersPage(p)}
            />
          </div>
        );

      case 'media':
        return (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-2xl font-bold text-foreground">媒体管理</h2>
                <p className="text-sm text-muted-foreground mt-1">查看并清理 Cloudflare R2 中的图片与附件对象</p>
              </div>
              <button
                type="button"
                onClick={() => loadMediaFiles()}
                disabled={mediaLoading}
                className="px-4 py-2 text-sm border border-border rounded-lg bg-card text-foreground hover:bg-muted disabled:opacity-50"
              >
                {mediaLoading ? '刷新中...' : '刷新列表'}
              </button>
            </div>

            {mediaLoading && mediaFiles.length === 0 ? (
              <div className="text-center py-8">
                <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
                <p className="mt-2 text-muted-foreground">正在加载 R2 文件列表...</p>
              </div>
            ) : mediaFiles.length === 0 ? (
              <div className="text-center py-12 bg-muted rounded-lg text-muted-foreground">
                暂无媒体文件
              </div>
            ) : (
              <>
                <div className="overflow-x-auto border border-border rounded-lg">
                  <table className="min-w-full divide-y divide-border">
                    <thead className="bg-muted">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase">文件</th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase">大小</th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-muted-foreground uppercase">上传时间</th>
                        <th className="px-4 py-3 text-right text-xs font-medium text-muted-foreground uppercase">操作</th>
                      </tr>
                    </thead>
                    <tbody className="bg-card divide-y divide-border">
                      {mediaFiles.map((file) => (
                        <tr key={file.filename} className="hover:bg-muted/50">
                          <td className="px-4 py-3 text-sm text-foreground max-w-xs truncate">
                            <a href={file.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                              {file.originalName || file.filename}
                            </a>
                            <div className="text-xs text-muted-foreground truncate">{file.filename}</div>
                          </td>
                          <td className="px-4 py-3 text-sm text-muted-foreground whitespace-nowrap">
                            {file.size >= 1024 * 1024
                              ? `${(file.size / 1024 / 1024).toFixed(2)} MB`
                              : `${Math.max(1, Math.round(file.size / 1024))} KB`}
                          </td>
                          <td className="px-4 py-3 text-sm text-muted-foreground whitespace-nowrap">
                            {file.uploadedAt ? new Date(file.uploadedAt).toLocaleString() : '-'}
                          </td>
                          <td className="px-4 py-3 text-right text-sm whitespace-nowrap space-x-3">
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(file.url);
                                showSuccess('已复制文件链接');
                              }}
                              className="text-primary hover:underline"
                            >
                              复制链接
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteMedia(file.filename)}
                              className="text-destructive hover:underline"
                            >
                              删除
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {mediaTruncated && mediaCursor && (
                  <div className="flex justify-center">
                    <button
                      type="button"
                      onClick={() => loadMediaFiles(mediaCursor)}
                      disabled={mediaLoading}
                      className="px-4 py-2 text-sm border border-border rounded-lg bg-card text-foreground hover:bg-muted disabled:opacity-50"
                    >
                      加载更多
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        );

      case 'analytics':
        return (
          <div className="space-y-6">
            <h2 className="text-2xl font-bold mb-4">数据分析</h2>
            
            {analyticsError && (
              <div className="mb-4 p-3 bg-destructive/10 border border-destructive/20 text-destructive rounded">
                {analyticsError}
              </div>
            )}
            
            {analyticsLoading ? (
              <div className="text-center py-8">
                加载中...
              </div>
            ) : analytics ? (
              <div className="space-y-8">
                {/* 统计卡片 */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-card p-4 rounded-lg shadow-sm border border-border">
                    <h3 className="text-sm font-medium text-muted-foreground">总文章数</h3>
                    <p className="text-2xl font-bold text-foreground">{analytics.totalPosts}</p>
                  </div>
                  <div className="bg-card p-4 rounded-lg shadow-sm border border-border">
                    <h3 className="text-sm font-medium text-muted-foreground">总评论数</h3>
                    <p className="text-2xl font-bold text-foreground">{analytics.totalComments}</p>
                  </div>
                  <div className="bg-card p-4 rounded-lg shadow-sm border border-border">
                    <h3 className="text-sm font-medium text-muted-foreground">总用户数</h3>
                    <p className="text-2xl font-bold text-foreground">{analytics.totalUsers}</p>
                  </div>
                  <div className="bg-card p-4 rounded-lg shadow-sm border border-border">
                    <h3 className="text-sm font-medium text-muted-foreground">总浏览量</h3>
                    <p className="text-2xl font-bold text-foreground">{analytics.totalViews}</p>
                  </div>
                </div>
                
                {/* 最近文章 */}
                <div>
                  <h3 className="text-lg font-medium text-foreground mb-4">最近文章</h3>
                  <div className="space-y-2">
                    {analytics.recentPosts && analytics.recentPosts.map((post: any) => (
                      <div key={post.id} className="flex items-center justify-between p-3 bg-card rounded-lg shadow-sm border border-border">
                        <span className="text-sm font-medium text-foreground">{post.title}</span>
                        <span className="text-xs text-muted-foreground">{post.createdAt ? new Date(post.createdAt).toLocaleDateString() : '未知日期'}</span>
                      </div>
                    ))}
                  </div>
                </div>
                
                {/* 最近评论 */}
                <div>
                  <h3 className="text-lg font-medium text-foreground mb-4">最近评论</h3>
                  <div className="space-y-2">
                    {analytics.recentComments && analytics.recentComments.map((comment: any) => (
                      <div key={comment.id} className="p-3 bg-card rounded-lg shadow-sm border border-border">
                        <div className="flex justify-between items-start">
                          <span className="text-sm font-medium text-foreground">
                            {comment.displayName || comment.username || '匿名用户'}
                          </span>
                          <span className="text-xs text-muted-foreground">{comment.createdAt ? new Date(comment.createdAt).toLocaleString() : '未知时间'}</span>
                        </div>
                        <p className="text-sm text-muted-foreground mt-1">
                          {comment.content.substring(0, 100)}{comment.content.length > 100 ? '...' : ''}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
                {/* 邮件汇总异常队列 */}
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-lg font-medium text-foreground">邮件汇总失败队列</h3>
                    <button type="button" onClick={loadDigestQueue} disabled={digestLoading} className="text-xs px-3 py-1 border border-border rounded-md bg-card text-foreground hover:bg-muted disabled:opacity-50">
                      {digestLoading ? '刷新中...' : '刷新'}
                    </button>
                  </div>
                  {digestQueue.length === 0 ? (
                    <div className="p-4 rounded-lg border border-border bg-muted/40 text-sm text-muted-foreground">暂无失败的邮件汇总任务</div>
                  ) : (
                    <div className="space-y-2">
                      {digestQueue.map((item) => (
                        <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg border border-border bg-card">
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium text-foreground truncate">{item.notification_title || `通知 #${item.notification_id}`} · {item.digest_type}</div>
                            <div className="text-xs text-muted-foreground mt-0.5">用户：{item.username || item.user_id} ({item.email || '无邮箱'}) · 重试 {item.retry_count} 次 · 原因：{item.error_message || '未知'}</div>
                          </div>
                          <button type="button" onClick={() => handleRetryDigest(item.id)} className="px-3 py-1 text-xs rounded-md bg-primary text-primary-foreground hover:opacity-90 flex-shrink-0">重置重试</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-center py-8">
                暂无分析数据
              </div>
            )}
          </div>
        );
      
      default:
        return null;
    }
  };
  
  return (
    <div className="max-w-6xl mx-auto px-4 py-12">
      <div className="flex flex-col space-y-8">
        {/* 页面标题 */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-foreground">管理后台</h1>
            <p className="text-muted-foreground mt-2">欢迎回来，{user.displayName || user.username}</p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={exportType}
              onChange={(e) => setExportType(e.target.value as typeof exportType)}
              aria-label="选择导出内容"
              className="px-3 py-2 text-sm border border-border rounded-lg bg-background text-foreground"
            >
              <option value="all">全部数据</option>
              <option value="posts">仅文章</option>
              <option value="comments">仅评论</option>
            </select>
            <button
              onClick={handleExport}
              disabled={exporting}
              className="px-4 py-2 text-sm bg-primary text-primary-foreground rounded-lg hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {exporting ? '导出中...' : '导出数据'}
            </button>
          </div>
        </div>
        
        {/* 导航标签页 */}
        <div className="border-b border-border">
          <nav className="flex space-x-6 sm:space-x-8 overflow-x-auto whitespace-nowrap">
            {
              [
                { id: 'posts' as AdminTab, label: '文章管理' },
                { id: 'categories' as AdminTab, label: '分类管理' },
                { id: 'tags' as AdminTab, label: '标签管理' },
                { id: 'columns' as AdminTab, label: '专栏管理' },
                { id: 'comments' as AdminTab, label: '评论管理' },
                { id: 'users' as AdminTab, label: '用户管理' },
                { id: 'media' as AdminTab, label: '媒体管理' },
                { id: 'analytics' as AdminTab, label: '数据分析' }
              ].map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => {
                    setActiveTab(tab.id);
                    setSearchParams({ tab: tab.id });
                  }}
                  className={`py-4 px-1 border-b-2 font-medium text-sm transition-colors ${
                    activeTab === tab.id
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted-foreground hover:text-foreground hover:border-border'
                  }`}
                >
                  {tab.label}
                </button>
              ))
            }
          </nav>
        </div>
        
        {/* 标签页内容 */}
        <div className="bg-card rounded-lg shadow-sm p-6">
          {renderTabContent()}
        </div>
      </div>
    </div>
  );
}
