import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { cmsRequestHeaders, filterAdultResults, filterRelevantResults, normalizeTitle, parseCmsJson, parseSearchList } from '@/lib/cms-parser';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { SearchResponse, SearchStreamEvent, SourceConfig, SourceSearchOutcome } from '@/lib/types';

export const runtime = 'nodejs';

interface SearchBody {
  wd: string;
  sources: SourceConfig[];
  filterAdult?: boolean;
  /** 上游搜索起始页（续抓/直达任意展示页时传对应上游页），默认 1 */
  startPage?: number;
  /** 本批最多抓取的上游页数（直达抓取时只抓覆盖该展示页的 1–2 页），默认 SEARCH_MAX_PAGES */
  pageCount?: number;
  /** 保持上游原始顺序不按名称排序（直达抓取需按偏移切片，排序会错位） */
  preserveOrder?: boolean;
}

/** 搜索结果短缓存：同一关键词 + 同一组源在 TTL 内直接返回（播放页返回搜索页等场景） */
const SEARCH_CACHE_TTL = 5 * 60 * 1000;

/** 源地址常被整段复制为 .../provide/vod/?ac=list；拼接 ?ac=detail 前必须剥掉已有查询串，
 * 否则上游只认第一个 ac=list，返回无封面/无播放地址的列表模式（如奥斯卡资源）。 */
