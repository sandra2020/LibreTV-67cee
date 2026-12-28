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
 * lx（洛雪音源脚本）：脚本在浏览器沙箱运行（Workers 禁止 eval），服务端只做三件事——
 *   search 按平台代查（wy 网易云 / kw 酷我；LX 脚本本身不含搜索）；
 *   action=lxscript&sourceUrl=<脚本地址> 拉取脚本源码下发（SSRF 校验、2MB 上限、10 分钟缓存）；
 *   POST action=lxproxy 代发脚本的 lx.request，只放行脚本源码里出现过的域名
 *   （脚本声明的请求域名）并做 SSRF 校验，响应文本 2MB 上限。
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
    if (type !== 'meting' && type !== 'gdstudio' && type !== 'lx') return null;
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

/** meting/lx-wy 搜索：代查网易云 cloudsearch。
 * Workers 出口 IP 常被网易云风控（code -460/-462，无 result.songs），
 * 带 PC 客户端 Cookie 与 X-Real-IP 提高通过率；仍失败时由调用方切酷我兜底。 */
async function searchNetease(q: string): Promise<MusicSong[]> {
  const url = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(q)}&type=1&limit=20&offset=0`;
  const res = await fetchUpstream(url, {
    referer: 'https://music.163.com',
    cookie: 'os=pc; appver=2.9.7; osver=Microsoft-Windows-10-Professional-build-19045-64bit; channel=netease',
    'x-real-ip': '116.25.146.177',
  });
  if (!res.ok) throw new Error(`网易云搜索 HTTP ${res.status}`);
  const data = asRecord(await res.json().catch(() => null));
  const songs = asRecord(data.result).songs;
  if (!Array.isArray(songs)) {
    const code = typeof data.code === 'number' ? data.code : '未知';
    throw new Error(`网易云搜索被风控（code ${code}）`);
  }
  return songs.map((raw) => {
    const s = asRecord(raw);
    const al = asRecord(s.al);
    return {
      id: String(s.id ?? ''),
      songmid: String(s.id ?? ''),
      albumId: al.id != null ? String(al.id) : undefined,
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


/** lx 平台 kw 搜索：代查酷我 search.kuwo.cn（实测可用） */
async function searchKuwo(q: string): Promise<MusicSong[]> {
  const url =
    'http://search.kuwo.cn/r.s?client=kt&all=' + encodeURIComponent(q) +
    '&pn=0&rn=20&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1' +
    '&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1';
  const res = await fetchUpstream(url);
  if (!res.ok) throw new Error(`酷我搜索 HTTP ${res.status}`);
  const data = asRecord(await res.json().catch(() => null));
  const list = data.abslist;
  if (!Array.isArray(list)) throw new Error('酷我搜索返回格式异常');
  return list.map((raw) => {
    const s = asRecord(raw);
    const rid = String(s.MUSICRID ?? '').replace(/^MUSIC_/, '');
    const picShort = typeof s.web_albumpic_short === 'string' ? s.web_albumpic_short : '';
    return {
      id: rid,
      songmid: rid,
      platform: 'kw',
      name: String(s.SONGNAME ?? ''),
      artist: String(s.ARTIST ?? ''),
      album: typeof s.ALBUM === 'string' && s.ALBUM ? s.ALBUM : undefined,
      albumId: s.ALBUMID != null ? String(s.ALBUMID) : undefined,
      pic: picShort ? `https://img1.kuwo.cn/star/albumcover/${picShort}` : undefined,
      duration: s.DURATION != null ? Number(s.DURATION) || undefined : undefined,
    };
  }).filter((s) => s.id && s.name);
}


// —— 推荐榜单：网易云官方榜（带封面）/ 酷我榜（kbangserver，实测可用） ——
const REC_CATS: Record<string, { wy: string; kw: string }> = {
  hot: { wy: '3778678', kw: '16' },
  new: { wy: '3779629', kw: '17' },
  rising: { wy: '19723756', kw: '93' },
  pick: { wy: '71385702', kw: '158' },
};
const recCache = new Map<string, { at: number; list: MusicSong[] }>();

