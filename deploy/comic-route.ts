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
 * GET /api/comic?action=image&u=<图片地址>
 *   本站图片代理：服务端代抓并对 XOR 加密图片（前 100 字节）解密后返回，
 *   供原生源封面/章节图使用（鉴权同上，浏览器 img 同源带 cookie）。
 *
 * 内置源除 Legado 规则外还有服务端原生源（native 字段，与 Legado 并列）：
 * SM涩漫18（18+，黄色过滤开启时隐藏，关闭时排内置首位为默认源），
 * 按其 Venera 脚本的 API 规则在服务端实现，脚本本身不运行、不下发。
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
  /** 服务端原生源标识（如 'sm-seman'）：不走 Legado 规则，见下方原生处理 */
  native?: string;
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

/**
 * 内置漫画源：SM涩漫18 原生源（18+，排首位——黄色过滤关闭时为默认源，
 * 开启时隐藏）+ 包子漫画镜像站 + 肉漫天堂（成人，黄色过滤隐藏）。
 * 注：脚本写的 smmm 子域已全站 404，同后端 coff 子域实测全链路可用
 * （分类/搜索/详情/章节/图片），路径以后缀调整版为准。
 */
const BUILTIN_SOURCES: LegadoSource[] = [
  {
    bookSourceName: 'SM涩漫18',
    bookSourceUrl: 'https://coff.bahfn.cn/jbapi',
    bookSourceGroup: '漫画',
    bookSourceType: 2,
    adult: true,
    native: 'sm-seman',
    searchUrl: 'native:sm-seman',
  },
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

const ADULT_HINT = /肉漫|涩漫|成人|18\+|hentai|里番|福利|绅士/i;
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
    // 超大合集（如 21MB/3907 源）会撑爆 Worker 内存并拖垮全部源，提前拒绝并隔离
    const declared = Number(res.headers.get('content-length') || 0);
    if (declared > 3_000_000) throw new Error('漫画源合集过大（>3MB），请改用精选合集');
    const text = await res.text();
    if (text.length > 3_000_000) throw new Error('漫画源合集过大（>3MB），请改用精选合集');
    const data: unknown = JSON.parse(text);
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

/* ================= SM涩漫18 原生源（服务端实现，与 Legado 并列） =================
 * 规则来自其 Venera ComicSource 脚本的只读分析（脚本不运行）：
 * - API host https://coff.bahfn.cn/jbapi（脚本写的 smmm 子域已 404，
 *   同后端 coff 子域实测可用；路径后缀与脚本不同，见下）；先 GET /user/autoUser/null/null/null
 *   拿 token，后续请求头 token。
 * - 响应信封 {code, enc, data}；enc 时 data 解码 =
 *   base64 解码 → 字符串反转 → base64 解码 → JSON。
 * - 分类：58推荐/59最新/60同人/61AI/62韩漫/63主题/64国漫/65本子/66全彩/
 *   67中文/68C107/69CM/70 3D/71CG/72PIXIV/73COS/74无修正/75连载中/76非H/
 *   77女性向/78單本/79短篇/80yoai；oneTabIds(58/63/65/69) 走
 *   GET /manhua/fengleidata/{tid}（带 /hjm.ojbk 后缀会被 403） 分组 list 展平分页，
 *   其余分类走搜索关键词。
 * - 搜索 POST /manhua/searchv2/{page}/20/ojbk（末段通配，hjm.ojbk 被 403），
 *   body {name: base64(utf8 关键词)}，返回 records/pages。
 * - 详情 GET /manhua/data/{id} 返回 manhua + zhangjie 章节。
 * - 章节 GET /manhua/data/zj/{epId} 返回 imgurl 逗号分隔图片。
 * - 图片可能 XOR 加密前 100 字节（key=2019ysapp7527，非图片魔数时），
 *   封面原经脚本的图片代理；本站统一走 action=image 代抓 + XOR 解密。
 * - 保留脚本的未成年相关标题/标签过滤（命中条目不下发）。
 * 客户端定位用伪地址 sm://comic/{id}、sm://toc/{id}、sm://chapter/{epId}，
 * 与 Legado 的真实 URL 并列，互不影响。
 */

const SM_HOST = 'https://coff.bahfn.cn/jbapi';
const SM_ORIGIN = 'https://coff.bahfn.cn';
const SM_IMG_PROXY_PREFIX = 'http://23.238.54.221/sm/img?u=';
const SM_XOR_KEY = '2019ysapp7527';
const SM_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const SM_TOKEN_TTL_MS = 30 * 60 * 1000;
const SM_EXPLORE_PAGE_SIZE = 32;

interface SmCategory {
  tid: number;
  title: string;
  /** 非 oneTab 分类走搜索的关键词（缺省用 title） */
  keyword?: string;
}

/**
 * 完整分类（58–80）：61AI、62韩漫、63主题、65本子、69CM。
 * oneTab 分类（58/63/65/69）走 fengleidata，其余走搜索关键词
 * （缺省用 title；78單本搜索「单行本」）。
 */
const SM_CATEGORIES: SmCategory[] = [
  { tid: 58, title: '推荐' },
  { tid: 59, title: '最新' },
  { tid: 60, title: '同人' },
  { tid: 61, title: 'AI' },
  { tid: 62, title: '韩漫' },
  { tid: 63, title: '主题' },
  { tid: 64, title: '国漫' },
  { tid: 65, title: '本子' },
  { tid: 66, title: '全彩' },
  { tid: 67, title: '中文' },
  { tid: 68, title: 'C107' },
  { tid: 69, title: 'CM' },
  { tid: 70, title: '3D' },
  { tid: 71, title: 'CG' },
  { tid: 72, title: 'PIXIV' },
  { tid: 73, title: 'COS' },
  { tid: 74, title: '无修正' },
  { tid: 75, title: '连载中' },
  { tid: 76, title: '非H' },
  { tid: 77, title: '女性向' },
  { tid: 78, title: '單本', keyword: '单行本' },
  { tid: 79, title: '短篇' },
  { tid: 80, title: 'yoai' },
];
const SM_ONE_TAB_IDS = new Set([58, 63, 65, 69]);

function isSmSource(src: LegadoSource): boolean {
  return src.native === 'sm-seman';
}

/** 未成年相关标题/标签过滤：命中即不下发（列表过滤、详情拒绝） */
const SM_MINOR_HINT =
  /未成年|幼女|萝莉|蘿莉|正太|小学生|小學生|初中生|未满十八|未滿十八|未满18|未滿18|loli|shota|underage|\bminor\b|\bchild(?:ren)?\b|(?:^|\D)(?:[5-9]|1[0-7])\s*岁/i;

function smIsMinorContent(...texts: (string | undefined)[]): boolean {
  return texts.some((t) => t && SM_MINOR_HINT.test(t));
}

type SmRecord = Record<string, unknown>;

function smAsRecord(value: unknown): SmRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as SmRecord)
    : null;
}

