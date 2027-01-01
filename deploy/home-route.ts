import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { artBaseOf, fetchArtClasses, fetchArtSection, matchArtCategory, parseClasses, type CmsClass } from '@/lib/art-lib';
import { cmsRequestHeaders, filterAdultResults, parseCmsJson, parseSearchList } from '@/lib/cms-parser';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { HomeCategory, HomeResponse, HomeSection, SearchResultItem, SourceConfig } from '@/lib/types';

export const runtime = 'nodejs';

/**
 * 首页动态内容：按当前所选采集站接口展示其最新更新与分类分区。
 * Apple CMS 接口特点：ac=list 带 class 分类树；ac=detail&pg=1 为最新列表（含海报）；
 * t=分类id 只匹配直接挂在该分类下的条目，一级分类下通常为空，
 * 因此分类分区改为并行取其二级分类最新条目后合并按更新时间排序。
 * 子请求预算：class/latest 2 个 + 每分区至多 3 个二级分类 × 4 分区 = 至多 14 个，
 * 远低于 Workers 免费版单次 50 个子请求上限。
 */
const HOME_CACHE_TTL = 5 * 60 * 1000;
const SECTION_ITEM_LIMIT = 16;
const MAX_SUBCATEGORIES = 3;
/** 年份筛选：上游 provide/vod 无年份参数（year/vod_year 均被忽略，h 是最近小时数），
 * 改为服务端按 pagesize=100 大页扫描、按 vod_year 过滤填充。扫描页数封顶控制子请求：
 * 单流至多 20 页（约 2000 条；上游不认 pagesize 时每页约 20 条，封顶放宽到 40 页），
 * 多子分类合并时每子分类至多 12 页，总子请求仍低于 Workers 免费版 50 上限。 */
const YEAR_SCAN_PAGESIZE = 100;
const YEAR_SCAN_MAX_PAGES = 20;
const YEAR_SCAN_MAX_PAGES_SMALL = 40;
const YEAR_SCAN_MAX_PAGES_PER_SUB = 12;
const YEAR_EARLIER_CUTOFF = 2010; // 「更早」= 2010 年以前
/** 一级分类展示优先级（名称包含匹配） */
const CATEGORY_PRIORITY = ['电影', '连续剧', '电视剧', '综艺', '动漫'];

/** 源地址常被整段复制为 .../provide/vod/?ac=list；拼接 ?ac=detail 前必须剥掉已有查询串，
 * 否则上游只认第一个 ac=list，返回无封面/无播放地址的列表模式（如奥斯卡资源）。 */