async function recommendNetease(cat: string): Promise<MusicSong[]> {
  const res = await fetchUpstream(
    `https://music.163.com/api/v3/playlist/detail?id=${REC_CATS[cat].wy}&n=100`,
    { referer: 'https://music.163.com', cookie: 'os=pc; appver=2.9.7; channel=netease', 'x-real-ip': '116.25.146.177' }
  );
  if (!res.ok) throw new Error(`网易云榜单 HTTP ${res.status}`);
  const data = asRecord(await res.json().catch(() => null));
  const tracks = asRecord(data.playlist).tracks;
  if (!Array.isArray(tracks) || tracks.length === 0) throw new Error('网易云榜单无数据（可能被风控）');
  return tracks.map((raw) => {
    const t = asRecord(raw); const al = asRecord(t.al);
    return {
      id: String(t.id ?? ''), songmid: String(t.id ?? ''), platform: 'wy',
      albumId: al.id != null ? String(al.id) : undefined,
      name: String(t.name ?? ''), artist: artistText(t.ar),
      album: typeof al.name === 'string' ? al.name : undefined,
      pic: typeof al.picUrl === 'string' ? al.picUrl.replace(/^http:/, 'https:') + '?param=300y300' : undefined,
      duration: typeof t.dt === 'number' ? Math.round(t.dt / 1000) : undefined,
    };
  }).filter((x) => x.id && x.name);
}

async function recommendKuwo(cat: string): Promise<MusicSong[]> {
  const res = await fetchUpstream(
    `http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=100&type=bang&data=content&id=${REC_CATS[cat].kw}&show_copyright_off=1&pcmp4=1`
  );
  if (!res.ok) throw new Error(`酷我榜单 HTTP ${res.status}`);
  const data = asRecord(await res.json().catch(() => null));
  const list = data.musiclist;
  if (!Array.isArray(list) || list.length === 0) throw new Error('酷我榜单无数据');
  return list.map((raw) => {
    const t = asRecord(raw); const rid = String(t.id ?? '');
    return {
      id: rid, songmid: rid, platform: 'kw',
      albumId: t.albumid != null ? String(t.albumid) : undefined,
      name: String(t.name ?? ''), artist: String(t.artist ?? ''),
      album: typeof t.album === 'string' && t.album ? t.album : undefined,
      duration: t.song_duration != null ? Number(t.song_duration) || undefined : undefined,
    };
  }).filter((x) => x.id && x.name);
}

async function recommendList(cat: string, platform: string): Promise<MusicSong[]> {
  const key = `${platform}:${cat}`;
  const cached = recCache.get(key);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.list;
  let list: MusicSong[];
  if (platform === 'kw') {
    list = await recommendKuwo(cat);
  } else {
    try { list = await recommendNetease(cat); }
    catch { list = await recommendKuwo(cat); }
  }
  recCache.set(key, { at: Date.now(), list });
  return list;
}

// —— LX 脚本拉取与请求代理 ——

const LX_SCRIPT_MAX_BYTES = 2 * 1024 * 1024;
const lxScriptCache = new Map<string, { at: number; script: string; hosts: Set<string> }>();

