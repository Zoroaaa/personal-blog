/**
 * errorMessages — 错误文案映射回归测试
 *
 * 契约：用户可见文案永远是中文；英文后端诊断信息只能作为最后的内部输入，
 * 不允许直接渲染到页面。映射优先级 code > status > 中文 message > 兜底。
 */

import { describe, it, expect } from 'vitest';
import { getUserErrorMessage } from '../errorMessages';

describe('getUserErrorMessage', () => {
  it('code 映射优先于 status', () => {
    expect(getUserErrorMessage({ code: 'TOKEN_EXPIRED', status: 401 })).toBe('登录已过期，请重新登录');
    expect(getUserErrorMessage({ code: 'RATE_LIMIT_EXCEEDED', status: 429 })).toBe('操作太频繁，请稍后再试');
  });

  it('无 code 时按 status 映射', () => {
    expect(getUserErrorMessage({ status: 404 })).toBe('内容不存在或已被删除');
    expect(getUserErrorMessage({ status: 413 })).toBe('文件太大，请压缩后再上传');
    expect(getUserErrorMessage({ status: 415 })).toBe('不支持的文件类型');
  });

  it('无 code/status 映射时，中文 message 可直接展示（后端已有中文业务提示）', () => {
    expect(getUserErrorMessage({ message: '标题不能为空' })).toBe('标题不能为空');
  });

  it('英文 message 不透出，回落兜底文案', () => {
    expect(getUserErrorMessage({ status: 500, message: 'Internal Server Error' })).toBe(
      '服务器开小差了，请稍后重试'
    );
  });

  it('字符串输入：中文放行，英文回落兜底', () => {
    expect(getUserErrorMessage('网络不给力')).toBe('网络不给力');
    expect(getUserErrorMessage('Failed to fetch')).toBe('操作失败，请稍后重试');
  });

  it('空值使用兜底文案', () => {
    expect(getUserErrorMessage(null)).toBe('操作失败，请稍后重试');
    expect(getUserErrorMessage(undefined, '自定义兜底')).toBe('自定义兜底');
  });
});
