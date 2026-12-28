'use client';

import type { MusicSong, MusicSourceConfig } from './types';

/**
 * 洛雪（LX Music）自定义音源脚本运行器（浏览器端沙箱）。
 *
 * 为什么不在服务端跑：Cloudflare Workers 禁止 eval / new Function 生成代码，
 * 第三方脚本无法在 Worker 里执行。故脚本在浏览器里运行，但隔离在
 * sandbox="allow-scripts"（无 allow-same-origin）的 iframe 中：
 * - 脚本拿不到本站 DOM、localStorage、Cookie（不透明源）；
 * - iframe CSP connect-src 'none'，脚本不能直连任何网络；
 * - 脚本的 lx.request 经 postMessage 交给父页面，再由父页面发到
 *   /api/music?action=lxproxy，服务端只放行脚本源码里出现过的域名
 *   （脚本声明的请求域名）并做 SSRF 校验；
 * - 初始化 10 秒、单次调用 25 秒超时，超时销毁 iframe。
 *
 * LX 协议：globalThis.lx = { EVENT_NAMES, request, on, send, utils, currentScriptInfo }；
 * 脚本 on(EVENT_NAMES.request, ({source, action, info}) => Promise)，
 * action 为 musicUrl / lyric / pic（LX 脚本不含搜索，搜索由宿主按平台完成）；
 * send(EVENT_NAMES.inited, { sources: { wy: {actions, qualitys}, ... } }) 声明能力。
 */

interface LxSourceDecl {
  name?: string;
  type?: string;
  actions?: string[];
  qualitys?: string[];
}

interface Runner {
  iframe: HTMLIFrameElement;
  token: string;
  sources: Record<string, LxSourceDecl>;
  seq: number;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: number }>;
  destroyed: boolean;
}

const runners = new Map<string, Promise<Runner>>();

function platformOf(source: MusicSourceConfig, song?: MusicSong): string {
  // 歌曲自带平台优先（wy 搜索被风控切 kw 搜索时服务端标记 platform=kw）
  const p = (song?.platform || source.server || 'wy').toLowerCase();
  return ['wy', 'kw', 'kg', 'tx', 'mg'].includes(p) ? p : 'wy';
}

