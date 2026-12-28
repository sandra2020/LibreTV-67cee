import type { BookCollectionConfig } from './types';
import { getSubscriptionBookCollections } from './env-sources';

/**
 * 预置书源合集：优先读 SOURCES_SUBSCRIPTION_URL 订阅 JSON 的 bookSources 字段
 * （与点播源共用服务端 10 分钟缓存，格式
 * [{"name":"精选书源","url":"https://…/curated.json"}]，url 指向 Legado
 * 书源合集 JSON 数组）；订阅无此字段、格式错误或拉取失败时回退内置默认合集
 * （feyakit/idj-booksource 精选 47 条，逐条四步验证过）。
 */
const FALLBACK_BOOK_COLLECTIONS: BookCollectionConfig[] = [
  {
    key: 'envbook_0',
    name: '精选书源',
    url: 'https://raw.githubusercontent.com/feyakit/idj-booksource/main/curated.json',
  },
];

export async function getEnvBookCollections(): Promise<BookCollectionConfig[]> {
  try {
    const fromSubscription = await getSubscriptionBookCollections();
    if (fromSubscription && fromSubscription.length > 0) return fromSubscription;
  } catch (err) {
    console.warn(
      '[sandrass] 订阅读取书源合集失败，回退内置默认：',
      err instanceof Error ? err.message : err
    );
  }
  return FALLBACK_BOOK_COLLECTIONS;
}
