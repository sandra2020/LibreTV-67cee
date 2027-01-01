'use client';

import { lxLyric, lxMusicUrl } from './lx-runner';
import type { SearchResponse, SearchStreamEvent, SourceSearchOutcome, VideoDetail, DoubanResponse, BangumiCalendarResponse, AuthStatusResponse, SourceConfig, SearchResultItem, LivePlaylistResponse, LiveEpgResponse, SourceListPayload, QualityProbeItem, QualityProbeResult, HomeResponse, ArtDetailResponse, MusicSearchResponse, MusicSong, MusicSourceConfig, BookSourceInfo, NovelSearchResponse, NovelInfoResponse, NovelTocResponse, NovelContentResponse, NovelExploreResponse, ComicContentResponse } from './types';

/**
 * 客户端 API 封装。401 时触发全局事件打开登录框，
 * 替代旧版在每个函数里手工检查 isPasswordVerified 的散弹式写法。
 */

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const UNAUTHORIZED_EVENT = 'libretv:unauthorized';

/** 单条测活结果（/api/live/probe，JSON 与 NDJSON 流共用同一结构） */
export interface LiveProbeResult {
  url: string;
  ok: boolean;
  status?: number;
  /** 分片级探测：仅统计分片往返耗时 */
  ms?: number;
  /** segment=分片级（最可信）/ manifest=仅列表可达 / head=直链单级 */
  level?: 'segment' | 'manifest' | 'head';
  error?: string;
  /** master playlist 的 CODECS，用于前端提示 H.265 等不可解码情况 */
  codec?: string;
  /** 因超时失败：源可能只是慢，前端以琥珀色区分于真正的不可达 */
  timedOut?: boolean;
  /** 分片吞吐估算（kbps）：低于阈值的源前端标记为「源限速」 */
  kbps?: number;
}

/** /api/status 的 React Query key：Providers 与 AuthProvider 共用，避免同一页面重复请求 */
export const STATUS_QUERY_KEY = ['app-status'] as const;

export function onUnauthorized(handler: (event: CustomEvent) => void): () => void {
  const wrapped = (e: Event) => handler(e as CustomEvent);
  window.addEventListener(UNAUTHORIZED_EVENT, wrapped);
  return () => window.removeEventListener(UNAUTHORIZED_EVENT, wrapped);
}

/** 401/503 统一处理：分发全局事件打开登录框并抛 ApiError（普通与流式请求共用） */
function throwForAuthStatus(res: Response): void {
  if (res.status === 401) {
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT));
    throw new ApiError('需要登录', 401);
  }
  if (res.status === 503) {
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED_EVENT, { detail: 'setup' }));
    throw new ApiError('服务器未配置密码', 503);
  }
}

/** NDJSON 流读取：按行解析 JSON 并回调，坏行跳过不影响其余结果 */
async function consumeNdjson<T>(res: Response, onEvent: (event: T) => void): Promise<void> {
  if (!res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const consume = (line: string) => {
    const text = line.trim();
    if (!text) return;
    try {
      onEvent(JSON.parse(text) as T);
    } catch {
      // 坏行跳过，不影响其余结果
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      consume(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
    }
  }
  buffer += decoder.decode();
  consume(buffer);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError('网络请求失败，请检查网络连接', 0);
  }
  throwForAuthStatus(res);
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data?.error) msg = data.error;
    } catch { /* 忽略解析失败 */ }
    throw new ApiError(msg, res.status);
  }
  return (await res.json()) as T;
}

