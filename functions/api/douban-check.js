// 临时诊断端点：测试 Cloudflare 出口访问豆瓣各接口的结果（只返回状态与条数）
export async function onRequest() {
  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Referer': 'https://movie.douban.com/',
    'Cookie': `bid=${Math.random().toString(36).slice(2, 13)}; ll="108288"`
  };
  const targets = {
    movie_j: 'https://movie.douban.com/j/search_subjects?type=movie&tag=' + encodeURIComponent('热门') + '&sort=recommend&page_limit=16&page_start=0',
    m_rexxar: 'https://m.douban.com/rexxar/api/v2/subject_collection/movie_hot_gaia/items?start=0&count=16',
    frodo: 'https://frodo.douban.com/api/v2/subject_collection/movie_hot_gaia/items?start=0&count=16&apikey=0dad551ec0f84ed02907ff5c42e8ec70'
  };
  const results = {};
  for (const [name, url] of Object.entries(targets)) {
    const t0 = Date.now();
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(6000) });
      const text = await res.text();
      let count = null;
      try {
        const j = JSON.parse(text);
        count = j.subjects?.length ?? j.subject_collection_items?.length ?? null;
      } catch (e) { /* 非 JSON */ }
      results[name] = { status: res.status, ms: Date.now() - t0, count, bodyStart: text.slice(0, 80) };
    } catch (e) {
      results[name] = { error: e.message, ms: Date.now() - t0 };
    }
  }
  return new Response(JSON.stringify(results, null, 2), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}
