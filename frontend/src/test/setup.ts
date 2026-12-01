/**
 * 前端测试全局初始化。
 *
 * - 注入 jest-dom 断言（toBeInTheDocument / toHaveTextContent 等）
 * - 每个用例后卸载组件，避免 DOM 与定时器状态串到下一个用例
 */

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// jsdom 不实现 matchMedia，而 themeStore 在模块初始化时会监听系统主题变化，
// 不补这个桩会直接 import 失败。默认按亮色处理，需要暗色的用例自行覆盖。
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  cleanup();
});