/** iframe 内注入的 lx API shim（字符串形式，随 srcdoc 下发） */
const SHIM = String.raw`
(function () {
  var token = __TOKEN__;
  var seq = 0;
  var httpPending = {};
  var handler = null;
  function post(msg) { msg.token = token; parent.postMessage(msg, '*'); }
  function md5(input) {
    // 标准 MD5（RFC 1321）紧凑实现，供 utils.crypto.md5 使用
    function rl(n, c) { return (n << c) | (n >>> (32 - c)); }
    function add(x, y) { var l = (x & 0xffff) + (y & 0xffff); var m = (x >> 16) + (y >> 16) + (l >> 16); return (m << 16) | (l & 0xffff); }
    var S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];
    var K = [];
    for (var i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
    var str = unescape(encodeURIComponent(String(input)));
    var bytes = [];
    for (i = 0; i < str.length; i++) bytes.push(str.charCodeAt(i) & 0xff);
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 0; i < 8; i++) bytes.push(Math.floor(bitLen / Math.pow(2, 8 * i)) & 0xff);
    var a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (var chunk = 0; chunk < bytes.length; chunk += 64) {
      var M = [];
      for (i = 0; i < 16; i++) M[i] = bytes[chunk + i * 4] | (bytes[chunk + i * 4 + 1] << 8) | (bytes[chunk + i * 4 + 2] << 16) | (bytes[chunk + i * 4 + 3] << 24);
      var A = a0, B = b0, C = c0, D = d0;
      for (i = 0; i < 64; i++) {
        var F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        var tmp = D; D = C; C = B;
        B = add(B, rl(add(add(A, F), add(K[i], M[g])), S[i]));
        A = tmp;
      }
      a0 = add(a0, A); b0 = add(b0, B); c0 = add(c0, C); d0 = add(d0, D);
    }
    function hex(n) { var s = ''; for (var j = 0; j < 4; j++) s += ('0' + ((n >> (8 * j)) & 0xff).toString(16)).slice(-2); return s; }
    return hex(a0) + hex(b0) + hex(c0) + hex(d0);
  }
  function toBytes(v) {
    if (v == null) return new Uint8Array(0);
    if (v instanceof Uint8Array) return v;
    if (Array.isArray(v)) return new Uint8Array(v);
    if (typeof v === 'string') return new TextEncoder().encode(v);
    if (v && v.type === 'Buffer' && Array.isArray(v.data)) return new Uint8Array(v.data);
    return new TextEncoder().encode(String(v));
  }
  function bufToString(buf, enc) {
    var bytes = toBytes(buf);
    if (enc === 'hex') return Array.from(bytes).map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    if (enc === 'base64') { var s = ''; bytes.forEach(function (b) { s += String.fromCharCode(b); }); return btoa(s); }
    return new TextDecoder().decode(bytes);
  }
  function bufferFrom(input, enc) {
    if (typeof input === 'string') {
      if (enc === 'hex') { var a = []; for (var i = 0; i + 1 < input.length; i += 2) a.push(parseInt(input.substr(i, 2), 16)); return new Uint8Array(a); }
      if (enc === 'base64') { var bin = atob(input); var b = new Uint8Array(bin.length); for (var j = 0; j < bin.length; j++) b[j] = bin.charCodeAt(j); return b; }
      return new TextEncoder().encode(input);
    }
    return toBytes(input);
  }
  window.addEventListener('message', function (ev) {
    var msg = ev.data;
    if (!msg || msg.token !== token) return;
    if (msg.kind === 'httpResult') {
      var p = httpPending[msg.id];
      if (!p) return;
      delete httpPending[msg.id];
      if (msg.error) p.cb(new Error(msg.error));
      else {
        var body = msg.body;
        try { body = JSON.parse(body); } catch (e) {}
        p.cb(null, { statusCode: msg.statusCode, headers: msg.headers || {}, body: body });
      }
    } else if (msg.kind === 'call') {
      if (!handler) { post({ kind: 'callResult', id: msg.id, error: '音源脚本未注册 request 处理器' }); return; }
      try {
        Promise.resolve(handler({ source: msg.source, action: msg.action, info: msg.info }))
          .then(function (r) { post({ kind: 'callResult', id: msg.id, result: r == null ? null : r }); })
          .catch(function (e) { post({ kind: 'callResult', id: msg.id, error: String((e && e.message) || e) }); });
      } catch (e) {
        post({ kind: 'callResult', id: msg.id, error: String((e && e.message) || e) });
      }
    }
  });
  var lx = {
    EVENT_NAMES: { request: 'request', inited: 'inited', updateAlert: 'updateAlert' },
    env: 'desktop',
    version: '2.0.0',
    currentScriptInfo: __SCRIPT_INFO__,
    request: function (url, options, cb) {
      if (typeof options === 'function') { cb = options; options = {}; }
      options = options || {};
      var id = ++seq;
      httpPending[id] = { cb: cb };
      post({ kind: 'http', id: id, url: String(url), options: {
        method: options.method || 'GET',
        headers: options.headers || {},
        body: options.body == null ? null : (typeof options.body === 'string' ? options.body : JSON.stringify(options.body)),
        timeout: options.timeout || 15000,
      } });
    },
    on: function (ev, fn) { if (ev === 'request') handler = fn; },
    send: function (ev, data) {
      if (ev === 'inited') post({ kind: 'inited', data: data || {} });
      // updateAlert 等其余事件忽略
    },
    utils: {
      crypto: {
        md5: md5,
        randomBytes: function (n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return a; },
        aesEncrypt: function () { throw new Error('本站沙箱暂不支持 utils.crypto.aesEncrypt'); },
        rsaEncrypt: function () { throw new Error('本站沙箱暂不支持 utils.crypto.rsaEncrypt'); },
      },
      buffer: { from: bufferFrom, bufToString: bufToString },
      zlib: {
        inflate: function (buf, cb) {
          try {
            var ds = new DecompressionStream('deflate');
            new Response(new Blob([toBytes(buf)]).stream().pipeThrough(ds)).arrayBuffer()
              .then(function (ab) { cb(null, new Uint8Array(ab)); })
              .catch(function (e) { cb(e); });
          } catch (e) { cb(e); }
        },
        deflate: function (buf, cb) {
          try {
            var cs = new CompressionStream('deflate');
            new Response(new Blob([toBytes(buf)]).stream().pipeThrough(cs)).arrayBuffer()
              .then(function (ab) { cb(null, new Uint8Array(ab)); })
              .catch(function (e) { cb(e); });
          } catch (e) { cb(e); }
        },
      },
    },
  };
  window.lx = lx;
  globalThis.lx = lx;

  // ---- MusicFree 插件兼容 ----
  // 部分音源（如 jsnz 的「裤佬SVIP」）是 MusicFree 格式而非洛雪格式：
  // require('axios'/'he') + module.exports = { platform, getMediaSource, getLyric, ... }，
  // 不会 send inited，旧沙箱只能等到初始化超时。这里提供 require/module/exports，
  // 脚本跑完后由 BRIDGE 把 module.exports 桥接成 LX 的 inited/request 处理器。
  function heDecode(str) {
    return String(str == null ? '' : str)
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  }
  function axiosRequest(config) {
    config = config || {};
    var url = String(config.url || '');
    if (config.params) {
      var qs = Object.keys(config.params)
        .filter(function (k) { return config.params[k] != null; })
        .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(config.params[k]); })
        .join('&');
      if (qs) url += (url.indexOf('?') >= 0 ? '&' : '?') + qs;
    }
    return new Promise(function (resolve, reject) {
      lx.request(url, {
        method: (config.method || 'GET').toUpperCase(),
        headers: config.headers || {},
        body: config.data == null ? null : config.data,
        timeout: config.timeout || 15000,
      }, function (err, resp) {
        if (err) { reject(err); return; }
        resolve({ data: resp.body, status: resp.statusCode, headers: resp.headers || {}, config: config });
      });
    });
  }
  axiosRequest.get = function (url, config) { return axiosRequest(Object.assign({}, config, { url: url, method: 'GET' })); };
  axiosRequest.post = function (url, data, config) { return axiosRequest(Object.assign({}, config, { url: url, method: 'POST', data: data })); };
  axiosRequest.default = axiosRequest;
  var mfModules = {
    axios: axiosRequest,
    he: { decode: heDecode, encode: function (s) { return String(s); } },
    qs: {
      stringify: function (o) { return Object.keys(o || {}).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&'); },
      parse: function (str) { var o = {}; String(str || '').split('&').forEach(function (kv) { var i = kv.indexOf('='); if (i > 0) o[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1)); }); return o; },
    },
  };
  window.module = { exports: {} };
  window.exports = window.module.exports;
  window.require = function (name) {
    if (mfModules[name]) return mfModules[name];
    throw new Error('本站沙箱暂不支持 require("' + name + '")（MusicFree 插件依赖）');
  };
  // 供 BRIDGE 注册 LX handler / 发 inited
  window.__lxRegister = function (fn, sources) { handler = fn; post({ kind: 'inited', data: { sources: sources } }); };
  window.__lxHasHandler = function () { return !!handler; };
})();
`;


