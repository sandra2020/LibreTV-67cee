import type { LiveSourceConfig } from './types';
import { getSubscriptionLiveSources, parseLiveSources } from './env-sources';

/**
 * 预置直播源（M3U 订阅）：优先读 SOURCES_SUBSCRIPTION_URL 订阅 JSON 的
 * liveSources 字段（与点播源共用服务端 10 分钟缓存）；订阅无此字段或
 * 拉取失败时回退 DEFAULT_LIVE_SOURCES 环境变量（JSON 数组
 * [{"name":"源名","url":"https://.../list.m3u","epg":"https://.../epg.xml.gz"}]）。
 * 解析失败时告警并整体忽略，不影响站点运行。
 */
export async function getEnvLiveSources(): Promise<LiveSourceConfig[]> {
  try {
    const fromSubscription = await getSubscriptionLiveSources();
    if (fromSubscription && fromSubscription.length > 0) return fromSubscription;
  } catch (err) {
    console.warn('[sandrass] 订阅读取直播源失败，回退环境变量：', err instanceof Error ? err.message : err);
  }
  const raw = process.env.DEFAULT_LIVE_SOURCES;
  if (!raw || !raw.trim()) return [];
  try {
    return parseLiveSources(JSON.parse(raw)) ?? [];
  } catch (err) {
    console.warn('[sandrass] DEFAULT_LIVE_SOURCES 解析失败，已忽略：', err instanceof Error ? err.message : err);
    return [];
  }
}
