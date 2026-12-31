// 成人资源可见状态：默认隐藏，连续点击"数据源设置"5次显示（见 app.js），状态存 localStorage
const ADULT_VISIBLE_STORAGE_KEY = 'adultContentVisible';
function isAdultContentVisible() {
    try {
        return localStorage.getItem(ADULT_VISIBLE_STORAGE_KEY) === 'true';
    } catch (e) {
        return false;
    }
}
// 判断某个数据源 id 是否为成人源（内置 api.adult / 自定义 isAdult）
function isAdultApiId(apiId) {
    if (!apiId) return false;
    if (apiId.startsWith('custom_')) {
        try {
            const list = (typeof customAPIs !== 'undefined' && Array.isArray(customAPIs))
                ? customAPIs
                : JSON.parse(localStorage.getItem('customAPIs') || '[]');
            const c = list[parseInt(apiId.slice(7))];
            return !!(c && c.isAdult);
        } catch (e) {
            return false;
        }
    }
    return !!(typeof API_SITES !== 'undefined' && API_SITES[apiId] && API_SITES[apiId].adult);
}

// ===== 搜索分页续抓状态 =====
// 首批只抓 API_CONFIG.search.maxPages 页（config.js 中为 4）；
// 每个源记录总页数与已抓到的页码，结果页底部出现"加载更多"按钮，
// 点击后每个还有剩余页的源再续抓 maxPages 页并追加渲染。
// app.js 的 search() 渲染是内联的（无可复用的渲染函数），故追加卡片
// 在本文件按相同结构/过滤规则生成；app.js 本身不改动。
const searchPagingState = {
    query: null,
    batchStartedAt: 0,
    sources: new Map(), // apiId -> { pageCount, fetchedUpTo, pending }
    seen: new Set(),    // 已展示/已抓到的 source_code:vod_id，续抓去重用
    loadingMore: false
};

// app.js 对每个选中源在同一 tick 内并发调用 searchByAPIAndKeyWord(apiId, query)；
// 以此识别一批新搜索并重置续抓状态。续抓调用带 startPage>1，不走这里。
function registerSearchBatchSource(apiId, query) {
    const now = Date.now();
    if (searchPagingState.query !== query || now - searchPagingState.batchStartedAt > 1000) {
        searchPagingState.query = query;
        searchPagingState.batchStartedAt = now;
        searchPagingState.sources = new Map();
        searchPagingState.seen = new Set();
        searchPagingState.loadingMore = false;
        updateLoadMoreButton(); // 移除上一批搜索残留的按钮
    }
    searchPagingState.sources.set(apiId, { pageCount: 1, fetchedUpTo: 0, pending: true });
}

function searchPagingHasMore() {
    for (const s of searchPagingState.sources.values()) {
        if (s.pending) return false; // 首批未全部返回前不展示按钮
        if (s.fetchedUpTo < s.pageCount) return true;
    }
    return false;
}

// 抓取单个源的某一页，返回 { list, pageCount }；失败/无数据返回 null
async function fetchSearchPage(apiBaseUrl, apiId, apiName, query, page) {
    const pageUrl = page <= 1
        ? apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query)
        : apiBaseUrl + API_CONFIG.search.pagePath
            .replace('{query}', encodeURIComponent(query))
            .replace('{page}', page);
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    try {
        const proxiedUrl = await window.ProxyAuth?.addAuthToProxyUrl ?
            await window.ProxyAuth.addAuthToProxyUrl(PROXY_URL + encodeURIComponent(pageUrl)) :
            PROXY_URL + encodeURIComponent(pageUrl);
        const response = await fetch(proxiedUrl, {
            headers: API_CONFIG.search.headers,
            signal: controller.signal
        });
        if (!response.ok) return null;
        const data = await response.json();
        if (!data || !Array.isArray(data.list)) return null;
        return {
            pageCount: parseInt(data.pagecount, 10) || 1,
            list: data.list.map(item => ({
                ...item,
                source_name: apiName,
                source_code: apiId,
                api_url: apiId.startsWith('custom_') ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined
            }))
        };
    } catch (error) {
        console.warn(`API ${apiId} 第${page}页搜索失败:`, error);
        return null;
    } finally {
        clearTimeout(timeoutId);
    }
}

