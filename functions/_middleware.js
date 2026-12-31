// functions/_middleware.js
// HTML 响应处理：
// 1. 不再把 PASSWORD 的 sha256 注入页面（旧版前端比对，哈希可离线爆破、
//    且可直接当代理 auth 参数用）。只注入标记位：
//      window.__ENV__.PASSWORD = "1"（已设密码）/ ""（未设，前端弹强制设密码提示）
//      window.__ENV__.AUTHENTICATED = "1"（请求带有效登录 cookie）/ ""
//    密码校验在服务端 functions/api/auth.js 完成，cookie 为 HttpOnly，JS 读不到，
//    故登录状态由这里验完 cookie 后以标记位告诉前端（同步可读，含 player.html
//    注入点在外部脚本之后、DOMContentLoaded 之前的情况）。
// 2. 给 HTML 响应加安全头。
//
// Cookie 校验逻辑与 functions/api/auth.js、functions/proxy/[[path]].js 共用同一套
// 格式（libretv_auth = v1.<exp>.<base64url(HMAC-SHA256(key, "v1."+exp))>，
// key = SHA-256("libretv-auth-key-v1:" + env.PASSWORD)），改动时三处必须同步。

const COOKIE_NAME = 'libretv_auth';
const COOKIE_MAX_AGE = 90 * 24 * 60 * 60; // 90 天（秒），与 auth.js 一致

// CSP 说明（宽松版，强制生效）：
// 站点有大量 inline script/style 与 inline 事件处理（如 onerror），且封面/视频/
// 采集接口来自任意 http/https 源，强 CSP 会直接破站，故：
// - script/style 放行 'unsafe-inline'（不放行 'unsafe-eval'；若控制台出现 eval
//   违规——如某个 libs 库内部用了 Function 构造器——二选一：加 'unsafe-eval'，
//   或把下面头名换成 Content-Security-Policy-Report-Only 先观察）。
// - img/media/connect 放行任意 http/https（封面、直链视频、自定义采集源直连）。
// - 仍能挡住：object 嵌入、base 标签劫持、表单提交到外站、被外站 iframe 套壳。
// 注意 'unsafe-inline' 在时 CSP 防不住 XSS 本身；彻底收紧需把 inline 脚本改
// nonce/hash，属另一项改造。
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http: https:",
  "media-src 'self' blob: data: http: https:",
  "connect-src 'self' http: https: ws: wss:",
  "font-src 'self' data:",
  "worker-src 'self' blob:", // PWA service worker + hls.js 的 blob worker
  "frame-src 'self'", // 播放器 iframe 为同源 player.html
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "manifest-src 'self'",
].join('; ');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // 只关用不到的敏感能力；fullscreen / autoplay / picture-in-picture 播放器要用，不限制
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), ' +
    'magnetometer=(), gyroscope=(), accelerometer=()',
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
};

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/')
    .padEnd(Math.ceil(str.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function verifyCookieValue(value, password) {
  if (!value || !password) return false;
  const parts = value.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const exp = Number(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(exp) || exp <= now || exp > now + COOKIE_MAX_AGE + 300) return false;
  try {
    const material = await crypto.subtle.digest(
      'SHA-256', new TextEncoder().encode(`libretv-auth-key-v1:${password}`));
    const key = await crypto.subtle.importKey(
      'raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify(
      'HMAC', key, base64UrlDecode(parts[2]),
      new TextEncoder().encode(`v1.${parts[1]}`));
  } catch {
    return false;
  }
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const response = await next();
  const contentType = response.headers.get('content-type') || '';

  if (!contentType.includes('text/html')) {
    return response;
  }

  let html = await response.text();

  const password = (env.PASSWORD || '').trim();
  const authenticated = password
    ? await verifyCookieValue(readCookie(request, COOKIE_NAME), password)
    : false;

  // 只注入标记位，不注入哈希。无密码时注入 ""，前端走强制设密码提示（行为不变）。
  html = html.replace(
    'window.__ENV__.PASSWORD = "{{PASSWORD}}";',
    `window.__ENV__.PASSWORD = "${password ? '1' : ''}"; ` +
    `window.__ENV__.AUTHENTICATED = "${authenticated ? '1' : ''}";`
  );

  const headers = new Headers(response.headers);
  // 正文已改写，原长度/校验头失效；且注入了每用户不同的登录标记位，不能被共享缓存
  headers.delete('content-length');
  headers.delete('etag');
  headers.set('Cache-Control', 'private, no-cache');
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }

  return new Response(html, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}
