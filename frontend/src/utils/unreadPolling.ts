/**
 * 未读轮询调度器
 *
 * 为什么集中：私信未读（Header / ThreadPage）与通知未读（NotificationBadge）
 * 原先各自 setInterval(30s)，同一时刻最多 3 个定时器、同一接口被重复请求。
 * 这里合并成一个定时器：所有未读任务挂在同一个 tick 上，页面隐藏时不请求，
 * 回到前台立即刷新一次，避免后台标签页持续打接口。
 *
 * 只做调度，不持有 React 状态；调用方注册任务并自行更新状态。
 */

/** 轮询间隔：与合并前的 30s 保持一致，个人博客量级足够 */
const POLL_INTERVAL_MS = 30000;

type UnreadTask = () => void | Promise<void>;

const tasks = new Set<UnreadTask>();
let timer: ReturnType<typeof setInterval> | null = null;
let visibilityHandlerBound = false;

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden;
}

function runTasks(): void {
  if (isDocumentHidden()) return;

  tasks.forEach((task) => {
    try {
      void task();
    } catch {
      // 单个任务同步抛错不能中断其它未读计数刷新；异步错误由任务自身处理
    }
  });
}

function handleVisibilityChange(): void {
  if (!isDocumentHidden()) {
    runTasks();
  }
}

function startTimer(): void {
  if (timer !== null) return;

  timer = setInterval(runTasks, POLL_INTERVAL_MS);

  if (!visibilityHandlerBound && typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityHandlerBound = true;
  }
}

function stopTimer(): void {
  if (tasks.size > 0 || timer === null) return;

  clearInterval(timer);
  timer = null;

  if (visibilityHandlerBound) {
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    visibilityHandlerBound = false;
  }
}

/**
 * 注册一个未读刷新任务；返回取消函数。
 * 注册时立即执行一次（页面可见时），保证首屏未读数不用等 30s。
 */
export function registerUnreadPollingTask(task: UnreadTask): () => void {
  tasks.add(task);
  startTimer();
  runTasks();

  return () => {
    tasks.delete(task);
    stopTimer();
  };
}
