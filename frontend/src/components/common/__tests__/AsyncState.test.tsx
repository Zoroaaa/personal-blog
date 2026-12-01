/**
 * AsyncState 三态组件 — 渲染与动作回调测试
 *
 * 契约：每种状态都必须给用户「下一步」（重试 / 行动按钮），
 * 这是 v1 里「加载失败只有一片空白」的修复点，不能被改回纯展示。
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LoadingState, ErrorState, EmptyState } from '../AsyncState';

describe('AsyncState', () => {
  it('LoadingState 展示自定义文案', () => {
    render(<LoadingState message="正在加载文章..." />);
    expect(screen.getByText('正在加载文章...')).toBeInTheDocument();
  });

  it('ErrorState 展示原因并触发重试', () => {
    const onRetry = vi.fn();
    render(<ErrorState message="网络开小差了" onRetry={onRetry} />);

    expect(screen.getByText('网络开小差了')).toBeInTheDocument();
    fireEvent.click(screen.getByText('重试'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('EmptyState 展示标题/说明并触发行动按钮', () => {
    const onAction = vi.fn();
    render(
      <EmptyState
        title="暂无文章"
        description="换个筛选条件试试"
        actionLabel="清除筛选"
        onAction={onAction}
      />
    );

    expect(screen.getByText('暂无文章')).toBeInTheDocument();
    expect(screen.getByText('换个筛选条件试试')).toBeInTheDocument();
    fireEvent.click(screen.getByText('清除筛选'));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('EmptyState 未给 actionLabel 时不渲染按钮', () => {
    render(<EmptyState title="空" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
