/**
 * 代理请求鉴权模块
 *
 * 新版鉴权走服务端下发的 HttpOnly cookie（/api/auth 校验密码后签发，
 * 见 functions/api/auth.js）：/proxy/* 与页面同源，fetch / img / video 请求
 * 浏览器会自动带上 cookie，前端不再需要、也拿不到密码哈希。
 *
 * 旧版把 sha256(PASSWORD) 拼在代理 URL 的 ?auth= 参数里，哈希会进浏览器历史、
 * 服务端日志，且拿到哈希即可直接冒用——已废弃。下方保留同名 API 供
 * api.js / douban.js / search.js / version-check.js 等调用方无改动兼容。
 *
 * 前提：functions/proxy/[[path]].js 必须同步改为校验 libretv_auth cookie，
 * 否则代理会因缺 ?auth= 参数返回 401（两处需同批部署）。
 */

// 清理旧版留在 localStorage 里的哈希/明文密码，避免继续泄漏
function clearLegacyAuthStorage() {
    try {
        localStorage.removeItem('proxyAuthHash');
        localStorage.removeItem('passwordHash');
        localStorage.removeItem('userPassword');
    } catch (e) { /* localStorage 不可用时忽略 */ }
}
clearLegacyAuthStorage();

/**
 * 已废弃：前端不再持有密码哈希，恒返回 null。保留仅为兼容旧调用方。
 */
async function getPasswordHash() {
    return null;
}

/**
 * 为代理请求URL添加鉴权参数
 * 新版靠同源 cookie 自动携带，URL 原样返回（不再拼 ?auth=<哈希>&t=）。
 */
async function addAuthToProxyUrl(url) {
    return url;
}

/**
 * 已废弃：代理鉴权改为服务端验 cookie，前端无从校验。保留仅为兼容旧调用方。
 */
function validateProxyAuth() {
    return false;
}

/**
 * 清除缓存的鉴权信息（旧版 localStorage 残留）
 */
function clearAuthCache() {
    clearLegacyAuthStorage();
}

// 导出函数
window.ProxyAuth = {
    addAuthToProxyUrl,
    validateProxyAuth,
    clearAuthCache,
    getPasswordHash
};
