/**
 * 私信未读数 hook
 *
 * 轮询统一交给 utils/unreadPolling 的单一定时器（与通知未读共用一个 tick）；
 * 多个组件同时使用本 hook 时，网络请求按 single-flight 合并，只有一次真正打到后端，
 * 状态变化才写入 localStorage / 派发事件，避免每 30s 无谓重渲染。
 */

import { useState, useEffect, useCallback } from 'react';
import { api } from '../utils/api';
import { registerUnreadPollingTask } from '../utils/unreadPolling';

const MESSAGE_UNREAD_STORAGE_KEY = 'message_unread_count';

function readStoredCount(): number {
  const stored = localStorage.getItem(MESSAGE_UNREAD_STORAGE_KEY);
  return stored ? parseInt(stored, 10) || 0 : 0;
}

// single-flight：Header 与 ThreadPage 可能同时订阅，一个 tick 只发一次请求
let unreadRequest: Promise<number | null> | null = null;

function requestMessageUnreadCount(): Promise<number | null> {
  if (!unreadRequest) {
    unreadRequest = api.get<{ count: number }>('/messages/unread/count')
      .then((response) => response.data?.count ?? 0)
      .catch((error) => {
        console.error('Failed to fetch message unread count:', error);
        return null;
      })
      .finally(() => {
        unreadRequest = null;
      });
  }

  return unreadRequest;
}

export function useMessageUnread(isAuthenticated: boolean = true) {
  const [unreadCount, setUnreadCount] = useState<number>(readStoredCount);

  const fetchUnreadCount = useCallback(async () => {
    if (!isAuthenticated) {
      return;
    }

    const count = await requestMessageUnreadCount();
    if (count === null) {
      return;
    }

    // 只有数字变化才写缓存并通知其它实例，避免每 30s 触发整棵 Header 重渲染
    if (readStoredCount() !== count) {
      localStorage.setItem(MESSAGE_UNREAD_STORAGE_KEY, String(count));
      window.dispatchEvent(new CustomEvent('messageUnreadUpdated', { detail: { count } }));
    }

    setUnreadCount((prev) => (prev === count ? prev : count));
  }, [isAuthenticated]);

  const refresh = useCallback(() => {
    fetchUnreadCount();
  }, [fetchUnreadCount]);

  const decrement = useCallback((amount: number = 1) => {
    setUnreadCount(prev => {
      const newCount = Math.max(0, prev - amount);
      localStorage.setItem(MESSAGE_UNREAD_STORAGE_KEY, String(newCount));
      return newCount;
    });
  }, []);

  const clear = useCallback(() => {
    setUnreadCount(0);
    localStorage.setItem(MESSAGE_UNREAD_STORAGE_KEY, '0');
  }, []);

  useEffect(() => {
    if (!isAuthenticated) {
      return;
    }

    // 注册即拉取一次，之后由合并后的单一轮询驱动
    const unregisterPolling = registerUnreadPollingTask(fetchUnreadCount);

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === MESSAGE_UNREAD_STORAGE_KEY && e.newValue !== null) {
        setUnreadCount(parseInt(e.newValue, 10) || 0);
      }
    };

    const handleCustomEvent = (e: CustomEvent<{ count: number }>) => {
      setUnreadCount(e.detail.count);
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('messageUnreadUpdated', handleCustomEvent as EventListener);

    return () => {
      unregisterPolling();
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('messageUnreadUpdated', handleCustomEvent as EventListener);
    };
  }, [fetchUnreadCount, isAuthenticated]);

  return {
    unreadCount,
    refresh,
    decrement,
    clear,
    setUnreadCount
  };
}
