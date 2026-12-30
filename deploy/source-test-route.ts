import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import { fetchUpstream } from '@/lib/fetch-utils';
import { parseCmsJson, parseSearchList } from '@/lib/cms-parser';

export const runtime = 'nodejs';

/** 源地址常被整段复制为 .../provide/vod/?ac=list；拼接 ?ac=detail 前必须剥掉已有查询串，
 * 否则上游只认第一个 ac=list，返回无封面/无播放地址的列表模式（如奥斯卡资源）。 */
function cleanCmsBase(url: string): string {
  return url.split(/[?#]/)[0].replace(/\/+$/, '');
}


/** 点播源探活：以列表接口响应耗时与结果量衡量可用性（部分源禁用搜索，不能用 wd=test 探活） */
export async function POST(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let url = '';
  try {
    const body = (await req.json()) as { url?: string };
    url = cleanCmsBase((body.url || '').trim());
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }
  if (!/^https?:\/\//.test(url)) {
    return NextResponse.json({ error: '无效的源地址' }, { status: 400 });
  }

  const verdict = await checkUpstreamAllowed(url);
  if (!verdict.ok) {
    return NextResponse.json({ ok: false, ms: 0, error: verdict.reason });
  }

  const start = Date.now();
  try {
    // 探活走列表接口（不用搜索：Hlzy/奥斯卡等源禁用搜索，wd=test 会误判为坏源）。
    // ac=list 失败再试 ac=videolist，单次超时放宽到 10s：慢源/Workers 出口抖动不误报。
    let lastError = '';
    for (const ac of ['list', 'videolist']) {
      try {
        const res = await fetchUpstream(`${url}?ac=${ac}&pg=1`, {
          timeoutMs: 10000,
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36', Accept: 'application/json' },
        });
        if (!res.ok) {
          lastError = `HTTP ${res.status}`;
          continue;
        }
        const text = await res.text();
        if (!text.trimStart().startsWith('{')) {
          lastError = '接口返回非 JSON';
          continue;
        }
        const data = parseCmsJson(text);
        const list = parseSearchList(data, { key: 'test', name: 'test', url });
        return NextResponse.json({ ok: true, ms: Date.now() - start, count: list.length });
      } catch (err) {
        lastError =
          err instanceof Error
            ? err.name === 'TimeoutError' || err.name === 'AbortError'
              ? '超时'
              : err.message
            : '请求失败';
      }
    }
    return NextResponse.json({ ok: false, ms: Date.now() - start, error: lastError || '请求失败' });
  } catch (err) {
    return NextResponse.json({
      ok: false,
      ms: Date.now() - start,
      error: err instanceof Error ? (err.name === 'TimeoutError' || err.name === 'AbortError' ? '超时' : err.message) : '请求失败',
    });
  }
}