// 搜索单个源：从 startPage 起抓最多 maxPages 页（默认第 1 页起、config 的 maxPages 页）。
// app.js / player.js 的既有调用不带 opts，行为与原来一致（只是页数上限由 config 决定）。
async function searchByAPIAndKeyWord(apiId, query, opts) {
    // 成人资源隐藏时，成人源不参与任何搜索（首页搜索与播放页换源均走这里）
    if (!isAdultContentVisible() && isAdultApiId(apiId)) return [];
    const startPage = Math.max(1, (opts && opts.startPage) || 1);
    const maxPages = Math.max(1, (opts && opts.maxPages) || API_CONFIG.search.maxPages);
    const isFirstBatch = startPage === 1;
    if (isFirstBatch) registerSearchBatchSource(apiId, query);

    const finishPaging = (pageCount, fetchedUpTo, results) => {
        if (searchPagingState.query !== query) return; // 已被更新的搜索取代
        const entry = searchPagingState.sources.get(apiId) ||
            { pageCount: 1, fetchedUpTo: 0, pending: false };
        entry.pageCount = Math.max(entry.pageCount, pageCount);
        entry.fetchedUpTo = Math.max(entry.fetchedUpTo, fetchedUpTo);
        entry.pending = false;
        searchPagingState.sources.set(apiId, entry);
        (results || []).forEach(item => {
            if (item && item.vod_id != null) {
                searchPagingState.seen.add(`${item.source_code}:${item.vod_id}`);
            }
        });
        updateLoadMoreButton();
    };

    try {
        let apiName, apiBaseUrl;

        // 处理自定义API
        if (apiId.startsWith('custom_')) {
            const customApi = getCustomApiInfo(apiId.replace('custom_', ''));
            if (!customApi) { finishPaging(1, startPage, []); return []; }
            apiBaseUrl = customApi.url;
            apiName = customApi.name;
        } else {
            // 内置API
            if (!API_SITES[apiId]) { finishPaging(1, startPage, []); return []; }
            apiBaseUrl = API_SITES[apiId].api;
            apiName = API_SITES[apiId].name;
        }

        // 先抓起始页拿到总页数，再并行抓本批剩余页
        const first = await fetchSearchPage(apiBaseUrl, apiId, apiName, query, startPage);
        if (!first || first.list.length === 0) {
            // 起始页无数据/失败：视为该源没有更多页，避免按钮反复续抓死源
            finishPaging(startPage, startPage, []);
            return [];
        }
        const results = [...first.list];
        const lastPage = Math.min(first.pageCount, startPage + maxPages - 1);

        if (lastPage > startPage) {
            const pagePromises = [];
            for (let page = startPage + 1; page <= lastPage; page++) {
                pagePromises.push(fetchSearchPage(apiBaseUrl, apiId, apiName, query, page));
            }
            const additionalResults = await Promise.all(pagePromises);
            additionalResults.forEach(pageResult => {
                if (pageResult && pageResult.list.length > 0) {
                    results.push(...pageResult.list);
                }
            });
        }

        finishPaging(first.pageCount, lastPage, results);
        return results;
    } catch (error) {
        console.warn(`API ${apiId} 搜索失败:`, error);
        finishPaging(startPage, startPage, []);
        return [];
    }
}

// ===== "加载更多"按钮与追加渲染（仅首页有 #results，播放页自动跳过）=====

function updateLoadMoreButton() {
    if (typeof document === 'undefined') return;
    const resultsDiv = document.getElementById('results');
    if (!resultsDiv) return;
    let wrap = document.getElementById('loadMoreWrap');
    if (!searchPagingHasMore()) {
        if (wrap) wrap.remove();
        return;
    }
    if (!wrap) {
        wrap = document.createElement('div');
        wrap.id = 'loadMoreWrap';
        wrap.className = 'text-center mt-6';
        const btn = document.createElement('button');
        btn.id = 'loadMoreBtn';
        btn.type = 'button';
        btn.className = 'px-6 py-2 bg-pink-600 hover:bg-pink-700 disabled:opacity-50 text-white rounded-lg text-sm';
        btn.textContent = '加载更多';
        btn.addEventListener('click', loadMoreSearchResults);
        wrap.appendChild(btn);
        resultsDiv.parentNode.insertBefore(wrap, resultsDiv.nextSibling);
    }
    const btn = document.getElementById('loadMoreBtn');
    if (btn && !searchPagingState.loadingMore) {
        btn.disabled = false;
        btn.textContent = '加载更多';
    }
}