/** 从脚本源码提取声明的请求域名：源码里出现过的域名/IP 字面量（含混淆字符串里的明文域名） */
function extractDeclaredHosts(script: string, scriptUrl: string): Set<string> {
  const hosts = new Set<string>();
  try { hosts.add(new URL(scriptUrl).hostname.toLowerCase()); } catch { /* ignore */ }
  const re = /(?:[a-zA-Z0-9-]+\.)+(?:com|cn|net|org|top|xyz|cc|io|me|app|dev|site|online|vip|club|live|store|pro|fun|icu|buzz|work|cab|today|world|life|tech|info|biz|gov|edu|int|mil|name|mobi|asia|tel|travel|museum|aero|jobs|cat|post|geo|kid|kids|sucks|xxx|porn|adult|sex|wang|ren|kim|red|blue|pink|black|green|gold|group|team|company|systems|network|digital|media|email|cloud|host|page|link|click|download|stream|audio|music|video|photo|pics|gallery|design|art|studio|agency|center|zone|city|land|house|home|farm|garden|kitchen|coffee|beer|wine|bar|pub|cafe|restaurant|pizza|food|recipes|fitness|health|care|clinic|dental|doctor|hospital|pharmacy|beauty|salon|spa|yoga|dance|theatre|theater|movie|film|show|events|tickets|tours|travel|flights|hotels|cruises|vacations|holiday|gifts|flowers|jewelry|fashion|style|clothing|shoes|watches|bags|toys|games|play|casino|poker|bet|lotto|bingo|slots|bingo|guru|expert|ninja|rocks|cool|fun|lol|wtf|fyi|mom|dad|baby|kids|family|love|dating|singles|social|chat|forum|blog|news|press|media|tv|radio|fm|am|onl|fr|de|jp|kr|uk|us|tw|hk|sg|my|th|vn|id|ph|in|au|ca|br|mx|es|it|nl|se|no|dk|fi|pl|ru|tr|ae|sa|il|eg|za|ng|ke|gh|ma|dz|tn|ly|sd|et|tz|ug|ao|mz|zm|zw|bw|na|sz|ls|mw|mg|mu|sc|km|cv|st|gq|ga|cg|cd|cf|td|ne|ml|bf|sn|ci|gn|sl|lr|tg|bj|gw|gm|mr|eh|so|dj|er|ss|rw|bi|km)(?::\d+)?/gi;
  for (const m of script.matchAll(re)) {
    const host = m[0].toLowerCase().split(':')[0];
    if (host.length >= 4 && host.includes('.')) hosts.add(host);
  }
  for (const m of script.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g)) {
    hosts.add(m[0].split(':')[0]);
  }
  return hosts;
}