/** 用户脚本后执行的桥接：MusicFree 插件（module.exports.getMediaSource）→ LX 协议。
 * 已按 LX 协议注册 handler 的脚本直接跳过。平台按插件 platform 名推断
 * （酷我/裤佬→kw、网易→wy、QQ→tx、酷狗→kg、咪咕→mg，默认 kw）。 */
const BRIDGE = String.raw`
(function () {
  if (window.__lxHasHandler && window.__lxHasHandler()) return;
  var plugin = window.module && window.module.exports;
  if (!plugin || typeof plugin.getMediaSource !== 'function') return;
  var name = String(plugin.platform || '');
  var platform = /网易|wy/i.test(name) ? 'wy'
    : /qq|tx/i.test(name) ? 'tx'
    : /酷狗|kg/i.test(name) ? 'kg'
    : /咪咕|mg/i.test(name) ? 'mg'
    : 'kw';
  function item(info) {
    var m = (info && info.musicInfo) || {};
    return {
      id: m.songmid || m.id,
      title: m.name, artist: m.singer, album: m.albumName,
      albumId: m.albumId, artwork: m.img, hash: m.hash,
    };
  }
  function fixLrc(lrc) {
    // 酷我 lrclist 的 time 是秒数浮点，插件拼成 [12.34]歌词，LX/本站要 [mm:ss.xx]
    return String(lrc || '').replace(/\[(\d+(?:\.\d+)?)\]/g, function (_, t) {
      var sec = parseFloat(t);
      var mm = String(Math.floor(sec / 60)).padStart(2, '0');
      var ss = (sec % 60).toFixed(2).padStart(5, '0');
      return '[' + mm + ':' + ss + ']';
    });
  }
  var actions = ['musicUrl'];
  if (typeof plugin.getLyric === 'function') actions.push('lyric');
  if (typeof plugin.getMusicInfo === 'function') actions.push('pic');
  var sources = {};
  sources[platform] = { name: name || 'MusicFree 音源', type: 'music', actions: actions, qualitys: ['128k', '320k'] };
  window.__lxRegister(function (req) {
    var info = req.info || {};
    if (req.action === 'musicUrl') {
      var quality = info.type === '320k' ? 'standard' : 'low';
      return Promise.resolve(plugin.getMediaSource(item(info), quality)).then(function (r) {
        var url = typeof r === 'string' ? r : (r && r.url) || '';
        if (!url) throw new Error('MusicFree 音源未返回播放地址');
        return url;
      });
    }
    if (req.action === 'lyric') {
      return Promise.resolve(plugin.getLyric(item(info))).then(function (r) {
        var lrc = typeof r === 'string' ? r : (r && (r.rawLrc || r.lyric)) || '';
        return { lyric: fixLrc(lrc), tlyric: '' };
      });
    }
    if (req.action === 'pic') {
      return Promise.resolve(plugin.getMusicInfo(item(info))).then(function (r) {
        return (r && r.artwork) || '';
      });
    }
    throw new Error('MusicFree 音源不支持 ' + req.action);
  }, sources);
})();
`;

