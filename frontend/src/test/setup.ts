/**
 * 前端测试全局初始化。
 *
 * - 注入 jest-dom 断言（toBeInTheDocument / toHaveTextContent 等）
 * - 每个用例后卸载组件，避免 DOM 与定时器状态串到下一个用例
 */

import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
});
