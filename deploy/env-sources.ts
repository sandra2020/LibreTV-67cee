import type { SourceConfig } from './types';

/**
 * 预置采集站：优先从 SOURCES_SUBSCRIPTION_URL 订阅 JSON 远程读取，
 * 格式 { name, version, sources: [{ name, url, detail?, isAdult? }] }
 * （也兼容直接给数组）。结果在服务端缓存 10 分钟，订阅更新后
 * 最多 10 分钟生效；拉取失败时用上次成功结果，再失败回退到
 * DEFAULT_SOURCES 环境变量 / 内置兜底源。源名单不进代码仓库，
 * 增删源只改订阅 JSON。
 */

const CACHE_TTL_MS = 10 * 60 * 1000;

const FALLBACK_SOURCES: SourceConfig[] = [
  { key: 'env_0', name: '极速资源', url: 'https://www.jisuzy.com/api.php/provide/vod', isAdult: false },
  { key: 'env_1', name: '如意资源', url: 'https://cj.rycjapi.com/api.php/provide/vod', isAdult: false },
];

let cache: { at: number; list: SourceConfig[] } | null = null;
let inflight: Promise<SourceConfig[]> | null = null;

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

async function fetchSubscription(url: string): Promise<SourceConfig[]> {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`订阅拉取 HTTP ${res.status}`);
  return parseSources(await res.json());
}

export async function getEnvSources(): Promise<SourceConfig[]> {
  const url = process.env.SOURCES_SUBSCRIPTION_URL?.trim();
  if (!url) return fallbackSources();
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.list;
  if (!inflight) {
    inflight = fetchSubscription(url)
      .then((list) => {
        cache = { at: Date.now(), list };
        return list;
      })
      .catch((err) => {
        console.warn('[sandrass] 订阅拉取失败：', err instanceof Error ? err.message : err);
        return cache?.list ?? fallbackSources();
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}
