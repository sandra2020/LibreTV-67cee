'use client';

import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/client-api';
import { useAppStore } from '@/lib/store';
import type { SearchResultItem, SourceConfig } from '@/lib/types';
import { VideoCard } from './video-card';
import { EmptyState } from './states';

/**
 * 首页动态内容：按当前所选采集站接口展示最新更新与分类分区。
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
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="card flex h-28 overflow-hidden">
              <div className="w-[105px] sm:w-[120px] shrink-0 bg-chip animate-pulse" />
              <div className="flex-1 p-2.5 space-y-2">
                <div className="h-4 w-3/4 rounded bg-chip animate-pulse" />
                <div className="h-3 w-1/2 rounded bg-chip animate-pulse" />
                <div className="h-3 w-full rounded bg-chip animate-pulse" />
              </div>
            </div>
          ))}
        </div>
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
          <h2 className="text-base font-semibold text-content mb-3">
            {section.title}
            <span className="ml-2 text-xs font-normal text-faint">{source.name}</span>
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-start">
            {section.items.map((item) => (
              <VideoCard key={`${item.sourceKey}_${item.vodId}`} item={item} onClick={() => onOpen(item)} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
