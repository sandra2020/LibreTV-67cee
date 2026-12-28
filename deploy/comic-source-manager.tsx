'use client';

import { useMemo, useState } from 'react';
import { allComicCollections, normalizeMusicUrl, useAppStore } from '@/lib/store';
import type { BookCollectionConfig } from '@/lib/types';
import { useToast } from './toast';
import { SectionTitle } from './settings-shared';
import { EmptyState } from './states';
import { Icon } from './icon';
import { hostnameOf, validateSourceUrl, cn } from '@/lib/utils';

/**
 * 漫画源合集管理（嵌入设置抽屉「源管理 → 漫画源」）：
 * 合集是 Legado 格式漫画源 JSON 数组的地址，订阅预置只读展示，
 * 用户自加存 localStorage 可增删改；合集展开的单个漫画源在 /comic 页选择。
 */
export function ComicSourceManager() {
  const comicEnvCollections = useAppStore((s) => s.comicEnvCollections);
  const customComicCollections = useAppStore((s) => s.customComicCollections);
  const { toast } = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const rows = useMemo(
    () => allComicCollections({ comicEnvCollections, customComicCollections }),
    [comicEnvCollections, customComicCollections]
  );
  const presetKeys = useMemo(
    () => new Set(comicEnvCollections.map((s) => s.key)),
    [comicEnvCollections]
  );
  const editingSource = editing
    ? customComicCollections.find((s) => s.key === editing)
    : undefined;
  const hiddenDupes = customComicCollections.filter((s) =>
    comicEnvCollections.some((p) => normalizeMusicUrl(p.url) === normalizeMusicUrl(s.url))
  ).length;

  return (
    <section>
      <SectionTitle
        title="漫画源合集"
        hint={
          rows.length === 0
            ? 'Legado 漫画源 JSON 地址 · /comic 页面阅读'
            : `共 ${rows.length} 个合集${hiddenDupes > 0 ? `（${hiddenDupes} 个自加合集与预置同地址已隐藏）` : ''}`
        }
        extra={
          <button className="btn-primary btn-sm" onClick={() => setAdding(true)}>
            <Icon name="plus" className="w-3.5 h-3.5" />
            添加合集
          </button>
        }
      />

      <BookCollectionForm
        visible={adding || editingSource !== undefined}
        initial={editingSource}
        onCancel={() => {
          setAdding(false);
          setEditing(null);
        }}
        onSubmit={(data) => {
          if (editing) {
            useAppStore.getState().updateComicCollection(editing, data);
            toast('漫画源合集已更新', 'success');
          } else {
            useAppStore.getState().addComicCollection(data);
            toast(`已添加合集「${data.name}」`, 'success');
          }
          setAdding(false);
          setEditing(null);
        }}
      />

      {rows.length === 0 && !adding ? (
        <EmptyState
          icon="link"
          title="还没有漫画源合集"
          description="添加一个 Legado 漫画源合集 JSON 地址即可在「漫画」页搜索阅读；部署者也可通过订阅 JSON 的 comicSources 预置。"
          action={
            <button className="btn-primary btn-sm" onClick={() => setAdding(true)}>
              添加第一个合集
            </button>
          }
        />
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => {
            const preset = presetKeys.has(row.key);
            return (
              <li key={row.key} className={cn('bg-card rounded-lg p-3 hover:bg-hover/50')}>
                <div className="flex items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-content truncate">
                      {row.name}
                      {preset && (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-chip text-faint align-middle">
                          部署者预置
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-faint truncate" title={row.url}>
                      {row.url}
                    </div>
                  </div>
                  {!preset && (
                    <>
                      <button
                        className="btn-ghost btn-sm shrink-0"
                        onClick={() => setEditing(row.key)}
                        aria-label={`编辑 ${row.name}`}
                      >
                        <Icon name="edit" className="w-3.5 h-3.5" />
                      </button>
                      <button
                        className="btn-ghost btn-sm shrink-0"
                        onClick={() => {
                          useAppStore.getState().removeComicCollection(row.key);
                          if (editing === row.key) setEditing(null);
                          toast(`已移除「${row.name}」`, 'info');
                        }}
                        aria-label={`删除 ${row.name}`}
                      >
                        <Icon name="trash" className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <p className="mt-3 text-[11px] leading-relaxed text-faint">
        合集地址指向 Legado（阅读 App）漫画源 JSON 数组，如
        https://cdn.jsdelivr.net/gh/chaogei/fqnovel-booksource@main/BookSource_chaogei.json。
        服务端解析规则抓取搜索/目录/章节图片（只展开漫画源），支持常见规则子集（class/tag/id/text
        选择器与正则替换），带 JS 脚本的源字段会跳过。
      </p>
    </section>
  );
}

function BookCollectionForm({
  visible,
  initial,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  initial?: BookCollectionConfig;
  onCancel: () => void;
  onSubmit: (data: Omit<BookCollectionConfig, 'key'>) => void;
}) {
  const { toast } = useToast();
  if (!visible) return null;
  return (
    <BookCollectionFormInner
      key={initial?.key ?? 'new'}
      initial={initial}
      onCancel={onCancel}
      onSubmit={onSubmit}
      toast={toast}
    />
  );
}

function BookCollectionFormInner({
  initial,
  onCancel,
  onSubmit,
  toast,
}: {
  initial?: BookCollectionConfig;
  onCancel: () => void;
  onSubmit: (data: Omit<BookCollectionConfig, 'key'>) => void;
  toast: ReturnType<typeof useToast>['toast'];
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');

  const submit = () => {
    const trimmedUrl = url.trim();
    if (!validateSourceUrl(trimmedUrl)) {
      toast('地址必须以 http:// 或 https:// 开头', 'error');
      return;
    }
    onSubmit({ name: name.trim() || hostnameOf(trimmedUrl), url: trimmedUrl });
  };

  return (
    <div className="bg-card rounded-lg p-3 mb-3 space-y-2">
      <input
        className="input w-full"
        aria-label="合集名称"
        placeholder="名称（如 精选漫画源）"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="input w-full"
        aria-label="合集地址"
        placeholder="Legado 漫画源合集 JSON 地址"
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <div className="flex justify-end gap-2">
        <button className="btn-ghost btn-sm" onClick={onCancel}>
          取消
        </button>
        <button className="btn-primary btn-sm" onClick={submit}>
          {initial ? '保存' : '添加'}
        </button>
      </div>
    </div>
  );
}
