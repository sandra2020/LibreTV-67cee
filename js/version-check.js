// 添加动画样式
(function() {
    const style = document.createElement('style');
    style.textContent = `
        @keyframes pulse {
            0%, 100% {
                opacity: 1;
            }
            50% {
                opacity: 0.6;
            }
        }
        .animate-pulse {
            animation: pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
        }
    `;
    document.head.appendChild(style);
})();

// 带超时的 fetch
async function fetchWithTimeout(url, timeoutMs = 4000, options = {}) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    } finally {
        clearTimeout(timeoutId);
    }
}

// 把 ISO 日期转换成与 VERSION.txt 相同的 yyyyMMddhhmm（北京时间）格式
function isoToVersionString(iso) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(new Date(iso));
    const get = (type) => parts.find(part => part.type === type).value;
    return `${get('year')}${get('month')}${get('day')}${get('hour')}${get('minute')}`;
}

// 上游仓库已重构并移除了 VERSION.txt，改用最新提交时间判断是否有更新。
// 依次尝试：站内代理 -> 直连 GitHub API -> 旧版 VERSION.txt 地址（万一恢复）。
async function fetchLatestVersion() {
    const commitApi = 'https://api.github.com/repos/LibreSpark/LibreTV/commits/main';
    const attempts = [];

    if (typeof PROXY_URL !== 'undefined') {
        attempts.push(async () => {
            let proxied = PROXY_URL + encodeURIComponent(commitApi);
            if (window.ProxyAuth?.addAuthToProxyUrl) {
                proxied = await window.ProxyAuth.addAuthToProxyUrl(proxied);
            }
            return proxied;
        });
    }
    attempts.push(async () => commitApi);

    for (const buildUrl of attempts) {
        try {
            const response = await fetchWithTimeout(await buildUrl(), 5000, {
                headers: { 'Accept': 'application/vnd.github+json' }
            });
            if (!response.ok) continue;
            const data = await response.json();
            const date = data?.commit?.author?.date || data?.commit?.committer?.date;
            if (date) return isoToVersionString(date);
        } catch (error) {
            console.log('通过 GitHub API 获取最新版本失败:', error.message);
        }
    }

    const legacyUrls = [
        'https://ghfast.top/raw.githubusercontent.com/LibreSpark/LibreTV/main/VERSION.txt',
        'https://raw.githubusercontent.com/LibreSpark/LibreTV/main/VERSION.txt'
    ];
    for (const url of legacyUrls) {
        try {
            const response = await fetchWithTimeout(url, 4000);
            if (!response.ok) continue;
            const text = (await response.text()).trim();
            if (/^\d{12}$/.test(text)) return text;
        } catch (error) {
            console.log('通过旧版地址获取最新版本失败:', error.message);
        }
    }
    return null;
}

// 版本检查函数
async function checkForUpdates() {
    const currentResponse = await fetchWithTimeout('/VERSION.txt', 4000);
    if (!currentResponse.ok) {
        throw new Error('获取当前版本失败');
    }
    const cleanCurrentVersion = (await currentResponse.text()).trim();
    if (!/^\d{12}$/.test(cleanCurrentVersion)) {
        throw new Error('当前版本格式无效');
    }

    // 最新版本检测不到时只显示当前版本，不再报“检测失败”
    const cleanLatestVersion = await fetchLatestVersion();
    return {
        current: cleanCurrentVersion,
        latest: cleanLatestVersion,
        hasUpdate: !!cleanLatestVersion &&
            parseInt(cleanLatestVersion, 10) > parseInt(cleanCurrentVersion, 10),
        latestUnknown: !cleanLatestVersion,
        currentFormatted: formatVersion(cleanCurrentVersion),
        latestFormatted: cleanLatestVersion ? formatVersion(cleanLatestVersion) : null
    };
}

// 格式化版本号为可读形式 (yyyyMMddhhmm -> yyyy-MM-dd hh:mm)
function formatVersion(versionString) {
    // 检测版本字符串是否有效
    if (!versionString) {
        return '未知版本';
    }
    
    // 清理版本字符串（移除可能的空格或换行符）
    const cleanedString = versionString.trim();
    
    // 格式化标准12位版本号
    if (cleanedString.length === 12) {
        const year = cleanedString.substring(0, 4);
        const month = cleanedString.substring(4, 6);
        const day = cleanedString.substring(6, 8);
        const hour = cleanedString.substring(8, 10);
        const minute = cleanedString.substring(10, 12);
        
        return `${year}-${month}-${day} ${hour}:${minute}`;
    }
    
    return cleanedString;
}

// 创建错误版本信息元素
function createErrorVersionElement(errorMessage) {
    const errorElement = document.createElement('p');
    errorElement.className = 'text-gray-500 text-sm mt-1 text-center md:text-left';
    errorElement.innerHTML = `版本: <span class="text-amber-500">检测失败</span>`;
    errorElement.title = errorMessage;
    return errorElement;
}

// 添加版本信息到页脚
function addVersionInfoToFooter() {
    checkForUpdates().then(result => {
        if (!result) {
            // 如果版本检测失败，显示错误信息
            const versionElement = createErrorVersionElement();
            // 在页脚显示错误元素
            displayVersionElement(versionElement);
            return;
        }
        
        // 创建版本信息元素
        const versionElement = document.createElement('p');
        versionElement.className = 'text-gray-500 text-sm mt-1 text-center md:text-left';
        
        // 添加当前版本信息
        versionElement.innerHTML = `版本: ${result.currentFormatted}`;
        
        // 如果有更新，添加更新提示
        if (result.hasUpdate) {
            versionElement.innerHTML += ` <span class="inline-flex items-center bg-red-600 text-white text-xs px-2 py-0.5 rounded-md ml-1 cursor-pointer animate-pulse font-medium">
                <svg xmlns="http://www.w3.org/2000/svg" class="h-3 w-3 mr-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
                发现新版
            </span>`;
            
            setTimeout(() => {
                const updateBtn = versionElement.querySelector('span');
                if (updateBtn) {
                    updateBtn.addEventListener('click', () => {
                        window.open('https://github.com/LibreSpark/LibreTV', '_blank');
                    });
                }
            }, 100);
        } else if (result.latestUnknown) {
            // 暂时检测不到最新版本时只显示当前版本
            versionElement.innerHTML = `版本: ${result.currentFormatted}`;
            versionElement.title = '暂时无法检测更新';
        } else {
            // 如果没有更新，显示当前版本为最新版本
            versionElement.innerHTML = `版本: ${result.currentFormatted} <span class="text-green-500">(最新版本)</span>`;
        }
        
        // 显示版本元素
        displayVersionElement(versionElement);
    }).catch(error => {
        console.error('版本检测出错:', error);
        // 创建错误版本信息元素并显示
        const errorElement = createErrorVersionElement(`错误信息: ${error.message}`);
        displayVersionElement(errorElement);
    });
}

// 在页脚显示版本元素的辅助函数
function displayVersionElement(element) {
    // 获取页脚元素
    const footerElement = document.querySelector('.footer p.text-gray-500.text-sm');
    if (footerElement) {
        // 在原版权信息后插入版本信息
        footerElement.insertAdjacentElement('afterend', element);
    } else {
        // 如果找不到页脚元素，尝试在页脚区域最后添加
        const footer = document.querySelector('.footer .container');
        if (footer) {
            footer.querySelector('div').appendChild(element);
        }
    }
}

// 页面加载完成后添加版本信息
document.addEventListener('DOMContentLoaded', addVersionInfoToFooter);
