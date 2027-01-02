'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/components/auth';

/** 上游仓库最新 tag（即最新版本号），用于页脚的更新检测 */
const UPSTREAM_TAGS_API = 'https://api.github.com/repos/LibreSpark/LibreTV/tags?per_page=1';

/** 页脚版本号的更新检测结果；null 表示无需检测（本地 dev 构建） */
type UpstreamUpdate = { status: 'checking' | 'latest' | 'newer'; latest?: string };

/** 点分版本号比较：a 大于 b 返回正数 */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 检测上游是否有更新的版本；检测失败或本地构建（dev）时静默返回 null */
function useUpstreamUpdate(current: string | null): UpstreamUpdate | null {
  const [state, setState] = useState<UpstreamUpdate | null>({ status: 'checking' });
  useEffect(() => {
    if (!current || current === 'dev') {
      setState(null);
      return;
    }
    // 按当前版本隔离缓存到 sessionStorage：一次会话最多请求一次 GitHub API
    const cacheKey = `upstream-latest-tag:${current}`;
    const cached = sessionStorage.getItem(cacheKey);
    if (cached) {
      setState(
        compareVersions(cached, current) > 0
          ? { status: 'newer', latest: cached }
          : { status: 'latest' },
      );
      return;
    }
    let alive = true;
    fetch(UPSTREAM_TAGS_API)
      .then((r) => (r.ok ? r.json() : []))
      .then((tags: { name?: string }[]) => {
        const name = tags[0]?.name?.replace(/^v/, '');
        if (!name || !alive) return;
        try {
          sessionStorage.setItem(cacheKey, name);
        } catch {
          /* 隐私模式等场景下缓存不可写，忽略即可 */
        }
        setState(
          compareVersions(name, current) > 0
            ? { status: 'newer', latest: name }
            : { status: 'latest' },
        );
      })
      .catch(() => {
        /* 网络受限 / 触发 GitHub 限流时静默跳过 */
        if (alive) setState(null);
      });
    return () => {
      alive = false;
    };
  }, [current]);
  return state;
}

/** 页脚仓库链接上的悬停提示：显示更新检测结果 */
function UpdateTip({ update }: { update: UpstreamUpdate | null }) {
  const tip =
    update === null
      ? null
      : update.status === 'newer'
        ? `发现新版本 v${update.latest}`
        : update.status === 'latest'
          ? '已是最新版本'
          : '正在检测更新…';
  if (!tip) return null;
  return (
    <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 hidden -translate-x-1/2 whitespace-nowrap rounded-md border border-line bg-chip px-2 py-1 text-faint shadow-sm group-hover:block">
      {tip}
    </span>
  );
}

/** 全站统一页脚：仓库链接 + 版本号（悬停显示上游更新检测结果） */
export function SiteFooter() {
  const { version } = useAuth();
  const upstreamUpdate = useUpstreamUpdate(version);
  const [stats, setStats] = useState<{ today: number; total: number } | null>(null);
  const [fbOpen, setFbOpen] = useState(false);
  const [fbContent, setFbContent] = useState('');
  const [fbContact, setFbContact] = useState('');
  const [fbState, setFbState] = useState<'idle' | 'sending' | 'done' | 'error'>('idle');
  const [fbError, setFbError] = useState('');
  async function submitFeedback() {
    if (fbContent.trim().length < 2) { setFbError('请填写反馈内容'); setFbState('error'); return; }
    setFbState('sending'); setFbError('');
    try {
      const r = await fetch('/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: fbContent.trim(), contact: fbContact.trim(), page: location.pathname }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || '提交失败，请稍后再试');
      setFbState('done'); setFbContent(''); setFbContact('');
    } catch (e) { setFbError(e instanceof Error ? e.message : '提交失败'); setFbState('error'); }
  }
  useEffect(() => {
    let alive = true;
    fetch('/api/stats')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (alive && d && typeof d.today === 'number') setStats(d); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return (
    <footer className="border-t border-line py-4">
      <p className="text-center text-xs text-faint">
        <a
          href="https://github.com/LibreSpark/LibreTV"
          target="_blank"
          rel="noopener noreferrer"
          className="group relative inline-block cursor-help hover:text-accent"
        >
          sandrass{version ? ` · LibreTV v${version}` : ' · 基于 LibreTV'}
          {version && <UpdateTip update={upstreamUpdate} />}
        </a>
        {' · '}
        AGPL-3.0 License
        {' · 有问题请联系 '}
        <a href="mailto:admin@sandra.de5.net" className="hover:text-accent">admin@sandra.de5.net</a>
        {stats && <>{' · 今日访问 '}{stats.today.toLocaleString()}{' · 总访问 '}{stats.total.toLocaleString()}</>}
        {' · '}
        <button type="button" onClick={() => { setFbOpen(true); setFbState('idle'); }} className="hover:text-accent">意见反馈</button>
      </p>
      {fbOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setFbOpen(false)}>
          <div className="w-full max-w-md rounded-2xl border border-line bg-chip p-5 text-left shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-semibold text-faint">意见反馈</h2>
              <button type="button" onClick={() => setFbOpen(false)} className="text-faint hover:text-accent">✕</button>
            </div>
            {fbState === 'done' ? (
              <p className="py-6 text-center text-sm text-faint">已收到，感谢反馈！</p>
            ) : (
              <>
                <textarea value={fbContent} onChange={(e) => setFbContent(e.target.value)} rows={5} maxLength={1000} placeholder="说说遇到的问题或想要的功能…" className="w-full rounded-lg border border-line bg-transparent p-3 text-sm text-faint outline-none focus:border-accent" />
                <input value={fbContact} onChange={(e) => setFbContact(e.target.value)} maxLength={100} placeholder="联系方式（可选，邮箱/微信）" className="mt-3 w-full rounded-lg border border-line bg-transparent p-3 text-sm text-faint outline-none focus:border-accent" />
                {fbState === 'error' && <p className="mt-2 text-xs text-red-400">{fbError}</p>}
                <button type="button" disabled={fbState === 'sending'} onClick={submitFeedback} className="mt-4 w-full rounded-lg bg-accent py-2.5 text-sm font-medium text-white disabled:opacity-50">{fbState === 'sending' ? '提交中…' : '提交反馈'}</button>
              </>
            )}
          </div>
        </div>
      )}
    </footer>
  );
}
