'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { compactRemarks } from '@/lib/remarks';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { SmartImage } from './smart-image';
import { EmptyState } from './states';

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
  const [activeTitle, setActiveTitle] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  // 切换所选源后回到默认标签（最新更新）第 1 页
  useEffect(() => {
    setActiveTitle(null);
    setPage(1);
  }, [source.key, source.url]);
  const query = useQuery({
    queryKey: ['source-home', source.key, source.url, yellowFilter],
    queryFn: ({ signal }) => api.home(source, yellowFilter, signal),
    staleTime: 300_000,
    retry: false,
  });

  const sections = query.data?.sections ?? [];
  const active = sections.find((s) => s.title === activeTitle) ?? sections[0];
  // 翻页只取当前标签一页；第 1 页用首屏数据不重复请求
  const pageQuery = useQuery({
    queryKey: ['source-home-page', source.key, source.url, yellowFilter, active?.key, page],
    queryFn: ({ signal }) => api.home(source, yellowFilter, signal, active?.key, page),
    enabled: page > 1 && Boolean(active?.key),
    staleTime: 300_000,
    retry: false,
  });
  const pagedSection = page > 1 ? pageQuery.data?.sections[0] : undefined;
  const displayItems = page === 1 ? (active?.items ?? []) : (pagedSection?.items ?? []);
  const pageCount = pagedSection?.pageCount ?? active?.pageCount ?? 1;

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
  if (query.data.sections.every((s) => s.items.length === 0)) {
    return <>{fallback}</>;
  }

  return (
    <div className="mb-10">
      <div className="flex flex-wrap items-center gap-1.5 mb-4" role="tablist" aria-label="源站内容分类">
        {sections.map((section) => (
          <button
            key={section.title}
            role="tab"
            aria-selected={section.title === active?.title}
            className={`px-2.5 py-1 rounded-full text-xs transition-colors ${
              section.title === active?.title
                ? 'bg-accent text-on-accent'
                : 'bg-chip text-muted hover:text-content hover:bg-hover'
            }`}
            onClick={() => { setActiveTitle(section.title); setPage(1); }}
          >
            {section.title}
          </button>
        ))}
        <span className="ml-1 text-xs text-faint">{source.name}</span>
      </div>
      {active && (
        <section aria-label={active.title}>
          {page > 1 && pageQuery.isPending ? (
            <GridSkeleton />
          ) : page > 1 && pageQuery.isError ? (
            <div className="text-center text-sm text-faint py-8">
              第 {page} 页加载失败
              <button className="btn-ghost btn-sm ml-2" onClick={() => void pageQuery.refetch()}>
                重试
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
              {displayItems.map((item) => (
                <PosterCard key={`${item.sourceKey}_${item.vodId}`} item={item} onClick={() => onOpen(item)} />
              ))}
            </div>
          )}
          {pageCount > 1 && (
            <Pager page={page} pageCount={pageCount} onChange={setPage} />
          )}
        </section>
      )}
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
      className={`px-2.5 py-1 rounded-full text-xs transition-colors ${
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
        className="px-2.5 py-1 rounded-full text-xs bg-chip text-muted hover:text-content hover:bg-hover transition-colors disabled:opacity-40 disabled:pointer-events-none"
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
        className="px-2.5 py-1 rounded-full text-xs bg-chip text-muted hover:text-content hover:bg-hover transition-colors disabled:opacity-40 disabled:pointer-events-none"
        disabled={page >= pageCount}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </button>
    </nav>
  );
}

/** 与豆瓣推荐 DoubanCard 同款的竖版海报卡：角标放更新备注，标题下方一行类型/年份 */
function PosterCard({ item, onClick }: { item: SearchResultItem; onClick: () => void }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  const badge = compactRemarks(item.remarks);
  const sub = [item.typeName, item.year].filter(Boolean).join(' · ');

  return (
    <div
      className="card cursor-pointer hover:scale-[1.03] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onClick();
        }
      }}
    >
      <div className="relative aspect-[2/3] bg-chip">
        {item.pic && !imgFailed ? (
          <SmartImage
            url={item.pic}
            mode={imageProxyMode}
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
    </div>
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
