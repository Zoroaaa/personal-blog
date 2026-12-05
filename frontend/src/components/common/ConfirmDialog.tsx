/**
 * 统一的非阻塞确认弹窗（替代浏览器原生 window.confirm）
 *
 * 用法：
 *   const confirm = useConfirm();
 *   const ok = await confirm({ title: '删除文章', message: '确定删除？', danger: true });
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

type ConfirmFn = (options: ConfirmOptions | string) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((value: boolean) => void) | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);

  const confirm = useCallback<ConfirmFn>((input) => {
    const normalized: ConfirmOptions = typeof input === 'string' ? { message: input } : input;
    setOptions(normalized);
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  const close = useCallback((result: boolean) => {
    resolverRef.current?.(result);
    resolverRef.current = null;
    setOptions(null);
  }, []);

  useEffect(() => {
    if (!options) return;
    cancelBtnRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [options, close]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {options && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-foreground/50 backdrop-blur-xs p-4"
          onClick={() => close(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
        >
          <div
            className="w-full max-w-sm bg-card border border-border rounded-xl shadow-xl p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="confirm-dialog-title" className="text-base font-semibold text-foreground mb-2">
              {options.title || '请确认操作'}
            </h3>
            <p className="text-sm text-muted-foreground mb-5 leading-relaxed">
              {options.message}
            </p>
            <div className="flex items-center justify-end gap-2.5">
              <button
                ref={cancelBtnRef}
                type="button"
                onClick={() => close(false)}
                className="px-4 py-2 text-sm rounded-lg border border-border bg-card text-foreground hover:bg-muted transition-colors"
              >
                {options.cancelText || '取消'}
              </button>
              <button
                type="button"
                onClick={() => close(true)}
                className={`px-4 py-2 text-sm rounded-lg font-medium transition-opacity hover:opacity-90 ${
                  options.danger
                    ? 'bg-destructive text-destructive-foreground'
                    : 'bg-primary text-primary-foreground'
                }`}
              >
                {options.confirmText || '确认'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

export function useConfirm(): ConfirmFn {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    return async (input) => {
      const msg = typeof input === 'string' ? input : input.message;
      return window.confirm(msg);
    };
  }
  return ctx;
}
