'use client';

import { useMemo, useState } from 'react';
import { allMusicSources, normalizeMusicUrl, useAppStore } from '@/lib/store';
import type { MusicSourceConfig, MusicSourceType } from '@/lib/types';
import { useToast } from './toast';
import { SectionTitle } from './settings-shared';
import { EmptyState } from './states';
import { Icon } from './icon';
import { hostnameOf, validateSourceUrl, cn } from '@/lib/utils';

/**
 * 音乐源管理（嵌入设置抽屉「源管理 → 音乐源」）：
 * 订阅预置源只读展示，用户自加源存 localStorage 可增删改；
 * 与预置同 URL 的自加源去重隐藏（数据保留，订阅去掉该源后自动回来）。
 * 单选：选中的源供 /music 页面搜索与播放。
 */
export function MusicSourceManager() {
  const musicEnvSources = useAppStore((s) => s.musicEnvSources);
  const customMusicSources = useAppStore((s) => s.customMusicSources);
  const selectedMusicSourceKey = useAppStore((s) => s.selectedMusicSourceKey);
  const { toast } = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const rows = useMemo(
    () => allMusicSources({ musicEnvSources, customMusicSources }),
    [musicEnvSources, customMusicSources]
  );
  const presetKeys = useMemo(() => new Set(musicEnvSources.map((s) => s.key)), [musicEnvSources]);
  // 未选/选中源已不存在时默认第一个（与 /music 页一致）
  const effectiveKey = rows.some((r) => r.key === selectedMusicSourceKey)
    ? selectedMusicSourceKey
    : rows[0]?.key;
  const editingSource = editing ? customMusicSources.find((s) => s.key === editing) : undefined;
  const hiddenDupes = customMusicSources.filter((s) =>
    musicEnvSources.some((p) => normalizeMusicUrl(p.url) === normalizeMusicUrl(s.url))
  ).length;

  return (
    <section>
      <SectionTitle
        title="音乐源"
        hint={
          rows.length === 0
            ? 'Meting / GDStudio / 洛雪音源 · /music 页面播放'
            : `共 ${rows.length} 个${hiddenDupes > 0 ? `（${hiddenDupes} 个自加源与预置同地址已隐藏）` : ''}`
        }
        extra={
          <button className="btn-primary btn-sm" onClick={() => setAdding(true)}>
            <Icon name="plus" className="w-3.5 h-3.5" />
            添加音乐源
          </button>
        }
      />

      <MusicSourceForm
        visible={adding || editingSource !== undefined}
        initial={editingSource}
        onCancel={() => {
          setAdding(false);
          setEditing(null);
        }}
        onSubmit={(data) => {
          if (editing) {
            useAppStore.getState().updateMusicSource(editing, data);
            toast('音乐源已更新', 'success');
          } else {
            useAppStore.getState().addMusicSource(data);
            toast(`已添加并切换到「${data.name}」`, 'success');
          }
          setAdding(false);
          setEditing(null);
        }}
      />

      {rows.length === 0 && !adding ? (
        <EmptyState
          icon="link"
          title="还没有音乐源"
          description="添加 Meting/GDStudio 接口基址，或洛雪音源脚本地址（.js），即可在「音乐」页搜索播放；部署者也可通过订阅 JSON 的 musicSources 预置。"
          action={
            <button className="btn-primary btn-sm" onClick={() => setAdding(true)}>
              添加第一个音乐源
            </button>
          }
        />
      ) : (
        <ul className="space-y-2">
          {rows.map((row) => {
            const preset = presetKeys.has(row.key);
            const selected = row.key === effectiveKey;
            return (
              <li
                key={row.key}
                className={cn(
                  'bg-card rounded-lg p-3 transition-colors hover:bg-hover/50',
                  !selected && 'opacity-70'
                )}
              >
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="music-source"
                    className="h-4 w-4 accent-accent shrink-0"
                    checked={selected}
                    onChange={() => useAppStore.getState().setSelectedMusicSource(row.key)}
                    aria-label={`使用 ${row.name}`}
                    title={selected ? '当前音乐源' : '切换为当前音乐源'}
                  />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-content truncate">
                      {row.name}
                      {preset && (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-chip text-faint align-middle">
                          部署者预置
                        </span>
                      )}
                      <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent align-middle">
                        {row.type === 'meting' ? 'Meting' : row.type === 'lx' ? '洛雪' : 'GDStudio'}
                      </span>
                    </div>
                    <div className="text-[11px] text-faint truncate" title={row.url}>
                      {row.url}
                      {row.server && row.server !== 'netease' ? ` · ${row.server}` : ''}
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
                          useAppStore.getState().removeMusicSource(row.key);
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
        Meting 源填基址，搜索走网易云；GDStudio 源填 api.php 基址。
        洛雪源填音源脚本地址（.js，如聚合源 juhe.js），脚本在浏览器沙箱运行取链，
        网络请求经服务端代理且只放行脚本声明的域名；平台选 wy（网易）或 kw（酷我）搜索，
        播放由脚本按平台取链。订阅 JSON 的 musicSources 里 type 填 &quot;lx&quot;、server 填平台即可预置。
      </p>
    </section>
  );
}

function MusicSourceForm({
  visible,
  initial,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  initial?: MusicSourceConfig;
  onCancel: () => void;
  onSubmit: (data: Omit<MusicSourceConfig, 'key'>) => void;
}) {
  const { toast } = useToast();
  // 表单以 initial 的 key 重新挂载，避免编辑切换时残留上一个源的值
  if (!visible) return null;
  return (
    <MusicSourceFormInner
      key={initial?.key ?? 'new'}
      initial={initial}
      onCancel={onCancel}
      onSubmit={onSubmit}
      toast={toast}
    />
  );
}

function MusicSourceFormInner({
  initial,
  onCancel,
  onSubmit,
  toast,
}: {
  initial?: MusicSourceConfig;
  onCancel: () => void;
  onSubmit: (data: Omit<MusicSourceConfig, 'key'>) => void;
  toast: ReturnType<typeof useToast>['toast'];
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [type, setType] = useState<MusicSourceType>(initial?.type ?? 'meting');
  const [server, setServer] = useState(initial?.server ?? '');

  const submit = () => {
    const trimmedUrl = url.trim();
    if (!validateSourceUrl(trimmedUrl)) {
      toast('地址必须以 http:// 或 https:// 开头', 'error');
      return;
    }
    onSubmit({
      name: name.trim() || hostnameOf(trimmedUrl),
      url: trimmedUrl,
      type,
      server: server.trim() || (type === 'lx' ? 'wy' : undefined),
    });
  };

  return (
    <div className="bg-card rounded-lg p-3 mb-3 space-y-2">
      <input
        className="input w-full"
        aria-label="音乐源名称"
        placeholder="名称（如 Meting 网易云）"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <input
        className="input w-full"
        aria-label="音乐源地址"
        placeholder={
          type === 'meting'
            ? 'Meting 基址，如 https://api.injahow.cn/meting/'
            : type === 'lx'
              ? '洛雪音源脚本地址，如 https://…/juhe.js'
              : 'GDStudio 基址，如 https://music-api.gdstudio.xyz/api.php'
        }
        value={url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <div className="flex gap-2">
        <select
          className="input flex-1"
          aria-label="音乐源类型"
          value={type}
          onChange={(e) => setType(e.target.value as MusicSourceType)}
        >
          <option value="meting">Meting</option>
          <option value="gdstudio">GDStudio</option>
          <option value="lx">洛雪音源</option>
        </select>
        {type === 'lx' ? (
          <select
            className="input flex-1"
            aria-label="洛雪平台"
            value={server || 'wy'}
            onChange={(e) => setServer(e.target.value)}
          >
            <option value="wy">网易 wy</option>
            <option value="kw">酷我 kw</option>
            <option value="kg">酷狗 kg（暂无搜索）</option>
            <option value="tx">QQ tx（暂无搜索）</option>
            <option value="mg">咪咕 mg（暂无搜索）</option>
          </select>
        ) : (
          <input
            className="input flex-1"
            aria-label="平台 server"
            placeholder="平台（默认 netease）"
            value={server}
            onChange={(e) => setServer(e.target.value)}
          />
        )}
      </div>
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