async function fetchScript(source: MusicSourceConfig): Promise<{ script: string; name: string }> {
  const sp = new URLSearchParams({ action: 'lxscript', sourceUrl: source.url });
  const res = await fetch(`/api/music?${sp.toString()}`);
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error || `音源脚本拉取失败 (${res.status})`);
  }
  return (await res.json()) as { script: string; name: string };
}

async function proxyHttp(
  source: MusicSourceConfig,
  url: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | null; timeout?: number }
): Promise<{ statusCode: number; headers: Record<string, string>; body: string }> {
  const res = await fetch('/api/music?action=lxproxy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scriptUrl: source.url, url, ...options }),
  });
  const data = (await res.json().catch(() => null)) as
    | { statusCode: number; headers: Record<string, string>; body: string; error?: string }
    | null;
  if (!res.ok || !data || data.error) {
    throw new Error(data?.error || `音源请求代理失败 (${res.status})`);
  }
  return data;
}

function destroyRunner(key: string, runner: Runner) {
  runner.destroyed = true;
  for (const p of runner.pending.values()) {
    clearTimeout(p.timer);
    p.reject(new Error('洛雪音源已重置'));
  }
  runner.pending.clear();
  runner.iframe.remove();
  runners.delete(key);
}

async function createRunner(source: MusicSourceConfig): Promise<Runner> {
  const { script, name } = await fetchScript(source);
  const token = Math.random().toString(36).slice(2) + Date.now().toString(36);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  iframe.style.display = 'none';
  iframe.title = 'lx-music-source-sandbox';
  const shim = SHIM.replace('__TOKEN__', JSON.stringify(token)).replace(
    '__SCRIPT_INFO__',
    JSON.stringify({ name: name || source.name, version: '0', rawScript: script })
  );
  // 脚本内容不可信：只进沙箱 iframe；转义 </script> 防止提前闭合标签
  const safeScript = script.replace(/<\/script/gi, '<\\/script');
  iframe.srcdoc =
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; connect-src \'none\'; img-src data:; media-src \'none\'">' +
    '</head><body><script>' + shim + '<\/script><script>' + safeScript + '<\/script><script>' + BRIDGE + '<\/script></body></html>';

  const runner: Runner = {
    iframe,
    token,
    sources: {},
    seq: 0,
    pending: new Map(),
    destroyed: false,
  };
  const key = source.url;

  const inited = new Promise<Record<string, LxSourceDecl>>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error('洛雪音源脚本初始化超时（10 秒）')), 10000);
    const onMessage = (ev: MessageEvent) => {
      if (ev.source !== iframe.contentWindow) return;
      const msg = ev.data as { token?: string; kind?: string; [k: string]: unknown };
      if (!msg || msg.token !== token) return;
      if (msg.kind === 'inited') {
        clearTimeout(timer);
        const data = (msg.data || {}) as { sources?: Record<string, LxSourceDecl> };
        resolve(data.sources || {});
      } else if (msg.kind === 'http') {
        const id = msg.id as number;
        proxyHttp(source, String(msg.url), (msg.options || {}) as never)
          .then((r) =>
            iframe.contentWindow?.postMessage(
              { token, kind: 'httpResult', id, statusCode: r.statusCode, headers: r.headers, body: r.body },
              '*'
            )
          )
          .catch((e: Error) =>
            iframe.contentWindow?.postMessage(
              { token, kind: 'httpResult', id, error: e.message },
              '*'
            )
          );
      } else if (msg.kind === 'callResult') {
        const p = runner.pending.get(msg.id as number);
        if (!p) return;
        runner.pending.delete(msg.id as number);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(String(msg.error)));
        else p.resolve(msg.result);
      }
    };
    window.addEventListener('message', onMessage);
    // iframe 销毁时摘掉监听，避免泄漏
    const origRemove = iframe.remove.bind(iframe);
    iframe.remove = () => {
      window.removeEventListener('message', onMessage);
      origRemove();
    };
  });

  document.body.appendChild(iframe);
  try {
    runner.sources = await inited;
  } catch (err) {
    destroyRunner(key, runner);
    throw err;
  }
  if (Object.keys(runner.sources).length === 0) {
    destroyRunner(key, runner);
    throw new Error('洛雪音源脚本未声明任何平台（inited.sources 为空）');
  }
  return runner;
}

