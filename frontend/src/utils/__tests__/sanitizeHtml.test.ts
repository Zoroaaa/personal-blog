/**
 * sanitizeHtml — XSS 白名单回归测试
 *
 * 这是所有不可信 HTML 的唯一出口：任何脚本/事件属性/危险协议一旦漏过，
 * 就等于在文章渲染链路开了一个 XSS 口子。
 */

import { describe, it, expect } from 'vitest';
import { sanitizeHtml } from '../sanitizeHtml';

describe('sanitizeHtml', () => {
  it('移除 script 标签但保留安全富文本', () => {
    const result = sanitizeHtml('<script>alert(1)</script><p><strong>正文</strong></p>');
    expect(result).not.toContain('<script');
    expect(result).toContain('<strong>正文</strong>');
  });

  it('移除 on* 事件属性', () => {
    const result = sanitizeHtml('<img src="https://cdn.example.com/a.png" onerror="alert(1)">');
    expect(result).not.toContain('onerror');
    expect(result).toContain('https://cdn.example.com/a.png');
  });

  it('移除 javascript: 危险协议', () => {
    const result = sanitizeHtml('<a href="javascript:alert(1)">点我</a>');
    expect(result).not.toContain('javascript:');
  });

  it('移除不在白名单内的标签（iframe/style）', () => {
    const result = sanitizeHtml('<iframe src="https://evil.example.com"></iframe><style>body{}</style><p>ok</p>');
    expect(result).not.toContain('<iframe');
    expect(result).not.toContain('<style');
    expect(result).toContain('<p>ok</p>');
  });

  it('空输入返回空字符串', () => {
    expect(sanitizeHtml('')).toBe('');
  });
});
