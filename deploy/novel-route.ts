import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { getEnvBookCollections } from '@/lib/env-book-sources';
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
 * 小说接口（鉴权与现有 API 一致：未登录 401、未配密码 503）。
 *
 * 书源是 Legado 格式规则，全部在服务端解析执行，规则不下发客户端；
 * 客户端只传合集地址 + 书源名定位规则，详情/目录/正文传目标 URL。
 *
 * GET /api/novel?action=sources[&collections=<url1,url2>]
 *   展开合集（预置 + 客户端自加）为书源清单 [{collection,name,group,adult}]
 * GET /api/novel?action=explore&collection=&source=&cat=<分类下标>&page=<页码>
 *   发现页：分类标签 + 当前分类书籍；无 exploreUrl 时热门关键词搜索兜底
 * GET /api/novel?action=search&q=&collection=&source=<书源名>
 * GET /api/novel?action=info&collection=&source=&bookUrl=
 * GET /api/novel?action=toc&collection=&source=&tocUrl=
 * GET /api/novel?action=content&collection=&source=&chapterUrl=
 *
 * 子请求预算：合集拉取走 10 分钟缓存（每合集最多 1 次），
 * 搜索/详情/目录/正文各 1 次上游请求（目录多页时最多再跟 2 页）。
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

