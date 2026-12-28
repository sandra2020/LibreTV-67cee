import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { getEnvComicCollections } from '@/lib/env-comic-sources';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import {
  absolutize,
  evalListRule,
  evalRule,
  parseHtml,
  type HtmlNode,
} from '@/lib/legado';
import type {
  BookSourceInfo,
  NovelBook,
  NovelChapter,
} from '@/lib/types';

export const runtime = 'nodejs';

/**
 * 漫画接口（鉴权与现有 API 一致：未登录 401、未配密码 503）。
 *
 * 漫画源是 Legado 格式规则，全部在服务端解析执行，规则不下发客户端；
 * 客户端只传合集地址 + 漫画源名定位规则，详情/目录/章节图片传目标 URL。
 *
 * GET /api/comic?action=sources[&collections=<url1,url2>]
 *   展开合集（预置 + 客户端自加）为漫画源清单 [{collection,name,group,adult}]
 * GET /api/comic?action=explore&collection=&source=&cat=<分类下标>&page=<页码>
 *   发现页：分类标签 + 当前分类漫画；无 exploreUrl 时热门关键词搜索兜底
 * GET /api/comic?action=search&q=&collection=&source=<漫画源名>
 * GET /api/comic?action=info&collection=&source=&bookUrl=
 * GET /api/comic?action=toc&collection=&source=&tocUrl=
 * GET /api/comic?action=content&collection=&source=&chapterUrl=
 *
 * 子请求预算：合集拉取走 10 分钟缓存（每合集最多 1 次），
 * 搜索/详情/目录/章节图片各 1 次上游请求（目录多页时最多再跟 2 页）。
 * 所有上游地址先过 SSRF 校验；异常兜底 JSON，不裸抛 500。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const COLLECTION_TTL_MS = 10 * 60 * 1000;
const MAX_COLLECTIONS = 6;
const MAX_TOC_PAGES = 3;
const MAX_CHAPTERS = 5000;

interface LegadoSource {
  bookSourceName?: string;
  bookSourceUrl?: string;
  bookSourceGroup?: string;
  enabled?: boolean;
  adult?: boolean;
  bookSourceType?: number;
  searchUrl?: string;
  exploreUrl?: string;
  header?: string;
  ruleSearch?: Record<string, string>;
  ruleExplore?: Record<string, string>;
  ruleBookInfo?: Record<string, string>;
  ruleToc?: Record<string, string>;
  ruleContent?: Record<string, string>;
}

const collectionCache = new Map<string, { at: number; sources: LegadoSource[] }>();
const collectionInflight = new Map<string, Promise<LegadoSource[]>>();

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/** 拉取并缓存一个 Legado 漫画源合集（JSON 数组）；失败抛错由调用方处理 */
const BUILTIN_COLLECTION = 'builtin:comic';

