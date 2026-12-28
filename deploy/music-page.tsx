'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
import { Spinner } from '@/components/states';
import { useToast } from '@/components/toast';
import { api } from '@/lib/client-api';
import { allMusicSources, useAppStore } from '@/lib/store';
import type { MusicSong, MusicSourceConfig } from '@/lib/types';
import { cn } from '@/lib/utils';

/**
 * 音乐页：搜索（meting 源走网易云 cloudsearch，gdstudio 源走其 search）、
 * 列表点播、底部播放器（播放/暂停/进度/音量/上一首/下一首）、LRC 歌词高亮。
 * 音乐源在设置 → 源管理 → 音乐源增删，这里可切换当前源。
 */

interface LrcLine {
  time: number;
  text: string;
}

function parseLrc(raw: string): LrcLine[] {
  const lines: LrcLine[] = [];
  for (const row of raw.split(/\r?\n/)) {
    const tags = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (tags.length === 0) continue;
    const text = row.replace(/\[\d+:\d+(?:\.\d+)?\]/g, '').trim();
    if (!text) continue;
    for (const m of tags) {
      lines.push({ time: Number(m[1]) * 60 + Number(m[2]), text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function MusicPage() {
  const musicEnvSources = useAppStore((s) => s.musicEnvSources);
  const customMusicSources = useAppStore((s) => s.customMusicSources);
  const selectedMusicSourceKey = useAppStore((s) => s.selectedMusicSourceKey);
  const { toast } = useToast();

  const sources = useMemo(
    () => allMusicSources({ musicEnvSources, customMusicSources }),
    [musicEnvSources, customMusicSources]
  );
  const source: MusicSourceConfig | undefined =
    sources.find((s) => s.key === selectedMusicSourceKey) ?? sources[0];

  const [query, setQuery] = useState('');
  const [songs, setSongs] = useState<MusicSong[]>([]);
  /** 当前列表实际使用的源（切换源后旧列表仍按原源取播放地址/歌词） */
  const [songsSource, setSongsSource] = useState<MusicSourceConfig | null>(null);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState('');

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [loadingSong, setLoadingSong] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [lrcLines, setLrcLines] = useState<LrcLine[]>([]);
  const playTokenRef = useRef(0);
  const candidatesRef = useRef<string[]>([]);
  const candidateIdxRef = useRef(0);
  const lrcBoxRef = useRef<HTMLDivElement | null>(null);

  const currentSong = currentIndex >= 0 ? songs[currentIndex] : undefined;

  const search = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q) return;
      if (!source) {
        toast('还没有音乐源，请先到设置 → 音乐源添加', 'warning');
        return;
      }
      setSearching(true);
      setError('');
      try {
        const res = await api.musicSearch(q, source);
        setSongs(res.list);
        setSongsSource(source);
        setSearched(true);
        setCurrentIndex(-1);
        setLrcLines([]);
      } catch (err) {
        setError(err instanceof Error ? err.message : '搜索失败');
        setSongs([]);
        setSearched(true);
      } finally {
        setSearching(false);
      }
    },
    [source, toast]
  );

  const playAt = useCallback(
    async (index: number) => {
      const song = songs[index];
      const src = songsSource ?? source;
      if (!song || !src) return;
      const token = ++playTokenRef.current;
      setCurrentIndex(index);
      setLoadingSong(true);
      setLrcLines([]);
      setCurrentTime(0);
      setDuration(song.duration ?? 0);
      try {
        const { url } = await api.musicUrl(song, src);
        if (token !== playTokenRef.current) return;
        const audio = audioRef.current;
        if (!audio) return;
        // 播放候选链：LX 多返回 http 直链（如酷我 CDN），https 站点被混合内容拦截。
        // 实测酷我 CDN 同路径 https 可用，故先 https 直连（不经代理、支持 Range），
        // 失败再本站代理（https/http 各一次），任一成功即播。
        // FLAC 等格式 iOS Safari 直接 NotSupportedError，候选链只放 mp3/m4a/aac
        if (/\.(flac|ape|wav|ogg|oga|opus|wma)(\?|#|$)/i.test(url)) {
          throw new Error('该源返回 FLAC 等 iOS 不可播格式，试试下一首');
        }
        const httpsUrl = url.replace(/^http:\/\//, 'https://');
        const proxy = (u: string) => `/api/music?action=stream&url=${encodeURIComponent(u)}`;
        candidatesRef.current = [...new Set([httpsUrl, proxy(httpsUrl), proxy(url)])];
        candidateIdxRef.current = 0;
        audio.volume = volume;
        let lastErr: unknown = null;
        let played = false;
        while (candidateIdxRef.current < candidatesRef.current.length) {
          audio.src = candidatesRef.current[candidateIdxRef.current];
          try {
            // iOS 上 src 失效时 play() 可能长时间不 reject，加超时切下一候选
            await Promise.race([
              audio.play(),
              new Promise((_, reject) =>
                setTimeout(() => reject(new Error('音频加载超时')), 12000)
              ),
            ]);
            played = true;
            break;
          } catch (playErr) {
            lastErr = playErr;
            candidateIdxRef.current += 1;
            if (token !== playTokenRef.current) return;
          }
        }
        if (!played) throw lastErr instanceof Error ? lastErr : new Error('音频加载失败');
        // 歌词异步补，不阻塞播放；失败静默（无歌词）
        api
          .musicLrc(song, src)
          .then((text) => {
            if (token === playTokenRef.current) setLrcLines(parseLrc(text));
          })
          .catch(() => {});
      } catch (err) {
        if (token === playTokenRef.current) {
          toast(err instanceof Error ? err.message : '播放失败', 'error');
          setPlaying(false);
        }
      } finally {
        if (token === playTokenRef.current) setLoadingSong(false);
      }
    },
    [songs, songsSource, source, volume, toast]
  );

  const step = useCallback(
    (dir: 1 | -1) => {
      if (songs.length === 0) return;
      const next =
        currentIndex < 0 ? 0 : (currentIndex + dir + songs.length) % songs.length;
      void playAt(next);
    },
    [songs.length, currentIndex, playAt]
  );

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !currentSong) return;
    if (audio.paused) void audio.play().catch(() => {});
    else audio.pause();
  };

  const activeLine = useMemo(() => {
    let idx = -1;
    for (let i = 0; i < lrcLines.length; i++) {
      if (lrcLines[i].time <= currentTime) idx = i;
      else break;
    }
    return idx;
  }, [lrcLines, currentTime]);

  // 当前歌词行滚动到歌词框中部（只滚容器，不滚整页）
  useEffect(() => {
    const box = lrcBoxRef.current;
    if (!box || activeLine < 0) return;
    const el = box.children[activeLine] as HTMLElement | undefined;
    if (el) box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.clientHeight / 2, behavior: 'smooth' });
  }, [activeLine]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-6 pb-56">
        <h1 className="text-xl font-bold text-content mb-1">音乐</h1>
        <p className="text-sm text-muted mb-4">
          搜索歌曲点播，歌词同步高亮。音乐源可在设置 → 源管理 → 音乐源增删。
        </p>

        <form
          className="flex flex-wrap gap-2 mb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void search(query);
          }}
        >
          <input
            className="input flex-1 min-w-[180px]"
            aria-label="搜索歌曲"
            placeholder="搜索歌曲 / 歌手..."
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="input w-auto"
            aria-label="音乐源"
            value={source?.key ?? ''}
            onChange={(e) => useAppStore.getState().setSelectedMusicSource(e.target.value)}
          >
            {sources.length === 0 && <option value="">无音乐源</option>}
            {sources.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name}
              </option>
            ))}
          </select>
          <button type="submit" className="btn-primary" disabled={searching}>
            {searching ? '搜索中...' : '搜索'}
          </button>
        </form>

        {error && (
          <div className="rounded-lg bg-card p-4 text-sm text-muted mb-4">
            搜索失败：{error}
            <span className="block text-xs text-faint mt-1">
              可换个关键词，或到设置 → 音乐源切换/添加其他源再试。
            </span>
          </div>
        )}

        {searching ? (
          <div className="flex justify-center py-16">
            <Spinner size="lg" />
          </div>
        ) : songs.length > 0 ? (
          <ul className="space-y-1.5">
            {songs.map((song, i) => {
              const active = i === currentIndex;
              return (
                <li key={`${song.id}-${i}`}>
                  <button
                    type="button"
                    onClick={() => void playAt(i)}
                    className={cn(
                      'w-full flex items-center gap-3 rounded-lg p-2.5 text-left transition-colors',
                      active ? 'bg-accent/10' : 'bg-card hover:bg-hover/60'
                    )}
                  >
                    {song.pic ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={song.pic}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-11 h-11 rounded-md object-cover shrink-0 bg-chip"
                      />
                    ) : (
                      <span className="w-11 h-11 rounded-md bg-chip shrink-0 flex items-center justify-center text-faint text-sm">
                        ♪
                      </span>
                    )}
                    <span className="flex-1 min-w-0">
                      <span
                        className={cn(
                          'block text-sm font-medium truncate',
                          active ? 'text-accent' : 'text-content'
                        )}
                      >
                        {song.name}
                        {active && (loadingSong ? ' · 加载中...' : playing ? ' · 播放中' : ' · 已暂停')}
                      </span>
                      <span className="block text-xs text-muted truncate">
                        {song.artist}
                        {song.album ? ` · ${song.album}` : ''}
                      </span>
                    </span>
                    {song.duration ? (
                      <span className="text-xs text-faint tabular-nums shrink-0">
                        {fmtTime(song.duration)}
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : searched && !error ? (
          <p className="text-sm text-muted py-10 text-center">没有搜到，换个关键词试试。</p>
        ) : (
          <p className="text-sm text-muted py-10 text-center">
            输入歌名或歌手开始搜索{source ? `（当前源：${source.name}）` : ''}。
          </p>
        )}

      </main>
      <SiteFooter />

      {/* 底部播放器 */}
      <div className="fixed bottom-0 inset-x-0 z-40 header-glass border-t border-line/60 pb-[env(safe-area-inset-bottom)]">
        <div className="max-w-4xl mx-auto px-4 py-2.5 flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            className="btn-ghost shrink-0 w-10 h-10 !rounded-full flex items-center justify-center"
            onClick={() => step(-1)}
            disabled={songs.length === 0}
            aria-label="上一首"
            title="上一首"
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"/></svg>
          </button>
          <button
            type="button"
            className="btn-primary shrink-0 w-11 h-11 !rounded-full flex items-center justify-center"
            onClick={togglePlay}
            disabled={!currentSong}
            aria-label={playing ? '暂停' : '播放'}
            title={playing ? '暂停' : '播放'}
          >
            {loadingSong ? (
              <svg viewBox="0 0 24 24" className="w-5 h-5 animate-spin" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" strokeLinecap="round"/></svg>
            ) : playing ? (
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>
            ) : (
              <svg viewBox="0 0 24 24" className="w-5 h-5 translate-x-[1px]" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
            )}
          </button>
          <button
            type="button"
            className="btn-ghost shrink-0 w-10 h-10 !rounded-full flex items-center justify-center"
            onClick={() => step(1)}
            disabled={songs.length === 0}
            aria-label="下一首"
            title="下一首"
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg>
          </button>
          <div className="flex-1 min-w-0">
            {currentSong && (
              lrcLines.length > 0 ? (
                <div ref={lrcBoxRef} className="relative h-[54px] overflow-y-auto mb-1 text-center [mask-image:linear-gradient(to_bottom,transparent,black_25%,black_75%,transparent)]">
                  {lrcLines.map((line, i) => (
                    <p key={`${line.time}-${i}`} className={cn('text-[13px] leading-[18px] transition-colors truncate', i === activeLine ? 'text-accent font-semibold' : 'text-muted/70')}>
                      {line.text}
                    </p>
                  ))}
                </div>
              ) : (
                <div className="h-[54px] mb-1 flex items-center justify-center text-xs text-faint">{loadingSong ? '加载中...' : '暂无歌词'}</div>
              )
            )}
            <div className="text-xs text-content truncate">
              {currentSong ? `${currentSong.name} · ${currentSong.artist}` : '未选择歌曲'}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-faint tabular-nums">{fmtTime(currentTime)}</span>
              <input
                type="range"
                className="flex-1 accent-accent"
                aria-label="播放进度"
                min={0}
                max={duration > 0 ? duration : 0}
                step={0.1}
                value={Math.min(currentTime, duration || currentTime)}
                disabled={!currentSong || duration <= 0}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setCurrentTime(v);
                  if (audioRef.current) audioRef.current.currentTime = v;
                }}
              />
              <span className="text-[11px] text-faint tabular-nums">{fmtTime(duration)}</span>
            </div>
          </div>
          <input
            type="range"
            className="w-20 accent-accent hidden sm:block shrink-0"
            aria-label="音量"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVolume(v);
              if (audioRef.current) audioRef.current.volume = v;
            }}
          />
        </div>
      </div>

      <audio
        ref={audioRef}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration);
        }}
        onEnded={() => step(1)}
        onError={() => {
          const audio = audioRef.current;
          // play() 已 await 时错误由候选链处理；这里处理播放中途断流后的下一候选
          if (audio && !audio.paused) return;
          if (currentSong && candidateIdxRef.current >= candidatesRef.current.length) {
            toast('音频加载失败，可能该曲无版权或源不可用，试试下一首', 'error');
            setPlaying(false);
            setLoadingSong(false);
          }
        }}
      />
    </div>
  );
}
