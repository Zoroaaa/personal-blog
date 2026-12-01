/**
 * 阅读历史开关：默认开启，只有显式关闭才停止记录
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { isReadingHistoryEnabled, setReadingHistoryEnabled } from '../readingHistoryPref';

describe('readingHistoryPref', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('未设置时默认开启', () => {
    expect(isReadingHistoryEnabled()).toBe(true);
  });

  it('关闭后返回 false，重新开启后恢复', () => {
    setReadingHistoryEnabled(false);
    expect(isReadingHistoryEnabled()).toBe(false);

    setReadingHistoryEnabled(true);
    expect(isReadingHistoryEnabled()).toBe(true);
  });
});
