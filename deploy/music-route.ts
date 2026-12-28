import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { getEnvMusicSources } from '@/lib/env-music-sources';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { MusicSearchResponse, MusicSong, MusicSourceConfig } from '@/lib/types';

export const runtime = 'nodejs';

/**
 * 音乐接口（鉴权与现有 API 一致：未登录 401、未配密码 503）。
 *
 * GET /api/music?action=search&q=<关键词>&source=<源key>[&sourceUrl=&sourceType=&server=]
 *   meting 源：Meting 本身不支持搜索，服务端代查网易云 cloudsearch；
 *   gdstudio 源：代查 api.php?types=search。
 * GET /api/music?action=url&id=<歌曲id>&source=<源key>[...]
 *   返回 { url }：meting 为拼好的 302 跳转地址（浏览器 audio 跟随跳转），
 *   gdstudio 为服务端代查 types=url 得到的直链。
 * GET /api/music?action=lrc&id=<歌曲id>&source=<源key>[...]
 *   返回歌词纯文本（LRC 原文）。
 * GET /api/music?action=pic&id=<封面id>&source=<源key>[...]
 *   返回 { url } 封面地址。
 *
 * 自定义音乐源只存在浏览器 localStorage，服务端无从按 key 解析，
 * 故客户端另带 sourceUrl/sourceType/server；只传 source=<预置key> 时
 * 服务端从订阅预置源里解析。每个请求最多 1 个上游子请求
 * （meting 的 url/pic 只拼地址，0 个）。
 * 异常一律兜底 JSON（400 参数错误 / 502 上游失败），不裸抛 500。
 */

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function jsonError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

