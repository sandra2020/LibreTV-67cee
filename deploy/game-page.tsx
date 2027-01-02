'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

interface GameData {
  issue: string;
  pool: number;
  sales: number;
  lastDraw: { issue: string; reds: number[]; blue: number };
  points: number;
  myCount: number;
  myTickets: { reds: number[]; blue: number; count: number }[];
  canClaim: boolean;
  secondsToDraw: number;
  cost: number;
  maxTickets: number;
}

function Ball({ n, color, size = 'md' }: { n: number; color: 'red' | 'blue'; size?: 'md' | 'sm' }) {
  const dim = size === 'sm' ? 'h-7 w-7 text-xs' : 'h-9 w-9 text-sm';
  return (
    <span
      className={`inline-flex ${dim} items-center justify-center rounded-full font-semibold text-white ${
        color === 'red' ? 'bg-red-500' : 'bg-blue-500'
      }`}
    >
      {n}
    </span>
  );
}

export default function GamePage() {
  const [data, setData] = useState<GameData | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reds, setReds] = useState<number[]>([]);
  const [blue, setBlue] = useState<number | null>(null);
  const [count, setCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [remain, setRemain] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/game', { cache: 'no-store' });
      const json = (await res.json()) as GameData & { error?: string };
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
      setRemain(json.secondsToDraw);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (remain === null) return;
    if (remain <= 0) {
      void load();
      return;
    }
    const t = setTimeout(() => setRemain((r) => (r === null ? r : r - 1)), 1000);
    return () => clearTimeout(t);
  }, [remain, load]);

  const act = async (payload: Record<string, unknown>, okMsg: string) => {
    setBusy(true);
    setNotice('');
    try {
      const res = await fetch('/api/game', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as GameData & { error?: string };
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
      setRemain(json.secondsToDraw);
      setNotice(okMsg);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const toggleRed = (n: number) =>
    setReds((prev) => (prev.includes(n) ? prev.filter((r) => r !== n) : prev.length >= 4 ? prev : [...prev, n].sort((a, b) => a - b)));

  const randomPick = () => {
    const pool = Array.from({ length: 12 }, (_, i) => i + 1);
    const picked: number[] = [];
    for (let i = 0; i < 4; i++) picked.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    setReds(picked.sort((a, b) => a - b));
    setBlue(1 + Math.floor(Math.random() * 6));
  };

  const remainText = useMemo(() => {
    if (remain === null) return '--';
    const h = Math.floor(remain / 3600);
    const m = Math.floor((remain % 3600) / 60);
    const s = remain % 60;
    return `${h} 小时 ${m} 分 ${s} 秒`;
  }, [remain]);

  const cost = (data?.cost ?? 10) * count;
  const canBuy = !!data && reds.length === 4 && blue !== null && data.points >= cost && data.myCount + count <= data.maxTickets && !busy;

  return (
    <main className="flex-1 w-full max-w-xl mx-auto px-4 py-6">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-bold">🔴 双色球</h1>
        <span className="rounded-full bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-500">今晚 21:00 开奖</span>
      </div>
      <p className="mt-1 text-xs text-muted">积分游戏，非真钱投注，积分不可兑换现金。</p>

      {error && <div className="mt-4 rounded-lg border border-line bg-surface px-4 py-3 text-sm text-red-400">{error}</div>}
      {!data && !error && <div className="mt-10 text-center text-sm text-muted">加载中…</div>}

      {data && (
        <>
          <section className="mt-4 rounded-2xl border border-line bg-surface px-4 py-5 text-center">
            <div className="text-xs text-muted">本期一等奖（带滚存）· 第 {data.issue} 期</div>
            <div className="mt-1 text-4xl font-extrabold text-amber-500">{data.pool.toLocaleString()} 分</div>
            <div className="mt-1 text-xs text-muted">每期无人中一等奖 +500 · 封顶 15,000 · 有人中后重置 10,000</div>
          </section>

          <section className="mt-4 space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted">距开奖</span><span className="font-medium">{remainText}</span></div>
            <div className="flex justify-between"><span className="text-muted">本期已售</span><span className="font-medium">{data.sales} 票</span></div>
            <div className="flex items-center justify-between">
              <span className="text-muted">上期号码</span>
              <span className="flex items-center gap-1.5">
                {data.lastDraw.reds.map((n) => <Ball key={n} n={n} color="red" size="sm" />)}
                <Ball n={data.lastDraw.blue} color="blue" size="sm" />
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-muted">我的积分</span>
              <span className="flex items-center gap-2">
                <span className="font-semibold">{data.points.toLocaleString()}</span>
                {data.canClaim && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void act({ action: 'claim' }, '已领取 100 积分')}
                    className="rounded-full bg-amber-500 px-2.5 py-0.5 text-xs font-medium text-white disabled:opacity-50"
                  >
                    每日领 100 分
                  </button>
                )}
              </span>
            </div>
            <div className="flex justify-between"><span className="text-muted">本期已买</span><span className="font-medium">{data.myCount} / {data.maxTickets} 票</span></div>
          </section>

          <section className="mt-6">
            <div className="text-sm font-semibold">选红球 <span className="font-normal text-muted">1–12 选 4 个，已选 {reds.length}/4</span></div>
            <div className="mt-2 flex flex-wrap gap-2">
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => toggleRed(n)}
                  className={`h-11 w-11 rounded-full border text-sm font-semibold transition ${
                    reds.includes(n) ? 'border-red-500 bg-red-500 text-white' : 'border-line bg-surface text-muted'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </section>

          <section className="mt-5">
            <div className="text-sm font-semibold">选蓝球 <span className="font-normal text-muted">1–6 选 1 个</span></div>
            <div className="mt-2 flex flex-wrap gap-2">
              {Array.from({ length: 6 }, (_, i) => i + 1).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setBlue(n)}
                  className={`h-11 w-11 rounded-full border text-sm font-semibold transition ${
                    blue === n ? 'border-blue-500 bg-blue-500 text-white' : 'border-line bg-surface text-muted'
                  }`}
                >
                  {n}
                </button>
              ))}
            </div>
          </section>

          <div className="mt-5 grid grid-cols-2 gap-3">
            <button type="button" onClick={randomPick} className="rounded-xl border border-line bg-surface py-2.5 text-sm font-medium">
              🎲 机选一注
            </button>
            <button
              type="button"
              onClick={() => { setReds([]); setBlue(null); }}
              className="rounded-xl border border-line bg-surface py-2.5 text-sm font-medium"
            >
              清空
            </button>
          </div>

          <section className="mt-5">
            <div className="text-sm font-semibold">注数 <span className="font-normal text-muted">同一组合可多注（倍投），每注 {data.cost} 积分</span></div>
            <div className="mt-2 grid grid-cols-5 gap-2">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setCount(n)}
                  className={`rounded-xl border py-2.5 text-sm font-medium transition ${
                    count === n ? 'border-amber-500 bg-amber-500/15 text-amber-500' : 'border-line bg-surface text-muted'
                  }`}
                >
                  {n} 注
                </button>
              ))}
            </div>
          </section>

          <button
            type="button"
            disabled={!canBuy}
            onClick={() => void act({ action: 'buy', reds, blue, count }, `已买 ${count} 注，21:00 开奖`)}
            className="mt-5 w-full rounded-xl bg-gradient-to-r from-red-500 to-rose-500 py-3 text-sm font-semibold text-white disabled:opacity-40"
          >
            {data.points < cost ? '积分不足' : reds.length < 4 || blue === null ? '先选满红球和蓝球' : `确认购买（${cost} 积分）`}
          </button>
          {notice && <div className="mt-3 text-center text-sm text-amber-500">{notice}</div>}

          {data.myTickets.length > 0 && (
            <section className="mt-6">
              <div className="text-sm font-semibold">我的本期选号</div>
              <div className="mt-2 space-y-2">
                {data.myTickets.map((t, i) => (
                  <div key={i} className="flex items-center gap-1.5 rounded-xl border border-line bg-surface px-3 py-2">
                    {t.reds.map((n) => <Ball key={n} n={n} color="red" size="sm" />)}
                    <Ball n={t.blue} color="blue" size="sm" />
                    <span className="ml-auto text-xs text-muted">× {t.count} 注</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="mt-6 rounded-xl border border-line bg-surface px-4 py-3 text-xs leading-6 text-muted">
            <div className="font-semibold text-sm">奖级（每注）</div>
            4 红 + 蓝：一等奖奖池均分 · 4 红：500 分 · 3 红 + 蓝：100 分 · 3 红：20 分 · 2 红 + 蓝：10 分 · 中蓝：5 分
            <br />新用户初始 1000 积分，每天可领 100 积分；中奖积分开奖后自动到账。
          </section>
        </>
      )}
    </main>
  );
}
