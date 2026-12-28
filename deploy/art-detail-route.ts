import { NextResponse } from 'next/server';
import { guardRequest } from '@/lib/api-guard';
import { artBaseOf, fetchCmsJson, fixArtImageUrl, sanitizeArtHtml } from '@/lib/art-lib';
import { getCache, setCache } from '@/lib/fetch-utils';
import { checkUpstreamAllowed } from '@/lib/ssrf';
import type { ArtDetailResponse, SourceConfig } from '@/lib/types';

export const runtime = 'nodejs';

/**
 * 图文详情：POST { source, id }，id 为 art_id（可带 art: 前缀）。
 * 取 art 接口 ac=detail&ids= 的 art_content，服务端清洗 HTML 后返回，
 * 图片改走 /api/proxy。正文不写日志。
 */
async function handlePost(req: Request) {
  const guarded = guardRequest(req);
  if (guarded) return guarded;

  let body: { source?: SourceConfig; id?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }
  const source = body.source;
  const id = String(body.id ?? '').replace(/^art:/, '');
  if (!source || !/^https?:\/\//.test(source.url || '') || !/^\d+$/.test(id)) {
    return NextResponse.json({ error: '无效的请求参数' }, { status: 400 });
  }
  const artBase = artBaseOf(source.url);
  if (!artBase) {
    return NextResponse.json({ error: '该源不提供图文内容' }, { status: 400 });
  }

  const cacheKey = `art-detail:${artBase}:${id}`;
  const cached = getCache<ArtDetailResponse>(cacheKey);
  if (cached) return NextResponse.json(cached);

  const verdict = await checkUpstreamAllowed(source.url);
  if (!verdict.ok) {
    return NextResponse.json({ error: verdict.reason }, { status: 400 });
  }

  try {
    const data = await fetchCmsJson(artBase, `ac=detail&ids=${id}`);
    const rawList = (data as { list?: unknown } | null)?.list;
    const row = (Array.isArray(rawList) ? rawList[0] : undefined) as
      | Record<string, unknown>
      | undefined;
    if (!row) {
      return NextResponse.json({ error: '该源未提供图文内容' }, { status: 502 });
    }
    const pic =
      typeof row.art_pic === 'string' && row.art_pic ? fixArtImageUrl(row.art_pic) : undefined;
    let html = sanitizeArtHtml(String(row.art_content ?? ''), artBase);
    if (!html.trim() && pic) {
      html = `<img src="/api/proxy/${encodeURIComponent(pic)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`;
    }
    const result: ArtDetailResponse = {
      title: String(row.art_name ?? ''),
      typeName: typeof row.type_name === 'string' ? row.type_name : undefined,
      pic,
      html,
    };
    setCache(cacheKey, result, 5 * 60 * 1000);
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '请求失败' },
      { status: 502 }
    );
  }
}


/** 顶层兜底：任何未捕获异常都返回 JSON 502，避免整页 Internal Server Error */
export async function POST(req: Request) {
  try {
    return await handlePost(req);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : '请求失败' },
      { status: 502 }
    );
  }
}
