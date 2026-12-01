/**
 * 主色 token 契约
 *
 * 背景：--primary-rgb 曾写成逗号分隔（59, 130, 246），而 tailwind 的 primary
 * token 是 `rgb(var(--primary-rgb) / <alpha-value>)`。逗号格式会让
 * `hover:bg-primary/90`、`disabled:bg-primary/60` 这类透明度变体在计算期非法，
 * 浏览器把 background-color 回退成 transparent——按钮一 hover / 一禁用就“白掉”。
 * 这里锁住两件事：通道格式必须是空格分隔；样式表不得再回退到旧 rgba 语法。
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { useThemeStore } from '../themeStore';

describe('primary 主题 token', () => {
  it('--primary-rgb 使用空格分隔通道，兼容 rgb(var() / alpha)', () => {
    useThemeStore.getState().setPrimaryColor('#3B82F6');

    expect(document.documentElement.style.getPropertyValue('--primary-rgb')).toBe('59 130 246');
  });

  it('样式表不再使用 rgba(var(--primary-rgb), x) 旧语法', () => {
    const stylesheets = ['../../index.css', '../../styles/markdown.css'].map((path) =>
      readFileSync(new URL(path, import.meta.url), 'utf8')
    );

    for (const css of stylesheets) {
      expect(css).not.toContain('rgba(var(--primary-rgb)');
    }
  });
});
