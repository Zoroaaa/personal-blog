/**
 * 文章详情页面
 *
 * 修复内容：
 * 1. 修复日期格式错误（Invalid time value）
 * 2. 添加日期验证
 * 3. 处理null/undefined日期
 *
 * 结构说明：
 * - 本组件为编排层，负责组合数据 hooks 与展示子组件
 * - 数据加载/密码校验、评论、点赞收藏分别由对应 hook 负责；
 *   UI 由 components/post/ 下子组件渲染
 *
 * @author 博客系统
 * @version 3.0.0
 * @created 2024-01-01
 */

import { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api } from '../utils/api';
import { transformReadingHistoryList } from '../utils/apiTransformer';
import { useAuthStore } from '../stores/authStore';
import { useSiteConfig } from '../hooks/useSiteConfig';
import { useToast } from '../components/Toast';
import { SEO } from '../components/SEO';
import { usePostDetail } from '../hooks/usePostDetail';
import { usePostComments } from '../hooks/usePostComments';
import { usePostInteractions } from '../hooks/usePostInteractions';
import { PostPasswordForm } from '../components/post/PostPasswordForm';
import { PostHeader } from '../components/post/PostHeader';
import { PostContent } from '../components/post/PostContent';
import { PostActionsBar } from '../components/post/PostActionsBar';
import { PostNavigation } from '../components/post/PostNavigation';
import { RecommendedPosts } from '../components/post/RecommendedPosts';
import { CommentSection } from '../components/post/CommentSection';
import { ReadingProgress } from '../components/post/ReadingProgress';
import { Breadcrumbs } from '../components/Breadcrumbs';
import { ImageLightbox } from '../components/post/ImageLightbox';

export function PostPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const { showSuccess, showError } = useToast();
  const { isAuthenticated, user } = useAuthStore();
  const { config } = useSiteConfig();

  const isCommentsEnabled = config?.feature_comments !== false;
  const isLikeEnabled = config?.feature_like !== false;
  const isShareEnabled = config?.feature_share !== false;

  const {
    post,
    setPost,
    loading,
    error,
    requiresPassword,
    passwordInput,
    setPasswordInput,
    passwordVerifying,
    passwordError,
    adjacentPosts,
    recommendedPosts,
    handleVerifyPassword,
  } = usePostDetail({ slug, isAuthenticated, onPasswordVerified: showSuccess });

  const commentsApi = usePostComments({
    post,
    requiresPassword,
    isAuthenticated,
    config,
    navigate,
    showSuccess,
    showError,
  });

  const { liking, favoriting, handleLike, handleFavorite } = usePostInteractions({
    post,
    setPost,
    isAuthenticated,
    navigate,
    showSuccess,
    showError,
  });

  // 断点续读提示：仅对已登录用户查询最近阅读记录，命中当前文章且进度在 5%~95% 时提示
  const [resumePct, setResumePct] = useState<number | null>(null);
  useEffect(() => {
    if (!isAuthenticated || !post?.id || requiresPassword) {
      setResumePct(null);
      return;
    }
    let cancelled = false;
    api.getReadingHistory({ page: '1', limit: '20' }).then((res) => {
      if (cancelled || !res.success || !res.data?.items) return;
      const items = transformReadingHistoryList(res.data.items);
      const item = items.find((h) => h.postId === post.id);
      if (item && item.readPercentage >= 5 && item.readPercentage <= 95) {
        setResumePct(Math.round(item.readPercentage));
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [isAuthenticated, post?.id, requiresPassword]);

  const handleResumeReading = () => {
    if (resumePct === null) return;
    const totalScrollable = document.documentElement.scrollHeight - window.innerHeight;
    if (totalScrollable > 0) {
      window.scrollTo({ top: (totalScrollable * resumePct) / 100, behavior: 'smooth' });
    }
    setResumePct(null);
  };

  if (loading) {
    return (
      <div className="max-w-6xl mx-auto px-4 py-10 sm:py-12">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
          <p className="mt-2 text-muted-foreground">加载中...</p>
        </div>
      </div>
    );
  }

  if (error || !post) {
    return (
      <div className="max-w-6xl mx-auto px-4 py-10 sm:py-12">
        <div className="bg-destructive/10 border border-destructive/20 rounded-lg p-6 text-center">
          <h3 className="text-lg font-medium text-destructive mb-2">
            {error || '文章不存在'}
          </h3>
          <button
            onClick={() => navigate('/')}
            className="mt-4 px-4 py-2 bg-primary text-white rounded hover:bg-primary/90"
          >
            返回首页
          </button>
        </div>
      </div>
    );
  }

  if (requiresPassword) {
    return (
      <PostPasswordForm
        post={post}
        passwordInput={passwordInput}
        onPasswordInputChange={setPasswordInput}
        onSubmit={handleVerifyPassword}
        passwordVerifying={passwordVerifying}
        passwordError={passwordError}
      />
    );
  }

  return (
    <>
      <ReadingProgress />
      <ImageLightbox />
      <SEO
        title={post.title}
        description={post.summary || post.content?.substring(0, 200)}
        keywords={post.tags?.map((t: any) => t.name).join(', ')}
        image={post.coverImage}
        type="article"
        author={post.authorName || post.author?.displayName}
        publishedTime={post.publishedAt}
        modifiedTime={post.updatedAt}
      />
      <div className="max-w-6xl mx-auto px-4 py-10 sm:py-12">
        <Breadcrumbs
          className="mb-6"
          items={[
            ...(post.categoryName
              ? [{ label: post.categoryName, to: post.categorySlug ? `/categories/${post.categorySlug}` : undefined }]
              : []),
            { label: post.title },
          ]}
        />
        <article>
          {resumePct !== null && (
            <div className="mb-6 flex items-center justify-between gap-3 px-4 py-2.5 rounded-lg bg-primary/10 border border-primary/20 text-sm">
              <span className="text-foreground">
                上次阅读至 <strong className="text-primary">{resumePct}%</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleResumeReading}
                  className="px-3 py-1 rounded bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition-opacity"
                >
                  继续阅读
                </button>
                <button
                  type="button"
                  onClick={() => setResumePct(null)}
                  className="text-xs text-muted-foreground hover:text-foreground"
                  aria-label="关闭续读提示"
                >
                  忽略
                </button>
              </div>
            </div>
          )}
          <PostHeader
            post={post}
            isAuthenticated={isAuthenticated}
            user={user}
            onPrivateMessage={() =>
              navigate(
                `/messages/new?recipientId=${post.authorId}&recipientName=${encodeURIComponent(
                  post.author?.displayName || post.authorName || ''
                )}`
              )
            }
          />

          <PostContent post={post} />

          <PostActionsBar
            post={post}
            user={user}
            isLikeEnabled={isLikeEnabled}
            isCommentsEnabled={isCommentsEnabled}
            isShareEnabled={isShareEnabled}
            liking={liking}
            favoriting={favoriting}
            onLike={handleLike}
            onFavorite={handleFavorite}
            onEdit={() => navigate(`/admin?edit=${post.id}`)}
          />
        </article>

        <PostNavigation adjacentPosts={adjacentPosts} />

        <RecommendedPosts posts={recommendedPosts} />

        {isCommentsEnabled && (
          <CommentSection
            post={post}
            isAuthenticated={isAuthenticated}
            commentsApi={commentsApi}
            onLogin={() => navigate('/login?redirect=' + encodeURIComponent(window.location.pathname))}
          />
        )}
      </div>
    </>
  );
}