/** 从记录里按候选字段名取第一个非空字符串（数字转字符串） */
function smPick(rec: SmRecord, keys: string[]): string {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

/** 标签类字段：字符串原样，数组拼「 / 」（元素可为字符串或 {name/title}） */
function smPickTags(rec: SmRecord, keys: string[]): string {
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) {
      const text = v.trim();
      // marks 等字段是 JSON 数组字符串：'["中文","韩漫"]'
      if (text.startsWith('[')) {
        try {
          const parsed = JSON.parse(text) as unknown;
          if (Array.isArray(parsed)) {
            const parts = parsed
              .map((item) => (typeof item === 'string' ? item.trim() : ''))
              .filter(Boolean);
            if (parts.length > 0) return parts.join(' / ');
          }
        } catch {
          // 非 JSON 数组字符串，原样返回
        }
      }
      return text;
    }
    if (Array.isArray(v) && v.length > 0) {
      const parts = v
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          const r = smAsRecord(item);
          return r ? smPick(r, ['name', 'title', 'label', 'tag']) : '';
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join(' / ');
    }
  }
  return '';
}

/** 信封 data 解码：enc 时 base64 → 反转 → base64 → JSON；否则原样/JSON 字符串 */
function smDecodeData(data: unknown, enc: unknown): unknown {
  if (typeof data !== 'string') return data;
  const text = data.trim();
  if (!text) return null;
  if (enc) {
    const reversed = Buffer.from(text, 'base64').toString('utf8');
    const jsonText = Buffer.from([...reversed].reverse().join(''), 'base64').toString('utf8');
    return JSON.parse(jsonText) as unknown;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

/** 在任意层级找 token 字段（autoUser 返回结构未实测，容错查找） */
function smFindToken(value: unknown, depth = 0): string {
  if (typeof value === 'string') return value.trim();
  const rec = smAsRecord(value);
  if (!rec || depth > 4) return '';
  for (const [key, v] of Object.entries(rec)) {
    if (/token/i.test(key) && typeof v === 'string' && v.trim()) return v.trim();
  }
  for (const v of Object.values(rec)) {
    const found = smFindToken(v, depth + 1);
    if (found) return found;
  }
  return '';
}

let smTokenCache: { token: string; at: number } | null = null;
let smTokenInflight: Promise<string> | null = null;

async function smRawFetch(
  path: string,
  init?: { method?: string; body?: string; token?: string }
): Promise<unknown> {
  const url = `${SM_HOST}${path}`;
  const blocked = await checkUpstreamAllowed(url);
  if (!blocked.ok) throw new Error(blocked.reason);
  const res = await fetch(url, {
    method: init?.method || 'GET',
    body: init?.body,
    headers: {
      'user-agent': SM_UA,
      accept: 'application/json, text/plain, */*',
      'accept-language': 'zh-CN,zh;q=0.9',
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
      ...(init?.token ? { token: init.token } : {}),
    },
    signal: AbortSignal.timeout(12000),
    redirect: 'follow',
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`SM涩漫18 上游 HTTP ${res.status}`);
  let envelope: unknown;
  try {
    envelope = JSON.parse(text) as unknown;
  } catch {
    throw new Error('SM涩漫18 上游返回非 JSON');
  }
  const rec = smAsRecord(envelope);
  if (!rec) return envelope;
  if ('data' in rec) return smDecodeData(rec.data, rec.enc);
  return rec;
}

async function smGetToken(forceRefresh = false): Promise<string> {
  if (!forceRefresh && smTokenCache && Date.now() - smTokenCache.at < SM_TOKEN_TTL_MS) {
    return smTokenCache.token;
  }
  if (!forceRefresh && smTokenInflight) return smTokenInflight;
  const task = (async () => {
    const payload = await smRawFetch('/user/autoUser/null/null/null');
    const token = smFindToken(payload);
    if (!token) throw new Error('SM涩漫18 未能获取 token');
    smTokenCache = { token, at: Date.now() };
    return token;
  })().finally(() => {
    if (smTokenInflight === task) smTokenInflight = null;
  });
  smTokenInflight = task;
  return task;
}

/** 带 token 调 API；疑似 token 失效（401/403/空数据）时刷新 token 重试一次 */
async function smApi(
  path: string,
  init?: { method?: string; body?: string }
): Promise<unknown> {
  const token = await smGetToken();
  try {
    const payload = await smRawFetch(path, { ...init, token });
    if (payload === null || payload === undefined || payload === '') {
      throw new Error('SM涩漫18 上游返回空数据');
    }
    return payload;
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    if (!/HTTP (401|403)|空数据/.test(message)) throw err;
    const fresh = await smGetToken(true);
    return smRawFetch(path, { ...init, token: fresh });
  }
}

/** 封面/图片地址归一：拆脚本图片代理包装、相对地址补全，再走本站图片代理 */
function smProxiedImage(raw: string): string | undefined {
  let url = raw.trim();
  if (!url) return undefined;
  if (url.startsWith(SM_IMG_PROXY_PREFIX)) {
    try {
      url = decodeURIComponent(url.slice(SM_IMG_PROXY_PREFIX.length));
    } catch {
      return undefined;
    }
  }
  if (url.startsWith('//')) url = `https:${url}`;
  else if (!/^https?:\/\//.test(url)) url = absolutize(url, `${SM_ORIGIN}/`);
  if (!/^https?:\/\//.test(url)) return undefined;
  return `/api/comic?action=image&u=${encodeURIComponent(url)}`;
}

const SM_ID_KEYS = ['id', 'manhuaId', 'manhua_id', 'mid', 'comicId', 'bookId', 'cid'];

/** 上游漫画记录 → NovelBook；无 id/标题或命中未成年过滤时返回 null */
function smBookFromRecord(rec: SmRecord): NovelBook | null {
  const id = smPick(rec, SM_ID_KEYS);
  const name = smPick(rec, ['name', 'title', 'manhuaName', 'bookName', 'comicName']);
  if (!id || !name) return null;
  const kind = smPickTags(rec, [
    'marks', 'tags', 'tag', 'labels', 'label', 'biaoqian', 'category', 'fenlei', 'kind', 'type',
  ]);
  const intro = smPick(rec, ['miaoshu', 'intro', 'desc', 'description', 'jianjie', 'summary']);
  if (smIsMinorContent(name, kind)) return null;
  const chapterCount = smPick(rec, [
    'zhangjieNum', 'zhangjieCount', 'chapterCount', 'zjs', 'totalChapter',
  ]);
  const lastChapter =
    smPick(rec, ['lastChapter', 'latestChapter', 'newChapter', 'last_zhangjie', 'updateChapter']) ||
    (chapterCount ? `共 ${chapterCount} 话` : '');
  return {
    name,
    author: smPick(rec, ['author', 'zuozhe', 'writer', 'artist']) || undefined,
    cover:
      smProxiedImage(
        smPick(rec, [
          'imgurl', 'imgUrl', 'cover', 'coverUrl', 'fengmian', 'fm', 'img', 'image', 'pic',
          'picture', 'thumb', 'thumbnail', 'poster',
        ])
      ) || undefined,
    intro: intro || undefined,
    kind: kind || undefined,
    lastChapter: lastChapter || undefined,
    wordCount: smPick(rec, ['status', 'state', 'wanjie']) || undefined,
    bookUrl: `sm://comic/${encodeURIComponent(id)}`,
  };
}

/**
 * 从任意分组结构里展平漫画记录：fengleidata 返回分组 list，
 * 每组含 list/records 等子数组；记录本身有 id+name 视为漫画。
 */
function smCollectBooks(value: unknown, out: NovelBook[], seen: Set<string>, depth = 0): void {
  if (depth > 5 || out.length >= 500) return;
  if (Array.isArray(value)) {
    for (const item of value) smCollectBooks(item, out, seen, depth + 1);
    return;
  }
  const rec = smAsRecord(value);
  if (!rec) return;
  // 分组记录同样有 id/name，必须先展开子数组，不能误判为漫画
  const childKeys = ['list', 'records', 'data', 'books', 'manhua', 'items', 'rows'].filter(
    (key) => Array.isArray(rec[key]) && (rec[key] as unknown[]).length > 0
  );
  if (childKeys.length > 0) {
    for (const key of childKeys) smCollectBooks(rec[key], out, seen, depth + 1);
    return;
  }
  const book = smBookFromRecord(rec);
  if (book && !seen.has(book.bookUrl)) {
    seen.add(book.bookUrl);
    out.push(book);
  }
}

function smBooksFromPayload(payload: unknown): NovelBook[] {
  const out: NovelBook[] = [];
  smCollectBooks(payload, out, new Set());
  return out;
}

/** 搜索一页：POST searchv2，body {name: base64(utf8 关键词)} */
async function smSearchPage(
  keyword: string,
  pageNo: number
): Promise<{ list: NovelBook[]; pages: number }> {
  const payload = await smApi(`/manhua/searchv2/${pageNo}/20/ojbk`, {
    method: 'POST',
    body: JSON.stringify({ name: Buffer.from(keyword, 'utf8').toString('base64') }),
  });
  const rec = smAsRecord(payload);
  const pagesRaw = rec ? smPick(rec, ['pages', 'totalPages', 'pageCount', 'totalPage']) : '';
  const pages = Number.parseInt(pagesRaw, 10);
  return {
    list: smBooksFromPayload(payload),
    pages: Number.isFinite(pages) && pages > 0 ? pages : pageNo,
  };
}

// oneTab 分类展平结果缓存（分页不重复拉上游）
const smOneTabCache = new Map<number, { at: number; list: NovelBook[] }>();

async function smExplore(sp: URLSearchParams) {
  const pageNo = Math.min(50, Math.max(1, Number(sp.get('page')) || 1));
  const catParam = Number(sp.get('cat'));
  const cat =
    Number.isInteger(catParam) && catParam >= 0 && catParam < SM_CATEGORIES.length
      ? catParam
      : 0;
  const category = SM_CATEGORIES[cat];
  const categories = SM_CATEGORIES.map((c) => ({ title: c.title }));
  if (SM_ONE_TAB_IDS.has(category.tid)) {
    const hit = smOneTabCache.get(category.tid);
    let all: NovelBook[];
    if (hit && Date.now() - hit.at < COLLECTION_TTL_MS) {
      all = hit.list;
    } else {
      const payload = await smApi(`/manhua/fengleidata/${category.tid}`);
      all = smBooksFromPayload(payload);
      smOneTabCache.set(category.tid, { at: Date.now(), list: all });
    }
    const start = (pageNo - 1) * SM_EXPLORE_PAGE_SIZE;
    const list = all.slice(start, start + SM_EXPLORE_PAGE_SIZE);
    return NextResponse.json({
      categories, list, cat, page: pageNo, hasMore: start + list.length < all.length,
    });
  }
  const { list, pages } = await smSearchPage(category.keyword || category.title, pageNo);
  return NextResponse.json({
    categories, list, cat, page: pageNo, hasMore: pageNo < pages,
  });
}

async function smSearch(sp: URLSearchParams) {
  const q = (sp.get('q') || '').trim().slice(0, 100);
  if (!q) return jsonError('缺少搜索关键词 q', 400);
  const first = await smSearchPage(q, 1);
  const list = [...first.list];
  // 补拉至多 2 页凑满网格（每页 20 条），与 Legado 搜索上限对齐
  const extraPages = Math.min(first.pages, 3);
  if (extraPages > 1) {
    const seen = new Set(list.map((b) => b.bookUrl));
    const rest = await Promise.all(
      Array.from({ length: extraPages - 1 }, (_, i) => smSearchPage(q, i + 2).catch(() => null))
    );
    for (const page of rest) {
      if (!page) continue;
      for (const book of page.list) {
        if (!seen.has(book.bookUrl)) {
          seen.add(book.bookUrl);
          list.push(book);
        }
      }
    }
  }
  return NextResponse.json({ list: list.slice(0, 60) });
}

/** 从 sm://comic/{id} 等伪地址（或裸 id）里取 id */
function smParseId(value: string): string {
  const text = value.trim();
  const m = /^sm:\/\/(?:comic|toc|chapter)\/(.+)$/.exec(text);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return m[1];
    }
  }
  return /^[\w-]+$/.test(text) ? text : '';
}

interface SmDetail {
  book: NovelBook;
  chapters: NovelChapter[];
}

const smDetailCache = new Map<string, { at: number; detail: SmDetail }>();

async function smLoadDetail(id: string): Promise<SmDetail> {
  const hit = smDetailCache.get(id);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.detail;
  const payload = await smApi(`/manhua/data/${encodeURIComponent(id)}`);
  const rec = smAsRecord(payload) || {};
  const manhua = smAsRecord(rec.manhua) || smAsRecord(rec.info) || rec;
  const book = smBookFromRecord({ ...manhua, id: smPick(manhua, SM_ID_KEYS) || id });
  if (!book) throw new Error('该漫画已被过滤或详情为空');
  const rawChapters =
    (Array.isArray(rec.zhangjie) && rec.zhangjie) ||
    (Array.isArray(rec.chapters) && rec.chapters) ||
    (Array.isArray(manhua.zhangjie) && manhua.zhangjie) ||
    [];
  const chapters: (NovelChapter & { sort: number })[] = [];
  const seen = new Set<string>();
  rawChapters.forEach((item: unknown, index: number) => {
    const r = smAsRecord(item);
    if (!r) return;
    const epId = smPick(r, ['id', 'zhangjieId', 'chapterId', 'zid', 'epId']);
    const name =
      smPick(r, ['name', 'title', 'zhangjieName', 'chapterName']) || `第 ${index + 1} 话`;
    if (!epId || seen.has(epId)) return;
    seen.add(epId);
    const sortRaw = Number(smPick(r, ['sort', 'px', 'order', 'xuhao', 'index']));
    chapters.push({
      name,
      url: `sm://chapter/${encodeURIComponent(epId)}`,
      sort: Number.isFinite(sortRaw) ? sortRaw : index,
    });
  });
  // 有明确排序字段时按其升序；否则保持上游顺序
  if (chapters.some((c, i) => c.sort !== i)) chapters.sort((a, b) => a.sort - b.sort);
  const detail: SmDetail = {
    book,
    chapters: chapters.slice(0, MAX_CHAPTERS).map(({ name, url }) => ({ name, url })),
  };
  smDetailCache.set(id, { at: Date.now(), detail });
  return detail;
}

async function smInfo(sp: URLSearchParams) {
  const id = smParseId(sp.get('bookUrl') || '');
  if (!id) return jsonError('无效的漫画地址', 400);
  const { book } = await smLoadDetail(id);
  if (!book.name) book.name = (sp.get('name') || '').trim();
  return NextResponse.json({ book, tocUrl: `sm://toc/${encodeURIComponent(id)}` });
}

async function smToc(sp: URLSearchParams) {
  const id = smParseId(sp.get('tocUrl') || '');
  if (!id) return jsonError('无效的目录地址', 400);
  const { chapters } = await smLoadDetail(id);
  return NextResponse.json({ list: chapters });
}

/** 章节图片地址提取：imgurl 逗号分隔（容错 images 数组等形状） */
function smExtractImageUrls(payload: unknown): string[] {
  const rec = smAsRecord(payload);
  const candidates: unknown[] = rec
    ? [rec.imgurl, rec.imgUrl, rec.images, rec.imgs, rec.picurl, rec.data]
    : [payload];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      const urls = candidate
        .split(',')
        .map((u) => u.trim())
        .filter(Boolean);
      if (urls.length > 0) return urls;
    }
    if (Array.isArray(candidate) && candidate.length > 0) {
      const urls = candidate
        .map((item) => {
          if (typeof item === 'string') return item.trim();
          const r = smAsRecord(item);
          return r ? smPick(r, ['url', 'imgurl', 'src', 'pic']) : '';
        })
        .filter(Boolean);
      if (urls.length > 0) return urls;
    }
    const nested = smAsRecord(candidate);
    if (nested) {
      const urls = smExtractImageUrls(nested);
      if (urls.length > 0) return urls;
    }
  }
  return [];
}

async function smContent(sp: URLSearchParams) {
  const epId = smParseId(sp.get('chapterUrl') || '');
  if (!epId) return jsonError('无效的章节地址', 400);
  const payload = await smApi(`/manhua/data/zj/${encodeURIComponent(epId)}`);
  const images = smExtractImageUrls(payload)
    .map((u) => smProxiedImage(u))
    .filter((u): u is string => Boolean(u))
    .slice(0, 300);
  return NextResponse.json({ images });
}

/** 图片魔数嗅探：返回 content-type，无法识别返回空串 */
function smSniffImageType(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) {
    return 'image/avif';
  }
  return '';
}

