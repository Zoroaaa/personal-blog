/**
 * Markdown 实时预览组件
 * 
 * 功能：
 * - 实时渲染 Markdown
 * - GitHub 风格样式
 * - 代码高亮
 * - 目录生成
 * - 支持 GFM 语法
 * 
 * @author 博客系统
 * @version 1.0.0
 * @created 2024-01-01
 */

import { useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useMarkdownHighlight } from '../hooks/useMarkdownHighlight';
import { getMarkdownComponents, generateToc } from '../utils/markdownRenderer';
import 'highlight.js/styles/github-dark.css';

interface MarkdownPreviewProps {
  content: string;
  className?: string;
  showToc?: boolean;
}

export function MarkdownPreview({ content, className = '', showToc = false }: MarkdownPreviewProps) {
  const components = useMemo(() => getMarkdownComponents(), []);
  const toc = useMemo(() => generateToc(content), [content]);
  // 编辑器预览同样按需加载语法包，避免预览与正文两套渲染行为
  const rehypePlugins = useMarkdownHighlight(content);

  return (
    <div className={`flex gap-6 ${className}`}>
      {/* 目录侧边栏 */}
      {showToc && toc.length > 0 && (
        <aside className="hidden lg:block w-64 flex-shrink-0">
          <div className="sticky top-20">
            <h4 className="text-sm font-semibold text-foreground mb-3 uppercase tracking-wider">
              目录
            </h4>
            <nav className="space-y-1 max-h-[calc(100vh-200px)] overflow-y-auto">
              {toc.map((item, index) => (
                <a
                  key={index}
                  href={`#${item.id}`}
                  className={`block text-sm text-muted-foreground hover:text-primary dark:hover:text-primary transition-colors ${
                    item.level === 1 ? 'font-medium' : ''
                  }`}
                  style={{ paddingLeft: `${(item.level - 1) * 12}px` }}
                >
                  {item.text}
                </a>
              ))}
            </nav>
          </div>
        </aside>
      )}

      {/* 内容区域 */}
      <div className="flex-1 min-w-0">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={rehypePlugins}
          components={components}
          className="markdown-body"
        >
          {content}
        </ReactMarkdown>
      </div>
    </div>
  );
}

/**
 * 简单的 Markdown 预览（无目录）
 */
export function SimpleMarkdownPreview({ content, className = '' }: Omit<MarkdownPreviewProps, 'showToc'>) {
  const components = useMemo(() => getMarkdownComponents(), []);
  const rehypePlugins = useMarkdownHighlight(content);

  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={rehypePlugins}
      components={components}
      className={className}
    >
      {content}
    </ReactMarkdown>
  );
}

/**
 * 分屏预览组件
 */
interface SplitPreviewProps {
  content: string;
  isVisible: boolean;
  scrollContainerRef?: React.RefObject<HTMLDivElement>;
}

export function SplitPreview({ content, isVisible, scrollContainerRef }: SplitPreviewProps) {
  // Hook 必须在任何 early return 之前调用，否则切换可见性会改变 Hook 顺序导致崩溃
  const components = useMemo(() => getMarkdownComponents(), []);
  const rehypePlugins = useMarkdownHighlight(content);

  if (!isVisible) return null;

  return (
    <div ref={scrollContainerRef} className="h-full overflow-auto bg-card rounded-lg border border-border p-6">
      {/* 样式来自 src/styles/markdown.css；prose 类无 typography 插件支撑，是无效类 */}
      <div className="max-w-none">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={rehypePlugins}
          components={components}
        >
          {content}
        </ReactMarkdown>
      </div>
    </div>
  );
}
