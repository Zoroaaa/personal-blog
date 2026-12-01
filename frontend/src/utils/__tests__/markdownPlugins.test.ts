/**
 * markdown 代码语言解析与按需高亮测试
 *
 * 契约：
 * - fence 语言别名要归一化（ts/html/shell 等），否则语法包已注册但匹配不到；
 * - 未支持语言不能发起加载，也不能让渲染报错（降级为纯代码块）；
 * - ensureHighlightLanguages 完成后 rehype 插件必须真的产出 hljs 高亮节点。
 */

import { describe, it, expect } from 'vitest';
import {
  canonicalLanguage,
  extractCodeLanguages,
  isLanguageSupported,
  ensureHighlightLanguages,
  rehypeHighlightPlugin,
} from '../markdownPlugins';

describe('代码语言解析', () => {
  it('提取 fenced code block 语言并归一化别名', () => {
    const markdown = [
      '# 标题',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '',
      '~~~html',
      '<div />',
      '~~~',
      '',
      '```bash',
      'ls -la',
      '```',
    ].join('\n');

    expect(extractCodeLanguages(markdown)).toEqual(['typescript', 'xml', 'bash']);
  });

  it('忽略无语言围栏与未支持语言', () => {
    const markdown = ['```', 'plain', '```', '', '```brainfuck', '+++', '```', '', '```js', '1', '```'].join('\n');

    expect(extractCodeLanguages(markdown)).toEqual(['javascript']);
  });

  it('无语言围栏不会把下一行首词当成语言', () => {
    // 旧正则用 \s* 会跨换行，把 "ts ..." 的首词识别成 typescript
    const markdown = ['```', 'ts is not a fence language here', '```'].join('\n');

    expect(extractCodeLanguages(markdown)).toEqual([]);
  });

  it('别名大小写不敏感', () => {
    expect(canonicalLanguage('JS')).toBe('javascript');
    expect(canonicalLanguage('Shell')).toBe('bash');
    expect(canonicalLanguage('cobol')).toBe('cobol');
    expect(isLanguageSupported('py')).toBe(true);
    expect(isLanguageSupported('cobol')).toBe(false);
  });
});

describe('按需高亮', () => {
  it('预加载语言后 rehype 插件产出 hljs 高亮节点', async () => {
    const loaded = await ensureHighlightLanguages('```ts\nconst answer: number = 42;\n```\n');
    expect(loaded).toBe(true);

    const codeNode: any = {
      type: 'element',
      tagName: 'code',
      properties: { className: ['language-ts'] },
      children: [{ type: 'text', value: 'const answer: number = 42;' }],
    };
    const tree: any = {
      type: 'root',
      children: [{ type: 'element', tagName: 'pre', children: [codeNode] }],
    };

    rehypeHighlightPlugin()(tree);

    expect(codeNode.properties.className).toContain('hljs');
    // lowlight 把代码切成多个 span 节点，纯文本节点被替换即说明高亮生效
    expect(codeNode.children.some((child: any) => child.type === 'element')).toBe(true);
  });
});