function cleanCmsBase(url: string): string {
  return url.split(/[?#]/)[0].replace(/\/+$/, '');
}

const ADULT_CATEGORY_RE = /伦理|福利|成人|写真|情色|激情|小说|美图|情事|自拍|偷拍|丝袜|美腿/;

interface TimedItem {
  item: SearchResultItem;
  time: string;
}

async function fetchCms(base: string, query: string): Promise<unknown> {
  const res = await fetchUpstream(`${base}?${query}`, {
    timeoutMs: 8000,
    headers: cmsRequestHeaders(),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return parseCmsJson(await res.text());
}

/** 原始列表转带更新时间的条目（parseSearchList 不保留 vod_time，分区合并排序需要） */
function toTimedItems(data: unknown, source: SourceConfig): TimedItem[] {
  const items = parseSearchList(data, source);
  const rawList = (data as { list?: unknown }).list;
  const raw = Array.isArray(rawList) ? rawList : [];
  return items.map((item, i) => ({
    item,
    time: String((raw[i] as Record<string, unknown> | undefined)?.vod_time ?? ''),
  }));
}

function mergeLatest(groups: TimedItem[][], limit: number): SearchResultItem[] {
  const seen = new Set<string>();
  return groups
    .flat()
    .filter(({ item }) => {
      if (!item.vodId || seen.has(item.vodId)) return false;
      seen.add(item.vodId);
      return true;
    })
    .sort((a, b) => b.time.localeCompare(a.time))
    .slice(0, limit)
    .map(({ item }) => item);
}

function pageCountOf(data: unknown): number {
  const n = Number((data as { pagecount?: unknown }).pagecount);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

interface CmsPage {
  groups: TimedItem[];
  pageCount: number;
  /** 上游原始列表条数（解析可能丢条目，偏移计算必须按原始条数） */
  rawCount: number;
  /** 上游声明的每页条数（limit 字段），无则 0 */
  limit: number;
  total: number;
}

function toCmsPage(data: unknown, source: SourceConfig): CmsPage {
  const rawList = (data as { list?: unknown }).list;
  const limit = Number((data as { limit?: unknown }).limit);
  const total = Number((data as { total?: unknown }).total);
  return {
    groups: toTimedItems(data, source),
    pageCount: pageCountOf(data),
    rawCount: Array.isArray(rawList) ? rawList.length : 0,
    limit: Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0,
    total: Number.isFinite(total) && total > 0 ? Math.floor(total) : 0,
  };
}

/**
 * 按本站每页 16 条取第 page 页，跨上游页补齐。
 * 有些采集站上游每页只有 10 条，只取一页再 slice(0,16) 只能出 10 条；
 * 这里先探上游页大小，再按偏移 (page-1)*16 定位起始上游页，连续取页拼满 16 条，
 * 总页数也按 16 条/页重算（优先用上游 total）。
 */
async function fetchPagedItems(
  fetchPage: (pg: number) => Promise<CmsPage>,
  page: number
): Promise<{ groups: TimedItem[]; pageCount: number; total: number }> {
  const first = await fetchPage(1);
  const pageSize = first.limit || first.rawCount;
  if (pageSize <= 0) return { groups: [], pageCount: 1, total: first.total };
  const uiPageCount = Math.max(
    1,
    Math.ceil((first.total || first.pageCount * pageSize) / SECTION_ITEM_LIMIT)
  );
  const offset = (page - 1) * SECTION_ITEM_LIMIT;
  const startPg = Math.floor(offset / pageSize) + 1;
  const startIdx = offset % pageSize;
  const collected: TimedItem[] = [];
  // 解析丢条目时 groups 与 rawCount 不等，偏移按 rawCount 推进、条目按 groups 收集，
  // 首个上游页需跳过的条目数按比例近似（正常源两者相等，精确跳过）
  let skip = startIdx;
  for (let pg = startPg; pg <= first.pageCount && collected.length < SECTION_ITEM_LIMIT; pg++) {
    const data = pg === 1 ? first : await fetchPage(pg);
    const rows = skip > 0 ? data.groups.slice(Math.min(skip, data.groups.length)) : data.groups;
    skip = 0;
    collected.push(...rows);
    if (data.rawCount < pageSize) break; // 已是上游末页
  }
  return {
    groups: collected.slice(0, SECTION_ITEM_LIMIT),
    pageCount: uiPageCount,
    total: first.total || first.pageCount * pageSize,
  };
}


/** 年份是否匹配：year 为四位年份字符串，或 'earlier' 表示 2010 年以前 */
function matchYear(item: SearchResultItem, year: string): boolean {
  const y = Number.parseInt(String(item.year ?? ''), 10);
  if (!Number.isFinite(y) || y <= 0) return false;
  return year === 'earlier' ? y < YEAR_EARLIER_CUTOFF : y === Number(year);
}

/**
 * 年份筛选取第 page 页：从上游第 1 页起大页扫描过滤，凑满 page*16+1 条即停
 * （多 1 条用来判断还有下一页）。扫描封顶内凑不满时按已凑到的条数出页，
 * 总页数只报到已确认的范围，避免点进不存在的尾页。
 */
async function fetchYearPagedItems(
  fetchPage: (pg: number) => Promise<CmsPage>,
  page: number,
  year: string,
  maxPages: number,
  /** 多子分类合并时返回全部已凑条目，由调用方合并排序后再切页 */
  returnAll = false
): Promise<{ groups: TimedItem[]; pageCount: number }> {
  const need = page * SECTION_ITEM_LIMIT + 1;
  const collected: TimedItem[] = [];
  const seen = new Set<string>();
  const first = await fetchPage(1);
  const pageSize = first.limit || first.rawCount;
  const cap = pageSize >= YEAR_SCAN_PAGESIZE ? maxPages : Math.max(maxPages, YEAR_SCAN_MAX_PAGES_SMALL);
  const scanLimit = Math.min(first.pageCount, cap);
  let exhausted = first.pageCount <= 1 || first.rawCount < pageSize;
  const absorb = (data: CmsPage) => {
    for (const row of data.groups) {
      if (!row.item.vodId || seen.has(row.item.vodId) || !matchYear(row.item, year)) continue;
      seen.add(row.item.vodId);
      collected.push(row);
    }
  };
  absorb(first);
  for (let start = 2; start <= scanLimit && collected.length < need; start += 8) {
    const batch = Array.from(
      { length: Math.min(8, scanLimit - start + 1) },
      (_, i) => start + i
    );
    const pages = await Promise.all(
      batch.map(async (pg) => {
        try {
          return await fetchPage(pg);
        } catch {
          // 上游偶发超时/重置会让年份页条数骤减，失败页重试一次再放弃
          try {
            return await fetchPage(pg);
          } catch {
            return null;
          }
        }
      })
    );
    for (const data of pages) {
      if (!data) continue;
      absorb(data);
      if (data.rawCount < pageSize) exhausted = true;
    }
    if (exhausted) break;
  }
  const offset = (page - 1) * SECTION_ITEM_LIMIT;
  const groups = returnAll ? collected : collected.slice(offset, offset + SECTION_ITEM_LIMIT);
  const confirmedPages = Math.max(1, Math.ceil(collected.length / SECTION_ITEM_LIMIT));
  return {
    groups,
    // 凑到 need 条说明至少还有下一页；扫描封顶未凑满时只报已确认页数
    pageCount: collected.length >= need ? page + 1 : confirmedPages,
  };
}

function buildCategoryTree(classes: CmsClass[], filterAdult: boolean, kind: 'vod' | 'art' = 'vod'): HomeCategory[] {
  const visible = classes.filter((c) => !(filterAdult && ADULT_CATEGORY_RE.test(c.type_name)));
  const byId = new Map<number, HomeCategory>();
  visible.forEach((c) => byId.set(c.type_id, { id: c.type_id, name: c.type_name, children: [], kind }));
  const roots: HomeCategory[] = [];
  visible.forEach((c) => {
    const node = byId.get(c.type_id)!;
    const parent = c.type_pid !== 0 ? byId.get(c.type_pid) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  });
  if (kind !== 'vod') return roots;
  const rank = (name: string) => {
    if (name.includes('解说')) return CATEGORY_PRIORITY.length + 1;
    const idx = CATEGORY_PRIORITY.findIndex((p) => name.includes(p));
    return idx === -1 ? CATEGORY_PRIORITY.length : idx;
  };
  roots.sort((a, b) => rank(a.name) - rank(b.name));
  return roots;
}

/** 取某个分类第 page 页：并行取至多 3 个二级分类的同页，合并按更新时间排序取 16 条 */
async function fetchCategorySection(
  base: string,
  source: SourceConfig,
  classes: CmsClass[],
  cat: CmsClass,
  page: number,
  filterAdult: boolean,
  year = ''
): Promise<HomeSection | null> {
  const subs = classes
    .filter(
      (c) =>
        c.type_pid === cat.type_id &&
        !(filterAdult && ADULT_CATEGORY_RE.test(c.type_name))
    )
    .slice(0, MAX_SUBCATEGORIES);
  const typeIds = subs.length > 0 ? subs.map((c) => c.type_id) : [cat.type_id];
  const results = await Promise.all(
    typeIds.map(async (tid) => {
      try {
        if (year) {
          return await fetchYearPagedItems(
            async (pg) =>
              toCmsPage(
                await fetchCms(base, `ac=detail&t=${tid}&pg=${pg}&pagesize=${YEAR_SCAN_PAGESIZE}`),
                source
              ),
            page,
            year,
            typeIds.length > 1 ? YEAR_SCAN_MAX_PAGES_PER_SUB : YEAR_SCAN_MAX_PAGES,
            true
          );
        }
        return await fetchPagedItems(
          async (pg) => toCmsPage(await fetchCms(base, `ac=detail&t=${tid}&pg=${pg}`), source),
          page
        );
      } catch {
        return { groups: [] as TimedItem[], pageCount: 1 };
      }
    })
  );
  const items = filterAdultResults(
    mergeLatest(
      results.map((r) => r.groups),
      year ? page * SECTION_ITEM_LIMIT : SECTION_ITEM_LIMIT
    ),
    filterAdult
  ).slice(year ? (page - 1) * SECTION_ITEM_LIMIT : 0, page * SECTION_ITEM_LIMIT);
  if (items.length === 0 && page === 1) return null;
  return {
    key: `cat:${cat.type_id}`,
    title: cat.type_name,
    items,
    page,
    pageCount: Math.max(...results.map((r) => r.pageCount)),
  };
}

/**
 * vod 分类为空时回退 art 接口：按分类名（及子分类名）匹配 art 分类取数。
 * art 关闭/无匹配/无数据时返回空分区，前端显示空状态而非加载失败。
 */
async function fetchArtFallbackSection(
  source: SourceConfig,
  classes: CmsClass[],
  cat: CmsClass,
  page: number,
  filterAdult: boolean
): Promise<HomeSection> {
  const empty: HomeSection = { key: `cat:${cat.type_id}`, title: cat.type_name, items: [], page, pageCount: 1 };
  // 黄色过滤开启时成人/图文类分类不走 art 取数（分类本身也已被过滤不展示）
  if (filterAdult && ADULT_CATEGORY_RE.test(cat.type_name)) return empty;
  const artBase = artBaseOf(source.url);
  if (!artBase) return empty;
  const artClasses = await fetchArtClasses(artBase);
  if (!artClasses) return empty;
  const names = [cat.type_name, ...classes.filter((c) => c.type_pid === cat.type_id).map((c) => c.type_name)];
  const matched = matchArtCategory(names, artClasses);
  if (!matched) return empty;
  return fetchArtSection(artBase, source, artClasses, matched, page, empty.key, cat.type_name);
}

async function handlePost(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: { source?: SourceConfig; filterAdult?: boolean; section?: string; page?: number; year?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }
  const source = body.source;
  if (!source || !/^https?:\/\//.test(source.url || '')) {
    return NextResponse.json({ error: '无效的源地址' }, { status: 400 });
  }
  const filterAdult = body.filterAdult !== false;
  const base = cleanCmsBase(source.url);

  const sectionKey = typeof body.section === 'string' ? body.section : '';
  const page = Math.min(10000, Math.max(1, Math.floor(Number(body.page) || 1)));
  const year =
    typeof body.year === 'string' && (/^\d{4}$/.test(body.year) || body.year === 'earlier')
      ? body.year
      : '';
  const cacheKey = `home:${base}:${filterAdult ? 1 : 0}:${sectionKey}:${sectionKey ? page : 1}:${year}`;
  const cached = getCache<HomeResponse>(cacheKey);
  if (cached) return NextResponse.json(cached);

  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) {
    return NextResponse.json({ error: verdict.reason }, { status: 400 });
  }

  try {
    // 分页请求：只取当前标签一页（最新更新 1 个子请求，分类至多 1+3 个）
    if (sectionKey) {
      let section: HomeSection | null = null;
      if (sectionKey === 'latest') {
        const paged = year
          ? await fetchYearPagedItems(
              async (pg) =>
                toCmsPage(
                  await fetchCms(base, `ac=detail&pg=${pg}&pagesize=${YEAR_SCAN_PAGESIZE}`),
                  source
                ),
              page,
              year,
              YEAR_SCAN_MAX_PAGES
            )
          : await fetchPagedItems(
              async (pg) => toCmsPage(await fetchCms(base, `ac=detail&pg=${pg}`), source),
              page
            );
        const items = filterAdultResults(
          mergeLatest([paged.groups], SECTION_ITEM_LIMIT),
          filterAdult
        );
        section = { key: 'latest', title: '最新更新', items, page, pageCount: paged.pageCount };
      } else if (sectionKey.startsWith('cat:')) {
        const catId = Number(sectionKey.slice(4));
        const classes = parseClasses(await fetchCms(base, 'ac=list&pg=1'));
        const cat = classes.find((c) => c.type_id === catId);
        if (!cat) {
          return NextResponse.json({ error: '分类不存在' }, { status: 400 });
        }
        section = await fetchCategorySection(base, source, classes, cat, page, filterAdult, year);
        if (!year && (!section || section.items.length === 0)) {
          section = await fetchArtFallbackSection(source, classes, cat, page, filterAdult);
        }
        if (!section) {
          section = { key: sectionKey, title: cat.type_name, items: [], page, pageCount: 1 };
        }
      } else if (sectionKey.startsWith('artcat:')) {
        const catId = Number(sectionKey.slice(7));
        const artBase = artBaseOf(source.url);
        const artClasses = !filterAdult && artBase ? await fetchArtClasses(artBase) : null;
        const cat = artClasses?.find((c) => c.type_id === catId);
        section =
          artBase && artClasses && cat
            ? await fetchArtSection(artBase, source, artClasses, cat, page, sectionKey, cat.type_name)
            : { key: sectionKey, title: '', items: [], page, pageCount: 1, kind: 'art' };
      } else {
        return NextResponse.json({ error: '无效的分区' }, { status: 400 });
      }
      const result: HomeResponse = { sourceName: source.name, sections: [section] };
      setCache(cacheKey, result, HOME_CACHE_TTL);
      return NextResponse.json(result);
    }

    const [listData, latestData] = await Promise.all([
      fetchCms(base, 'ac=list&pg=1'),
      fetchCms(base, 'ac=detail&pg=1'),
    ]);

    const classes = parseClasses(listData);
    const categories = buildCategoryTree(classes, filterAdult);

    // 黄色过滤关闭时，把 art 一级分类并入标签（保守处理：过滤开启时不展示图文分类）
    if (!filterAdult) {
      const artBase = artBaseOf(source.url);
      const artClasses = artBase ? await fetchArtClasses(artBase) : null;
      if (artClasses) {
        const vodNames = new Set(categories.map((c) => c.name));
        for (const root of buildCategoryTree(artClasses, false, 'art')) {
          if (vodNames.has(root.name)) root.name = `${root.name}（图文）`;
          categories.push(root);
        }
      }
    }

    const sections: HomeSection[] = [];
    const latestPaged = await fetchPagedItems(async (pg) => {
      if (pg === 1) return toCmsPage(latestData, source);
      return toCmsPage(await fetchCms(base, `ac=detail&pg=${pg}`), source);
    }, 1);
    const latest = filterAdultResults(
      mergeLatest([latestPaged.groups], SECTION_ITEM_LIMIT),
      filterAdult
    );
    sections.push({ key: 'latest', title: '最新更新', items: latest, page: 1, pageCount: latestPaged.pageCount });

    if (latest.length === 0 && categories.length === 0) {
      return NextResponse.json({ error: '该源暂无可展示内容' }, { status: 502 });
    }
    const result: HomeResponse = {
      sourceName: source.name,
      sourceTotal: latestPaged.total,
      sections,
      categories,
    };
    setCache(cacheKey, result, HOME_CACHE_TTL);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '请求失败' },
      { status: 502 }
    );
  }
}


/** 顶层兜底：任何未捕获异常都返回 JSON 502，避免整页 Internal Server Error */
export async function POST(req: Request) {
  try {
    return await handlePost(req);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '请求失败' },
      { status: 502 }
    );
  }
}
