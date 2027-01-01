// 点播源测活：设置面板一键测活（分批并发，走站内 /proxy/）
// 226 源全测 = 226 次代理请求，默认并发 6、单源超时 8 秒；可只测已选省额度。
// 结果存 localStorage（24 小时），源列表重渲染（订阅合并等）后自动恢复徽标。
(function () {
    'use strict';
    var STORAGE_KEY = 'sourceHealthResults';
    var TTL = 24 * 60 * 60 * 1000;
    var CONCURRENCY = 6;
    var TIMEOUT = 8000;

    var DISABLED_KEY = 'disabledPresetAPIs';
    var results = {}; // id -> {status:'ok'|'fail'|'testing', ms, error, at}
    var disabledPreset = []; // 已删除的预置源 id（写死/订阅源无法真删，禁用隐藏实现删除）
    try {
        var savedDisabled = JSON.parse(localStorage.getItem(DISABLED_KEY) || '[]');
        if (Array.isArray(savedDisabled)) disabledPreset = savedDisabled;
    } catch (e) { /* 忽略 */ }
    var running = false;
    var stopRequested = false;

    try {
        var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        if (saved && saved.at && Date.now() - saved.at < TTL && saved.results) {
            results = saved.results;
        }
    } catch (e) { /* 忽略 */ }

    function saveResults() {
        try {
            var clean = {};
            Object.keys(results).forEach(function (id) {
                if (results[id].status !== 'testing') clean[id] = results[id];
            });
            localStorage.setItem(STORAGE_KEY, JSON.stringify({ at: Date.now(), results: clean }));
        } catch (e) { /* 忽略 */ }
    }

    function visibleSources(scope) {
        var list = [];
        Object.keys(API_SITES).forEach(function (id) {
            if (disabledPreset.indexOf(id) !== -1) return;
            var site = API_SITES[id];
            if (site.adult && !(typeof isAdultContentVisible === 'function' && isAdultContentVisible())) return;
            if (scope === 'selected' && selectedAPIs.indexOf(id) === -1) return;
            list.push({ id: id, name: site.name, api: site.api });
        });
        (typeof customAPIs !== 'undefined' ? customAPIs : []).forEach(function (api, index) {
            if (api.isAdult && !(typeof isAdultContentVisible === 'function' && isAdultContentVisible())) return;
            var id = 'custom_' + index;
            if (scope === 'selected' && selectedAPIs.indexOf(id) === -1) return;
            list.push({ id: id, name: api.name, api: api.url });
        });
        return list;
    }

    function probeUrl(api) {
        var base = String(api || '').split('?')[0].replace(/\/+$/, '');
        return base + '?ac=list&pg=1';
    }

    async function probeOne(src) {
        var started = performance.now();
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, TIMEOUT);
        try {
            var target = probeUrl(src.api);
            var proxied = (typeof PROXY_URL !== 'undefined' ? PROXY_URL : '/proxy/') + encodeURIComponent(target);
            if (window.ProxyAuth && window.ProxyAuth.addAuthToProxyUrl) {
                proxied = await window.ProxyAuth.addAuthToProxyUrl(proxied);
            }
            var resp = await fetch(proxied, { signal: controller.signal, cache: 'no-store' });
            var ms = Math.round(performance.now() - started);
            if (!resp.ok) return { status: 'fail', ms: ms, error: 'HTTP ' + resp.status, at: Date.now() };
            var text = await resp.text();
            var data = null;
            try { data = JSON.parse(text); } catch (e) { /* 非 JSON */ }
            if (data && (Array.isArray(data.list) || Array.isArray(data.class) || data.code === 1 || data.code === '1')) {
                return { status: 'ok', ms: ms, at: Date.now() };
            }
            return { status: 'fail', ms: ms, error: '返回异常', at: Date.now() };
        } catch (e) {
            var ms2 = Math.round(performance.now() - started);
            var msg = (e && e.name === 'AbortError') ? '超时' : '网络错误';
            return { status: 'fail', ms: ms2, error: msg, at: Date.now() };
        } finally {
            clearTimeout(timer);
        }
    }

    function badgeText(r) {
        if (!r) return '';
        if (r.status === 'testing') return '测活中…';
        if (r.status === 'ok') return '● ' + r.ms + 'ms';
        return '● ' + (r.error || '失败');
    }
    function badgeColor(r) {
        if (!r) return '#666';
        if (r.status === 'testing') return '#eab308';
        if (r.status === 'ok') return r.ms < 1500 ? '#22c55e' : (r.ms < 3500 ? '#eab308' : '#f97316');
        return '#ef4444';
    }

    function rowForId(id) {
        if (id.indexOf('custom_') === 0) {
            var input = document.querySelector('#customApisList input[data-custom-index="' + id.slice(7) + '"]');
            return input ? input.closest('#customApisList > div') : null;
        }
        var input2 = document.querySelector('#apiCheckboxes input[data-api="' + id + '"]');
        return input2 ? input2.parentElement : null;
    }

    function renderBadge(id) {
        var row = rowForId(id);
        if (!row) return;
        var badge = row.querySelector('.health-badge');
        var r = results[id];
        if (!r) { if (badge) badge.remove(); return; }
        if (!badge) {
            badge = document.createElement('span');
            badge.className = 'health-badge';
            badge.style.cssText = 'font-size:10px;margin-left:4px;white-space:nowrap;flex-shrink:0';
            row.appendChild(badge);
        }
        var txt = badgeText(r);
        if (badge.textContent !== txt) badge.textContent = txt;
        var col = badgeColor(r);
        if (badge.style.color !== col) badge.style.color = col;
        badge.title = r.status === 'ok' ? ('存活，耗时 ' + r.ms + 'ms') : (r.error || '');
    }

    function renderAllBadges() {
        Object.keys(results).forEach(renderBadge);
        applyView();
    }

    function applyView() {
        var onlyAlive = document.getElementById('healthOnlyAlive');
        var sortSel = document.getElementById('healthSort');
        var only = onlyAlive && onlyAlive.checked;
        var sort = sortSel ? sortSel.value : 'default';

        ['#normaldiv', '#adultdiv'].forEach(function (sel) {
            var group = document.querySelector(sel);
            if (!group) return;
            var rows = Array.prototype.slice.call(group.children).filter(function (el) {
                return el.querySelector && el.querySelector('input[data-api]');
            });
            rows.forEach(function (row) {
                var input = row.querySelector('input[data-api]');
                var id = input.dataset.api;
                if (disabledPreset.indexOf(id) !== -1) {
                    input.checked = false;
                    row.style.display = 'none';
                    return;
                }
                var r = results[id];
                row.style.display = (only && !(r && r.status === 'ok')) ? 'none' : '';
            });
            if (sort !== 'default') {
                rows.sort(function (a, b) {
                    var ra = results[a.querySelector('input[data-api]').dataset.api];
                    var rb = results[b.querySelector('input[data-api]').dataset.api];
                    var rank = function (r) { return r && r.status === 'ok' ? 0 : (r ? 2 : 1); };
                    if (rank(ra) !== rank(rb)) return rank(ra) - rank(rb);
                    return ((ra && ra.ms) || 99999) - ((rb && rb.ms) || 99999);
                });
                var current = Array.prototype.slice.call(group.children).filter(function (el) {
                    return el.querySelector && el.querySelector('input[data-api]');
                });
                var same = current.length === rows.length && current.every(function (el, i) { return el === rows[i]; });
                if (!same) rows.forEach(function (row) { group.appendChild(row); });
            }
        });

        var customList = document.getElementById('customApisList');
        if (customList) {
            Array.prototype.forEach.call(customList.children, function (row) {
                var input = row.querySelector && row.querySelector('input[data-custom-index]');
                if (!input) return;
                var r = results['custom_' + input.dataset.customIndex];
                row.style.display = (only && !(r && r.status === 'ok')) ? 'none' : '';
            });
        }
    }

    function updateSummary(done, total) {
        var el = document.getElementById('healthSummary');
        if (!el) return;
        var ok = 0, fail = 0;
        Object.keys(results).forEach(function (id) {
            if (results[id].status === 'ok') ok++;
            else if (results[id].status === 'fail') fail++;
        });
        if (running) {
            el.textContent = '测活中 ' + done + '/' + total + ' · 存活 ' + ok + ' · 失败 ' + fail;
        } else if (ok + fail > 0) {
            el.textContent = '存活 ' + ok + ' · 失败 ' + fail + '（结果保留 24 小时）';
        } else {
            el.textContent = '';
        }
    }

    async function runHealthCheck() {
        if (running) { stopRequested = true; return; }
        var scopeSel = document.getElementById('healthScope');
        var scope = scopeSel ? scopeSel.value : 'all';
        var sources = visibleSources(scope);
        if (!sources.length) return;
        running = true;
        stopRequested = false;
        var btn = document.getElementById('healthCheckBtn');
        if (btn) btn.textContent = '停止测活';
        var done = 0;
        updateSummary(0, sources.length);

        var index = 0;
        async function worker() {
            while (index < sources.length && !stopRequested) {
                var src = sources[index++];
                results[src.id] = { status: 'testing' };
                renderBadge(src.id);
                results[src.id] = await probeOne(src);
                renderBadge(src.id);
                done++;
                updateSummary(done, sources.length);
                if (done % 20 === 0) saveResults();
            }
        }
        var workers = [];
        for (var i = 0; i < Math.min(CONCURRENCY, sources.length); i++) workers.push(worker());
        await Promise.all(workers);

        // 停止时清掉未完成的 testing 标记
        Object.keys(results).forEach(function (id) {
            if (results[id].status === 'testing') { delete results[id]; renderBadge(id); }
        });
        running = false;
        if (btn) btn.textContent = '一键测活';
        saveResults();
        updateSummary(done, sources.length);
        applyView();
        refreshRemoveBtn();
        if (typeof showToast === 'function') {
            var ok = sources.filter(function (s) { return results[s.id] && results[s.id].status === 'ok'; }).length;
            showToast((stopRequested ? '测活已停止' : '测活完成') + '：存活 ' + ok + '/' + done, 'success');
        }
    }


    function failedVisibleSources() {
        return visibleSources('all').filter(function (src) {
            return results[src.id] && results[src.id].status === 'fail';
        });
    }

    function refreshRemoveBtn() {
        var btn = document.getElementById('removeDeadBtn');
        if (!btn) return;
        var n = failedVisibleSources().length;
        btn.textContent = n > 0 ? ('一键删除失效源（' + n + '）') : '一键删除失效源';
        btn.disabled = running || n === 0;
        btn.style.opacity = btn.disabled ? '0.5' : '';
    }

    function rerenderSources() {
        if (typeof initAPICheckboxes === 'function') initAPICheckboxes();
        if (typeof renderCustomAPIsList === 'function') renderCustomAPIsList();
        if (typeof updateSelectedApiCount === 'function') updateSelectedApiCount();
        if (typeof checkAdultAPIsSelected === 'function') checkAdultAPIsSelected();
        renderAllBadges();
        updateSummary(0, 0);
        refreshRemoveBtn();
    }

    // 一键删除失效源：自定义源真删除；预置源禁用隐藏（不恢复）
    function removeDeadSources() {
        if (running) return;
        var fails = failedVisibleSources();
        if (!fails.length) {
            if (typeof showToast === 'function') showToast('没有测活失败的源，请先一键测活', 'info');
            return;
        }
        var presetFails = fails.filter(function (s) { return s.id.indexOf('custom_') !== 0; });
        var customFails = fails.filter(function (s) { return s.id.indexOf('custom_') === 0; });
        var msg = '将删除 ' + fails.length + ' 个失效源';
        var parts = [];
        if (presetFails.length) parts.push('预置 ' + presetFails.length + ' 个');
        if (customFails.length) parts.push('自定义 ' + customFails.length + ' 个');
        msg += '（' + parts.join('、') + '），删除后不可恢复，继续？';
        if (!confirm(msg)) return;

        // 预置源：记入禁用名单并取消选中
        presetFails.forEach(function (s) {
            if (disabledPreset.indexOf(s.id) === -1) disabledPreset.push(s.id);
            delete results[s.id];
        });
        try { localStorage.setItem(DISABLED_KEY, JSON.stringify(disabledPreset)); } catch (e) { /* 忽略 */ }
        var presetIds = presetFails.map(function (s) { return s.id; });
        selectedAPIs = selectedAPIs.filter(function (id) { return presetIds.indexOf(id) === -1; });

        // 自定义源：真删除，并重映射选中与测活结果的索引
        if (customFails.length && typeof customAPIs !== 'undefined') {
            var removeIdx = {};
            customFails.forEach(function (s) { removeIdx[parseInt(s.id.slice(7), 10)] = true; });
            var keptOldIdx = [];
            customAPIs = customAPIs.filter(function (api, index) {
                if (removeIdx[index]) return false;
                keptOldIdx.push(index);
                return true;
            });
            try { localStorage.setItem('customAPIs', JSON.stringify(customAPIs)); } catch (e) { /* 忽略 */ }
            var remap = {};
            keptOldIdx.forEach(function (oldIdx, newIdx) { remap[oldIdx] = newIdx; });
            selectedAPIs = selectedAPIs.filter(function (id) {
                if (id.indexOf('custom_') !== 0) return true;
                return remap[parseInt(id.slice(7), 10)] !== undefined;
            }).map(function (id) {
                if (id.indexOf('custom_') !== 0) return id;
                return 'custom_' + remap[parseInt(id.slice(7), 10)];
            });
            var newResults = {};
            Object.keys(results).forEach(function (id) {
                if (id.indexOf('custom_') !== 0) { newResults[id] = results[id]; return; }
                var newIdx = remap[parseInt(id.slice(7), 10)];
                if (newIdx !== undefined) newResults['custom_' + newIdx] = results[id];
            });
            results = newResults;
        }

        try { localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs)); } catch (e) { /* 忽略 */ }
        saveResults();
        rerenderSources();
        if (typeof showToast === 'function') showToast('已删除 ' + fails.length + ' 个失效源', 'success');
    }

    function init() {
        var btn = document.getElementById('healthCheckBtn');
        if (!btn) return;
        btn.addEventListener('click', runHealthCheck);
        var onlyAlive = document.getElementById('healthOnlyAlive');
        if (onlyAlive) onlyAlive.addEventListener('change', applyView);
        var sortSel = document.getElementById('healthSort');
        if (sortSel) sortSel.addEventListener('change', applyView);
        var removeBtn = document.getElementById('removeDeadBtn');
        if (removeBtn) removeBtn.addEventListener('click', removeDeadSources);
        // 已删除的预置源不进已选（全选/勾选变化后也剔除）
        if (disabledPreset.length && typeof selectedAPIs !== 'undefined') {
            var pruned = selectedAPIs.filter(function (id) { return disabledPreset.indexOf(id) === -1; });
            if (pruned.length !== selectedAPIs.length) {
                selectedAPIs = pruned;
                try { localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs)); } catch (e) { /* 忽略 */ }
                if (typeof updateSelectedApiCount === 'function') updateSelectedApiCount();
            }
            if (typeof updateSelectedAPIs === 'function' && !updateSelectedAPIs.__healthPatched) {
                var origUpdate = updateSelectedAPIs;
                var patched = function () {
                    origUpdate();
                    var kept = selectedAPIs.filter(function (id) { return disabledPreset.indexOf(id) === -1; });
                    if (kept.length !== selectedAPIs.length) {
                        selectedAPIs = kept;
                        try { localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs)); } catch (e) { /* 忽略 */ }
                        if (typeof updateSelectedApiCount === 'function') updateSelectedApiCount();
                    }
                };
                patched.__healthPatched = true;
                updateSelectedAPIs = patched;
            }
        }
        renderAllBadges();
        updateSummary(0, 0);
        refreshRemoveBtn();

        // 源列表重渲染（订阅合并/成人显隐/自定义增删）后恢复徽标与视图
        var applying = false;
        var observer = new MutationObserver(function (records) {
            var relevant = records.some(function (rec) {
                return Array.prototype.some.call(rec.addedNodes, function (n) {
                    return !(n.classList && n.classList.contains('health-badge'));
                }) || rec.removedNodes.length > 0;
            });
            if (!relevant || applying) return;
            applying = true;
            setTimeout(function () { renderAllBadges(); applying = false; }, 50);
        });
        ['apiCheckboxes', 'customApisList'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) observer.observe(el, { childList: true, subtree: true });
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
    window.runSourceHealthCheck = runHealthCheck;
    window.removeDeadSources = removeDeadSources;
})();
