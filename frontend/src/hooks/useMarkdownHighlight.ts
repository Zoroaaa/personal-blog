/**
 * markdown 代码高亮按需加载
 *
 * 语法包改为动态 import 后，首帧渲染时语言尚未注册，代码块会以纯文本出现。
 * 本 hook 在内容变化时预加载 fence 中声明的语言，加载完成后强制重渲染一次，
 * 让 rehypeHighlightPlugin 重新处理语法树。已加载过的语言不会重复触发渲染。
 *
 * 高亮模块（lowlight + highlight.js core）本身也走动态 import：
 * 文章正文不需要等它就能先渲染出来，把 ~25KB gzip 的高亮器移出首屏关键路径。
 */

import { useEffect, useMemo, useRef, useState } from 'react';

/** rehype 插件的 attacher 形态：调用后返回 transformer */
type RehypePlugin = () => (tree: any) => void;

/**
 * 是否存在带语言标记的围栏代码块。
 * 与 markdownPlugins.extractCodeLanguages 的围栏语法保持一致（行内空白，不跨行）；
 * 纯文字文章据此跳过整个高亮模块的下载。
 */
const FENCED_CODE_WITH_LANGUAGE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*[A-Za-z][\w#+.-]*/m;

export function useMarkdownHighlight(content: string) {
  const [plugin, setPlugin] = useState<RehypePlugin | null>(null);
  const [version, setVersion] = useState(0);
  const pluginLoadedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;

    // 纯文字文章没有需要高亮的语言，连高亮模块（~25KB raw）都不下载
    if (!FENCED_CODE_WITH_LANGUAGE.test(content)) {
      return;
    }

    // 动态 import 只发生一次（浏览器模块缓存），首次加载后即复用同一插件引用
    import('../utils/markdownPlugins')
      .then(async (mod) => {
        if (cancelled) return;

        if (!pluginLoadedRef.current) {
          pluginLoadedRef.current = true;
          setPlugin(() => mod.rehypeHighlightPlugin);
        }

        const loaded = await mod.ensureHighlightLanguages(content);
        if (!cancelled && loaded) {
          setVersion((current) => current + 1);
        }
      })
      .catch(() => {
        // 高亮模块失败时保持纯代码块渲染，不影响正文
      });

    return () => {
      cancelled = true;
    };
  }, [content]);

  // version 变化时换一个新的插件数组，触发 ReactMarkdown 重新解析并高亮
  return useMemo(() => (plugin ? [plugin] : []), [plugin, version]);
}
