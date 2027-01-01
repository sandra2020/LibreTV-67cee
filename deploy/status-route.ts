import { NextResponse } from 'next/server';
import { sessionFromCookieHeader } from '@/lib/auth';
import { isPasswordRequiredNow } from '@/lib/api-guard';
import { getEnvSources } from '@/lib/env-sources';
import { getEnvLiveSources } from '@/lib/env-live-sources';
import { getEnvMusicSources } from '@/lib/env-music-sources';
import { getEnvBookCollections } from '@/lib/env-book-sources';
import { getEnvComicCollections } from '@/lib/env-comic-sources';
import { getEnvSubscriptions } from '@/lib/env-subscriptions';
import { getEnvRecommendSource } from '@/lib/env-recommend-source';
import { getEnvImageMode } from '@/lib/env-image-mode';

export const runtime = 'nodejs';

/** 站点状态：客户端据此决定是否弹出登录框 / 提示管理员配置密码，并获取预置采集站与预置直播源 */
export async function GET(req: Request) {
  // 分时密码：仅北京时间 9:00–18:00 要求登录，其余时段免密
  const passwordRequired = isPasswordRequiredNow();
  const verified = !passwordRequired || sessionFromCookieHeader(req.headers.get('cookie'));
  return NextResponse.json({
    passwordRequired,
    verified,
    // 构建时由 next.config.ts 从 package.json 注入
    version: process.env.APP_VERSION || 'dev',
    // 预置采集站：订阅远程读取（SOURCES_SUBSCRIPTION_URL），失败回退兜底源
    defaultSources: await getEnvSources(),
    // 预置直播源（M3U 订阅）：订阅读取 liveSources，失败回退 DEFAULT_LIVE_SOURCES
    defaultLiveSources: await getEnvLiveSources(),
    // 预置音乐源：订阅读取 musicSources，失败/无字段回退内置 Meting 网易云
    defaultMusicSources: await getEnvMusicSources(),
    // 预置书源合集：订阅读取 bookSources，失败/无字段回退内置精选合集
    defaultBookCollections: await getEnvBookCollections(),
    // 预置漫画源合集：订阅读取 comicSources，失败/无字段回退内置默认
    defaultComicCollections: await getEnvComicCollections(),
    // 部署者通过 DEFAULT_SUBSCRIPTIONS 预置的 SourceList 订阅链接
    defaultSubscriptions: getEnvSubscriptions(),
    // 部署者通过 DEFAULT_RECOMMEND_SOURCE 指定的首页推荐数据源默认值（未配置时为 null）
    defaultRecommendSource: getEnvRecommendSource() ?? null,
    // 部署者通过 DEFAULT_IMAGE_MODE 指定的封面图加载方式默认值（未配置时为 null）
    defaultImageMode: getEnvImageMode() ?? null,
  });
}
