/**
 * Toast — 展示、无障碍语义与自动消失测试
 *
 * 契约：toast 必须带 role="alert"（屏幕阅读器播报），
 * 且在 duration 到期后自动移除，不能永久留在页面上。
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ToastProvider, useToast } from '../Toast';

function Demo({ message = '保存成功' }: { message?: string }) {
  const { showSuccess } = useToast();
  return <button onClick={() => showSuccess(message)}>触发</button>;
}

describe('Toast', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('showSuccess 渲染带 role=alert 的提示', () => {
    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>
    );

    fireEvent.click(screen.getByText('触发'));

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('保存成功');
  });

  it('duration 到期后自动移除', () => {
    vi.useFakeTimers();

    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>
    );

    fireEvent.click(screen.getByText('触发'));
    expect(screen.getByRole('alert')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(3000);
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('点击关闭按钮后移除', () => {
    vi.useFakeTimers();

    render(
      <ToastProvider>
        <Demo />
      </ToastProvider>
    );

    fireEvent.click(screen.getByText('触发'));
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('useToast 在 Provider 外使用时抛错（防止静默丢提示）', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => render(<Demo />)).toThrow('useToast must be used within ToastProvider');

    consoleError.mockRestore();
  });
});
