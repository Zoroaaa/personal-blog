/**
 * 定时发布设置
 *
 * 只对已保存的草稿显示：定时发布作用在服务端已保存的内容上，
 * 因此这里只负责「设置/取消定时」，不触发保存。编辑内容后请先保存再定时。
 * 状态或权限不满足时静默隐藏（GET /posts/:id/schedule 失败也不打扰用户）。
 */

import { useEffect, useState } from 'react';
import { api } from '../../utils/api';
import { useToast } from '../Toast';

interface SchedulePublishProps {
  postId?: number;
  status: 'draft' | 'published' | 'archived';
}

function formatLocal(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN');
}

export function SchedulePublish({ postId, status }: SchedulePublishProps) {
  const { showSuccess, showError } = useToast();
  const [scheduledAt, setScheduledAt] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);

  const visible = Boolean(postId) && status === 'draft';

  useEffect(() => {
    if (!postId || status !== 'draft') return;

    let cancelled = false;
    api.getPostSchedule(postId)
      .then((res) => {
        if (!cancelled && res.success && res.data) {
          setScheduledAt(res.data.scheduledPublishAt ?? null);
        }
      })
      .catch(() => {
        // 无权限或网络失败时保持「未定时」展示，不额外弹错
      });

    return () => {
      cancelled = true;
    };
  }, [postId, status]);

  if (!visible) return null;

  const handleSchedule = async () => {
    const when = new Date(input);
    if (!input || Number.isNaN(when.getTime())) {
      showError('请选择有效的定时发布时间');
      return;
    }
    if (when.getTime() < Date.now() + 60 * 1000) {
      showError('定时发布时间至少要晚于当前时间 1 分钟');
      return;
    }

    try {
      setLoading(true);
      const res = await api.setPostSchedule(postId!, when.toISOString());
      const saved = res.data?.scheduledPublishAt ?? when.toISOString();
      setScheduledAt(saved);
      setInput('');
      showSuccess(`已定时发布于 ${formatLocal(saved)}`);
    } catch (err: any) {
      showError(err?.message || '设置定时发布失败');
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = async () => {
    try {
      setLoading(true);
      await api.cancelPostSchedule(postId!);
      setScheduledAt(null);
      showSuccess('已取消定时发布');
    } catch (err: any) {
      showError(err?.message || '取消定时发布失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-background dark:bg-muted/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-foreground">定时发布</p>
          <p className="text-xs text-muted-foreground mt-1">
            到点后由系统自动发布，内容以最近一次保存为准；仅草稿可设置。
          </p>
        </div>

        {scheduledAt ? (
          <div className="flex items-center gap-3">
            <span className="text-sm text-foreground">
              已定时：{formatLocal(scheduledAt)}
            </span>
            <button
              type="button"
              onClick={handleCancel}
              disabled={loading}
              className="px-3 py-1.5 text-sm border border-border rounded-lg text-foreground hover:bg-muted transition-colors disabled:opacity-50"
            >
              取消定时
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="datetime-local"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label="定时发布时间"
              className="px-3 py-1.5 text-sm border border-border rounded-lg bg-background text-foreground"
            />
            <button
              type="button"
              onClick={handleSchedule}
              disabled={loading || !input}
              className="px-3 py-1.5 text-sm bg-primary text-primary-foreground rounded-lg hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {loading ? '设置中...' : '定时发布'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
