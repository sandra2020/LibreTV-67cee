'use client';

import { useMemo, useState } from 'react';
import { allBookCollections, normalizeMusicUrl, useAppStore } from '@/lib/store';
import type { BookCollectionConfig } from '@/lib/types';
import { useToast } from './toast';
import { SectionTitle } from './settings-shared';
import { EmptyState } from './states';
import { Icon } from './icon';
import { hostnameOf, validateSourceUrl, cn } from '@/lib/utils';

/**
 * 书源合集管理（嵌入设置抽屉「源管理 → 书源」）：
 * 合集是 Legado 格式书源 JSON 数组的地址，订阅预置只读展示，
 * 用户自加存 localStorage 可增删改；合集展开的单个书源在 /novel 页选择。
 */
export function BookSourceManager() {
  const bookEnvCollections = useAppStore((s) => s.bookEnvCollections);
  const customBookCollections = useAppStore((s) => s.customBookCollections);
  const { toast } = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const rows = useMemo(
    () => allBookCollections({ bookEnvCollections, customBookCollections }),
    [bookEnvCollections, customBookCollections]
  );
  const presetKeys = useMemo(
    () => new Set(bookEnvCollections.map((s) => s.key)),
    [bookEnvCollections]
  );
  const editingSource = editing
    ? customBookCollections.find((s) => s.key === editing)
    : undefined;
  const hiddenDupes = customBookCollections.filter((s) =>
    bookEnvCollections.some((p) => normalizeMusicUrl(p.url) === normalizeMusicUrl(s.url))
  ).length;

  return (
    <section>
      <SectionTitle
        title="书源合集"
        hint={
          rows.length === 0
            ? 'Legado 书源 JSON 地址 · /novel 页面阅读'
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
            useAppStore.getState().updateBookCollection(editing, data);
            toast('书源合集已更新', 'success');
          } else {
            useAppStore.getState().addBookCollection(data);
            toast(`已添加合集「${data.name}」`, 'success');
          }
          setAdding(false);
          setEditing(null);
        }}
      />

      {rows.length === 0 && !adding ? (
        <EmptyState
          icon="link"
          title="还没有书源合集"
          description="添加一个 Legado 书源合集 JSON 地址即可在「小说」页搜索阅读；部署者也可通过订阅 JSON 的 bookSources 预置。"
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
                          useAppStore.getState().removeBookCollection(row.key);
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
        合集地址指向 Legado（阅读 App）书源 JSON 数组，如
        https://raw.githubusercontent.com/feyakit/idj-booksource/main/curated.json。
        服务端解析规则抓取搜索/目录/正文，支持常见规则子集（class/tag/id/text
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
        placeholder="名称（如 精选书源）"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="input w-full"
        aria-label="合集地址"
        placeholder="Legado 书源合集 JSON 地址"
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
