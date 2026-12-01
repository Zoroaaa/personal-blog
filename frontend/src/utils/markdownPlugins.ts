/**
 * 共享 markdown 高亮插件（按语言按需加载）
 *
 * 为什么不再静态 import 全部语法包：旧实现把 15 个 highlight.js 语法包
 * （合计约 63KB raw / 17KB gzip）静态打包进 markdown 渲染共享 chunk，
 * 于是每篇文章不管有没有代码块都要下发。改为按 fence 声明的语言动态 import 后：
 * - 没有代码块的文章完全不加载语法包；
 * - 有代码块时只加载用到的 1-2 种语言。
 *
 * 约束：react-markdown 默认走同步渲染（runSync），rehype 插件里不能 await import。
 * 因此由组件先调用 ensureHighlightLanguages(markdown) 触发加载，加载完成后重渲染；
 * 未注册的语言按纯 <code> 渲染（可接受降级，不阻塞文章可读性）。
 */
import { createLowlight } from 'lowlight';

const lowlight = createLowlight();

type LanguageModule = { default: any };
type LanguageLoader = () => Promise<LanguageModule>;

/**
 * 语言名 → 动态 import。key 必须是 highlight.js 的规范语言名（不是别名），
 * 别名统一在 ALIASES 里映射，避免同一语法包被打包成两个 chunk。
 */
const LANGUAGE_LOADERS: Record<string, LanguageLoader> = {
  javascript: () => import('highlight.js/lib/languages/javascript'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  python: () => import('highlight.js/lib/languages/python'),
  bash: () => import('highlight.js/lib/languages/bash'),
  json: () => import('highlight.js/lib/languages/json'),
  css: () => import('highlight.js/lib/languages/css'),
  xml: () => import('highlight.js/lib/languages/xml'),
  sql: () => import('highlight.js/lib/languages/sql'),
  java: () => import('highlight.js/lib/languages/java'),
  go: () => import('highlight.js/lib/languages/go'),
  rust: () => import('highlight.js/lib/languages/rust'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
};

/** 常见别名 → 规范语言名（markdown fence 里用户写 js/ts/sh/html 的概率很高） */
const ALIASES: Record<string, string> = {
  js: 'javascript',
  ts: 'typescript',
  py: 'python',
  sh: 'bash',
  shell: 'bash',
  html: 'xml',
  golang: 'go',
  rs: 'rust',
  yml: 'yaml',
  md: 'markdown',
};

/** 已注册到 lowlight 的规范语言名 */
const loadedLanguages = new Set<string>();
/** 进行中的加载，避免同一语言并发重复 import */
const pendingLanguages = new Map<string, Promise<boolean>>();

export function canonicalLanguage(language: string): string {
  const key = language.trim().toLowerCase();
  return ALIASES[key] ?? key;
}

function getLoader(canonical: string): LanguageLoader | undefined {
  return LANGUAGE_LOADERS[canonical];
}

/** 该语言是否有对应的语法包（没有的语言直接按纯文本渲染，不发起请求） */
export function isLanguageSupported(language: string): boolean {
  return Boolean(getLoader(canonicalLanguage(language)));
}

/**
 * 注册单个语言；返回是否「本次真正加载了」。
 * 加载失败只降级为不高亮，不向调用方抛错（不能因为一个语法包 404 让整篇文章渲染失败）。
 */
function loadLanguage(canonical: string, loader: LanguageLoader): Promise<boolean> {
  if (loadedLanguages.has(canonical)) return Promise.resolve(false);

  const pending = pendingLanguages.get(canonical);
  if (pending) return pending;

  const promise = loader()
    .then((mod) => {
      lowlight.register(canonical, (mod as LanguageModule).default ?? mod);
      // 一次性把该语言的别名都注册上，highlight('ts') 与 highlight('typescript') 等价
      const aliases = Object.keys(ALIASES).filter((alias) => ALIASES[alias] === canonical);
      if (aliases.length > 0) {
        lowlight.registerAlias(canonical, aliases);
      }
      loadedLanguages.add(canonical);
      return true;
    })
    .catch(() => false)
    .finally(() => {
      pendingLanguages.delete(canonical);
    });

  pendingLanguages.set(canonical, promise);
  return promise;
}

/**
 * 从 markdown 中提取 fenced code block 的语言（```lang / ~~~lang）。
 * 只返回本模块支持的语言，调用方据此决定是否需要重渲染。
 */
export function extractCodeLanguages(markdown: string): string[] {
  const languages = new Set<string>();
  // 只允许行内空白：用 \s 会跨过换行，把无语言的 ``` 的下一行首词误当成语言
  const fenceRegex = /^ {0,3}(?:`{3,}|~{3,})[ \t]*([\w#+.-]+)/gm;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(markdown)) !== null) {
    const raw = match[1];
    const canonical = canonicalLanguage(raw);
    if (getLoader(canonical)) {
      languages.add(canonical);
    }
  }

  return [...languages];
}

/**
 * 预加载 markdown 中出现的所有代码语言。
 * 返回是否发生了新的加载——组件据此决定要不要重渲染（已加载过则不必）。
 */
export function ensureHighlightLanguages(markdown: string): Promise<boolean> {
  const languages = extractCodeLanguages(markdown);
  if (languages.length === 0) return Promise.resolve(false);

  return Promise.all(
    languages.map((language) => {
      const loader = getLoader(language);
      return loader ? loadLanguage(language, loader) : Promise.resolve(false);
    })
  ).then((results) => results.some(Boolean));
}

/** 递归收集 hast 节点纯文本（code 元素的子树） */
function toPlainText(node: any): string {
  if (node.type === 'text') return node.value || '';
  if (Array.isArray(node.children)) {
    return node.children.map(toPlainText).join('');
  }
  return '';
}

/**
 * rehype 插件（attacher 形态）：unified 会先调用本函数（无参），
 * 再用其返回的 transformer 处理语法树。直接把 transformer 放进 rehypePlugins
 * 会让 tree 为 undefined 而崩溃（文章页 ErrorBoundary 报错的根因）。
 * 命中 pre>code 且语言已加载时用 lowlight 高亮，其余原样保留。
 * 高亮异常不阻塞渲染，降级为纯代码块。
 */
export function rehypeHighlightPlugin() {
  return (tree: any): void => {
    walk(tree);
  };

  function walk(node: any) {
    if (node.type === 'element' && node.tagName === 'pre' && Array.isArray(node.children)) {
      const code = node.children.find(
        (c: any) => c.type === 'element' && c.tagName === 'code'
      );
      if (code) {
        const classNames: string[] = Array.isArray(code.properties?.className)
          ? code.properties.className
          : [];
        const langClass = classNames.find((c) => String(c).startsWith('language-'));
        const lang = langClass
          ? canonicalLanguage(String(langClass).slice('language-'.length))
          : '';
        // 只对已注册语言高亮：语言包按需加载，首次渲染时未就绪就按纯代码块展示
        if (lang && lowlight.registered(lang)) {
          try {
            const result = lowlight.highlight(lang, toPlainText(code));
            code.children = result.children as any;
            code.properties = { ...code.properties, className: ['hljs', `language-${lang}`] };
          } catch {
            // 高亮失败时保留原内容，文章可读性优先
          }
        }
        return;
      }
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  }
}
