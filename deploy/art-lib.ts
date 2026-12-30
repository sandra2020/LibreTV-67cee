import { cmsRequestHeaders, parseCmsJson } from './cms-parser';
import { fetchUpstream, getCache, setCache } from './fetch-utils';
import type { HomeSection, SearchResultItem, SourceConfig } from './types';

/**
 * Apple CMS 图文（art）接口支持：小说 / 美图 / 写真等分类在 vod 接口下通常无数据，
 * 内容实际挂在同站的 /api.php/provide/art 下（分类树与 vod 相互独立）。
 * 部分源站 art 接口直接返回纯文本 "closed"，此时视为无图文数据，不报错。
 */

export interface CmsClass {
  type_id: number;
  type_pid: number;
  type_name: string;
}

const ART_CACHE_TTL = 5 * 60 * 1000;
const SECTION_ITEM_LIMIT = 16;
const MAX_SUBCATEGORIES = 3;

/** 由 vod 接口地址推导 art 接口地址；兼容尾斜杠与 /from/xxx、/at/json 等后缀 */
export function artBaseOf(sourceUrl: string): string | null {
  // 同 home-route：剥掉 ?ac=list 等已有查询串再推导 art 地址
  const base = sourceUrl.split(/[?#]/)[0].replace(/\/+$/, '');
  const m = base.match(/^(.*\/provide)\/vod((?:\/(?:from|at)\/[^/?#]+)*)$/);
  if (m) return `${m[1]}/art${m[2]}`;
  // 兜底：地址以 /vod 结尾的非标准写法
  if (/\/vod$/.test(base)) return base.replace(/\/vod$/, '/art');
  return null;
}

export function parseClasses(listData: unknown): CmsClass[] {
  const rawClass = (listData as { class?: unknown } | null)?.class;
  return (Array.isArray(rawClass) ? rawClass : [])
    .map((c) => {
      const row = c as Record<string, unknown>;
      return {
        type_id: Number(row.type_id),
        type_pid: Number(row.type_pid ?? 0),
        type_name: String(row.type_name ?? ''),
      };
    })
    .filter((c) => Number.isFinite(c.type_id) && c.type_name);
}

/** 请求 CMS 接口并解析 JSON；art 关闭时源站返回纯文本 "closed"，解析失败返回 null */
export async function fetchCmsJson(base: string, query: string): Promise<unknown | null> {
  const res = await fetchUpstream(`${base}?${query}`, {
    timeoutMs: 8000,
    headers: cmsRequestHeaders(),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (!text.trimStart().startsWith('{')) return null;
  try {
    return parseCmsJson(text);
  } catch {
    return null;
  }
}

/**
 * 取 art 分类树（5 分钟缓存，含"已关闭"的否定结果，避免每次首页都探测）。
 * 返回 null = 该源不提供图文接口。
 */
export async function fetchArtClasses(artBase: string): Promise<CmsClass[] | null> {
  const cacheKey = `art-classes:${artBase}`;
  const cached = getCache<{ classes: CmsClass[] | null }>(cacheKey);
  if (cached) return cached.classes;
  let classes: CmsClass[] | null = null;
  try {
    const data = await fetchCmsJson(artBase, 'ac=list&pg=1');
    if (data) {
      const parsed = parseClasses(data);
      classes = parsed.length > 0 ? parsed : null;
    }
  } catch {
    classes = null;
  }
  setCache(cacheKey, { classes }, ART_CACHE_TTL);
  return classes;
}

/**
 * 部分图床 HTTPS 源站已失效（521），HTTP 却正常（如森林 tu.fhpicpic.com，
 * 实测 https 521 / http 200 image/jpeg）。这类域名降级为 http 再走本站代理，
 * 否则阅读弹窗与封面全裂。新增失效域名往集合里加即可。
 */
const HTTPS_BROKEN_IMAGE_HOSTS = new Set(['tu.fhpicpic.com']);

export function fixArtImageUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:' && HTTPS_BROKEN_IMAGE_HOSTS.has(u.hostname.toLowerCase())) {
      u.protocol = 'http:';
      return u.toString();
    }
  } catch {
    /* 非完整 URL 原样返回 */
  }
  return url;
}

function firstImgSrc(html: string): string | undefined {
  const m = html.match(/<img[^>]+(?:data-src|src)\s*=\s*["']([^"']+)["']/i);
  return m?.[1];
}

function artRowToItem(row: Record<string, unknown>, source: SourceConfig): SearchResultItem {
  const rawPic =
    (typeof row.art_pic === 'string' && row.art_pic) ||
    (typeof row.art_content === 'string' ? firstImgSrc(row.art_content) : undefined) ||
    undefined;
  const pic = rawPic ? fixArtImageUrl(rawPic) : undefined;
  return {
    sourceKey: source.key,
    sourceName: source.name,
    vodId: `art:${String(row.art_id ?? '')}`,
    name: String(row.art_name ?? ''),
    pic,
    typeName: typeof row.type_name === 'string' ? row.type_name : undefined,
    remarks: typeof row.type_name === 'string' ? row.type_name : undefined,
    sourceUrl: source.url,
    isAdult: source.isAdult,
    kind: 'art',
  };
}

/**
 * 取某个 art 分类第 page 页：有子分类时并行取至多 3 个子分类合并（同 vod 分区逻辑），
 * 否则直接取该分类。无数据返回 items 为空的分区（不抛错，前端显示空状态）。
 */
export async function fetchArtSection(
  artBase: string,
  source: SourceConfig,
  classes: CmsClass[],
  cat: CmsClass,
  page: number,
  key: string,
  title: string
): Promise<HomeSection> {
  const subs = classes.filter((c) => c.type_pid === cat.type_id).slice(0, MAX_SUBCATEGORIES);
  const typeIds = subs.length > 0 ? subs.map((c) => c.type_id) : [cat.type_id];
  const results = await Promise.all(
    typeIds.map(async (tid) => {
      try {
        const data = await fetchCmsJson(artBase, `ac=detail&t=${tid}&pg=${page}`);
        const rawList = (data as { list?: unknown } | null)?.list;
        const rows = (Array.isArray(rawList) ? rawList : []) as Record<string, unknown>[];
        const pc = Number((data as { pagecount?: unknown } | null)?.pagecount);
        return {
          rows: rows.map((row) => ({
            item: artRowToItem(row, source),
            time: String(row.art_time ?? ''),
          })),
          pageCount: Number.isFinite(pc) && pc > 0 ? Math.floor(pc) : 1,
        };
      } catch {
        return { rows: [] as { item: SearchResultItem; time: string }[], pageCount: 1 };
      }
    })
  );
  const seen = new Set<string>();
  const items = results
    .flatMap((r) => r.rows)
    .filter(({ item }) => {
      if (!item.vodId || item.vodId === 'art:' || seen.has(item.vodId)) return false;
      seen.add(item.vodId);
      return true;
    })
    .sort((a, b) => b.time.localeCompare(a.time))
    .slice(0, SECTION_ITEM_LIMIT)
    .map(({ item }) => item);
  return {
    key,
    title,
    items,
    page,
    pageCount: Math.max(1, ...results.map((r) => r.pageCount)),
    kind: 'art',
  };
}

const NAME_PREFIX_RE = /^(精品|热门|推荐|最新|免费|高清)+/;
const KEYWORD_GROUPS: string[][] = [
  ['小说', '文学', '连载', '故事'],
  ['美图', '写真', '图片', '图集', '美女', '壁纸'],
  ['漫画', '卡通'],
  ['资讯', '新闻', '文章'],
];

function normalizeName(name: string): string {
  return name.replace(NAME_PREFIX_RE, '').trim();
}

/**
 * 按名称把 vod 分类匹配到 art 分类：精确 > 去前缀相等 > 互相包含 > 同关键词组。
 * names 含当前分类名及其子分类名，任一命中即可。
 */
export function matchArtCategory(names: string[], artClasses: CmsClass[]): CmsClass | null {
  let best: CmsClass | null = null;
  let bestScore = 0;
  for (const art of artClasses) {
    let score = 0;
    for (const name of names) {
      if (!name) continue;
      if (art.type_name === name) score = Math.max(score, 100);
      else if (normalizeName(art.type_name) === normalizeName(name)) score = Math.max(score, 90);
      else if (art.type_name.includes(normalizeName(name)) || normalizeName(name).includes(art.type_name))
        score = Math.max(score, 70);
      else if (
        KEYWORD_GROUPS.some(
          (g) => g.some((k) => name.includes(k)) && g.some((k) => art.type_name.includes(k))
        )
      )
        score = Math.max(score, 50);
    }
    // 同分时优先一级分类（其下子分类会被合并取数）
    if (score > bestScore || (score === bestScore && score > 0 && best && best.type_pid !== 0 && art.type_pid === 0)) {
      best = art;
      bestScore = score;
    }
  }
  return bestScore > 0 ? best : null;
}

/**
 * 清洗 art_content HTML 后供前端渲染：去掉脚本/框架/表单等危险标签与事件属性，
 * 图片改走本站 /api/proxy（防盗链/直连不可达），相对地址按源站补全。
 */
export function sanitizeArtHtml(html: string, artBase: string): string {
  let out = html.slice(0, 600_000);
  out = out.replace(/<(script|style|iframe|object|embed|form|noscript|svg|math)[\s\S]*?<\/\1\s*>/gi, '');
  out = out.replace(/<\/?(script|style|iframe|object|embed|form|input|button|link|meta|base|title|head|html|body)[^>]*>/gi, '');
  // 事件属性与内联样式
  out = out.replace(/\s+on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  out = out.replace(/\s+style\s*=\s*("[^"]*"|'[^']*')/gi, '');
  // javascript: / data:text 链接
  out = out.replace(/\s+(href|src|xlink:href)\s*=\s*(["'])\s*(?:javascript|vbscript|data:text)[^"']*\2/gi, '');
  // 图片：优先 data-src（懒加载），src 改走代理
  let origin = '';
  try {
    origin = new URL(artBase).origin;
  } catch {
    origin = '';
  }
  out = out.replace(/<img\b([^>]*)>/gi, (_tag, attrs: string) => {
    const pick = (name: string) => {
      const m = attrs.match(new RegExp(`${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'));
      return m?.[2]?.trim() || '';
    };
    let src = pick('data-src') || pick('src');
    if (!src || src.startsWith('data:image')) return '';
    if (src.startsWith('//')) src = `https:${src}`;
    else if (src.startsWith('/') && origin) src = `${origin}${src}`;
    if (!/^https?:\/\//i.test(src)) return '';
    src = fixArtImageUrl(src);
    const alt = pick('alt').replace(/"/g, '&quot;');
    return `<img src="/api/proxy/${encodeURIComponent(src)}" alt="${alt}" loading="lazy" referrerpolicy="no-referrer" />`;
  });
  // 其余标签的 src/href 外链一律去掉属性（a 标签保留文字）
  out = out.replace(/<a\b[^>]*>/gi, '<a>');
  return out;
}