/** 内置漫画源规则（实测可达）：包子漫画镜像站 + 肉漫天堂（成人，黄色过滤隐藏） */
const BUILTIN_SOURCES: LegadoSource[] = [
  {
    bookSourceName: '包子漫画',
    bookSourceUrl: 'https://www.baozimhcn.com',
    bookSourceGroup: '漫画',
    bookSourceType: 2,
    searchUrl: 'https://www.baozimhcn.com/search?q={{key}}',
    exploreUrl: [
      '全部::https://www.baozimhcn.com/classify?page={{page}}',
      '国漫::https://www.baozimhcn.com/classify?region=cn&page={{page}}',
      '日漫::https://www.baozimhcn.com/classify?region=jp&page={{page}}',
      '韩漫::https://www.baozimhcn.com/classify?region=kr&page={{page}}',
      '已完结::https://www.baozimhcn.com/classify?state=pub&page={{page}}',
    ].join('\n'),
    ruleSearch: {
      bookList: 'class.comics-card',
      name: 'class.comics-card__title@text',
      author: 'class.tags@text',
      kind: 'class.tab.0@text',
      coverUrl: 'tag.amp-img.0@src',
      bookUrl: 'class.comics-card__poster.0@href',
    },
    ruleExplore: {
      bookList: 'class.comics-card',
      name: 'class.comics-card__title@text',
      author: 'class.tags@text',
      kind: 'class.tab.0@text',
      coverUrl: 'tag.amp-img.0@src',
      bookUrl: 'class.comics-card__poster.0@href',
    },
    ruleBookInfo: {
      name: 'class.comics-detail__title@text',
      author: 'class.comics-detail__author@text',
      intro: 'class.comics-detail__desc@text',
      coverUrl: 'tag.amp-img.0@src',
    },
    ruleToc: {
      chapterList: 'class.comics-chapters',
      chapterName: 'tag.a.0@text',
      chapterUrl: 'tag.a.0@href',
    },
    ruleContent: { content: '' },
  },
  {
    bookSourceName: '肉漫天堂',
    bookSourceUrl: 'https://rmtt4.com',
    bookSourceGroup: '漫画',
    bookSourceType: 2,
    adult: true,
    searchUrl: 'https://rmtt4.com/comics-search/{{key}}/page/{{page}}',
    exploreUrl: [
      '最新更新::https://rmtt4.com/update-manga',
      '全部漫画::https://rmtt4.com/comics-cata/all/ob/time/st/all/page/{{page}}',
      '韩漫::https://rmtt4.com/comics-cata/韩漫/ob/time/st/all/page/{{page}}',
      '日漫::https://rmtt4.com/comics-cata/日漫/ob/time/st/all/page/{{page}}',
    ].join('\n'),
    ruleSearch: {
      bookList: 'class.vodlist_item',
      name: 'class.vodlist_thumb.0@title',
      kind: 'class.pic_text.0@text',
      coverUrl: 'class.vodlist_thumb.0@data-original',
      bookUrl: 'class.vodlist_thumb.0@href',
    },
    ruleExplore: {
      bookList: 'class.vodlist_item',
      name: 'class.vodlist_thumb.0@title',
      kind: 'class.pic_text.0@text',
      coverUrl: 'class.vodlist_thumb.0@data-original',
      bookUrl: 'class.vodlist_thumb.0@href',
    },
    ruleBookInfo: {
      coverUrl: 'class.vodlist_thumb.0@data-original',
    },
    ruleToc: {
      chapterList: 'id.playlistbox@tag.li',
      chapterName: 'tag.a.0@text',
      chapterUrl: 'tag.a.0@href',
    },
    ruleContent: { content: '' },
  },
];

/** 是否漫画源：bookSourceType=2，或名称/分组含「漫画」 */
function isComicSource(src: LegadoSource): boolean {
  return (
    src.bookSourceType === 2 ||
    /漫画/.test(src.bookSourceName || '') ||
    /漫画/.test(src.bookSourceGroup || '')
  );
}

const ADULT_HINT = /肉漫|成人|18\+|hentai|里番|福利|绅士/i;
function isAdultSource(src: LegadoSource): boolean {
  return (
    src.adult === true ||
    ADULT_HINT.test(src.bookSourceName || '') ||
    ADULT_HINT.test(src.bookSourceGroup || '')
  );
}

