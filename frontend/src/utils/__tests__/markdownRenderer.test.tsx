/**
 * markdownRenderer — 目录生成、外链安全属性、代码复制反馈测试
 *
 * 契约：
 * - 外链必须 target=_blank + rel=noopener noreferrer（防 tabnabbing）；
 * - 复制按钮失败/成功都要有可见反馈，不能无提示；
 * - 目录 id 生成支持中文标题（文章内锚点依赖它）。
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  generateToc,
  LinkComponent,
  CodeComponent,
} from '../markdownRenderer';

const Link = LinkComponent as any;
const Code = CodeComponent as any;

describe('generateToc', () => {
  it('按标题层级生成目录，中文标题保留并可作锚点', () => {
    const toc = generateToc('# 标题一\n\n正文\n\n## Hello World\n\n### 三级 标题');

    expect(toc).toEqual([
      { level: 1, text: '标题一', id: '标题一' },
      { level: 2, text: 'Hello World', id: 'hello-world' },
      { level: 3, text: '三级 标题', id: '三级-标题' },
    ]);
  });
});

describe('LinkComponent', () => {
  it('外链新开标签页且带 noopener noreferrer', () => {
    render(<Link href="https://example.com">外链</Link>);

    const link = screen.getByText('外链').closest('a')!;
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('站内链接不新开标签页', () => {
    render(<Link href="/posts/hello">站内</Link>);

    const link = screen.getByText('站内').closest('a')!;
    expect(link).not.toHaveAttribute('target');
  });
});

describe('CodeComponent 复制反馈', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('复制成功后按钮切换为「已复制」', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <Code inline={false} className="language-ts" node={null as any}>
        const a = 1;
      </Code>
    );

    fireEvent.click(screen.getByRole('button', { name: '复制代码' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();
    });
    expect(writeText).toHaveBeenCalledWith('const a = 1;');
  });
});