/** 拉取并缓存一个 Legado 书源合集（JSON 数组）；失败抛错由调用方处理 */
async function loadCollection(url: string): Promise<LegadoSource[]> {
  const hit = collectionCache.get(url);
  if (hit && Date.now() - hit.at < COLLECTION_TTL_MS) return hit.sources;
  const pending = collectionInflight.get(url);
  if (pending) return pending;
  const task = (async () => {
    const blocked = await checkUpstreamAllowed(url);
    if (!blocked.ok) throw new Error(blocked.reason);
    const res = await fetch(url, {
      headers: { 'user-agent': UA, accept: 'application/json, text/plain, */*' },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) throw new Error(`书源合集拉取 HTTP ${res.status}`);
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > 25_000_000) throw new Error('书源合集过大（>25MB）');
    const text = await res.text();
    if (text.length > 25_000_000) throw new Error('书源合集过大（>25MB）');
    const data: unknown = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error('书源合集不是 JSON 数组');
    let sources = data.filter(
      (s): s is LegadoSource =>
        typeof s === 'object' && s !== null &&
        typeof (s as LegadoSource).bookSourceName === 'string' &&
        typeof (s as LegadoSource).searchUrl === 'string' &&
        (s as LegadoSource).enabled !== false
    );
    // 大合集（如 aoaostar 全量 3907 源/21MB）：只保留本站规则引擎能跑的无 JS 源，
    // 裁剪无用字段（exploreUrl 可占一半体积）并按名去重，避免撑爆 Worker/拖垮全部源
    if (sources.length > 200) {
      const seen = new Set<string>();
      sources = sources
        .filter((src) => {
          const core = JSON.stringify([src.searchUrl, src.ruleSearch, src.ruleBookInfo, src.ruleToc, src.ruleContent]);
          if (core.includes('@js:') || core.includes('<js>')) return false;
          if (core.replace(/\{\{(key|page)\}\}/g, '').includes('{{')) return false;
          const name = src.bookSourceName ?? '';
          if (seen.has(name)) return false;
          seen.add(name);
          return true;
        })
        .map((src) => ({
          bookSourceName: src.bookSourceName,
          bookSourceUrl: src.bookSourceUrl,
          bookSourceGroup: src.bookSourceGroup,
          searchUrl: src.searchUrl,
          exploreUrl: typeof src.exploreUrl === 'string' && src.exploreUrl.length <= 2000 ? src.exploreUrl : undefined,
          header: src.header,
          ruleSearch: src.ruleSearch,
          ruleExplore: src.ruleExplore,
          ruleBookInfo: src.ruleBookInfo,
          ruleToc: src.ruleToc,
          ruleContent: src.ruleContent,
          adult: src.adult,
        }));
    }
    if (sources.length === 0) throw new Error('书源合集里没有可用书源');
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

/** 书源自定义 header（JSON 字符串）解析，非法时忽略 */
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
  return { root: parseHtml(text), finalUrl: res.url || url };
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
  const presets = await getEnvBookCollections();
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
          list.push({
            collection: url,
            name: s.bookSourceName || '',
            group: s.bookSourceGroup || undefined,
            adult: s.adult === true || undefined,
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

const HOT_KEYWORDS = ['小说', '都市', '玄幻', '重生'];

async function handleExplore(sp: URLSearchParams) {
  const src = await resolveSource(sp.get('collection') || '', sp.get('source') || '');
  if (!src) return jsonError('无效的书源', 400);
  const pageNo = Math.min(50, Math.max(1, Number(sp.get('page')) || 1));
  const categories = parseExploreCategories(src);
  const catParam = Number(sp.get('cat'));
  // 无发现分类：热门关键词搜索兜底（关键词随页码轮换，凑出可翻页的推荐流）
  if (categories.length === 0) {
    const key = HOT_KEYWORDS[(pageNo - 1) % HOT_KEYWORDS.length];
    const req = buildSearchRequest(src, key, 1);
    if (!req.url) return jsonError('书源搜索地址无效', 400);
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
  if (!src) return jsonError('无效的书源', 400);
  const req = buildSearchRequest(src, q);
  if (!req.url) return jsonError('书源搜索地址无效', 400);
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
  if (!src) return jsonError('无效的书源', 400);
  const bookUrl = (sp.get('bookUrl') || '').trim();
  if (!/^https?:\/\//.test(bookUrl)) return jsonError('无效的书籍地址', 400);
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
  if (!src) return jsonError('无效的书源', 400);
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

/** HTML 实体解码：命名实体 + 十进制/十六进制数字实体；未知实体原样保留 */
const NAMED_ENTITIES: Record<string, string> = {
  emsp: '\u3000', ensp: '\u2002', thinsp: '\u2009', nbsp: ' ',
  lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", copy: '©',
  mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”',
  lsquo: '‘', rsquo: '’', middot: '·', laquo: '«', raquo: '»',
};
function decodeEntities(text: string): string {
  // 双重转义（如 &amp;emsp;）最多解两轮
  for (let round = 0; round < 2; round++) {
    if (!/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/.test(text)) break;
    text = text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, body: string) => {
      if (body.startsWith('#x') || body.startsWith('#X')) {
        const cp = parseInt(body.slice(2), 16);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      }
      if (body.startsWith('#')) {
        const cp = parseInt(body.slice(1), 10);
        return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
      }
      return NAMED_ENTITIES[body.toLowerCase()] ?? m;
    });
  }
  return text;
}

/** 段落规整：解码实体、去段首空白、统一两个全角空格缩进 */
function normalizeParagraph(text: string): string {
  const cleaned = decodeEntities(text)
    .replace(/[\u00a0\u2000-\u200a\u3000]/g, ' ')
    .trim();
  return cleaned ? `\u3000\u3000${cleaned}` : '';
}

/** 正文 HTML 转段落：<br>/<p> 分段，去标签与多余空白 */
function htmlToParagraphs(html: string): string[] {
  const root = parseHtml(html);
  const paragraphs: string[] = [];
  const walk = (node: HtmlNode, buf: string[]): void => {
    for (const child of node.children) {
      if (child.tag === '#text') {
        buf.push(child.text ?? '');
      } else if (child.tag === 'br') {
        buf.push('\n');
      } else if (child.tag === 'script' || child.tag === 'style') {
        continue;
      } else if (child.tag === 'p' || child.tag === 'div') {
        const inner: string[] = [];
        walk(child, inner);
        const text = normalizeParagraph(inner.join(''));
        if (text) paragraphs.push(text);
        buf.push('\n');
      } else {
        walk(child, buf);
      }
    }
  };
  const buf: string[] = [];
  walk(root, buf);
  for (const part of buf.join('').split('\n')) {
    const text = normalizeParagraph(part);
    if (text) paragraphs.push(text);
  }
  // p/div 段落与散文本段落可能交错重复时按首次出现去重保序
  return [...new Set(paragraphs)];
}

async function handleContent(sp: URLSearchParams) {
  const src = await resolveSource(sp.get('collection') || '', sp.get('source') || '');
  if (!src) return jsonError('无效的书源', 400);
  const chapterUrl = (sp.get('chapterUrl') || '').trim();
  if (!/^https?:\/\//.test(chapterUrl)) return jsonError('无效的章节地址', 400);
  const rules = src.ruleContent || {};
  // 正文分页（nextContentUrl 指向同章下一页）最多跟 3 页合并，防死循环靠 seen
  const paragraphs: string[] = [];
  const seenPages = new Set<string>();
  let pageUrl = chapterUrl;
  let nextUrl = '';
  for (let i = 0; i < 3 && pageUrl && !seenPages.has(pageUrl); i++) {
    seenPages.add(pageUrl);
    const page = await fetchPage(pageUrl, src);
    const raw = evalRule(page.root, rules.content);
    paragraphs.push(
      ...(raw.includes('<')
        ? htmlToParagraphs(raw)
        : decodeEntities(raw).split(/\n+/).map((t) => normalizeParagraph(t)).filter(Boolean))
    );
    nextUrl = rules.nextContentUrl
      ? absolutize(evalRule(page.root, rules.nextContentUrl), page.finalUrl)
      : '';
    // 下一页链接与当前页相同或已访问过则停；指向下一章的链接不跟（靠目录翻章）
    pageUrl = nextUrl && nextUrl !== page.finalUrl && i < 2 ? nextUrl : '';
    if (!pageUrl) break;
  }
  return NextResponse.json({
    paragraphs,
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
    return jsonError(err instanceof Error ? err.message : '小说请求失败', 502);
  }
}

/** 顶层兜底：任何未捕获异常都返回 JSON 502，避免整页 Internal Server Error */
export async function GET(req: Request) {
  try {
    return await handleGet(req);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '小说请求失败', 502);
  }
}
