/**
 * Outbound Webhook 分发服务
 *
 * 从 site_config 读取 webhook_url 与 webhook_secret：
 * - 未配置 webhook_url 时直接跳过（零外部请求开销）；
 * - 配置后通过 HMAC-SHA256 签名（X-Webhook-Signature）异步推送事件。
 */

import { getConfigValue } from './configService';
import { createModuleLogger } from '../utils/logger';

const logger = createModuleLogger('webhook');

export type WebhookEventType = 'post.published' | 'post.updated' | 'comment.created';

async function signPayload(secret: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function dispatchWebhook(
  env: any,
  event: WebhookEventType,
  payload: Record<string, any>
): Promise<void> {
  try {
    if (!env?.DB) return;
    const webhookUrl = String(await getConfigValue(env, 'webhook_url', '') || '').trim();
    if (!webhookUrl || (!webhookUrl.startsWith('https://') && !webhookUrl.startsWith('http://'))) {
      return;
    }

    const secret = String(await getConfigValue(env, 'webhook_secret', '') || '').trim();
    const body = JSON.stringify({
      event,
      timestamp: new Date().toISOString(),
      data: payload,
    });

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Webhook-Event': event,
    };

    if (secret) {
      headers['X-Webhook-Signature'] = `sha256=${await signPayload(secret, body)}`;
    }

    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(5000),
    });

    if (!res.ok) {
      logger.warn('Webhook delivery failed', { event, status: res.status });
    }
  } catch (error) {
    logger.warn('Webhook dispatch error', { event, error: error instanceof Error ? error.message : String(error) });
  }
}
