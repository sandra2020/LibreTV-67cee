import { NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { sessionFromCookieHeader } from '@/lib/auth';

export const runtime = 'nodejs';

interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  list(options: { prefix: string; limit?: number }): Promise<{ keys: { name: string }[] }>;
}

async function getKV(): Promise<KVLike | undefined> {
  try {
    const ctx = await getCloudflareContext({ async: true });
    return (ctx.env as Record<string, unknown>).STATS_KV as KVLike | undefined;
  } catch {
    return undefined;
  }
}

/** 意见反馈提交：存 STATS_KV，key=feedback:<时间戳>:<随机>，同 IP 每小时最多 5 条防刷 */
export async function POST(req: Request) {
  const kv = await getKV();
  if (!kv) return NextResponse.json({ error: '反馈服务未配置' }, { status: 503 });
  let body: { content?: unknown; contact?: unknown; page?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '请求格式错误' }, { status: 400 });
  }
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  const contact = typeof body.contact === 'string' ? body.contact.trim().slice(0, 100) : '';
  const page = typeof body.page === 'string' ? body.page.slice(0, 200) : '';
  if (content.length < 2) return NextResponse.json({ error: '反馈内容太短' }, { status: 400 });
  if (content.length > 1000) return NextResponse.json({ error: '反馈内容不能超过 1000 字' }, { status: 400 });

  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  const hour = new Date().toISOString().slice(0, 13);
  const rateKey = `feedback-rate:${ip}:${hour}`;
  const count = parseInt((await kv.get(rateKey)) || '0', 10) || 0;
  if (count >= 5) return NextResponse.json({ error: '提交太频繁，请稍后再试' }, { status: 429 });

  const now = new Date();
  const id = `${now.getTime()}:${Math.random().toString(36).slice(2, 8)}`;
  await Promise.all([
    kv.put(`feedback:${id}`, JSON.stringify({
      content,
      contact,
      page,
      time: now.toISOString(),
      ua: (req.headers.get('user-agent') || '').slice(0, 200),
    })),
    kv.put(rateKey, String(count + 1), { expirationTtl: 3600 }),
  ]);
  return NextResponse.json({ ok: true });
}

/** 查看反馈：需登录 cookie（密码时段登录过即可，90 天有效），返回最近 100 条 */
export async function GET(req: Request) {
  if (!sessionFromCookieHeader(req.headers.get('cookie'))) {
    return NextResponse.json({ error: '未登录' }, { status: 401 });
  }
  const kv = await getKV();
  if (!kv) return NextResponse.json({ error: '反馈服务未配置' }, { status: 503 });
  const { keys } = await kv.list({ prefix: 'feedback:', limit: 1000 });
  const names = keys.map((k) => k.name).filter((n) => !n.startsWith('feedback-rate:')).sort().reverse().slice(0, 100);
  const items = await Promise.all(names.map(async (name) => {
    try {
      return JSON.parse((await kv.get(name)) || 'null');
    } catch {
      return null;
    }
  }));
  return NextResponse.json({ items: items.filter(Boolean) });
}
