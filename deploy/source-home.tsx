'use client';

import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { compactRemarks } from '@/lib/remarks';
import type { HomeCategory, SearchResultItem, SourceConfig } from '@/lib/types';
import { SmartImage } from './smart-image';
import { EmptyState } from './states';
import { buildWatchUrl } from '@/lib/utils';

/**
 * 首页动态内容：按当前所选采集站接口展示最新更新与分类分区。
 * 分区名做成顶部标签，点击只显示该标签内容，默认最新更新；/api/home 一次取回全部分区，前端切换不重新请求。
 * 展示样式与豆瓣推荐区一致：竖版海报网格（3/4/6/8 列）、右上角角标、标题在海报下方。
 * 切换所选源后 queryKey 变化自动刷新并回到默认标签；单源失败只在本区给空状态+重试，不影响整页。
 */
export function SourceHome({
  source,
  onOpen,
  fallback,
}: {
  source: SourceConfig;
  onOpen: (item: SearchResultItem) => void;
  /** 采集接口失败/全空时展示的兜底区（豆瓣推荐/影视榜单）；有数据或加载中不渲染，避免两区同屏或闪现 */
  fallback?: ReactNode;
}) {
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  // 选中的分类路径：一级→二级→更深层级；空数组=最新更新
  const [path, setPath] = useState<HomeCategory[]>([]);
  const [page, setPage] = useState(1);
  // 年份筛选：''=全部，'earlier'=2010 年以前，其余为四位年份
  const [year, setYear] = useState('');
  const [artItem, setArtItem] = useState<SearchResultItem | null>(null);
  // 首页状态保持：分类/页码/滚动位置存 sessionStorage，点开视频返回时恢复原分类而不是跳回最新更新。
  // 按源+黄色过滤分开存，切换源时恢复该源上次状态（无记录才默认最新更新第 1 页）。
  const stateKey = `sandrass-home-state:${source.key}|${source.url}|${yellowFilter ? 1 : 0}`;
  const restoredKeyRef = useRef<string | null>(null);
  const pendingScrollRef = useRef<number | null>(null);
  useEffect(() => {
    let saved: { path?: HomeCategory[]; page?: number; scrollY?: number; year?: string } | null = null;
    try {
      const raw = sessionStorage.getItem(stateKey);
      if (raw) saved = JSON.parse(raw);
    } catch { /* 忽略损坏记录 */ }
    setPath(Array.isArray(saved?.path) ? saved.path : []);
    setPage(typeof saved?.page === 'number' && saved.page > 0 ? saved.page : 1);
    setYear(typeof saved?.year === 'string' ? saved.year : '');
    pendingScrollRef.current = typeof saved?.scrollY === 'number' && saved.scrollY > 0 ? saved.scrollY : null;
    restoredKeyRef.current = stateKey;
  }, [stateKey]);
  const saveState = (
    nextPath: HomeCategory[],
    nextPage: number,
    scrollY = window.scrollY,
    nextYear = year
  ) => {
    try {
      sessionStorage.setItem(
        stateKey,
        JSON.stringify({ path: nextPath, page: nextPage, scrollY, year: nextYear })
      );
    } catch { /* 存储不可用时静默 */ }
  };
  useEffect(() => {
    if (restoredKeyRef.current !== stateKey) return;
    saveState(path, page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, page, year, stateKey]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onScroll = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (restoredKeyRef.current === stateKey) saveState(path, page);
      }, 200);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, page, year, stateKey]);
  const query = useQuery({
    queryKey: ['source-home', source.key, source.url, yellowFilter],
    queryFn: ({ signal }) => api.home(source, yellowFilter, signal),
    staleTime: 300_000,
    retry: false,
  });

  const categories = query.data?.categories ?? [];
  const latestSection = query.data?.sections.find((s) => s.key === 'latest');
  const activeNode = path[path.length - 1];
  const activeKey = activeNode
    ? `${activeNode.kind === 'art' ? 'artcat' : 'cat'}:${activeNode.id}`
    : 'latest';
  // 分类内容/翻页只取当前标签一页；最新更新第 1 页用首屏数据不重复请求
  const isArtActive = activeNode?.kind === 'art';
  const effectiveYear = isArtActive ? '' : year;
  const needsPageQuery = activeKey !== 'latest' || page > 1 || Boolean(effectiveYear);
  const pageQuery = useQuery({
    queryKey: ['source-home-page', source.key, source.url, yellowFilter, activeKey, page, effectiveYear],
    queryFn: ({ signal }) =>
      api.home(source, yellowFilter, signal, activeKey, page, effectiveYear || undefined),
    enabled: Boolean(query.data) && needsPageQuery,
    staleTime: 300_000,
    retry: false,
  });
  const pagedSection = needsPageQuery ? pageQuery.data?.sections[0] : latestSection;
  const displayItems = pagedSection?.items ?? [];
  const pageCount = pagedSection?.pageCount ?? 1;
  const contentPending = needsPageQuery && pageQuery.isPending;
  const contentError = needsPageQuery && pageQuery.isError;
  useEffect(() => {
    if (pendingScrollRef.current == null || contentPending || displayItems.length === 0) return;
    const y = pendingScrollRef.current;
    pendingScrollRef.current = null;
    requestAnimationFrame(() => window.scrollTo(0, y));
  }, [contentPending, displayItems.length]);

  const selectPath = (next: HomeCategory[]) => { setPath(next); setPage(1); };
  const selectYear = (next: string) => { setYear(next); setPage(1); };
  // 点左上角 logo 回默认主页：分类/页码重置为最新更新第 1 页（保持状态已由 Header 清除）
  useEffect(() => {
    const onResetHome = () => {
      pendingScrollRef.current = null;
      setArtItem(null);
      setPath([]);
      setPage(1);
      setYear('');
    };
    window.addEventListener('sandrass:reset-home', onResetHome);
    return () => window.removeEventListener('sandrass:reset-home', onResetHome);
  }, []);
  const chip = (label: string, selected: boolean, onClick: () => void, key = label) => (
    <button
      key={key}
      role="tab"
      aria-selected={selected}
      className={`cat-chip px-3 py-1.5 rounded-full text-xs ${
        selected
          ? 'bg-accent text-on-accent'
          : 'bg-chip text-muted hover:text-content hover:bg-hover'
      }`}
      onClick={onClick}
    >
      {label}
    </button>
  );

  if (query.isPending) {
    return (
      <section aria-label="源站内容" className="mb-10">
        <GridSkeleton />
      </section>
    );
  }

  if (query.isError || !query.data) {
    return (
      <section aria-label="源站内容" className="mb-10">
        <EmptyState
          icon="search"
          title={`「${source.name}」内容加载失败`}
          description="该源接口暂时无响应，可重试或在设置中切换其他点播源"
          className="!py-12"
        />
        <div className="flex justify-center -mt-6">
          <button className="btn-ghost btn-sm" onClick={() => void query.refetch()}>
            重试
          </button>
        </div>
        {fallback}
      </section>
    );
  }

  // 接口有响应但全部分区为空：同样用榜单/豆瓣区兜底
  if (query.data.sections.every((s) => s.items.length === 0) && categories.length === 0) {
    return <>{fallback}</>;
  }

  return (
    <div className="mb-10">
      <div className="flex flex-wrap items-center gap-1.5 mb-4" role="tablist" aria-label="源站内容分类">
        {chip('最新更新', path.length === 0, () => selectPath([]))}
        {categories.map((cat) =>
          chip(cat.name, path[0]?.id === cat.id && path[0]?.kind === cat.kind, () => selectPath([cat]), `${cat.kind ?? 'vod'}:${cat.id}`)
        )}
        {(query.data.sourceTotal ?? 0) > 0 && (
          <span className="ml-auto text-xs text-faint whitespace-nowrap">
            资源总数{query.data.sourceTotal}
          </span>
        )}
      </div>
      {path.map((node, level) =>
        (node.children?.length ?? 0) > 0 ? (
          <div
            key={`${node.kind ?? 'vod'}:${node.id}`}
            className="flex flex-wrap items-center gap-1.5 mb-4"
            role="tablist"
            aria-label={`${node.name}子分类`}
          >
            {chip('全部', path.length === level + 1, () => selectPath(path.slice(0, level + 1)))}
            {(node.children ?? []).map((child) =>
              chip(
                child.name,
                path[level + 1]?.id === child.id && path[level + 1]?.kind === child.kind,
                () => selectPath([...path.slice(0, level + 1), child]),
                `${child.kind ?? 'vod'}:${child.id}`
              )
            )}
          </div>
        ) : null
      )}
      {!isArtActive && (
        <div className="flex flex-wrap items-center gap-1.5 mb-4" role="tablist" aria-label="年份筛选">
          {chip('全部', year === '', () => selectYear(''), 'year:all')}
          {Array.from(
            { length: new Date().getFullYear() - 2010 + 1 },
            (_, i) => String(new Date().getFullYear() - i)
          ).map((y) => chip(y, year === y, () => selectYear(y), `year:${y}`))}
          {chip('更早', year === 'earlier', () => selectYear('earlier'), 'year:earlier')}
        </div>
      )}
      <section aria-label={path[path.length - 1]?.name ?? '最新更新'}>
        {contentPending ? (
          <GridSkeleton />
        ) : contentError ? (
          <div className="text-center text-sm text-faint py-8">
            内容加载失败
            <button className="btn-ghost btn-sm ml-2" onClick={() => void pageQuery.refetch()}>
              重试
            </button>
          </div>
        ) : displayItems.length === 0 ? (
          <div className="text-center text-sm text-faint py-8">{effectiveYear ? '该年份暂无内容' : '该分类暂无内容'}</div>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
            {displayItems.map((item) => {
              // vodId/sourceKey 做类型兜底：个别源/旧缓存里可能是数字或缺失，
              // 直接 .startsWith 会抛错导致整张卡点不动；缺失时回退当前源
              const vodId = String(item.vodId ?? '');
              const isArt = item.kind === 'art' || vodId.startsWith('art:');
              const href = isArt
                ? undefined
                : buildWatchUrl({
                    sourceKey: item.sourceKey || source.key,
                    vodId,
                    index: 0,
                    title: item.name,
                    sourceUrl: item.sourceUrl || source.url,
                  });
              return (
                <PosterCard
                  key={`${item.sourceKey || source.key}_${vodId}`}
                  item={item}
                  href={href}
                  onClick={(e) => {
                    saveState(path, page);
                    if (isArt) {
                      e.preventDefault();
                      setArtItem(item);
                      return;
                    }
                    if (!vodId) {
                      e.preventDefault();
                      return;
                    }
                    // 不拦截原生 <a href> 跳转：iOS Safari 上 router.push 偶发静默失效，
                    // preventDefault 后点击毫无反应（极品/thzy 等自加源均有反馈）。
                    // 原生整页跳转最可靠；href 缺失时才走 onOpen 兜底。
                    if (!href) {
                      e.preventDefault();
                      onOpen({ ...item, vodId, sourceKey: item.sourceKey || source.key, sourceUrl: item.sourceUrl || source.url });
                    }
                  }}
                />
              );
            })}
          </div>
        )}
        {pageCount > 1 && <Pager page={page} pageCount={pageCount} onChange={setPage} />}
      </section>
      {artItem && <ArtReader source={source} item={artItem} onClose={() => setArtItem(null)} />}
    </div>
  );
}