async function loadCollection(url: string): Promise<LegadoSource[]> {
  if (url === BUILTIN_COLLECTION) return BUILTIN_SOURCES;
  const hit = collectionCache.get(url);
  if (hit && Date.now() - hit.at < COLLECTION_TTL_MS) return hit.sources;
  const pending = collectionInflight.get(url);
  if (pending) return pending;
  const task = (async () => {
    const blocked = await checkUpstreamAllowed(url);
    if (!blocked.ok) throw new Error(blocked.reason);
    const res = await fetch(url, {
      headers: { 'user-agent': UA, accept: 'application/json, text/plain, */*' },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`漫画源合集拉取 HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!Array.isArray(data)) throw new Error('漫画源合集不是 JSON 数组');
    const sources = data.filter(
      (s): s is LegadoSource =>
        typeof s === 'object' && s !== null &&
        typeof (s as LegadoSource).bookSourceName === 'string' &&
        typeof (s as LegadoSource).searchUrl === 'string'
    );
    if (sources.length === 0) throw new Error('漫画源合集里没有可用漫画源');
    collectionCache.set(url, { at: Date.now(), sources });
    return sources;
  })().finally(() => collectionInflight.delete(url));
  collectionInflight.set(url, task);
  return task;
}

async function resolveSource(
  collectionUrl: string,
  sourceName: string
): Promise<LegadoSource | null> {
  if (!collectionUrl || !sourceName) return null;
  const sources = await loadCollection(collectionUrl);
  return sources.find((s) => s.bookSourceName === sourceName) ?? null;
}

/** 漫画源自定义 header（JSON 字符串）解析，非法时忽略 */
function sourceHeaders(src: LegadoSource): Record<string, string> {
  if (!src.header) return {};
  try {
    const parsed = JSON.parse(src.header) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

interface FetchedPage {
  root: HtmlNode;
  finalUrl: string;
  text: string;
}

/** 代抓页面并按 charset 解码（笔趣阁类站点多为 GBK） */
async function fetchPage(
  url: string,
  src: LegadoSource,
  init?: { method?: string; body?: string; headers?: Record<string, string> }
): Promise<FetchedPage> {
  const blocked = await checkUpstreamAllowed(url);
  if (!blocked.ok) throw new Error(blocked.reason);
  const res = await fetch(url, {
    method: init?.method || 'GET',
    body: init?.body,
    headers: {
      'user-agent': UA,
      accept: 'text/html,application/xhtml+xml,*/*',
      referer: src.bookSourceUrl || url,
      ...sourceHeaders(src),
      ...init?.headers,
    },
    signal: AbortSignal.timeout(12000),
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`上游 HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const contentType = res.headers.get('content-type') || '';
  let charset = /charset=([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    const head = new TextDecoder('latin1').decode(buf.slice(0, 2048));
    charset = /charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  let text: string;
  try {
    text = new TextDecoder(charset || 'utf-8').decode(buf);
  } catch {
    text = new TextDecoder('utf-8').decode(buf);
  }
  return { root: parseHtml(text), finalUrl: res.url || url, text };
}

/** searchUrl 模板：{{key}} / {{page}} 替换，尾部 ,{...} 是 Legado 请求选项 */
function buildSearchRequest(
  src: LegadoSource,
  key: string,
  pageNo = 1
): { url: string; method: string; body?: string; headers?: Record<string, string> } {
  let su = (src.searchUrl || '')
    .replaceAll('{{key}}', encodeURIComponent(key))
    .replaceAll('{{page}}', String(pageNo));
  let method = 'GET';
  let body: string | undefined;
  let headers: Record<string, string> | undefined;
  const idx = su.indexOf(',{');
  if (idx > 0) {
    try {
      const opt = JSON.parse(su.slice(idx + 1)) as Record<string, unknown>;
      su = su.slice(0, idx);
      if (typeof opt.method === 'string') method = opt.method.toUpperCase();
      if (typeof opt.body === 'string') {
        body = opt.body.replaceAll('{{key}}', encodeURIComponent(key));
        headers = { 'content-type': 'application/x-www-form-urlencoded' };
      }
      if (opt.headers && typeof opt.headers === 'object') {
        headers = { ...headers, ...(opt.headers as Record<string, string>) };
      }
    } catch {
      // 选项解析失败就按普通 GET 地址处理
    }
  }
  return { url: absolutize(su, src.bookSourceUrl || ''), method, body, headers };
}

function bookFromRules(
  node: HtmlNode,
  rules: Record<string, string>,
  baseUrl: string
): NovelBook {
  const cover = absolutize(evalRule(node, rules.coverUrl), baseUrl);
  return {
    name: evalRule(node, rules.name),
    author: evalRule(node, rules.author) || undefined,
    cover: cover || undefined,
    intro: evalRule(node, rules.intro) || undefined,
    kind: evalRule(node, rules.kind) || undefined,
    lastChapter: evalRule(node, rules.lastChapter) || undefined,
    wordCount: evalRule(node, rules.wordCount) || undefined,
    bookUrl: absolutize(evalRule(node, rules.bookUrl), baseUrl),
  };
}

async function handleSources(sp: URLSearchParams) {
  const presets = await getEnvComicCollections();
  const custom = (sp.get('collections') || '')
    .split(',')
    .map((u) => u.trim())
    .filter((u) => /^https?:\/\//.test(u));
  const urls = [...new Set([...presets.map((c) => c.url), ...custom])].slice(0, MAX_COLLECTIONS);
  const list: BookSourceInfo[] = [];
  const failures: { collection: string; error: string }[] = [];
  // 合集数量小（≤6）且走缓存，并发拉取不占搜索子请求预算的大头
  await Promise.all(
    urls.map(async (url) => {
      try {
        const sources = await loadCollection(url);
        for (const s of sources) {
          if (s.enabled === false) continue;
          if (!isComicSource(s)) continue;
          list.push({
            collection: url,
            name: s.bookSourceName || '',
            group: s.bookSourceGroup || undefined,
            adult: isAdultSource(s) || undefined,
          });
        }
      } catch (err) {
        failures.push({
          collection: url,
          error: err instanceof Error ? err.message : '合集拉取失败',
        });
      }
    })
  );
  // 保持合集顺序稳定：按 urls 顺序重排
  list.sort((a, b) => urls.indexOf(a.collection) - urls.indexOf(b.collection));
  return NextResponse.json({ list, failures });
}


interface ExploreCategory { title: string; url: string }

/** exploreUrl 解析子集：JSON 数组 [{title,url}] 或每行「标题::地址」；跳过空地址与脚本/模板条目 */
function parseExploreCategories(src: LegadoSource): ExploreCategory[] {
  const raw = (src.exploreUrl || '').trim();
  if (!raw) return [];
  const out: ExploreCategory[] = [];
  const push = (title: unknown, url: unknown) => {
    if (typeof title !== 'string' || typeof url !== 'string') return;
    const t = title.trim();
    const u = url.trim();
    if (!t || !u) return;
    if (/@js:|<js>|{{(?!page}})/.test(u)) return;
    out.push({ title: t, url: u });
  };
  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw) as { title?: unknown; url?: unknown }[];
      if (Array.isArray(arr)) for (const it of arr) push(it?.title, it?.url);
    } catch { /* 非法 JSON 按无发现处理 */ }
  } else {
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf('::');
      if (idx > 0) push(line.slice(0, idx), line.slice(idx + 2));
    }
  }
  return out.slice(0, 30);
}

const HOT_KEYWORDS = ['漫画', '热血', '恋爱', '冒险'];

async function handleExplore(sp: URLSearchParams) {
  const src = await resolveSource(sp.get('collection') || '', sp.get('source') || '');
  if (!src) return jsonError('无效的漫画源', 400);
  const pageNo = Math.min(50, Math.max(1, Number(sp.get('page')) || 1));
  const categories = parseExploreCategories(src);
  const catParam = Number(sp.get('cat'));
  // 无发现分类：热门关键词搜索兜底（关键词随页码轮换，凑出可翻页的推荐流）
  if (categories.length === 0) {
    const key = HOT_KEYWORDS[(pageNo - 1) % HOT_KEYWORDS.length];
    const req = buildSearchRequest(src, key, 1);
    if (!req.url) return jsonError('漫画源搜索地址无效', 400);
    const page = await fetchPage(req.url, src, req);
    const rules = src.ruleSearch || {};
    const list = evalListRule(page.root, rules.bookList)
      .map((item) => bookFromRules(item, rules, page.finalUrl))
      .filter((b) => b.name && b.bookUrl)
      .slice(0, 64);
    return NextResponse.json({
      categories: [], list, cat: -1, page: pageNo, hasMore: pageNo < HOT_KEYWORDS.length * 2,
    });
  }
  const cat = Number.isInteger(catParam) && catParam >= 0 && catParam < categories.length ? catParam : 0;
  const target = categories[cat];
  // 尾部 ,{...} 请求选项与 searchUrl 同格式
  let url = target.url.replaceAll('{{page}}', String(pageNo));
  let method = 'GET';
  let body: string | undefined;
  let headers: Record<string, string> | undefined;
  const idx = url.indexOf(',{');
  if (idx > 0) {
    try {
      const opt = JSON.parse(url.slice(idx + 1)) as Record<string, unknown>;
      url = url.slice(0, idx);
      if (typeof opt.method === 'string') method = opt.method.toUpperCase();
      if (typeof opt.body === 'string') {
        body = opt.body.replaceAll('{{page}}', String(pageNo));
        headers = { 'content-type': 'application/x-www-form-urlencoded' };
      }
      if (opt.headers && typeof opt.headers === 'object') {
        headers = { ...headers, ...(opt.headers as Record<string, string>) };
      }
    } catch { /* 选项解析失败按普通 GET */ }
  }
  const absUrl = absolutize(url, src.bookSourceUrl || '');
  if (!absUrl) return jsonError('发现分类地址无效', 400);
  const page = await fetchPage(absUrl, src, { method, body, headers });
  const rules = src.ruleExplore?.bookList ? src.ruleExplore : src.ruleSearch || {};
  const list = evalListRule(page.root, rules.bookList)
    .map((item) => bookFromRules(item, rules, page.finalUrl))
    .filter((b) => b.name && b.bookUrl)
    .slice(0, 64);
  return NextResponse.json({
    categories: categories.map((c) => ({ title: c.title })),
    list, cat, page: pageNo,
    hasMore: list.length >= 8 && target.url.includes('{{page}}'),
  });
}

async function handleSearch(sp: URLSearchParams) {
  const q = (sp.get('q') || '').trim().slice(0, 100);
  if (!q) return jsonError('缺少搜索关键词 q', 400);
  const src = await resolveSource(sp.get('collection') || '', sp.get('source') || '');
  if (!src) return jsonError('无效的漫画源', 400);
  const req = buildSearchRequest(src, q);
  if (!req.url) return jsonError('漫画源搜索地址无效', 400);
  const page = await fetchPage(req.url, src, req);
  const rules = src.ruleSearch || {};
  const items = evalListRule(page.root, rules.bookList);
  const list = items
    .map((item) => bookFromRules(item, rules, page.finalUrl))
    .filter((b) => b.name && b.bookUrl)
    .slice(0, 50);
  return NextResponse.json({ list });
}

async function handleInfo(sp: URLSearchParams) {
  const src = await resolveSource(sp.get('collection') || '', sp.get('source') || '');
  if (!src) return jsonError('无效的漫画源', 400);
  const bookUrl = (sp.get('bookUrl') || '').trim();
  if (!/^https?:\/\//.test(bookUrl)) return jsonError('无效的漫画地址', 400);
  const page = await fetchPage(bookUrl, src);
  const rules = src.ruleBookInfo || {};
  const book = bookFromRules(page.root, rules, page.finalUrl);
  book.bookUrl = page.finalUrl;
  if (!book.name) book.name = (sp.get('name') || '').trim();
  const tocUrl = rules.tocUrl
    ? absolutize(evalRule(page.root, rules.tocUrl), page.finalUrl)
    : '';
  return NextResponse.json({ book, tocUrl: tocUrl || page.finalUrl });
}

async function handleToc(sp: URLSearchParams) {
  const src = await resolveSource(sp.get('collection') || '', sp.get('source') || '');
  if (!src) return jsonError('无效的漫画源', 400);
  let tocUrl = (sp.get('tocUrl') || '').trim();
  if (!/^https?:\/\//.test(tocUrl)) return jsonError('无效的目录地址', 400);
  const rules = src.ruleToc || {};
  const list: NovelChapter[] = [];
  const seen = new Set<string>();
  for (let pageNo = 0; pageNo < MAX_TOC_PAGES && tocUrl; pageNo++) {
    const page = await fetchPage(tocUrl, src);
    const items = evalListRule(page.root, rules.chapterList);
    for (const item of items) {
      const name = evalRule(item, rules.chapterName);
      const url = absolutize(evalRule(item, rules.chapterUrl), page.finalUrl);
      if (!name || !url || seen.has(url)) continue;
      seen.add(url);
      list.push({ name, url });
      if (list.length >= MAX_CHAPTERS) break;
    }
    if (list.length >= MAX_CHAPTERS) break;
    const next = rules.nextTocUrl
      ? absolutize(evalRule(page.root, rules.nextTocUrl), page.finalUrl)
      : '';
    tocUrl = next && next !== page.finalUrl ? next : '';
  }
  return NextResponse.json({ list });
}

/** 从章节页提取图片：规则结果里的 img 地址优先，兜底扫全页 data-src/src */
function extractImages(raw: string, pageText: string, baseUrl: string): string[] {
  const collect = (html: string): string[] => {
    const out: string[] = [];
    const seen = new Set<string>();
    const re = /(?:data-src|data-original|src)=["']([^"']+)["']/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const u = absolutize(m[1].trim(), baseUrl);
      if (!/^https?:\/\//.test(u)) continue;
      if (!/\.(?:webp|jpe?g|png|gif)(?:\?|#|$)/i.test(u)) continue;
      if (/default_cover|placeholder|logo|icon|avatar/i.test(u)) continue;
      if (seen.has(u)) continue;
      seen.add(u);
      out.push(u);
    }
    return out;
  };
  const fromRule = raw ? collect(raw) : [];
  if (fromRule.length > 0) return fromRule.slice(0, 300);
  // 规则为空/带 JS 跳过时扫全页；章节图通常是页面里成串的大图
  return collect(pageText).slice(0, 300);
}

async function handleContent(sp: URLSearchParams) {
  const src = await resolveSource(sp.get('collection') || '', sp.get('source') || '');
  if (!src) return jsonError('无效的漫画源', 400);
  const chapterUrl = (sp.get('chapterUrl') || '').trim();
  if (!/^https?:\/\//.test(chapterUrl)) return jsonError('无效的章节地址', 400);
  const rules = src.ruleContent || {};
  const images: string[] = [];
  const seenPages = new Set<string>();
  let pageUrl = chapterUrl;
  let nextUrl = '';
  for (let i = 0; i < 3 && pageUrl && !seenPages.has(pageUrl); i++) {
    seenPages.add(pageUrl);
    const page = await fetchPage(pageUrl, src);
    const raw = rules.content && !/@js:|<js>/.test(rules.content)
      ? evalRule(page.root, rules.content)
      : '';
    for (const img of extractImages(raw, page.text, page.finalUrl)) {
      if (!images.includes(img)) images.push(img);
    }
    nextUrl = rules.nextContentUrl
      ? absolutize(evalRule(page.root, rules.nextContentUrl), page.finalUrl)
      : '';
    pageUrl = nextUrl && nextUrl !== page.finalUrl && i < 2 ? nextUrl : '';
    if (!pageUrl) break;
  }
  return NextResponse.json({
    images,
    nextUrl: nextUrl && !seenPages.has(nextUrl) ? nextUrl : undefined,
  });
}

async function handleGet(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;
  const sp = new URL(req.url).searchParams;
  const action = sp.get('action') || '';
  try {
    switch (action) {
      case 'sources':
        return await handleSources(sp);
      case 'explore':
        return await handleExplore(sp);
      case 'search':
        return await handleSearch(sp);
      case 'info':
        return await handleInfo(sp);
      case 'toc':
        return await handleToc(sp);
      case 'content':
        return await handleContent(sp);
      default:
        return jsonError('无效的 action（sources/explore/search/info/toc/content）', 400);
    }
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '漫画请求失败', 502);
  }
}

/** 顶层兜底：任何未捕获异常都返回 JSON 502，避免整页 Internal Server Error */
export async function GET(req: Request) {
  try {
    return await handleGet(req);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '漫画请求失败', 502);
  }
}