export const api = {
  status: () => request<AuthStatusResponse>('/api/status'),

  login: (password: string) =>
    request<{ success: boolean }>('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    }),

  logout: () => request<{ success: boolean }>('/api/auth', { method: 'DELETE' }),

  /**
   * 聚合搜索。传入 onSource 时走 /api/search?stream=1 的 NDJSON 流：
   * 每个源结算立即回调（健康源结果不再等坏源超时），最终以聚合结果 resolve。
   * 未传 onSource 或流不可用时回退为一次性 JSON 请求。
   */
  search: async (
    wd: string,
    sources: SourceConfig[],
    filterAdult: boolean,
    opts?: { signal?: AbortSignal; onSource?: (outcome: SourceSearchOutcome) => void; startPage?: number; pageCount?: number; preserveOrder?: boolean }
  ): Promise<SearchResponse> => {
    const signal = opts?.signal;
    const onSource = opts?.onSource;
    const startPage = opts?.startPage;
    if (!onSource) {
      return request<SearchResponse>('/api/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ wd, sources, filterAdult, startPage, pageCount: opts?.pageCount, preserveOrder: opts?.preserveOrder }),
        signal,
      });
    }
    return searchStream(wd, sources, filterAdult, onSource, signal, startPage);
  },

  detail: (id: string, source: SourceConfig, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ id, source: JSON.stringify(source) });
    return request<VideoDetail>(`/api/detail?${sp.toString()}`, { signal });
  },

  /**
   * 批量画质探测（NDJSON 流式）：展开来源面板时逐条回调，先到的源先显示画质。
   * 结果里的 height 缺失代表「测不出」（单码率 m3u8 / 直链 / 防盗链），不是失败。
   *
   * 传输层失败（请求没发出去 / 流中途断开）不再原样冒泡：调用方原先只能静默成
   * 「未测到」，线上出问题时无法区分「网关拦了」「容器崩了」「探测本身失败」。
   * 服务端开流即写一行心跳，收到过首字节说明请求确实进了应用，据此给出不同文案。
   */
  qualityProbeStream: async (
    items: QualityProbeItem[],
    onResult: (result: QualityProbeResult) => void,
    signal?: AbortSignal
  ): Promise<void> => {
    let res: Response;
    try {
      res = await fetch('/api/quality?stream=1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
        signal,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError('探测请求没能送达服务器（网络或反向代理中断）', 0);
    }
    throwForAuthStatus(res);
    if (!res.ok || !res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);

    let firstByte = false;
    try {
      await consumeNdjson<QualityProbeResult | { ping: true }>(res, (event) => {
        // 心跳行不是结果：收到它就证明请求确实进了 Next，后面的失败才归因于探测本身
        if ('ping' in event) {
          firstByte = true;
          return;
        }
        firstByte = true;
        onResult(event);
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      throw new ApiError(
        firstByte
          ? '探测连接中途被断开（已收到部分结果，多为网关超时）'
          : '探测请求被网关拦截（未收到任何响应）',
        0
      );
    }
  },

  /** 首页动态内容：当前所选采集站的最新更新与分类分区 */
  home: (
    source: SourceConfig,
    filterAdult: boolean,
    signal?: AbortSignal,
    section?: string,
    page?: number,
    year?: string
  ) =>
    request<HomeResponse>('/api/home', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, filterAdult, section, page, year }),
      signal,
    }),

  /** 图文详情（小说/美图阅读视图）：正文 HTML 已在服务端清洗 */
  artDetail: (source: SourceConfig, id: string, signal?: AbortSignal) =>
    request<ArtDetailResponse>('/api/art-detail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source, id }),
      signal,
    }),

  douban: (type: 'movie' | 'tv', tag: string, pageStart: number, pageSize: number, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ type, tag, pageStart: String(pageStart), pageSize: String(pageSize) });
    return request<DoubanResponse>(`/api/douban?${sp.toString()}`, { signal });
  },

  /** Bangumi 每日放送（免 key），首页推荐的另一数据源 */
  bangumiCalendar: (signal?: AbortSignal) => request<BangumiCalendarResponse>('/api/bangumi/calendar', { signal }),

  /** 影视热榜（60s API 免 key）：豆瓣周榜五个类目 + 百度热播剧 */
  hotList: (id: string, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ id });
    return request<DoubanResponse>(`/api/hot-list?${sp.toString()}`, { signal });
  },

  /** 换源：按标题跨源搜索并取详情，附带接口耗时（测速）；支持 signal 以便关闭弹窗时中止在途请求 */
  detailSpeed: async (id: string, source: SourceConfig, signal?: AbortSignal) => {
    const start = performance.now();
    try {
      const detail = await api.detail(id, source, signal);
      return { ok: true, ms: Math.round(performance.now() - start), detail };
    } catch (err) {
      return { ok: false, ms: Math.round(performance.now() - start), detail: undefined as VideoDetail | undefined, error: err instanceof Error ? err.message : '失败' };
    }
  },

  /** 点播源探活：以搜索 "test" 的耗时与结果量衡量可用性 */
  testSource: (url: string) =>
    request<{ ok: boolean; ms: number; count?: number; error?: string }>('/api/source/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    }),

  /** 拉取远程数据源订阅（自动识别 LibreTV-SourceList JSON 与 TVBOX 配置 JSON） */
  fetchSourceList: (url: string) => {
    const sp = new URLSearchParams({ url });
    return request<SourceListPayload>(`/api/source-list?${sp.toString()}`);
  },

  /** 把源列表发布到公开粘贴板换回订阅链接（走服务端代理：绕开 CORS，且目标域名固定不可控） */
  publishSourceList: (payload: {
    name?: string;
    sources: { name: string; url: string }[];
    liveSources: { name: string; url: string; epg?: string }[];
  }) =>
    request<{ url: string; provider: string; sources: number; liveSources: number }>('/api/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),

  /** —— 直播 / IPTV —— */

  /** 拉取并解析 M3U 订阅；force=1 跳过服务端缓存 */
  livePlaylist: (url: string, force = false, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ url });
    if (force) sp.set('force', '1');
    return request<LivePlaylistResponse>(`/api/live/playlist?${sp.toString()}`, { signal });
  },

  /** 查询某频道的节目单（服务端缓存 6h） */
  liveEpg: (epgUrl: string, tvgId: string, force = false, signal?: AbortSignal) => {
    const sp = new URLSearchParams({ url: epgUrl, channel: tvgId });
    if (force) sp.set('force', '1');
    return request<LiveEpgResponse>(`/api/live/epg?${sp.toString()}`, { signal });
  },

  /** 直播订阅探活：以拉取解析耗时与频道数衡量可用性 */
  liveTest: async (url: string) => {
    const start = performance.now();
    try {
      const playlist = await api.livePlaylist(url, true);
      return { ok: true, ms: Math.round(performance.now() - start), count: playlist.channels.length, error: undefined as string | undefined };
    } catch (err) {
      return { ok: false, ms: Math.round(performance.now() - start), count: 0, error: err instanceof Error ? err.message : '失败' };
    }
  },

  /** 订阅导出（.m3u）下载地址 */
  liveExportUrl: (url: string) => {
    const sp = new URLSearchParams({ url, format: 'm3u' });
    return `/api/live/playlist?${sp.toString()}`;
  },

  /** 批量测活：分片级探测频道可达性与延迟（单批最多 50 条） */
  liveProbe: (urls: string[], signal?: AbortSignal) =>
    request<{ results: LiveProbeResult[] }>(
      '/api/live/probe',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urls }),
        signal,
      }
    ),

  /**
   * 流式测活：服务端以 NDJSON 逐条推送（命中缓存的立即返回），
   * 结果边测边回调，列表状态点可以边测边亮。
   */
  liveProbeStream: async (
    urls: string[],
    onResult: (result: LiveProbeResult) => void,
    signal?: AbortSignal
  ): Promise<void> => {
    const res = await fetch('/api/live/probe?stream=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls }),
      signal,
    });
    throwForAuthStatus(res);
    if (!res.ok || !res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);

    await consumeNdjson<LiveProbeResult>(res, onResult);
  },

  /** 音乐搜索（/api/music?action=search）：source 传 key，自定义源另带 url/type/server 供服务端解析 */
  musicSearch: (q: string, source: MusicSourceConfig, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'search', q, source: source.key,
      sourceUrl: source.url, sourceType: source.type,
      server: source.server || (source.type === 'lx' ? 'wy' : 'netease'),
    });
    return request<MusicSearchResponse>(`/api/music?${sp.toString()}`, { signal });
  },


  /** 音乐推荐榜单（/api/music?action=recommend）：cat=hot/new/rising/pick，16 首/页 */
  musicRecommend: (cat: string, page: number, source: MusicSourceConfig, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'recommend', cat, page: String(page), source: source.key,
      sourceUrl: source.url, sourceType: source.type,
      server: source.server || (source.type === 'lx' ? 'wy' : 'netease'),
    });
    return request<{ list: MusicSong[]; total: number; page: number; pageCount: number }>(
      `/api/music?${sp.toString()}`, { signal }
    );
  },

  /** 取播放地址（meting 服务端直接拼 302 地址，gdstudio 服务端代查后返回直链） */
  musicUrl: async (song: MusicSong, source: MusicSourceConfig, signal?: AbortSignal) => {
    // lx 洛雪音源：脚本在浏览器沙箱运行取链，不经 /api/music
    if (source.type === 'lx') return { url: await lxMusicUrl(song, source) };
    const sp = new URLSearchParams({
      action: 'url', id: song.urlId || song.id, source: source.key,
      sourceUrl: source.url, sourceType: source.type, server: source.server || 'netease',
    });
    return request<{ url: string }>(`/api/music?${sp.toString()}`, { signal });
  },

  /** 取歌词文本（LRC 原文）；失败返回空串不打扰播放 */
  musicLrc: async (song: MusicSong, source: MusicSourceConfig, signal?: AbortSignal): Promise<string> => {
    if (source.type === 'lx') {
      // 多数 LX 脚本只做 musicUrl；lyric 不支持时网易平台回退 Meting 歌词
      try {
        const text = await lxLyric(song, source);
        if (text) return text;
      } catch { /* 继续回退 */ }
      if ((source.server || 'wy') !== 'wy') return '';
      const sp = new URLSearchParams({
        action: 'lrc', id: song.songmid || song.id, source: 'envmusic_0',
        sourceUrl: 'https://api.injahow.cn/meting/', sourceType: 'meting', server: 'netease',
      });
      const res = await fetch(`/api/music?${sp.toString()}`, { signal });
      return res.ok ? res.text() : '';
    }
    const sp = new URLSearchParams({
      action: 'lrc', id: song.lyricId || song.id, source: source.key,
      sourceUrl: source.url, sourceType: source.type, server: source.server || 'netease',
    });
    const res = await fetch(`/api/music?${sp.toString()}`, { signal });
    throwForAuthStatus(res);
    if (!res.ok) return '';
    return res.text();
  },

  /** 书源清单：展开预置合集 + 客户端自加合集（collections 传自加合集地址，逗号分隔） */
  novelSources: (customCollections: string[], signal?: AbortSignal) => {
    const sp = new URLSearchParams({ action: 'sources' });
    if (customCollections.length > 0) sp.set('collections', customCollections.join(','));
    return request<{ list: BookSourceInfo[]; failures: { collection: string; error: string }[] }>(
      `/api/novel?${sp.toString()}`,
      { signal }
    );
  },

  /** 小说发现：分类标签 + 当前分类一页（cat=-1 为热门搜索兜底） */
  novelExplore: (source: BookSourceInfo, cat: number, page: number, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'explore', cat: String(cat), page: String(page),
      collection: source.collection, source: source.name,
    });
    return request<NovelExploreResponse>(`/api/novel?${sp.toString()}`, { signal });
  },

  novelSearch: (q: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'search', q, collection: source.collection, source: source.name,
    });
    return request<NovelSearchResponse>(`/api/novel?${sp.toString()}`, { signal });
  },

  novelInfo: (bookUrl: string, name: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'info', bookUrl, name, collection: source.collection, source: source.name,
    });
    return request<NovelInfoResponse>(`/api/novel?${sp.toString()}`, { signal });
  },

  novelToc: (tocUrl: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'toc', tocUrl, collection: source.collection, source: source.name,
    });
    return request<NovelTocResponse>(`/api/novel?${sp.toString()}`, { signal });
  },

  novelContent: (chapterUrl: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'content', chapterUrl, collection: source.collection, source: source.name,
    });
    return request<NovelContentResponse>(`/api/novel?${sp.toString()}`, { signal });
  },

  /** 漫画源清单：展开预置合集 + 客户端自加合集 */
  comicSources: (customCollections: string[], signal?: AbortSignal) => {
    const sp = new URLSearchParams({ action: 'sources' });
    if (customCollections.length > 0) sp.set('collections', customCollections.join(','));
    return request<{ list: BookSourceInfo[]; failures: { collection: string; error: string }[] }>(
      `/api/comic?${sp.toString()}`,
      { signal }
    );
  },

  comicExplore: (source: BookSourceInfo, cat: number, page: number, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'explore', cat: String(cat), page: String(page),
      collection: source.collection, source: source.name,
    });
    return request<NovelExploreResponse>(`/api/comic?${sp.toString()}`, { signal });
  },

  comicSearch: (q: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'search', q, collection: source.collection, source: source.name,
    });
    return request<NovelSearchResponse>(`/api/comic?${sp.toString()}`, { signal });
  },

  comicInfo: (bookUrl: string, name: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'info', bookUrl, name, collection: source.collection, source: source.name,
    });
    return request<NovelInfoResponse>(`/api/comic?${sp.toString()}`, { signal });
  },

  comicToc: (tocUrl: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'toc', tocUrl, collection: source.collection, source: source.name,
    });
    return request<NovelTocResponse>(`/api/comic?${sp.toString()}`, { signal });
  },

  comicContent: (chapterUrl: string, source: BookSourceInfo, signal?: AbortSignal) => {
    const sp = new URLSearchParams({
      action: 'content', chapterUrl, collection: source.collection, source: source.name,
    });
    return request<ComicContentResponse>(`/api/comic?${sp.toString()}`, { signal });
  },
};

