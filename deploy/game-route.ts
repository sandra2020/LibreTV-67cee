import { NextResponse } from 'next/server';
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { guardRequest } from '@/lib/api-guard';

export const runtime = 'nodejs';

/**
 * 双色球积分游戏（非真钱）：红球 1-12 选 4、蓝球 1-6 选 1，每注 10 积分，每期每人最多 5 注。
 * 北京时间每天 21:00 开奖；奖池 10000 起、无人中一等奖每期 +500、封顶 15000、中后重置 10000。
 * 数据存 STATS_KV（与访问统计共用）：game:state / game:tickets:<期号> / game:user:<uid>。
 * 开奖号码由期号种子确定性生成，结算在请求时懒执行（补结算过期期号）。
 */
const TICKET_COST = 10;
const MAX_TICKETS = 5;
const POOL_BASE = 10000;
const POOL_STEP = 500;
const POOL_CAP = 15000;
const INIT_POINTS = 1000;
const DAILY_CLAIM = 100;

interface KVLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}
interface Ticket { uid: string; reds: number[]; blue: number; count: number }
interface UserState { points: number; lastClaim: string }
interface GameState { pool: number; lastSettled: string }

function beijingNow(): Date {
  return new Date(Date.now() + 8 * 3600 * 1000);
}
function fmtDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}
/** 当前期号：21:00 前为今天，21:00 后为明天（今晚已开奖） */
function currentIssue(): string {
  const bj = beijingNow();
  if (bj.getUTCHours() >= 21) bj.setUTCDate(bj.getUTCDate() + 1);
  return fmtDate(bj);
}
function prevIssue(issue: string): string {
  const d = new Date(`${issue}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return fmtDate(d);
}
function nextIssue(issue: string): string {
  const d = new Date(`${issue}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return fmtDate(d);
}
/** 期号种子开奖：FNV 哈希 + mulberry32，同一期号结果恒定 */
function drawOf(issue: string): { reds: number[]; blue: number } {
  let h = 2166136261;
  const s = `sandrass-ssq-${issue}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  let seed = h >>> 0;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pool = Array.from({ length: 12 }, (_, i) => i + 1);
  const reds: number[] = [];
  for (let i = 0; i < 4; i++) reds.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  reds.sort((a, b) => a - b);
  return { reds, blue: 1 + Math.floor(rand() * 6) };
}
/** 单注奖金（积分）：一等奖为奖池均分，其余固定 */
function fixedPrize(redHit: number, blueHit: boolean): number {
  if (redHit === 4 && !blueHit) return 500;
  if (redHit === 3 && blueHit) return 100;
  if (redHit === 3) return 20;
  if (redHit === 2 && blueHit) return 10;
  if (blueHit) return 5;
  return 0;
}

async function getKv(): Promise<KVLike | undefined> {
  try {
    const ctx = await getCloudflareContext({ async: true });
    return (ctx.env as Record<string, unknown>).STATS_KV as KVLike | undefined;
  } catch {
    return undefined;
  }
}
async function readJson<T>(kv: KVLike, key: string, fallback: T): Promise<T> {
  try {
    const raw = await kv.get(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** 补结算所有已开奖未结算期号：发奖、奖池滚存/重置 */
async function settle(kv: KVLike, cur: string): Promise<GameState> {
  const state = await readJson<GameState>(kv, 'game:state', { pool: POOL_BASE, lastSettled: prevIssue(cur) });
  let issue = nextIssue(state.lastSettled);
  let guard = 0;
  while (issue < cur && guard < 60) {
    const tickets = await readJson<Ticket[]>(kv, `game:tickets:${issue}`, []);
    const draw = drawOf(issue);
    let jackpotUnits = 0;
    const awards = new Map<string, number>();
    for (const t of tickets) {
      const redHit = t.reds.filter((r) => draw.reds.includes(r)).length;
      const blueHit = t.blue === draw.blue;
      if (redHit === 4 && blueHit) jackpotUnits += t.count;
      else {
        const prize = fixedPrize(redHit, blueHit) * t.count;
        if (prize > 0) awards.set(t.uid, (awards.get(t.uid) || 0) + prize);
      }
    }
    if (jackpotUnits > 0) {
      const per = Math.floor(state.pool / jackpotUnits);
      for (const t of tickets) {
        const redHit = t.reds.filter((r) => draw.reds.includes(r)).length;
        if (redHit === 4 && t.blue === draw.blue) awards.set(t.uid, (awards.get(t.uid) || 0) + per * t.count);
      }
      state.pool = POOL_BASE;
    } else {
      state.pool = Math.min(POOL_CAP, state.pool + POOL_STEP);
    }
    for (const [uid, amount] of awards) {
      const user = await readJson<UserState>(kv, `game:user:${uid}`, { points: INIT_POINTS, lastClaim: '' });
      user.points += amount;
      await kv.put(`game:user:${uid}`, JSON.stringify(user));
    }
    state.lastSettled = issue;
    issue = nextIssue(issue);
    guard++;
  }
  await kv.put('game:state', JSON.stringify(state));
  return state;
}

function uidOf(req: Request): string | null {
  const cookie = req.headers.get('cookie') || '';
  const m = cookie.match(/(?:^|;\s*)sandrass_game_uid=([a-zA-Z0-9-]{8,64})/);
  return m ? m[1] : null;
}

async function snapshot(kv: KVLike, uid: string) {
  const cur = currentIssue();
  const state = await settle(kv, cur);
  const [tickets, user] = await Promise.all([
    readJson<Ticket[]>(kv, `game:tickets:${cur}`, []),
    readJson<UserState>(kv, `game:user:${uid}`, { points: INIT_POINTS, lastClaim: '' }),
  ]);
  const mine = tickets.filter((t) => t.uid === uid);
  const bj = beijingNow();
  const drawAt = new Date(bj);
  drawAt.setUTCHours(21, 0, 0, 0);
  if (bj.getUTCHours() >= 21) drawAt.setUTCDate(drawAt.getUTCDate() + 1);
  return {
    issue: cur,
    pool: state.pool,
    sales: tickets.reduce((n, t) => n + t.count, 0),
    lastDraw: { issue: prevIssue(cur), ...drawOf(prevIssue(cur)) },
    points: user.points,
    myCount: mine.reduce((n, t) => n + t.count, 0),
    myTickets: mine.map((t) => ({ reds: t.reds, blue: t.blue, count: t.count })),
    canClaim: user.lastClaim !== fmtDate(bj),
    secondsToDraw: Math.max(0, Math.floor((drawAt.getTime() - bj.getTime()) / 1000)),
    cost: TICKET_COST,
    maxTickets: MAX_TICKETS,
  };
}

export async function GET(req: Request) {
  const guard = guardRequest(req);
  if (guard) return guard;
  const kv = await getKv();
  if (!kv) return NextResponse.json({ error: '游戏存储未配置' }, { status: 503 });
  let uid = uidOf(req);
  const isNew = !uid;
  if (!uid) uid = crypto.randomUUID();
  const data = await snapshot(kv, uid);
  const res = NextResponse.json(data);
  if (isNew) {
    res.cookies.set('sandrass_game_uid', uid, { maxAge: 60 * 60 * 24 * 365, path: '/', sameSite: 'lax', httpOnly: true });
  }
  return res;
}

export async function POST(req: Request) {
  const guard = guardRequest(req);
  if (guard) return guard;
  const kv = await getKv();
  if (!kv) return NextResponse.json({ error: '游戏存储未配置' }, { status: 503 });
  let uid = uidOf(req);
  const isNew = !uid;
  if (!uid) uid = crypto.randomUUID();
  const body = (await req.json().catch(() => ({}))) as {
    action?: string; reds?: number[]; blue?: number; count?: number;
  };
  const cur = currentIssue();
  await settle(kv, cur);
  const user = await readJson<UserState>(kv, `game:user:${uid}`, { points: INIT_POINTS, lastClaim: '' });

  if (body.action === 'claim') {
    const today = fmtDate(beijingNow());
    if (user.lastClaim === today) return NextResponse.json({ error: '今日已领取' }, { status: 400 });
    user.points += DAILY_CLAIM;
    user.lastClaim = today;
    await kv.put(`game:user:${uid}`, JSON.stringify(user));
  } else if (body.action === 'buy') {
    const reds = Array.isArray(body.reds) ? [...new Set(body.reds)].sort((a, b) => a - b) : [];
    const blue = body.blue ?? 0;
    const count = Math.floor(body.count ?? 1);
    if (reds.length !== 4 || reds.some((r) => !Number.isInteger(r) || r < 1 || r > 12)) {
      return NextResponse.json({ error: '红球需选 4 个（1-12）' }, { status: 400 });
    }
    if (!Number.isInteger(blue) || blue < 1 || blue > 6) {
      return NextResponse.json({ error: '蓝球需选 1 个（1-6）' }, { status: 400 });
    }
    if (count < 1 || count > MAX_TICKETS) {
      return NextResponse.json({ error: `注数 1-${MAX_TICKETS}` }, { status: 400 });
    }
    const tickets = await readJson<Ticket[]>(kv, `game:tickets:${cur}`, []);
    const myCount = tickets.filter((t) => t.uid === uid).reduce((n, t) => n + t.count, 0);
    if (myCount + count > MAX_TICKETS) {
      return NextResponse.json({ error: `本期最多买 ${MAX_TICKETS} 注，已买 ${myCount} 注` }, { status: 400 });
    }
    const cost = TICKET_COST * count;
    if (user.points < cost) return NextResponse.json({ error: '积分不足' }, { status: 400 });
    user.points -= cost;
    tickets.push({ uid, reds, blue, count });
    await Promise.all([
      kv.put(`game:user:${uid}`, JSON.stringify(user)),
      kv.put(`game:tickets:${cur}`, JSON.stringify(tickets), { expirationTtl: 60 * 60 * 24 * 40 }),
    ]);
  } else {
    return NextResponse.json({ error: '未知操作' }, { status: 400 });
  }

  const data = await snapshot(kv, uid);
  const res = NextResponse.json(data);
  if (isNew) {
    res.cookies.set('sandrass_game_uid', uid, { maxAge: 60 * 60 * 24 * 365, path: '/', sameSite: 'lax', httpOnly: true });
  }
  return res;
}
