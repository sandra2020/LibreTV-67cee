import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { cmsRequestHeaders, filterAdultResults, parseCmsJson, parseSearchList } from '@/lib/cms-parser';
import { fetchUpstream, getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { HomeResponse, HomeSection, SearchResultItem, SourceConfig } from '@/lib/types';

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
const MAX_SECTIONS = 4;
const MAX_SUBCATEGORIES = 3;
/** 一级分类展示优先级（名称包含匹配） */
const CATEGORY_PRIORITY = ['电影', '连续剧', '电视剧', '综艺', '动漫'];
const ADULT_CATEGORY_RE = /伦理|福利|成人|写真|情色|激情/;

interface CmsClass {
  type_id: number;
  type_pid: number;
  type_name: string;
}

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

export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: { source?: SourceConfig; filterAdult?: boolean };
  try {
    body = (await req.json()) as { source?: SourceConfig; filterAdult?: boolean };
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }
  const source = body.source;
  if (!source || !/^https?:\/\//.test(source.url || '')) {
    return NextResponse.json({ error: '无效的源地址' }, { status: 400 });
  }
  const filterAdult = body.filterAdult !== false;
  const base = source.url.replace(/\/+$/, '');

  const cacheKey = `home:${base}:${filterAdult ? 1 : 0}`;
  const cached = getCache<HomeResponse>(cacheKey);
  if (cached) return NextResponse.json(cached);

  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) {
    return NextResponse.json({ error: verdict.reason }, { status: 400 });
  }

  try {
    const [listData, latestData] = await Promise.all([
      fetchCms(base, 'ac=list&pg=1'),
      fetchCms(base, 'ac=detail&pg=1'),
    ]);

    const rawClass = (listData as { class?: unknown }).class;
    const classes: CmsClass[] = (Array.isArray(rawClass) ? rawClass : [])
      .map((c) => {
        const row = c as Record<string, unknown>;
        return {
          type_id: Number(row.type_id),
          type_pid: Number(row.type_pid ?? 0),
          type_name: String(row.type_name ?? ''),
        };
      })
      .filter((c) => Number.isFinite(c.type_id) && c.type_name);

    const sections: HomeSection[] = [];
    const latest = filterAdultResults(
      mergeLatest([toTimedItems(latestData, source)], SECTION_ITEM_LIMIT),
      filterAdult
    );
    if (latest.length > 0) sections.push({ title: '最新更新', items: latest });

    const topCategories = classes
      .filter((c) => c.type_pid === 0 && !(filterAdult && ADULT_CATEGORY_RE.test(c.type_name)))
      .sort((a, b) => {
        const rank = (name: string) => {
          // 「电影解说」等衍生分类不占电影分区名额，排到最后
          if (name.includes('解说')) return CATEGORY_PRIORITY.length + 1;
          const idx = CATEGORY_PRIORITY.findIndex((p) => name.includes(p));
          return idx === -1 ? CATEGORY_PRIORITY.length : idx;
        };
        return rank(a.type_name) - rank(b.type_name);
      })
      .slice(0, MAX_SECTIONS);

    const categorySections = await Promise.all(
      topCategories.map(async (cat): Promise<HomeSection | null> => {
        const subs = classes
          .filter(
            (c) =>
              c.type_pid === cat.type_id &&
              !(filterAdult && ADULT_CATEGORY_RE.test(c.type_name))
          )
          .slice(0, MAX_SUBCATEGORIES);
        const typeIds = subs.length > 0 ? subs.map((c) => c.type_id) : [cat.type_id];
        const groups = await Promise.all(
          typeIds.map(async (tid) => {
            try {
              return toTimedItems(await fetchCms(base, `ac=detail&t=${tid}&pg=1`), source);
            } catch {
              return [];
            }
          })
        );
        const items = filterAdultResults(mergeLatest(groups, SECTION_ITEM_LIMIT), filterAdult);
        return items.length > 0 ? { title: cat.type_name, items } : null;
      })
    );
    sections.push(...categorySections.filter((s): s is HomeSection => s !== null));

    if (sections.length === 0) {
      return NextResponse.json({ error: '该源暂无可展示内容' }, { status: 502 });
    }
    const result: HomeResponse = { sourceName: source.name, sections };
    setCache(cacheKey, result, HOME_CACHE_TTL);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '请求失败' },
      { status: 502 }
    );
  }
}
