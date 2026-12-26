'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import { compactRemarks } from '@/lib/remarks';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { SmartImage } from './smart-image';
import { EmptyState } from './states';

/**
 * 首页动态内容：按当前所选采集站接口展示最新更新与分类分区。
 * 展示样式与豆瓣推荐区一致：竖版海报网格（3/4/6/8 列）、右上角角标、标题在海报下方。
 * 切换所选源后 queryKey 变化自动刷新；单源失败只在本区给空状态+重试，不影响整页。
 */
export function SourceHome({
  source,
  onOpen,
}: {
  source: SourceConfig;
  onOpen: (item: SearchResultItem) => void;
}) {
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const query = useQuery({
    queryKey: ['source-home', source.key, source.url, yellowFilter],
    queryFn: ({ signal }) => api.home(source, yellowFilter, signal),
    staleTime: 300_000,
    retry: false,
  });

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
      </section>
    );
  }

  return (
    <div className="mb-10">
      {query.data.sections.map((section) => (
        <section key={section.title} aria-label={section.title} className="mb-8">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-semibold text-content">
              {section.title}
              <span className="ml-2 text-xs font-normal text-faint">{source.name}</span>
            </h2>
          </div>
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
            {section.items.map((item) => (
              <PosterCard key={`${item.sourceKey}_${item.vodId}`} item={item} onClick={() => onOpen(item)} />
            ))}
          </div>
        </section>
      ))}
    </div>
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
