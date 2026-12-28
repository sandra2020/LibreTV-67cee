import type { BookCollectionConfig, LiveSourceConfig, MusicSourceConfig, SourceConfig } from './types';

/**
 * 预置采集站与直播源：优先从 SOURCES_SUBSCRIPTION_URL 订阅 JSON 远程读取，
 * 格式 { name, version, sources: [{ name, url, detail?, isAdult? }],
 *        liveSources: [{ name, url, epg? }],
 *        musicSources: [{ name, url, type: 'meting' | 'gdstudio' | 'lx', server? }],
 *        bookSources: [{ name, url }], comicSources: [{ name, url }] }
 *        （url 指向 Legado 书源/漫画源合集 JSON）
 * （sources 也兼容直接给数组，此时无直播源）。
 * 结果在服务端缓存 10 分钟（点播与直播共用同一次拉取），订阅更新后
 * 最多 10 分钟生效；拉取失败时用上次成功结果，再失败回退到
 * DEFAULT_SOURCES / DEFAULT_LIVE_SOURCES 环境变量 / 内置兜底源。
 * 源名单不进代码仓库，增删源只改订阅 JSON。
 */

const CACHE_TTL_MS = 10 * 60 * 1000;

const FALLBACK_SOURCES: SourceConfig[] = [
  { key: 'env_0', name: '极速资源', url: 'https://www.jisuzy.com/api.php/provide/vod', isAdult: false },
  { key: 'env_1', name: '如意资源', url: 'https://cj.rycjapi.com/api.php/provide/vod', isAdult: false },
];

interface SubscriptionData {
  sources: SourceConfig[];
  /** null = 订阅里没有 liveSources 字段，直播源回退环境变量 */
  liveSources: LiveSourceConfig[] | null;
  /** null = 订阅里没有 musicSources 字段，音乐源回退内置默认 */
  musicSources: MusicSourceConfig[] | null;
  /** null = 订阅里没有 bookSources 字段，书源合集回退内置默认 */
  bookCollections: BookCollectionConfig[] | null;
  /** null = 订阅里没有 comicSources 字段，漫画源合集回退内置默认 */
  comicCollections: BookCollectionConfig[] | null;
}

let cache: { at: number; data: SubscriptionData } | null = null;
let inflight: Promise<SubscriptionData> | null = null;

function parseSources(parsed: unknown): SourceConfig[] {
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed as { sources?: unknown })?.sources;
  if (!Array.isArray(arr) || arr.length === 0) {
    throw new Error('订阅里没有 sources 数组');
  }
  return arr.map((item, i) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error(`第 ${i + 1} 项不是对象`);
    }
    const { name, url, detail, isAdult } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error(`第 ${i + 1} 项缺少 name`);
    }
    if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim())) {
      throw new Error(`第 ${i + 1} 项的 url 必须以 http:// 或 https:// 开头`);
    }
    return {
      key: `env_${i}`,
      name: name.trim(),
      url: url.trim().replace(/\/+$/, ''),
      detail: typeof detail === 'string' && detail.trim() ? detail.trim() : undefined,
      isAdult: isAdult === true,
    };
  });
}

/** 解析直播源数组；无字段/空数组返回 null（回退环境变量），格式错误抛错由调用方处理 */
export function parseLiveSources(parsed: unknown): LiveSourceConfig[] | null {
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed as { liveSources?: unknown })?.liveSources;
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr.map((item, i) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error(`直播源第 ${i + 1} 项不是对象`);
    }
    const { name, url, epg } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error(`直播源第 ${i + 1} 项缺少 name`);
    }
    if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim())) {
      throw new Error(`直播源第 ${i + 1} 项的 url 必须以 http:// 或 https:// 开头`);
    }
    return {
      key: `envlive_${i}`,
      name: name.trim(),
      url: url.trim(),
      epg: typeof epg === 'string' && epg.trim() ? epg.trim() : undefined,
    };
  });
}

/** 解析音乐源数组；无字段/空数组返回 null（回退内置默认），格式错误抛错由调用方处理 */
export function parseMusicSources(parsed: unknown): MusicSourceConfig[] | null {
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed as { musicSources?: unknown })?.musicSources;
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr.map((item, i) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error(`音乐源第 ${i + 1} 项不是对象`);
    }
    const { name, url, type, server } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error(`音乐源第 ${i + 1} 项缺少 name`);
    }
    if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim())) {
      throw new Error(`音乐源第 ${i + 1} 项的 url 必须以 http:// 或 https:// 开头`);
    }
    if (type !== 'meting' && type !== 'gdstudio' && type !== 'lx') {
      throw new Error(`音乐源第 ${i + 1} 项的 type 必须是 meting、gdstudio 或 lx`);
    }
    return {
      key: `envmusic_${i}`,
      name: name.trim(),
      url: url.trim(),
      type,
      server: typeof server === 'string' && server.trim() ? server.trim() : undefined,
    };
  });
}