// app.js 首批渲染是 innerHTML 整体替换，发生在所有源返回之后；
// 用 MutationObserver 等它渲染完再补按钮（按钮在 #results 之外，不会自触发）。
function setupLoadMoreObserver() {
    const resultsDiv = document.getElementById('results');
    if (!resultsDiv || resultsDiv.dataset.loadMoreObserved) return;
    resultsDiv.dataset.loadMoreObserved = '1';
    new MutationObserver(() => updateLoadMoreButton())
        .observe(resultsDiv, { childList: true });
}
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', setupLoadMoreObserver);
    } else {
        setupLoadMoreObserver();
    }
}

async function loadMoreSearchResults() {
    if (searchPagingState.loadingMore || !searchPagingHasMore()) return;
    const query = searchPagingState.query;
    const btn = document.getElementById('loadMoreBtn');
    searchPagingState.loadingMore = true;
    if (btn) { btn.disabled = true; btn.textContent = '加载中...'; }
    try {
        const seenBefore = new Set(searchPagingState.seen);
        const jobs = [];
        searchPagingState.sources.forEach((entry, apiId) => {
            if (entry.fetchedUpTo < entry.pageCount) {
                jobs.push(searchByAPIAndKeyWord(apiId, query, {
                    startPage: entry.fetchedUpTo + 1,
                    maxPages: API_CONFIG.search.maxPages
                }));
            }
        });
        const resultsArray = await Promise.all(jobs);
        // 续抓期间用户已发起新搜索：丢弃这批结果
        if (searchPagingState.query !== query) return;
        let appended = [];
        resultsArray.forEach(results => {
            if (Array.isArray(results)) appended = appended.concat(results);
        });
        appended = filterMoreSearchResults(appended, query, seenBefore);
        const added = appendSearchResultCards(appended);
        if (added === 0 && typeof showToast === 'function') {
            showToast(searchPagingHasMore() ? '这一批没有新的相关结果，可继续加载' : '没有更多结果了', 'info');
        }
    } catch (error) {
        console.error('加载更多搜索结果失败:', error);
        if (typeof showToast === 'function') showToast('加载更多失败，请稍后重试', 'error');
    } finally {
        searchPagingState.loadingMore = false;
        updateLoadMoreButton();
    }
}

// 与 app.js search() 相同的过滤/排序：相关性、成人源与黄色分类过滤、去重
function filterMoreSearchResults(results, query, seenBefore) {
    const batchSeen = new Set();
    let list = results.filter(item => {
        if (!item || item.vod_id == null) return false;
        const key = `${item.source_code}:${item.vod_id}`;
        // 与首批/此前批次重复的条目不再追加（源站分页偶有重叠）
        if (batchSeen.has(key) || (seenBefore && seenBefore.has(key))) return false;
        batchSeen.add(key);
        return true;
    });
    if (typeof searchRelevanceTier === 'function') {
        list = list.filter(item => searchRelevanceTier(item.vod_name, query) >= 0);
    }
    const yellowFilterEnabled = localStorage.getItem('yellowFilterEnabled') === 'true';
    if (!isAdultContentVisible()) {
        list = list.filter(item => !isAdultApiId(item.source_code || ''));
    }
    if (!isAdultContentVisible() || yellowFilterEnabled) {
        const banned = ['伦理片', '福利', '里番动漫', '门事件', '萝莉少女', '制服诱惑', '国产传媒', 'cosplay', '黑丝诱惑', '无码', '日本无码', '有码', '日本有码', 'SWAG', '网红主播', '色情片', '同性片', '福利视频', '福利片'];
        list = list.filter(item => {
            const typeName = item.type_name || '';
            return !banned.some(keyword => typeName.includes(keyword));
        });
    }
    list.sort((a, b) => {
        if (typeof searchRelevanceTier === 'function') {
            const tierCompare = searchRelevanceTier(a.vod_name, query) - searchRelevanceTier(b.vod_name, query);
            if (tierCompare !== 0) return tierCompare;
        }
        const nameCompare = (a.vod_name || '').localeCompare(b.vod_name || '');
        if (nameCompare !== 0) return nameCompare;
        return (a.source_name || '').localeCompare(b.source_name || '');
    });
    return list;
}