/** 图文阅读视图：小说正文 / 美图图片，内容由 /api/art-detail 清洗后返回 */
function ArtReader({
  source,
  item,
  onClose,
}: {
  source: SourceConfig;
  item: SearchResultItem;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: ['art-detail', source.key, source.url, item.vodId],
    queryFn: ({ signal }) => api.artDetail(source, item.vodId, signal),
    staleTime: 300_000,
    retry: false,
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
      onClick={onClose}
    >
      <div
        className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-surface-raised shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-content" title={item.name}>
              {query.data?.title || item.name}
            </div>
            {(query.data?.typeName || item.typeName) && (
              <div className="text-xs text-faint">{query.data?.typeName || item.typeName}</div>
            )}
          </div>
          <button className="btn-ghost btn-sm shrink-0" onClick={onClose} aria-label="关闭">
            关闭
          </button>
        </div>
        <div className="overflow-y-auto px-4 py-4 text-sm leading-7 text-content">
          {query.isPending ? (
            <div className="py-10 text-center text-faint">加载中…</div>
          ) : query.isError || !query.data ? (
            <div className="py-10 text-center text-faint">
              内容加载失败
              <button className="btn-ghost btn-sm ml-2" onClick={() => void query.refetch()}>
                重试
              </button>
            </div>
          ) : query.data.html.trim() ? (
            <div
              className="[&_img]:mx-auto [&_img]:my-3 [&_img]:block [&_img]:h-auto [&_img]:max-w-full [&_img]:rounded-lg [&_p]:my-2"
              dangerouslySetInnerHTML={{ __html: query.data.html }}
            />
          ) : (
            <div className="py-10 text-center text-faint">该条目暂无正文内容</div>
          )}
        </div>
      </div>
    </div>
  );
}

