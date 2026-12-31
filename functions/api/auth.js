// functions/api/auth.js
// 服务端密码校验：POST { password } 与 env.PASSWORD 比对，成功后下发
// HttpOnly 签名 cookie，前端不再拿到密码哈希。
//
// Cookie 格式（与 functions/_middleware.js、functions/proxy/[[path]].js 共用同一套
// 校验逻辑，改动时三处必须同步）：
//   名称: libretv_auth
//   值:   v1.<expUnixSeconds>.<base64url(HMAC-SHA256(key, "v1." + exp))>
//   key:  SHA-256("libretv-auth-key-v1:" + env.PASSWORD) 的原始字节
// 改 PASSWORD 即使旧 cookie 全部失效；有效期 90 天。

const COOKIE_NAME = 'libretv_auth';
const COOKIE_MAX_AGE = 90 * 24 * 60 * 60; // 90 天（秒）

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    },
  });
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/')
    .padEnd(Math.ceil(str.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function deriveKey(password) {
  const material = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(`libretv-auth-key-v1:${password}`));
  return crypto.subtle.importKey(
    'raw', material, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function issueCookieValue(password) {
  const exp = Math.floor(Date.now() / 1000) + COOKIE_MAX_AGE;
  const payload = `v1.${exp}`;
  const key = await deriveKey(password);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return `${payload}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function verifyCookieValue(value, password) {
  if (!value || !password) return false;
  const parts = value.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const exp = Number(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  // 过期、或过期时间远超签发窗口（伪造/时钟异常）都拒绝
  if (!Number.isFinite(exp) || exp <= now || exp > now + COOKIE_MAX_AGE + 300) return false;
  try {
    const key = await deriveKey(password);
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

// 常量时间比对：先各自 SHA-256 到定长，再逐字节异或，避免长度/前缀时序泄漏
async function passwordMatches(input, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(input)),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  const va = new Uint8Array(a);
  const vb = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

export async function onRequest(context) {
  const { request, env } = context;
  const password = (env.PASSWORD || '').trim();

  // GET：查询保护/登录状态（只回布尔值，与页面注入的标记位一致，不泄漏哈希）
  if (request.method === 'GET') {
    const authenticated = password
      ? await verifyCookieValue(readCookie(request, COOKIE_NAME), password)
      : false;
    return jsonResponse({ protected: Boolean(password), authenticated });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ success: false, error: 'method_not_allowed' }, 405);
  }

  // 未设置 PASSWORD：保持原有“强制设密码”语义，不发 cookie
  if (!password) {
    return jsonResponse({ success: false, error: 'password_not_configured' }, 503);
  }

  // 同源校验（带 Origin 时必须同 host），防跨站登录 CSRF
  const origin = request.headers.get('Origin');
  if (origin) {
    let originHost = null;
    try { originHost = new URL(origin).host; } catch { /* 非法 Origin 按不匹配处理 */ }
    if (originHost !== new URL(request.url).host) {
      return jsonResponse({ success: false, error: 'forbidden_origin' }, 403);
    }
  }

  let input = '';
  try {
    const body = await request.json();
    if (typeof body?.password === 'string') input = body.password.trim();
  } catch {
    return jsonResponse({ success: false, error: 'invalid_json' }, 400);
  }
  if (!input) {
    return jsonResponse({ success: false, error: 'password_required' }, 400);
  }

  if (!(await passwordMatches(input, password))) {
    // 失败时小幅延迟，抬高在线爆破成本（真正的限流需在 Cloudflare WAF/限流规则做）
    await new Promise((r) => setTimeout(r, 400));
    return jsonResponse({ success: false, error: 'invalid_password' }, 401);
  }

  const value = await issueCookieValue(password);
  // Secure 仅在 https 下加：本地 http 预览（wrangler/局域网）否则 cookie 存不下；
  // 线上 Pages 恒为 https，不受影响。
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  const cookie = `${COOKIE_NAME}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${secure}`;
  return jsonResponse({ success: true }, 200, { 'Set-Cookie': cookie });
}