// 按 app.js 首批卡片的相同结构追加渲染，并更新结果计数
function appendSearchResultCards(results) {
    const resultsDiv = document.getElementById('results');
    if (!resultsDiv || results.length === 0) return 0;
    // 首批为空时 app.js 渲染的是"没有找到"占位，续抓到结果先清掉占位
    if (resultsDiv.children.length === 1 && !resultsDiv.querySelector('[onclick^="showDetails"]')) {
        resultsDiv.innerHTML = '';
    }
    const escapeText = (v) => (v == null ? '' : v.toString())
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    // onclick 单引号字符串参数：先转义反斜杠/单引号，再做 HTML 转义
    const escapeJsArg = (v) => escapeText((v == null ? '' : v.toString())
        .replace(/\\/g, '\\\\').replace(/'/g, "\\'"));

    const html = results.map(item => {
        const safeId = item.vod_id ? item.vod_id.toString().replace(/[^\w-]/g, '') : '';
        const safeName = escapeText(item.vod_name || '');
        const sourceInfo = item.source_name ?
            `<span class="bg-[#222] text-xs px-1.5 py-0.5 rounded-full">${escapeText(item.source_name)}</span>` : '';
        const apiUrlAttr = item.api_url ?
            `data-api-url="${escapeText(item.api_url)}"` : '';
        const hasCover = item.vod_pic && item.vod_pic.startsWith('http');
        return `
            <div class="card-hover bg-[#111] rounded-lg overflow-hidden cursor-pointer transition-all hover:scale-[1.02] h-full shadow-sm hover:shadow-md"
                 onclick="showDetails('${safeId}','${escapeJsArg(item.vod_name || '')}','${escapeJsArg(item.source_code || '')}')" ${apiUrlAttr}>
                <div class="flex h-full">
                    ${hasCover ? `
                    <div class="relative flex-shrink-0 search-card-img-container">
                        <img src="${escapeText(item.vod_pic)}" alt="${safeName}"
                             class="h-full w-full object-cover transition-transform hover:scale-110"
                             onerror="this.onerror=null; this.src='https://via.placeholder.com/300x450?text=无封面'; this.classList.add('object-contain');"
                             loading="lazy">
                        <div class="absolute inset-0 bg-gradient-to-r from-black/30 to-transparent"></div>
                    </div>` : ''}
                    <div class="p-2 flex flex-col flex-grow">
                        <div class="flex-grow">
                            <h3 class="font-semibold mb-2 break-words line-clamp-2 ${hasCover ? '' : 'text-center'}" title="${safeName}">${safeName}</h3>
                            <div class="flex flex-wrap ${hasCover ? '' : 'justify-center'} gap-1 mb-2">
                                ${(item.type_name || '').toString() ?
                `<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-blue-500 text-blue-300">${escapeText(item.type_name)}</span>` : ''}
                                ${(item.vod_year || '') ?
                `<span class="text-xs py-0.5 px-1.5 rounded bg-opacity-20 bg-purple-500 text-purple-300">${escapeText(item.vod_year)}</span>` : ''}
                            </div>
                            <p class="text-gray-400 line-clamp-2 overflow-hidden ${hasCover ? '' : 'text-center'} mb-2">
                                ${escapeText(item.vod_remarks || '暂无介绍')}
                            </p>
                        </div>
                        <div class="flex justify-between items-center mt-1 pt-1 border-t border-gray-800">
                            ${sourceInfo ? `<div>${sourceInfo}</div>` : '<div></div>'}
                        </div>
                    </div>
                </div>
            </div>
        `;
    }).join('');
    resultsDiv.insertAdjacentHTML('beforeend', html);

    const countEl = document.getElementById('searchResultsCount');
    if (countEl) {
        countEl.textContent = (parseInt(countEl.textContent, 10) || 0) + results.length;
    }
    return results.length;
}
