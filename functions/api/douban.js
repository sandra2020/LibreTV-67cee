// 豆瓣热门数据接口：服务端直连豆瓣并在边缘缓存 10 分钟。
// 只允许查询豆瓣 search_subjects 的公开榜单数据，不做通用代理。
export async function onRequest(context) {
  const { request } = context;
  const url = new URL(request.url);
  const type = url.searchParams.get('type') === 'tv' ? 'tv' : 'movie';
  const tag = (url.searchParams.get('tag') || '热门').slice(0, 20);
  const start = Math.max(0, Math.min(200, parseInt(url.searchParams.get('start') || '0', 10) || 0));
  const limit = 16;

  const cacheKey = new Request(`https://douban-cache.local/${type}/${encodeURIComponent(tag)}/${start}`);
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const target = `https://movie.douban.com/j/search_subjects?type=${type}&tag=${encodeURIComponent(tag)}&sort=recommend&page_limit=${limit}&page_start=${start}`;
  const userAgents = [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
  ];

  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(target, {
        headers: {
          'User-Agent': userAgents[attempt % userAgents.length],
          'Accept': 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Referer': 'https://movie.douban.com/',
          'Cookie': `bid=${Math.random().toString(36).slice(2, 13)}; ll="108288"`
        },
        signal: AbortSignal.timeout(6000)
      });
      if (!res.ok) throw new Error(`豆瓣接口返回 ${res.status}`);
      const data = await res.json();
      if (!Array.isArray(data.subjects)) throw new Error('豆瓣返回数据格式无效');
      const response = new Response(JSON.stringify(data), {
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=600'
        }
      });
      context.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    } catch (e) {
      lastError = e;
    }
  }

  return new Response(JSON.stringify({ success: false, error: `获取豆瓣数据失败: ${lastError?.message || '未知错误'}` }), {
    status: 502,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}
