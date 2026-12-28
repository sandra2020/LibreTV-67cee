import type { BookCollectionConfig } from './types';
import { getSubscriptionComicCollections } from './env-sources';

/**
 * 预置漫画源合集：优先读 SOURCES_SUBSCRIPTION_URL 订阅 JSON 的 comicSources
 * 字段（格式 [{"name":"漫画合集","url":"https://…/comic.json"}]，url 指向
 * Legado 漫画源合集 JSON 数组，只展开 bookSourceType=2 或名称/分组含
 * 「漫画」的源）；订阅无此字段、格式错误或拉取失败时回退内置默认
 * （内置包子漫画/肉漫天堂规则 + chaogei 合集里的漫画源）。
 */
const FALLBACK_COMIC_COLLECTIONS: BookCollectionConfig[] = [
  {
    key: 'envcomic_0',
    name: '内置漫画源',
    // 服务端内置源（SM涩漫18 原生 18+ 默认 + 包子漫画 + 肉漫天堂 18+），见 comic-route 的 BUILTIN_SOURCES
    url: 'builtin:comic',
  },
  {
    key: 'envcomic_1',
    name: 'chaogei 合集',
    url: 'https://cdn.jsdelivr.net/gh/chaogei/fqnovel-booksource@main/BookSource_chaogei.json',
  },
];

export async function getEnvComicCollections(): Promise<BookCollectionConfig[]> {
  try {
    const fromSubscription = await getSubscriptionComicCollections();
    if (fromSubscription && fromSubscription.length > 0) {
      // 内置源始终保留（订阅同 URL 去重），不被订阅覆盖掉
      const urls = new Set(fromSubscription.map((c) => c.url));
      return [
        ...FALLBACK_COMIC_COLLECTIONS.filter((c) => !urls.has(c.url)),
        ...fromSubscription,
      ];
    }
  } catch (err) {
    console.warn(
      '[sandrass] 订阅读取漫画源合集失败，回退内置默认：',
      err instanceof Error ? err.message : err
    );
  }
  return FALLBACK_COMIC_COLLECTIONS;
}