/** 解析书源合集数组；无字段/空数组返回 null（回退内置默认），格式错误抛错由调用方处理 */
export function parseBookCollections(
  parsed: unknown,
  field: 'bookSources' | 'comicSources' = 'bookSources'
): BookCollectionConfig[] | null {
  const arr = Array.isArray(parsed)
    ? parsed
    : (parsed as Record<string, unknown>)?.[field];
  if (!Array.isArray(arr) || arr.length === 0) return null;
  return arr.map((item, i) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error(`书源合集第 ${i + 1} 项不是对象`);
    }
    const { name, url } = item as Record<string, unknown>;
    if (typeof name !== 'string' || !name.trim()) {
      throw new Error(`书源合集第 ${i + 1} 项缺少 name`);
    }
    if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim())) {
      throw new Error(`书源合集第 ${i + 1} 项的 url 必须以 http:// 或 https:// 开头`);
    }
    return { key: `${field === 'comicSources' ? 'envcomic' : 'envbook'}_${i}`, name: name.trim(), url: url.trim() };
  });
}

function fallbackSources(): SourceConfig[] {
  const raw = process.env.DEFAULT_SOURCES;
  if (raw && raw.trim()) {
    try {
      return parseSources(JSON.parse(raw));
    } catch (err) {
      console.warn('[sandrass] DEFAULT_SOURCES 解析失败，用内置兜底源：', err instanceof Error ? err.message : err);
    }
  }
  return FALLBACK_SOURCES;
}

function fallbackData(): SubscriptionData {
  return { sources: fallbackSources(), liveSources: null, musicSources: null, bookCollections: null, comicCollections: null };
}

async function fetchSubscription(url: string): Promise<SubscriptionData> {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`订阅拉取 HTTP ${res.status}`);
  const parsed: unknown = await res.json();
  const sources = parseSources(parsed);
  let liveSources: LiveSourceConfig[] | null = null;
  try {
    liveSources = parseLiveSources(parsed);
  } catch (err) {
    // 直播源格式坏不拖垮点播源：只回退直播源
    console.warn('[sandrass] 订阅 liveSources 解析失败，直播源回退环境变量：', err instanceof Error ? err.message : err);
  }
  let musicSources: MusicSourceConfig[] | null = null;
  try {
    musicSources = parseMusicSources(parsed);
  } catch (err) {
    // 音乐源格式坏不拖垮点播源：只回退音乐源
    console.warn('[sandrass] 订阅 musicSources 解析失败，音乐源回退内置默认：', err instanceof Error ? err.message : err);
  }
  let bookCollections: BookCollectionConfig[] | null = null;
  try {
    bookCollections = parseBookCollections(parsed);
  } catch (err) {
    console.warn('[sandrass] 订阅 bookSources 解析失败，书源合集回退内置默认：', err instanceof Error ? err.message : err);
  }
  let comicCollections: BookCollectionConfig[] | null = null;
  try {
    comicCollections = parseBookCollections(parsed, 'comicSources');
  } catch (err) {
    console.warn('[sandrass] 订阅 comicSources 解析失败，漫画源合集回退内置默认：', err instanceof Error ? err.message : err);
  }
  return { sources, liveSources, musicSources, bookCollections, comicCollections };
}

async function getSubscriptionData(): Promise<SubscriptionData> {
  const url = process.env.SOURCES_SUBSCRIPTION_URL?.trim();
  if (!url) return fallbackData();
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.data;
  if (!inflight) {
    inflight = fetchSubscription(url)
      .then((data) => {
        cache = { at: Date.now(), data };
        return data;
      })
      .catch((err) => {
        console.warn('[sandrass] 订阅拉取失败：', err instanceof Error ? err.message : err);
        return cache?.data ?? fallbackData();
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

export async function getEnvSources(): Promise<SourceConfig[]> {
  return (await getSubscriptionData()).sources;
}

/** 订阅里的直播源；订阅无 liveSources 字段或拉取失败时返回 null，由调用方回退环境变量 */
export async function getSubscriptionLiveSources(): Promise<LiveSourceConfig[] | null> {
  return (await getSubscriptionData()).liveSources;
}

/** 订阅里的音乐源；订阅无 musicSources 字段或拉取失败时返回 null，由调用方回退内置默认 */
export async function getSubscriptionMusicSources(): Promise<MusicSourceConfig[] | null> {
  return (await getSubscriptionData()).musicSources;
}

/** 订阅里的书源合集；订阅无 bookSources 字段或拉取失败时返回 null，由调用方回退内置默认 */
export async function getSubscriptionBookCollections(): Promise<BookCollectionConfig[] | null> {
  return (await getSubscriptionData()).bookCollections;
}

/** 订阅里的漫画源合集；订阅无 comicSources 字段或拉取失败时返回 null，由调用方回退内置默认 */
export async function getSubscriptionComicCollections(): Promise<BookCollectionConfig[] | null> {
  return (await getSubscriptionData()).comicCollections;
}
