// 密码保护功能

/**
 * 检查是否设置了密码保护
 * 通过读取页面上嵌入的环境变量来检查
 */
function isPasswordProtected() {
    // 服务端只注入标记位 "1"（已设 PASSWORD）/ ""（未设），不再注入密码哈希。
    // 注意时序：player.html 的注入在外部脚本之后，故只能在调用时读 __ENV__，
    // 不能在脚本加载时缓存（DOMContentLoaded 时注入已完成）。
    // 静态托管无中间件时占位符 "{{PASSWORD}}" 原样保留，按未设密码处理。
    return !!(window.__ENV__ && window.__ENV__.PASSWORD === '1');
}

/**
 * 检查是否强制要求设置密码
 * 如果没有设置有效的 PASSWORD，则认为需要强制设置密码
 * 为了安全考虑，所有部署都必须设置密码
 */
function isPasswordRequired() {
    return !isPasswordProtected();
}

/**
 * 强制密码保护检查 - 防止绕过
 * 在关键操作前都应该调用此函数
 */
function ensurePasswordProtection() {
    if (isPasswordRequired()) {
        showPasswordModal();
        throw new Error('Password protection is required');
    }
    if (isPasswordProtected() && !isPasswordVerified()) {
        showPasswordModal();
        throw new Error('Password verification required');
    }
    return true;
}

window.isPasswordProtected = isPasswordProtected;
window.isPasswordRequired = isPasswordRequired;

// 本页内刚通过服务端校验的标记（未刷新页面时 __ENV__.AUTHENTICATED 还是旧值）
let sessionVerified = false;

/**
 * 验证用户输入的密码是否正确（服务端校验）
 * POST /api/auth，成功后服务端下发 HttpOnly cookie（90 天），前端不接触哈希。
 */
async function authRequest(password) {
    const url = window.location.origin + '/api/auth';
    const payload = JSON.stringify({ password });
    // 先 fetch（no-store 防中间缓存干扰），失败再 XHR 兜底：
    // iPad Safari + VPN/内容拦截下 fetch 偶发直接抛 TypeError（network），XHR 常可通。
    try {
        const res = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: payload
        });
        return { status: res.status, data: await res.json().catch(() => null) };
    } catch (fetchError) {
        return await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', url, true);
            xhr.withCredentials = true;
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.timeout = 15000;
            xhr.onload = () => {
                let data = null;
                try { data = JSON.parse(xhr.responseText); } catch (e) { /* 非 JSON 按空处理 */ }
                resolve({ status: xhr.status, data });
            };
            xhr.onerror = () => reject(fetchError);
            xhr.ontimeout = () => reject(fetchError);
            xhr.send(payload);
        });
    }
}

async function verifyPassword(password) {
    try {
        if (!isPasswordProtected()) return false;

        let result = null;
        let lastError = null;
        for (let attempt = 0; attempt < 2 && !result; attempt++) {
            try { result = await authRequest(password); }
            catch (e) { lastError = e; await new Promise(r => setTimeout(r, 600)); }
        }
        if (!result) throw lastError || new Error('network');
        const data = result.data;
        window.__lastAuthError = data && data.error ? data.error : (result.status >= 200 && result.status < 300 ? '' : 'http_' + result.status);
        if (result.status < 200 || result.status >= 300) return false;
        if (!data || data.success !== true) return false;

        sessionVerified = true;
        if (window.__ENV__) window.__ENV__.AUTHENTICATED = '1';
        try {
            localStorage.setItem(PASSWORD_CONFIG.localStorageKey, JSON.stringify({
                verified: true,
                timestamp: Date.now()
            }));
        } catch (e) { /* 存储不可用不影响已签发的 cookie */ }
        return true;
    } catch (error) {
        console.error('验证密码时出错:', error);
        window.__lastAuthError = 'network:' + ((error && error.message) || error || 'unknown');
        return false;
    }
}

// 验证状态检查
// 以服务端注入的 AUTHENTICATED 标记位为准（中间件验过 HttpOnly cookie）；
// localStorage 里的旧记录（含旧版 passwordHash）不再作为已验证依据，
// 否则 cookie 过期/改密码后前端不弹窗、代理却 401。
function isPasswordVerified() {
    try {
        if (!isPasswordProtected()) return true;
        if (sessionVerified) return true;
        return !!(window.__ENV__ && window.__ENV__.AUTHENTICATED === '1');
    } catch (error) {
        console.error('检查密码验证状态时出错:', error);
        return false;
    }
}

// 更新全局导出
window.isPasswordProtected = isPasswordProtected;
window.isPasswordRequired = isPasswordRequired;
window.isPasswordVerified = isPasswordVerified;
window.verifyPassword = verifyPassword;
window.ensurePasswordProtection = ensurePasswordProtection;