function getRunner(source: MusicSourceConfig): Promise<Runner> {
  let p = runners.get(source.url);
  if (!p) {
    p = createRunner(source).catch((err) => {
      runners.delete(source.url);
      throw err;
    });
    runners.set(source.url, p);
  }
  return p;
}

async function callLx(
  source: MusicSourceConfig,
  action: 'musicUrl' | 'lyric' | 'pic',
  song: MusicSong,
  quality: string
): Promise<unknown> {
  const runner = await getRunner(source);
  const platform = platformOf(source, song);
  const decl = runner.sources[platform];
  if (!decl) {
    throw new Error(
      `该洛雪音源不支持平台 ${platform}（脚本声明：${Object.keys(runner.sources).join('/') || '无'}），请在设置里换平台`
    );
  }
  if (decl.actions && !decl.actions.includes(action)) {
    throw new Error(`该洛雪音源不支持 ${action}`);
  }
  const musicInfo = {
    songmid: song.songmid || song.id,
    id: song.id,
    hash: song.hash || '',
    name: song.name,
    singer: song.artist,
    albumName: song.album || '',
    albumId: song.albumId || '',
    img: song.pic || '',
    interval: song.duration
      ? `${String(Math.floor(song.duration / 60)).padStart(2, '0')}:${String(song.duration % 60).padStart(2, '0')}`
      : '',
    source: platform,
  };
  const id = ++runner.seq;
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      runner.pending.delete(id);
      destroyRunner(source.url, runner);
      reject(new Error('洛雪音源取链超时（25 秒），已重置沙箱'));
    }, 25000);
    runner.pending.set(id, { resolve, reject, timer });
    runner.iframe.contentWindow?.postMessage(
      { token: runner.token, kind: 'call', id, source: platform, action, info: { musicInfo, type: quality } },
      '*'
    );
  });
}

/** iOS Safari 可播的音频扩展名（FLAC/APE/WAV/OGG 等会抛 NotSupportedError） */
export function isPlayableAudioUrl(url: string): boolean {
  const path = url.split(/[?#]/)[0].toLowerCase();
  if (/\.(flac|ape|wav|ogg|oga|opus|wma|aiff?|dsf|dff)$/.test(path)) return false;
  return true; // 无扩展名（如 Meting 302）放行，靠播放失败兜底
}

/** LX 取播放地址：只请求 128k（mp3）。
 * 聚合源（如 juhe）320k/128k 都可能竞速返回 FLAC 直链，iOS Safari 不支持 FLAC，
 * audio.play() 直接抛 NotSupportedError——返回 .flac 等不可播格式判定失败，
 * 由调用方换酷我官方 mp3 / Meting 网易云 mp3 兜底。 */
export async function lxMusicUrl(song: MusicSong, source: MusicSourceConfig): Promise<string> {
  const runner = await getRunner(source);
  const decl = runner.sources[platformOf(source, song)];
  const qualitys = decl?.qualitys || [];
  const tries = qualitys.length
    ? ['128k', '320k'].filter((q) => qualitys.includes(q))
    : ['128k'];
  if (tries.length === 0) tries.push(qualitys[0] || '128k');
  let lastErr: Error | null = null;
  for (const q of tries) {
    try {
      const r = await callLx(source, 'musicUrl', song, q);
      const url =
        typeof r === 'string' ? r : (r as { url?: string } | null)?.url || '';
      if (/^https?:\/\//.test(url) && isPlayableAudioUrl(url)) return url;
      lastErr = new Error(
        /^https?:\/\//.test(url)
          ? '洛雪音源返回 FLAC 等 iOS 不可播格式'
          : '洛雪音源未返回播放地址'
      );
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr || new Error('洛雪音源取链失败');
}

/** LX 取歌词：脚本不支持 lyric 时抛错，由调用方决定是否回退 */
export async function lxLyric(song: MusicSong, source: MusicSourceConfig): Promise<string> {
  const r = await callLx(source, 'lyric', song, '128k');
  if (typeof r === 'string') return r;
  const obj = (r || {}) as { lyric?: string; tlyric?: string };
  return obj.lyric || obj.tlyric || '';
}