function Pager({
  page,
  pageCount,
  onChange,
}: {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
}) {
  const windowPages = [page - 1, page, page + 1].filter((n) => n > 1 && n < pageCount);
  const btn = (n: number) => (
    <button
      key={n}
      aria-current={n === page ? 'page' : undefined}
      className={`page-btn px-3 py-1.5 rounded-full text-xs ${
        n === page ? 'bg-accent text-on-accent' : 'bg-chip text-muted hover:text-content hover:bg-hover'
      }`}
      onClick={() => onChange(n)}
    >
      {n}
    </button>
  );
  return (
    <nav aria-label="分页" className="flex items-center justify-end gap-1.5 mt-4">
      <button
        className="page-btn px-3 py-1.5 rounded-full text-xs bg-chip text-muted hover:text-content hover:bg-hover disabled:opacity-40 disabled:pointer-events-none"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        上一页
      </button>
      {btn(1)}
      {windowPages[0] > 2 && <span className="text-xs text-faint px-0.5">…</span>}
      {windowPages.map(btn)}
      {windowPages[windowPages.length - 1] < pageCount - 1 && (
        <span className="text-xs text-faint px-0.5">…</span>
      )}
      {btn(pageCount)}
      <button
        className="page-btn px-3 py-1.5 rounded-full text-xs bg-chip text-muted hover:text-content hover:bg-hover disabled:opacity-40 disabled:pointer-events-none"
        disabled={page >= pageCount}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </button>
    </nav>
  );
}

