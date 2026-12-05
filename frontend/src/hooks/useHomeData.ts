/**
 * 首页数据 hook
 *
 * 负责：首屏聚合加载（文章列表 + 分类 + 专栏 + 标签 + 热门）、
 * 筛选/翻页时的列表刷新，以及过滤状态的 URL 同步与切换逻辑。
 * UI 渲染由 pages/HomePage.tsx 编排、components/home/ 子组件承担。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../utils/api';
import {
  transformPostList,
  transformCategoryList,
  transformColumnList,
  transformTagList,
} from '../utils/apiTransformer';
import { useSiteConfig } from './useSiteConfig';
import { getUserErrorMessage } from '../utils/errorMessages';
import type { Category, Column, PostListItem, Tag } from '../types';

export function useHomeData() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { config, isReady } = useSiteConfig();

  // 文章列表与筛选元数据
  const [posts, setPosts] = useState<PostListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // 辅助数据降级提示：聚合接口部分失败时给一次 toast，文章流照常展示
  const [metaError, setMetaError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  // 首屏聚合是否成功过：决定错误态重试时跑聚合还是只刷列表
  const homeLoadedRef = useRef(false);
  const postsAbortRef = useRef<AbortController | null>(null);
  const homeAbortRef = useRef<AbortController | null>(null);

  const postsPerPage = config.posts_per_page || 10;

  // 分类、专栏和标签状态
  const [categories, setCategories] = useState<Category[]>([]);
  const [columns, setColumns] = useState<Column[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [columnsLoading, setColumnsLoading] = useState(true);
  const [tagsLoading, setTagsLoading] = useState(true);

  // 热门文章状态
  const [hotPosts, setHotPosts] = useState<PostListItem[]>([]);

  // 过滤状态
  const [selectedCategory, setSelectedCategory] = useState<string | null>(
    searchParams.get('category')
  );
  const [selectedColumn, setSelectedColumn] = useState<string | null>(
    searchParams.get('column')
  );
  const [selectedTag, setSelectedTag] = useState<string | null>(
    searchParams.get('tag')
  );

  // 排序状态：URL 参数 sort 是唯一来源，切换排序后页码归 1。
  // 服务端仅接受白名单内的字段，这里限定为三个用户可感知的维度。
  const [sortBy, setSortBy] = useState<'published_at' | 'view_count' | 'like_count'>(() => {
    const value = searchParams.get('sort');
    return value === 'view_count' || value === 'like_count' ? value : 'published_at';
  });

  /** 列表类请求的公共 query（/posts 与 /home 共用同一套筛选语义） */
  const buildListParams = useCallback((): Record<string, string> => {
    const params: Record<string, string> = {
      page: page.toString(),
      limit: postsPerPage.toString(),
    };

    if (selectedCategory) params.category = selectedCategory;
    if (selectedColumn) params.column = selectedColumn;
    if (selectedTag) params.tag = selectedTag;
    params.sortBy = sortBy;

    return params;
  }, [page, postsPerPage, selectedCategory, selectedColumn, selectedTag, sortBy]);

  const loadPosts = useCallback(async () => {
    postsAbortRef.current?.abort();
    const controller = new AbortController();
    postsAbortRef.current = controller;

    try {
      setLoading(true);
      setError(null);

      const response = await api.getPosts(buildListParams(), controller.signal);

      if (response.success && response.data) {
        const transformedPosts = transformPostList(response.data.posts || []);
        setPosts(transformedPosts);

        if (response.data.pagination) {
          setTotalPages(response.data.pagination.totalPages);
        }
      } else {
        throw new Error(response.error || '获取文章列表失败');
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Failed to load posts:', error);
      setError(getUserErrorMessage(error, '加载文章列表失败，请稍后重试'));
    } finally {
      if (postsAbortRef.current === controller) {
        setLoading(false);
      }
    }
  }, [buildListParams]);

  /**
   * 首屏聚合加载：文章列表 + 分类 + 专栏 + 标签 + 热门一次返回。
   * 原先挂载即发 6 个请求（含 config），现在只发 config + home 两个。
   * 降级：辅助数据失败时后端返回空数组 + degraded 标记，这里只提示一次，
   * 文章流与筛选交互不受影响；只有文章列表失败才进入整页错误态。
   */
  const loadHome = useCallback(async () => {
    homeAbortRef.current?.abort();
    const controller = new AbortController();
    homeAbortRef.current = controller;

    try {
      setLoading(true);
      setError(null);
      setMetaError(null);
      setCategoriesLoading(true);
      setColumnsLoading(true);
      setTagsLoading(true);

      const response = await api.getHome(buildListParams(), controller.signal);

      if (response.success && response.data) {
        setPosts(transformPostList(response.data.posts || []));
        setTotalPages(response.data.pagination?.totalPages ?? 1);
        setCategories(transformCategoryList(response.data.categories || []));
        setColumns(transformColumnList(response.data.columns || []));
        setTags(transformTagList(response.data.tags || []));
        setHotPosts(transformPostList(response.data.hotPosts || []));

        if (response.data.degraded && response.data.degraded.length > 0) {
          setMetaError('部分筛选数据加载失败，筛选栏可能不完整，请稍后刷新重试');
        }

        homeLoadedRef.current = true;
      } else {
        throw new Error(response.error || '获取首页数据失败');
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      console.error('Failed to load home data:', error);
      setError(getUserErrorMessage(error, '加载首页数据失败，请稍后重试'));
    } finally {
      if (homeAbortRef.current === controller) {
        setLoading(false);
        setCategoriesLoading(false);
        setColumnsLoading(false);
        setTagsLoading(false);
      }
    }
  }, [buildListParams]);

  /** 错误态重试：首屏没拿到数据时重跑聚合，已加载过则只刷新列表 */
  const reload = useCallback(() => {
    if (homeLoadedRef.current) {
      loadPosts();
    } else {
      loadHome();
    }
  }, [loadHome, loadPosts]);

  // 首屏只跑一次聚合；后续筛选/翻页由 loadPosts 驱动（分类/标签等元数据低频变化，不重复拉取）
  useEffect(() => {
    if (!isReady) return;
    loadHome();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReady]);

  useEffect(() => {
    if (!isReady || !homeLoadedRef.current) return;
    loadPosts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, selectedCategory, selectedColumn, selectedTag, sortBy, postsPerPage]);

  // 同步 URL 参数
  useEffect(() => {
    const params: Record<string, string> = {};
    if (selectedCategory) params.category = selectedCategory;
    if (selectedColumn) params.column = selectedColumn;
    if (selectedTag) params.tag = selectedTag;
    // 默认排序不写进 URL，保持分享链接简洁
    if (sortBy !== 'published_at') params.sort = sortBy;
    setSearchParams(params);
  }, [selectedCategory, selectedColumn, selectedTag, sortBy, setSearchParams]);

  // 处理分类点击（过滤模式）
  const handleCategoryClick = useCallback(
    (slug: string) => {
      if (selectedCategory === slug) {
        setSelectedCategory(null);
      } else {
        setSelectedCategory(slug);
        setSelectedColumn(null);
        setSelectedTag(null);
      }
      setPage(1);
    },
    [selectedCategory]
  );

  // 处理专栏点击（过滤模式）
  const handleColumnClick = useCallback(
    (slug: string) => {
      if (selectedColumn === slug) {
        setSelectedColumn(null);
      } else {
        setSelectedColumn(slug);
        setSelectedCategory(null);
        setSelectedTag(null);
      }
      setPage(1);
    },
    [selectedColumn]
  );

  // 处理标签点击（过滤模式）
  const handleTagClick = useCallback(
    (slug: string) => {
      if (selectedTag === slug) {
        setSelectedTag(null);
      } else {
        setSelectedTag(slug);
        setSelectedCategory(null);
        setSelectedColumn(null);
      }
      setPage(1);
    },
    [selectedTag]
  );

  // 清除所有过滤
  const clearFilters = useCallback(() => {
    setSelectedCategory(null);
    setSelectedColumn(null);
    setSelectedTag(null);
    setPage(1);
  }, []);

  const hasFilters = Boolean(selectedCategory || selectedColumn || selectedTag);

  const handleSortChange = useCallback((value: 'published_at' | 'view_count' | 'like_count') => {
    setSortBy(value);
    setPage(1);
  }, []);

  return {
    posts,
    loading,
    error,
    metaError,
    page,
    setPage,
    totalPages,
    postsPerPage,
    loadPosts,
    reload,
    categories,
    columns,
    tags,
    categoriesLoading,
    columnsLoading,
    tagsLoading,
    hotPosts,
    selectedCategory,
    selectedColumn,
    selectedTag,
    handleCategoryClick,
    handleColumnClick,
    handleTagClick,
    clearFilters,
    hasFilters,
    sortBy,
    handleSortChange,
  };
}