export interface SearchFailure {
  sourceKey: string;
  error: string;
  timedOut?: boolean;
}

/** 聚合搜索流式消费：逐源回调 + 最终聚合结果（NDJSON 行协议，同 liveProbeStream） */
async function searchStream(
  wd: string,
  sources: SourceConfig[],
  filterAdult: boolean,
  onSource: (outcome: SourceSearchOutcome) => void,
  signal?: AbortSignal,
  startPage?: number
): Promise<SearchResponse> {
  const res = await fetch('/api/search?stream=1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ wd, sources, filterAdult, startPage }),
    signal,
  });
    throwForAuthStatus(res);
    if (!res.ok || !res.body) throw new ApiError(`请求失败 (${res.status})`, res.status);

    // done 事件缺失（流被截断）时退化为空结果，不让整次搜索报错
    let final: SearchResponse = { list: [], failures: [] };
    await consumeNdjson<SearchStreamEvent>(res, (event) => {
      if (event.type === 'source') {
        onSource(event);
      } else if (event.type === 'done') {
        final = { list: event.list, failures: event.failures, hasMore: event.hasMore, nextStartPage: event.nextStartPage, upstreamTotal: event.upstreamTotal, upstreamPageSize: event.upstreamPageSize };
      }
    });
    return final;
  }

export type { SearchResponse, SearchResultItem };
