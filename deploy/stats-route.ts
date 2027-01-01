import { NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';

export const runtime = 'nodejs';

interface KVNamespaceLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** 页脚访问统计：同一浏览器每天只计 1 次（cookie 去重防刷），KV 存今日/总访问 */
export async function GET(req: Request) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  let kv: KVNamespaceLike | undefined;
  try {
    const ctx = await getCloudflareContext({ async: true });
    kv = (ctx.env as Record<string, unknown>).STATS_KV as KVNamespaceLike | undefined;
  } catch {
    kv = undefined;
  }
  if (!kv) return NextResponse.json({ today: 0, total: 0 });

  const dayKey = `day:${today}`;
  const [todayRaw, totalRaw] = await Promise.all([kv.get(dayKey), kv.get('total')]);
  let todayCount = parseInt(todayRaw || '0', 10) || 0;
  let totalCount = parseInt(totalRaw || '0', 10) || 0;

  const cookie = req.headers.get('cookie') || '';
  const counted = cookie.split(';').some((c) => c.trim() === `sandrass_visit=${today}`);
  const res = () => NextResponse.json({ today: todayCount, total: totalCount });
  if (counted) return res();

  todayCount += 1;
  totalCount += 1;
  await Promise.all([
    kv.put(dayKey, String(todayCount), { expirationTtl: 60 * 60 * 24 * 40 }),
    kv.put('total', String(totalCount)),
  ]);
  const out = res();
  out.cookies.set('sandrass_visit', today, { maxAge: 60 * 60 * 24, path: '/', sameSite: 'lax' });
  return out;
}
