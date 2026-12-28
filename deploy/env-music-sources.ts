import type { MusicSourceConfig } from './types';
import { getSubscriptionMusicSources } from './env-sources';

/**
 * 预置音乐源：优先读 SOURCES_SUBSCRIPTION_URL 订阅 JSON 的 musicSources 字段
 * （与点播源共用服务端 10 分钟缓存，格式
 * [{"name":"Meting 网易云","url":"https://api.injahow.cn/meting/","type":"meting"},
 *  {"name":"GDStudio","url":"https://music-api.gdstudio.xyz/api.php","type":"gdstudio"}]）；
 * 订阅无此字段、格式错误或拉取失败时回退内置默认（Meting 网易云）。
 * GDStudio 公共实例实测不稳定（2026-12-28 返回 521），故不作默认，
 * 需要时在订阅里加或在设置 → 音乐源里手动添加。
 */
const FALLBACK_MUSIC_SOURCES: MusicSourceConfig[] = [
  {
    key: 'envmusic_0',
    name: 'Meting 网易云',
    url: 'https://api.injahow.cn/meting/',
    type: 'meting',
    server: 'netease',
  },
];

export async function getEnvMusicSources(): Promise<MusicSourceConfig[]> {
  try {
    const fromSubscription = await getSubscriptionMusicSources();
    if (fromSubscription && fromSubscription.length > 0) return fromSubscription;
  } catch (err) {
    console.warn(
      '[sandrass] 订阅读取音乐源失败，回退内置默认：',
      err instanceof Error ? err.message : err
    );
  }
  return FALLBACK_MUSIC_SOURCES;
}
