/**
 * 「记录阅读历史」开关（本机偏好）
 *
 * 为什么存在 localStorage 而不是服务端配置：阅读历史的记录请求由前端发起，
 * 关掉后要能立即停止上报；服务端配置需要多一次请求且多端不同步。
 * 代价是「按设备生效」，这是个人博客场景下可接受的最小实现。
 */

const STORAGE_KEY = 'reading_history_enabled';

/** 默认开启；只有显式设为 'false' 才关闭 */
export function isReadingHistoryEnabled(): boolean {
  return localStorage.getItem(STORAGE_KEY) !== 'false';
}

export function setReadingHistoryEnabled(enabled: boolean): void {
  localStorage.setItem(STORAGE_KEY, String(enabled));
}