/** 解析请求指定的音乐源：优先用客户端带的 sourceUrl（自定义源），否则按 key 查预置源 */
async function resolveSource(sp: URLSearchParams): Promise<MusicSourceConfig | null> {
  const key = sp.get('source') || '';
  const url = (sp.get('sourceUrl') || '').trim();
  const type = sp.get('sourceType');
  const serverRaw = (sp.get('server') || '').trim();
  const server = /^[\w-]{1,32}$/.test(serverRaw) ? serverRaw : 'netease';
  if (url) {
    if (!/^https?:\/\//.test(url)) return null;
    if (type !== 'meting' && type !== 'gdstudio') return null;
    return { key: key || 'custom', name: key || '自定义音乐源', url, type, server };
  }
  if (!key) return null;
  const presets = await getEnvMusicSources();
  return presets.find((s) => s.key === key) ?? null;
}

/** 在基址上拼查询参数（基址可能已带 ?，用 URL 对象合并） */
function buildUrl(base: string, params: Record<string, string>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

async function fetchUpstream(url: string, headers?: Record<string, string>): Promise<Response> {
  return fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json, text/plain, */*', ...headers },
    signal: AbortSignal.timeout(10000),
  });
}

/** 服务端将要请求用户给的源地址时先过 SSRF 校验（与点播源同一把尺子） */
async function guardUpstream(url: string): Promise<NextResponse | null> {
  const verdict = await checkUpstreamAllowed(url);
  return verdict.ok ? null : jsonError(verdict.reason, 400);
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};
}

function artistText(v: unknown): string {
  if (Array.isArray(v)) {
    return v
      .map((a) => (typeof a === 'string' ? a : String(asRecord(a).name ?? '')))
      .filter(Boolean)
      .join(' / ');
  }
  return typeof v === 'string' ? v : '';
}

/** meting 搜索：代查网易云 cloudsearch（带 Referer，实测可用） */
async function searchNetease(q: string): Promise<MusicSong[]> {
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&limit=20`;
  const res = await fetchUpstream(url, { referer: 'https://music.163.com' });
  if (!res.ok) throw new Error(`网易云搜索 HTTP ${res.status}`);
  const data = asRecord(await res.json());
  const songs = asRecord(data.result).songs;
  if (!Array.isArray(songs)) throw new Error('网易云搜索返回格式异常');
  return songs.map((raw) => {
    const s = asRecord(raw);
    const al = asRecord(s.al);
    return {
      id: String(s.id ?? ''),
      name: String(s.name ?? ''),
      artist: artistText(s.ar),
      album: typeof al.name === 'string' ? al.name : undefined,
      pic: typeof al.picUrl === 'string' ? al.picUrl : undefined,
      duration: typeof s.dt === 'number' ? Math.round(s.dt / 1000) : undefined,
    };
  }).filter((s) => s.id && s.name);
}

/** gdstudio 搜索：api.php?types=search&count=20&source=<server>&pages=1&name=<q> */
async function searchGdstudio(source: MusicSourceConfig, q: string): Promise<MusicSong[]> {
  const url = buildUrl(source.url, {
    types: 'search',
    count: '20',
    source: source.server || 'netease',
    pages: '1',
    name: q,
  });
  const res = await fetchUpstream(url);
  if (!res.ok) throw new Error(`GDStudio 搜索 HTTP ${res.status}`);
  const data: unknown = await res.json();
  const arr = Array.isArray(data) ? data : asRecord(data).data;
  if (!Array.isArray(arr)) throw new Error('GDStudio 搜索返回格式异常');
  return arr.map((raw) => {
    const s = asRecord(raw);
    const id = String(s.id ?? s.url_id ?? '');
    return {
      id,
      name: String(s.name ?? ''),
      artist: artistText(s.artist),
      album: typeof s.album === 'string' ? s.album : undefined,
      urlId: s.url_id != null ? String(s.url_id) : undefined,
      lyricId: s.lyric_id != null ? String(s.lyric_id) : undefined,
      picId: s.pic_id != null ? String(s.pic_id) : undefined,
    };
  }).filter((s) => s.id && s.name);
}

async function handleGet(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = new URL(req.url).searchParams;
  const action = sp.get('action') || '';
  if (!['search', 'url', 'lrc', 'pic'].includes(action)) {
    return jsonError('无效的 action（search/url/lrc/pic）', 400);
  }
  const source = await resolveSource(sp);
  if (!source) return jsonError('无效的音乐源', 400);
  const server = source.server || 'netease';

  if (action === 'search') {
    const q = (sp.get('q') || '').trim().slice(0, 100);
    if (!q) return jsonError('缺少搜索关键词 q', 400);
    try {
      let list: MusicSong[];
      if (source.type === 'gdstudio') {
        const blocked = await guardUpstream(source.url);
        if (blocked) return blocked;
        list = await searchGdstudio(source, q);
      } else {
        // meting 不支持搜索：统一走网易云 cloudsearch，播放/歌词再回 meting
        list = await searchNetease(q);
      }
      const body: MusicSearchResponse = { list };
      return NextResponse.json(body);
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : '音乐搜索失败', 502);
    }
  }

  const id = (sp.get('id') || '').trim();
  if (!/^[\w-]{1,64}$/.test(id)) return jsonError('无效的歌曲 id', 400);

  try {
    if (action === 'url') {
      if (source.type === 'meting') {
        // 只拼地址不发请求：audio 元素跟随 meting 的 302 到音频直链
        return NextResponse.json({
          url: buildUrl(source.url, { server, type: 'url', id }),
        });
      }
      const blocked = await guardUpstream(source.url);
      if (blocked) return blocked;
      const res = await fetchUpstream(
        buildUrl(source.url, { types: 'url', id, source: server, br: '320' })
      );
      if (!res.ok) throw new Error(`GDStudio 取播放地址 HTTP ${res.status}`);
      const data: unknown = await res.json().catch(() => null);
      const url = typeof asRecord(data).url === 'string' ? (asRecord(data).url as string) : '';
      if (!/^https?:\/\//.test(url)) throw new Error('GDStudio 未返回播放地址');
      return NextResponse.json({ url });
    }

    if (action === 'pic') {
      if (source.type === 'meting') {
        return NextResponse.json({
          url: buildUrl(source.url, { server, type: 'pic', id }),
        });
      }
      const blocked = await guardUpstream(source.url);
      if (blocked) return blocked;
      const res = await fetchUpstream(
        buildUrl(source.url, { types: 'pic', id, source: server, size: '300' })
      );
      if (!res.ok) throw new Error(`GDStudio 取封面 HTTP ${res.status}`);
      const data: unknown = await res.json().catch(() => null);
      const url = typeof asRecord(data).url === 'string' ? (asRecord(data).url as string) : '';
      if (!url) throw new Error('GDStudio 未返回封面地址');
      return NextResponse.json({ url });
    }

    // action === 'lrc'：返回歌词纯文本
    const blocked = await guardUpstream(source.url);
    if (blocked) return blocked;
    if (source.type === 'meting') {
      const res = await fetchUpstream(buildUrl(source.url, { server, type: 'lrc', id }));
      if (!res.ok) throw new Error(`Meting 取歌词 HTTP ${res.status}`);
      const text = await res.text();
      return new NextResponse(text, {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    const res = await fetchUpstream(
      buildUrl(source.url, { types: 'lyric', id, source: server })
    );
    if (!res.ok) throw new Error(`GDStudio 取歌词 HTTP ${res.status}`);
    const data = asRecord(await res.json().catch(() => null));
    const text =
      (typeof data.lyric === 'string' && data.lyric) ||
      (typeof data.tlyric === 'string' ? data.tlyric : '');
    return new NextResponse(text, {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '音乐请求失败', 502);
  }
}

/** 顶层兜底：任何未捕获异常都返回 JSON 502，避免整页 Internal Server Error */
export async function GET(req: Request) {
  try {
    return await handleGet(req);
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '音乐请求失败', 502);
  }
}