// SHA-256实现，可用Web Crypto API
// 注意：密码校验已改服务端，此函数保留给 app.js 等算配置数据哈希用，勿删
async function sha256(message) {
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
        const msgBuffer = new TextEncoder().encode(message);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }
    // HTTP 下调用原始 js‑sha256
    if (typeof window._jsSha256 === 'function') {
        return window._jsSha256(message);
    }
    throw new Error('No SHA-256 implementation available.');
}

/**
 * 显示密码验证弹窗
 */
function showPasswordModal() {
    const passwordModal = document.getElementById('passwordModal');
    if (passwordModal) {
        // 防止出现豆瓣区域滚动条
        document.getElementById('doubanArea').classList.add('hidden');
        document.getElementById('passwordCancelBtn').classList.add('hidden');

        // 检查是否需要强制设置密码
        if (isPasswordRequired()) {
            // 修改弹窗内容提示用户需要先设置密码
            const title = passwordModal.querySelector('h2');
            const description = passwordModal.querySelector('p');
            if (title) title.textContent = '需要设置密码';
            if (description) description.textContent = '请先在部署平台设置 PASSWORD 环境变量来保护您的实例';
            
            // 隐藏密码输入框和提交按钮，只显示提示信息
            const form = passwordModal.querySelector('form');
            const errorMsg = document.getElementById('passwordError');
            if (form) form.style.display = 'none';
            if (errorMsg) {
                errorMsg.textContent = '为确保安全，必须设置 PASSWORD 环境变量才能使用本服务，请联系管理员进行配置';
                errorMsg.classList.remove('hidden');
                errorMsg.className = 'text-red-500 mt-2 font-medium'; // 改为更醒目的红色
            }
        } else {
            // 正常的密码验证模式
            const title = passwordModal.querySelector('h2');
            const description = passwordModal.querySelector('p');
            if (title) title.textContent = '访问验证';
            if (description) description.textContent = '请输入密码继续访问';
            
            const form = passwordModal.querySelector('form');
            if (form) form.style.display = 'block';
        }

        passwordModal.style.display = 'flex';

        // 只有在非强制设置密码模式下才聚焦输入框
        if (!isPasswordRequired()) {
            // 确保输入框获取焦点
            setTimeout(() => {
                const passwordInput = document.getElementById('passwordInput');
                if (passwordInput) {
                    passwordInput.focus();
                }
            }, 100);
        }
    }
}

/**
 * 隐藏密码验证弹窗
 */
function hidePasswordModal() {
    const passwordModal = document.getElementById('passwordModal');
    if (passwordModal) {
        // 隐藏密码错误提示
        hidePasswordError();

        // 清空密码输入框
        const passwordInput = document.getElementById('passwordInput');
        if (passwordInput) passwordInput.value = '';

        passwordModal.style.display = 'none';

        // 如果启用豆瓣区域则显示豆瓣区域
        if (localStorage.getItem('doubanEnabled') === 'true') {
            document.getElementById('doubanArea').classList.remove('hidden');
            initDouban();
        }
    }
}

/**
 * 显示密码错误信息
 */
function showPasswordError() {
    const errorElement = document.getElementById('passwordError');
    if (errorElement) {
        const err = window.__lastAuthError || '';
        errorElement.textContent = err === 'invalid_password' || !err
            ? '密码错误，请重试（注意大小写，勿用新站密码）'
            : '验证服务异常（' + err + '），请刷新页面重试';
        errorElement.classList.remove('hidden');
    }
}

/**
 * 隐藏密码错误信息
 */
function hidePasswordError() {
    const errorElement = document.getElementById('passwordError');
    if (errorElement) {
        errorElement.classList.add('hidden');
    }
}

/**
 * 处理密码提交事件（异步）
 */
async function handlePasswordSubmit() {
    const passwordInput = document.getElementById('passwordInput');
    const password = passwordInput ? passwordInput.value.trim() : '';
    if (await verifyPassword(password)) {
        hidePasswordModal();

        // 触发密码验证成功事件
        document.dispatchEvent(new CustomEvent('passwordVerified'));
    } else {
        showPasswordError();
        if (passwordInput) {
            passwordInput.value = '';
            passwordInput.focus();
        }
    }
}

/**
 * 初始化密码验证系统
 */
function initPasswordProtection() {
    // 清理旧版验证记录里存的密码哈希（新版只存 verified/timestamp）
    try {
        const stored = localStorage.getItem(PASSWORD_CONFIG.localStorageKey);
        if (stored && JSON.parse(stored).passwordHash) {
            localStorage.removeItem(PASSWORD_CONFIG.localStorageKey);
        }
    } catch (e) { /* 记录损坏则忽略，下方按未验证处理 */ }

    // 如果需要强制设置密码，显示警告弹窗
    if (isPasswordRequired()) {
        showPasswordModal();
        return;
    }
    
    // 如果设置了密码但用户未验证，显示密码输入框
    if (isPasswordProtected() && !isPasswordVerified()) {
        showPasswordModal();
        return;
    }
}

// 在页面加载完成后初始化密码保护
document.addEventListener('DOMContentLoaded', function () {
    initPasswordProtection();
});