function cleanCmsBase(url: string): string {
  return url.split(/[?#]/)[0].replace(/\/+$/, '');
}


/** 缓存键：wd + 成人过滤 + 排序后的源地址集合（直接用完整字符串，避免哈希碰撞串缓存） */
function searchCacheKey(wd: string, sources: SourceConfig[], filterAdult: boolean, startPage: number, pageCount: number, preserveOrder: boolean): string {
  const urls = sources.map((s) => s.url.replace(/\/+$/, '')).sort().join('|');
  return `search:${wd}\n${filterAdult ? 1 : 0}\n${startPage}\n${pageCount}\n${preserveOrder ? 1 : 0}\n${urls}`;
}

/**
 * 每个源最多抓取的页数。
 * 第一页响应会带回 pagecount（源站真实总页数），实际抓取页数 = min(pagecount, 该值)。
 * 默认 5；页与页之间并行请求，单页失败只丢弃该页。
 */
const SEARCH_MAX_PAGES = (() => {
  const n = parseInt(process.env.SEARCH_MAX_PAGES || '5', 10);
  if (!Number.isFinite(n)) return 5;
  return Math.min(50, Math.max(1, n));
})();

/**
 * 一次搜索请求的子请求总预算（页数合计）。Workers 免费版单次调用 50 个子请求，
 * 留 10 个余量给运行时/其他调用。单选模式下 1 个源可抓满 SEARCH_MAX_PAGES 页；
 * 若客户端传入多个源，按源数均分预算，避免 源数×页数 打爆子请求上限导致全源失败
 * （这正是当初把 SEARCH_MAX_PAGES 压到 1 的原因）。
 */
const SEARCH_TOTAL_PAGE_BUDGET = 40;

/**
 * 单源总死线（毫秒）：该源所有分页请求必须在时限内完成，到点中断在途请求并标记超时。
 * 没有它时慢源最坏要等「首页 8s + 后续页并行 8s」，拖垮整体响应。
 * 环境变量 SEARCH_SOURCE_TIMEOUT_MS 可配，默认 10s。
 */
const SEARCH_SOURCE_TIMEOUT_MS = (() => {
  const n = parseInt(process.env.SEARCH_SOURCE_TIMEOUT_MS || '10000', 10);
  if (!Number.isFinite(n)) return 10000;
  return Math.min(60000, Math.max(3000, n));
})();

/** AbortSignal.timeout / 源级死线中断均以 TimeoutError 语义呈现（直接抛出或挂在 cause 上） */
function isTimeoutError(err: unknown): boolean {
  const candidates: unknown[] = [err, err instanceof Error ? err.cause : undefined];
  return candidates.some((e) => e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'));
}

/**
 * 服务端聚合搜索：并行请求所有选中源，任一源失败不影响整体。
 * 每个源先取第一页并读取 pagecount，再并行抓取后续页（上限 SEARCH_MAX_PAGES），
 * 整源受 SEARCH_SOURCE_TIMEOUT_MS 总死线约束。
 * 旧版在浏览器里打满 N 个请求（暴露用户 IP、无法缓存、超时失控），现全部上移。
 */
async function searchSource(source: SourceConfig, wd: string, maxPages: number, startPage = 1): Promise<SourceSearchOutcome> {
  const start = Date.now();
  const finish = (outcome: Omit<SourceSearchOutcome, 'ms'>): SourceSearchOutcome => ({
    ...outcome,
    ms: Date.now() - start,
  });

  if (!/^https?:\/\//.test(source.url || '')) {
    return finish({ sourceKey: source.key, ok: false, list: [], error: '无效的源地址' });
  }
  // 用户可控地址发起服务端请求，必须先过 SSRF 校验（协议白名单 + 内网/保留地址）
  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) {
    return finish({ sourceKey: source.key, ok: false, list: [], error: verdict.reason });
  }

  // 死线到点中断该源所有在途分页请求，避免后台继续空耗
  const controller = new AbortController();
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<SourceSearchOutcome>((resolve) => {
    deadlineTimer = setTimeout(() => {
      controller.abort(new DOMException('源搜索超时', 'TimeoutError'));
      resolve(
        finish({
          sourceKey: source.key,
          ok: false,
          list: [],
          error: `请求超时（>${Math.round(SEARCH_SOURCE_TIMEOUT_MS / 1000)}s）`,
          timedOut: true,
        })
      );
    }, SEARCH_SOURCE_TIMEOUT_MS);
  });

  const base = cleanCmsBase(source.url);
  const fetchPage = async (page: number) => {
    const api = `${base}?ac=videolist&wd=${encodeURIComponent(wd)}&pg=${page}`;
    const res = await fetchUpstream(api, {
      timeoutMs: 8000,
      headers: cmsRequestHeaders(),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    // 部分源（如奥斯卡/Hlzy）禁用搜索接口，返回纯文本 "err not serarch"/"禁止搜索"
    if (!text.trimStart().startsWith('{')) {
      const err = new Error('该源不支持搜索') as Error & { unsupported?: boolean };
      err.unsupported = true;
      throw err;
    }
    return parseCmsJson(text);
  };

  const run = async (): Promise<SourceSearchOutcome> => {
    const first = await fetchPage(startPage);
    const list = parseSearchList(first, source);
    // 源站真实总页数；pagecount 缺失或非法时视为只有起始页
    const rawPageCount = parseInt(String((first as { pagecount?: unknown }).pagecount ?? '1'), 10);
    const totalPages = Number.isFinite(rawPageCount) ? Math.max(1, rawPageCount) : 1;
    // 上游该关键字总数据量（total）；缺失时按 总页数×本页条数 估算
    const rawLimit = parseInt(String((first as { limit?: unknown }).limit ?? ''), 10);
    const pageSize = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : Math.max(1, list.length);
    const rawTotal = parseInt(String((first as { total?: unknown }).total ?? ''), 10);
    const total = Number.isFinite(rawTotal) && rawTotal >= 0
      ? rawTotal
      : totalPages * Math.max(1, list.length);
    // 本批抓取页数 = 配置上限与剩余页数取较小者（续抓时 startPage>1）
    const fetchCount = Math.max(0, Math.min(maxPages, totalPages - startPage + 1));
    if (fetchCount > 1) {
      const extraPages = await Promise.all(
        Array.from({ length: fetchCount - 1 }, (_, i) => startPage + i + 1).map(async (page) => {
          try {
            return parseSearchList(await fetchPage(page), source);
          } catch {
            return [];
          }
        })
      );
      list.push(...extraPages.flat());
    }
    return {
      sourceKey: source.key,
      ok: true,
      list,
      totalPages,
      total,
      pageSize,
      fetchedThrough: startPage + Math.max(1, fetchCount) - 1,
    };
  };

  try {
    // 死线先到时 run 仍会在后台被 abort 并 reject，必须先挂 catch 防未处理 rejection
    const runPromise = run()
      .then(finish)
      .catch((err: unknown): SourceSearchOutcome =>
        finish({
          sourceKey: source.key,
          ok: false,
          list: [],
          error: err instanceof Error ? err.message : '请求失败',
          timedOut: isTimeoutError(err),
          unsupported: !!(err as { unsupported?: boolean })?.unsupported,
        })
      );
    return await Promise.race([runPromise, deadline]);
  } catch (err) {
    return finish({
      sourceKey: source.key,
      ok: false,
      list: [],
      error: err instanceof Error ? err.message : '请求失败',
      timedOut: isTimeoutError(err),
    });
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
  }
}

/** 合并 + 去重 + 过滤 + 排序，stream 与非 stream 两种模式共用 */
function aggregateOutcomes(
  outcomes: SourceSearchOutcome[],
  wd: string,
  filterAdult: boolean,
  startPage = 1,
  maxPagesPerSource = SEARCH_MAX_PAGES,
  preserveOrder = false
): SearchResponse {
  const seen = new Set<string>();
  let list = outcomes.flatMap((o) => o.list).filter((item) => {
    const key = `${item.sourceKey}_${item.vodId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  list = filterAdultResults(list, filterAdult);
  // 部分源站做分词/OR 模糊搜索（搜「摔跤吧！爸爸」返回一堆「爸爸XXX」），按关键词过滤
  list = filterRelevantResults(list, wd);

  // 精确命中（忽略标点差异）排在最前，其余按名称（与旧版一致），名称相同按源名；
  // 直达抓取（preserveOrder）保持上游顺序，前端按偏移切片才不错位
  const exact = normalizeTitle(wd);
  if (!preserveOrder) list.sort((a, b) => {
    const aExact = normalizeTitle(a.name || '') === exact ? 0 : 1;
    const bExact = normalizeTitle(b.name || '') === exact ? 0 : 1;
    if (aExact !== bExact) return aExact - bExact;
    const nameCompare = (a.name || '').localeCompare(b.name || '', 'zh-Hans-CN');
    if (nameCompare !== 0) return nameCompare;
    return (a.sourceName || '').localeCompare(b.sourceName || '', 'zh-Hans-CN');
  });

  const failures = outcomes
    .filter((o) => !o.ok)
    .map((o) => ({
      sourceKey: o.sourceKey,
      error: o.error || '请求失败',
      timedOut: o.timedOut,
      unsupported: o.unsupported,
    }));

  // 任一源上游总页数超过本批抓到的最后一页，即可续抓下一批
  const hasMore = outcomes.some(
    (o) => o.ok && (o.totalPages ?? 1) > (o.fetchedThrough ?? startPage)
  );
  // 上游 total 是过滤前原始数：部分源做 OR 模糊搜索（搜「Stacy cruz」森林返回 17 条，
  // 只有 1 条同时含两词，其余被相关性过滤），直接标注会与展示数对不上。
  // 从第 1 页起且所有成功源都已抓完全部上游页时，实际总数就是过滤后条数；
  // 未抓完（续抓/直达切片）时无法预知过滤后总数，仍用上游 total 算总页数。
  const fetchedAll =
    startPage === 1 &&
    outcomes.some((o) => o.ok) &&
    outcomes.every((o) => !o.ok || (o.fetchedThrough ?? startPage) >= (o.totalPages ?? 1));
  const upstreamTotal = fetchedAll
    ? list.length
    : outcomes.reduce((sum, o) => sum + (o.ok ? (o.total ?? 0) : 0), 0);
  const upstreamPageSize = outcomes.find((o) => o.ok && o.pageSize)?.pageSize;
  return { list, failures, hasMore, nextStartPage: startPage + maxPagesPerSource, upstreamTotal, upstreamPageSize };
}

/**
 * 服务端聚合搜索：
 * - 默认返回完整 JSON（换源流程使用）；
 * - `?stream=1` 以 NDJSON 逐源推送（完成一个推一条，健康源的结果不再等坏源超时），
 *   最终推送聚合后的 done 事件并写入短缓存。
 */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: SearchBody;
  try {
    body = (await req.json()) as SearchBody;
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }

  const wd = (body.wd || '').trim();
  if (!wd || wd.length > 100) {
    return NextResponse.json({ error: '搜索关键词无效' }, { status: 400 });
  }
  if (!Array.isArray(body.sources) || body.sources.length === 0) {
    return NextResponse.json({ error: '请至少选择一个点播源' }, { status: 400 });
  }
  const sources = body.sources.slice(0, SEARCH_TOTAL_PAGE_BUDGET);
  // 按源数均分子请求预算：单选 1 源抓满 SEARCH_MAX_PAGES 页，多源自动降页数保总预算
  const maxPagesPerSource = Math.max(
    1,
    Math.min(SEARCH_MAX_PAGES, Math.floor(SEARCH_TOTAL_PAGE_BUDGET / sources.length))
  );
  const filterAdult = body.filterAdult !== false;
  const startPage = Math.min(10000, Math.max(1, Math.floor(body.startPage || 1) || 1));
  const pageCount = Math.min(
    maxPagesPerSource,
    Math.max(1, Math.floor(body.pageCount || maxPagesPerSource) || maxPagesPerSource)
  );
  const preserveOrder = body.preserveOrder === true;

  const cacheKey = searchCacheKey(wd, sources, filterAdult, startPage, pageCount, preserveOrder);
  const cached = getCache<SearchResponse>(cacheKey);
  if (cached) {
    // 流式模式下缓存命中也要走 done 事件，客户端解析逻辑保持单一
    if (new URL(req.url).searchParams.get('stream') === '1') {
      const event: SearchStreamEvent = {
        type: 'done',
        list: cached.list,
        failures: cached.failures,
        hasMore: cached.hasMore,
        nextStartPage: cached.nextStartPage,
        upstreamTotal: cached.upstreamTotal,
        upstreamPageSize: cached.upstreamPageSize,
      };
      return new Response(JSON.stringify(event) + '\n', {
        headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    }
    return NextResponse.json(cached);
  }

  const isStream = new URL(req.url).searchParams.get('stream') === '1';
  if (!isStream) {
    const outcomes = await Promise.all(
      sources.map((source) => searchSource(source, wd, pageCount, startPage))
    );
    const payload = aggregateOutcomes(outcomes, wd, filterAdult, startPage, pageCount, preserveOrder);
    setCache(cacheKey, payload, SEARCH_CACHE_TTL);
    return NextResponse.json(payload);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (event: SearchStreamEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        } catch {
          closed = true; // 客户端已断开
        }
      };

      // 逐源结算即推送；outcomes 按下标回填保证聚合顺序稳定
      const outcomes: SourceSearchOutcome[] = new Array(sources.length);
      await Promise.all(
        sources.map(async (source, i) => {
          const outcome = await searchSource(source, wd, pageCount, startPage);
          outcomes[i] = outcome;
          // 中间结果与最终结果共用去重和过滤规则，避免无关/成人条目短暂出现在页面上。
          const { list } = aggregateOutcomes([outcome], wd, filterAdult, startPage, pageCount, preserveOrder);
          send({ type: 'source', ...outcome, list });
        })
      );

      const payload = aggregateOutcomes(outcomes, wd, filterAdult, startPage, pageCount, preserveOrder);
      setCache(cacheKey, payload, SEARCH_CACHE_TTL);
      send({
        type: 'done',
        list: payload.list,
        failures: payload.failures,
        hasMore: payload.hasMore,
        nextStartPage: payload.nextStartPage,
        upstreamTotal: payload.upstreamTotal,
        upstreamPageSize: payload.upstreamPageSize,
      });
      closed = true;
      try {
        controller.close();
      } catch { /* 已断开 */ }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}