/** 与豆瓣推荐 DoubanCard 同款的竖版海报卡：角标放更新备注，标题下方一行类型/年份 */
function PosterCard({
  item,
  href,
  onClick,
}: {
  item: SearchResultItem;
  href?: string;
  onClick: (e: MouseEvent) => void;
}) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  const badge = compactRemarks(item.remarks);
  const sub = [item.typeName, item.year].filter(Boolean).join(' · ');

  return (
    <a
      href={href}
      className="card block cursor-pointer hover:scale-[1.03] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      onClick={onClick}
    >
      <div className="relative aspect-[2/3] bg-chip [&_img]:pointer-events-none">
        {item.pic && !imgFailed ? (
          <SmartImage
            url={item.pic}
            // 首页封面代理优先：部分采集站图床（如滴滴 pic.dipiccdn.cc）在用户网络下直连被墙/超时，
            // 直连优先时降级链迟迟不触发或全部失败只剩占位图；经本站代理转发可达，失败再回退直连。
            // 用户显式设置的自定义模板仍尊重。
            mode={imageProxyMode === 'custom' && customImageProxy ? 'custom' : 'proxy'}
            customProxy={customImageProxy}
            alt={item.name}
            className="w-full h-full object-cover"
            onExhausted={() => setImgFailed(true)}
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center bg-chip">
            <svg className="w-8 h-8 text-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 4v16m10-16v16M3 6a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1H4a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm8 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6zm4 0a1 1 0 011-1h1a1 1 0 011 1v12a1 1 0 01-1 1h-1a1 1 0 01-1-1V6z" />
            </svg>
          </div>
        )}
        {badge && (
          <span className="absolute top-1.5 right-1.5 tag bg-black/70 text-accent font-medium">
            {badge}
          </span>
        )}
      </div>
      <div className="p-2">
        <div className="text-xs font-medium text-content truncate" title={item.name}>
          {item.name}
        </div>
        {sub && <div className="text-[11px] text-faint truncate mt-0.5">{sub}</div>}
      </div>
    </a>
  );
}

/** 与豆瓣推荐区一致的网格骨架屏 */
function GridSkeleton() {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
      {Array.from({ length: 16 }).map((_, i) => (
        <div key={i}>
          <div className="aspect-[2/3] rounded-lg bg-chip animate-pulse" />
          <div className="h-3 mt-2 rounded bg-chip animate-pulse" />
        </div>
      ))}
    </div>
  );
}