/**
 * 本站图片代理：代抓上游图片，非图片魔数时按 key XOR 解密前 100 字节。
 * 仅 http(s) 且过 SSRF 校验；token 只发给 API 同域，不外泄给图片 CDN。
 */
async function handleSmImage(sp: URLSearchParams) {
  const target = (sp.get('u') || '').trim();
  if (!/^https?:\/\//.test(target)) return jsonError('无效的图片地址', 400);
  const blocked = await checkUpstreamAllowed(target);
  if (!blocked.ok) return jsonError(blocked.reason, 400);
  const headers: Record<string, string> = {
    'user-agent': UA,
    accept: 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*',
    referer: `${SM_ORIGIN}/`,
  };
  try {
    if (new URL(target).hostname.endsWith('bahfn.cn')) {
      headers.token = await smGetToken().catch(() => '');
      if (!headers.token) delete headers.token;
    }
  } catch {
    return jsonError('无效的图片地址', 400);
  }
  const res = await fetch(target, {
    headers,
    signal: AbortSignal.timeout(15000),
    redirect: 'follow',
  });
  if (!res.ok) return jsonError(`图片上游 HTTP ${res.status}`, 502);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.length === 0) return jsonError('图片上游返回空内容', 502);
  if (buf.length > 25 * 1024 * 1024) return jsonError('图片过大', 502);
  if (!smSniffImageType(buf)) {
    const key = new TextEncoder().encode(SM_XOR_KEY);
    const limit = Math.min(100, buf.length);
    for (let i = 0; i < limit; i++) buf[i] ^= key[i % key.length];
  }
  const contentType =
    smSniffImageType(buf) ||
    (res.headers.get('content-type') || '').split(';')[0].trim() ||
    'application/octet-stream';
  return new NextResponse(buf as unknown as BodyInit, {
    headers: {
      'content-type': contentType,
      'cache-control': 'private, max-age=86400',
    },
  });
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
  if (isSmSource(src)) return smExplore(sp);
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
  if (isSmSource(src)) return smSearch(sp);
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
  if (isSmSource(src)) return smInfo(sp);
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
  if (isSmSource(src)) return smToc(sp);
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
  if (isSmSource(src)) return smContent(sp);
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
      case 'image':
        return await handleSmImage(sp);
      default:
        return jsonError('无效的 action（sources/explore/search/info/toc/content/image）', 400);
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