async function loadLxScript(scriptUrl: string): Promise<{ script: string; hosts: Set<string> }> {
  const cached = lxScriptCache.get(scriptUrl);
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached;
  const blocked = await guardUpstream(scriptUrl);
  if (blocked) throw new Error('音源脚本地址未通过安全校验');
  const res = await fetch(scriptUrl, {
    headers: { 'user-agent': UA, accept: 'text/javascript, application/javascript, text/plain, */*' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`音源脚本拉取 HTTP ${res.status}`);
  const script = await res.text();
  if (script.length > LX_SCRIPT_MAX_BYTES) throw new Error('音源脚本超过 2MB 上限');
  if (!script.includes('lx')) throw new Error('该地址不像洛雪音源脚本');
  const entry = { at: Date.now(), script, hosts: extractDeclaredHosts(script, scriptUrl) };
  lxScriptCache.set(scriptUrl, entry);
  return entry;
}

function lxScriptName(script: string, fallback: string): string {
  const m = /@name\s+(.+)/.exec(script.slice(0, 2000));
  return m ? m[1].trim().slice(0, 60) : fallback;
}

async function handleGet(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  const sp = new URL(req.url).searchParams;
  const action = sp.get('action') || '';
  if (!['search', 'url', 'lrc', 'pic', 'lxscript', 'stream', 'kwurl', 'recommend'].includes(action)) {
    return jsonError('无效的 action（search/url/lrc/pic/lxscript/stream/kwurl/recommend）', 400);
  }
  if (action === 'lxscript') {
    const scriptUrl = (sp.get('sourceUrl') || '').trim();
    if (!/^https?:\/\//.test(scriptUrl)) return jsonError('无效的音源脚本地址', 400);
    try {
      const { script } = await loadLxScript(scriptUrl);
      return NextResponse.json({ script, name: lxScriptName(script, '洛雪音源') });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : '音源脚本拉取失败', 502);
    }
  }

  if (action === 'stream') {
    // 音频代理：LX 脚本多返回 http 直链，https 站点在 iOS Safari 被混合内容拦截
    // （NotSupportedError / The operation is not supported），且部分 CDN 防盗链。
    // 经本站转发并透传 Range，audio 元素同源 https 播放。
    const target = (sp.get('url') || '').trim();
    if (!/^https?:\/\//.test(target)) return jsonError('无效的音频地址', 400);
    const blocked = await guardUpstream(target);
    if (blocked) return blocked;
    try {
      const headers: Record<string, string> = {
        'user-agent': UA,
        accept: 'audio/*,*/*;q=0.8',
        // 酷我/网易云 CDN 防盗链时带对应 referer
        referer: target.includes('kuwo.cn')
          ? 'https://www.kuwo.cn/'
          : target.includes('music.126.net')
            ? 'https://music.163.com/'
            : new URL(target).origin + '/',
      };
      const range = req.headers.get('range');
      if (range) headers.range = range;
      // Workers fetch http 上游不可靠：先试 https 升级（酷我 CDN 实测同路径 https 206），失败回退 http
      let res: Response | null = null;
      const attempts = target.startsWith('http://')
        ? [target.replace(/^http:\/\//, 'https://'), target]
        : [target];
      for (const attempt of attempts) {
        try {
          res = await fetch(attempt, { headers, redirect: 'follow' });
          if (res.ok || res.status === 206) break;
        } catch {
          res = null;
        }
      }
      if (!res) return jsonError('音频上游连接失败', 502);
      if (!res.ok && res.status !== 206) {
        return jsonError(`音频上游 HTTP ${res.status}`, 502);
      }
      const out = new Headers();
      for (const name of ['content-type','content-length','content-range','accept-ranges','etag','last-modified']) {
        const v = res.headers.get(name);
        if (v) out.set(name, v);
      }
      // fetch 已透明解压时 content-length 与实际字节不符会让浏览器截断报错
      if (res.headers.get('content-encoding')) out.delete('content-length');
      if (!out.get('content-type')) out.set('content-type', 'audio/mpeg');
      if (!out.get('accept-ranges')) out.set('accept-ranges', 'bytes');
      out.set('cache-control', 'no-store');
      return new NextResponse(res.body, { status: res.status, headers: out });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : '音频代理失败', 502);
    }
  }

  const source = await resolveSource(sp);
  if (!source) return jsonError('无效的音乐源', 400);
  const server = source.server || 'netease';


  if (action === 'recommend') {
    const catRaw = sp.get('cat') || 'hot';
    const cat = REC_CATS[catRaw] ? catRaw : 'hot';
    const page = Math.max(1, Math.min(20, Number(sp.get('page')) || 1));
    // 当前源平台：lx-kw 用酷我榜，其余网易云榜（失败切酷我）
    const platform = source.type === 'lx' && server === 'kw' ? 'kw' : 'wy';
    try {
      const all = await recommendList(cat, platform);
      const pageCount = Math.max(1, Math.ceil(all.length / 16));
      const list = all.slice((page - 1) * 16, page * 16);
      return NextResponse.json({ list, total: all.length, page, pageCount });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : '推荐榜单加载失败', 502);
    }
  }

  if (action === 'search') {
    const q = (sp.get('q') || '').trim().slice(0, 100);
    if (!q) return jsonError('缺少搜索关键词 q', 400);
    try {
      let list: MusicSong[];
      if (source.type === 'lx') {
        // LX 脚本不含搜索：宿主按平台代查（wy/kw 已实测；其余平台搜索接口不稳定）
        if (server === 'kw') list = await searchKuwo(q);
        else if (server === 'wy' || server === 'netease') {
          // 网易云对 Workers 出口风控时切酷我搜索，歌曲标记 platform=kw，
          // 客户端取链自动按 kw 平台调用同一 LX 脚本（聚合源均支持 kw）
          try {
            list = await searchNetease(q);
          } catch {
            list = await searchKuwo(q);
          }
        }
        else return jsonError(`洛雪音源平台 ${server} 暂不支持搜索，请在设置里把平台改成 wy 或 kw`, 400);
      } else if (source.type === 'gdstudio') {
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

  // 酷我官方 mp3 直链兜底：LX 聚合源常返回 FLAC（iOS Safari 不可播），
  // 客户端判定不可播后改走这里。antiserver format=mp3 实测返回 https .mp3、206 audio/mpeg。
  if (action === 'kwurl') {
    const rid = (sp.get('id') || '').trim().replace(/^MUSIC_/, '');
    if (!/^\d{1,20}$/.test(rid)) return jsonError('无效的酷我歌曲 id', 400);
    try {
      const res = await fetchUpstream(
        `https://antiserver.kuwo.cn/anti.s?format=mp3&rid=MUSIC_${rid}&type=convert_url`
      );
      const url = (await res.text()).trim();
      if (!/^https?:\/\/[^\s]+\.mp3(\?|$)/i.test(url)) {
        return jsonError('酷我未返回 mp3 播放地址', 502);
      }
      return NextResponse.json({ url: url.replace(/^http:\/\//, 'https://') });
    } catch (err) {
      return jsonError(err instanceof Error ? err.message : '酷我取链失败', 502);
    }
  }

  if (source.type === 'lx') {
    return jsonError('洛雪音源的播放/歌词在浏览器沙箱取链，不走服务端', 400);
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
        buildUrl(source.url, { types: 'url', id, source: server, br: '128' })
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

/** POST /api/music?action=lxproxy：代发 LX 脚本的 lx.request（域名白名单 + SSRF 校验） */
export async function POST(req: Request) {
  try {
    const guarded = guardRequest(req);
    if (guarded) return guarded;
    const sp = new URL(req.url).searchParams;
    if (sp.get('action') !== 'lxproxy') return jsonError('无效的 action', 400);
    const body = asRecord(await req.json().catch(() => null));
    const scriptUrl = String(body.scriptUrl || '').trim();
    const url = String(body.url || '').trim();
    if (!/^https?:\/\//.test(scriptUrl) || !/^https?:\/\//.test(url)) {
      return jsonError('无效的脚本或请求地址', 400);
    }
    let target: URL;
    try { target = new URL(url); } catch { return jsonError('无效的请求地址', 400); }
    const { hosts } = await loadLxScript(scriptUrl);
    if (!hosts.has(target.hostname.toLowerCase())) {
      return jsonError(`音源脚本未声明请求域名 ${target.hostname}，已拦截`, 403);
    }
    const blocked = await guardUpstream(url);
    if (blocked) return blocked;
    const method = String(body.method || 'GET').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].includes(method)) {
      return jsonError('不支持的请求方法', 400);
    }
    const rawHeaders = asRecord(body.headers);
    const headers: Record<string, string> = { 'user-agent': UA };
    for (const [k, v] of Object.entries(rawHeaders)) {
      const lk = k.toLowerCase();
      if (['host', 'cookie', 'content-length', 'connection', 'origin', 'referer'].includes(lk)) {
        if (lk === 'referer' && typeof v === 'string') headers[k] = v;
        continue;
      }
      if (typeof v === 'string') headers[k] = v;
    }
    const reqBody = typeof body.body === 'string' ? body.body.slice(0, 65536) : undefined;
    const timeout = Math.min(Math.max(Number(body.timeout) || 15000, 1000), 20000);
    const res = await fetch(url, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : reqBody,
      signal: AbortSignal.timeout(timeout),
    });
    const text = (await res.text()).slice(0, LX_SCRIPT_MAX_BYTES);
    const respHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => { respHeaders[k] = v; });
    return NextResponse.json({ statusCode: res.status, headers: respHeaders, body: text });
  } catch (err) {
    return jsonError(err instanceof Error ? err.message : '音源请求代理失败', 502);
  }
}
