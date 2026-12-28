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
  const [view, setView] = useState<'rec' | 'search'>('rec');
  const [recCat, setRecCat] = useState('hot');
  const [recPage, setRecPage] = useState(1);
  const [recPageCount, setRecPageCount] = useState(1);
  const [recSongs, setRecSongs] = useState<MusicSong[]>([]);
  const [recLoading, setRecLoading] = useState(false);
  const [recError, setRecError] = useState('');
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
  const [shuffle, setShuffle] = useState(false);
  const [repeatOne, setRepeatOne] = useState(false);
  const [showLrc, setShowLrc] = useState(true);
  const [showPlaylist, setShowPlaylist] = useState(false);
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
      setView('search');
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


  // 推荐榜单：默认展示，分类/翻页/换源时拉取（16 首/页）
  useEffect(() => {
    if (!source || view !== 'rec') return;
    let cancelled = false;
    setRecLoading(true);
    setRecError('');
    api.musicRecommend(recCat, recPage, source)
      .then((res) => {
        if (cancelled) return;
        setRecSongs(res.list);
        setRecPageCount(res.pageCount);
      })
      .catch((err) => {
        if (!cancelled) setRecError(err instanceof Error ? err.message : '推荐加载失败');
      })
      .finally(() => { if (!cancelled) setRecLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recCat, recPage, source?.key, view]);

  const playAt = useCallback(
    async (index: number, listOverride?: MusicSong[]) => {
      const list = listOverride ?? songs;
      const song = list[index];
      if (listOverride) { setSongs(listOverride); setSongsSource(source); }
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
      let next: number;
      if (dir === 1 && shuffle && songs.length > 1) {
        do {
          next = Math.floor(Math.random() * songs.length);
        } while (next === currentIndex);
      } else {
        next = currentIndex < 0 ? 0 : (currentIndex + dir + songs.length) % songs.length;
      }
      void playAt(next);
    },
    [songs.length, currentIndex, playAt, shuffle]
  );

  const handleEnded = useCallback(() => {
    if (repeatOne && currentIndex >= 0) {
      void playAt(currentIndex);
    } else {
      step(1);
    }
  }, [repeatOne, currentIndex, playAt, step]);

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
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-6 pb-56">
        <h1 className="text-xl font-bold text-content mb-1">音乐</h1>
        <p className="text-sm text-muted mb-4">
          推荐榜单点播，或搜索歌曲。音乐源可在设置 → 源管理 → 音乐源增删。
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


        {view === 'rec' ? (
          <>
            <div className="flex flex-wrap gap-2 mb-4">
              {[['hot','热歌榜'],['new','新歌榜'],['rising','飙升榜'],['pick','精选榜']].map(([k,label]) => (
                <button key={k} type="button"
                  onClick={() => { setRecCat(k); setRecPage(1); }}
                  className={cn('px-3.5 py-1.5 rounded-full text-sm transition-all',
                    recCat === k ? 'bg-gradient-to-r from-blue-500 to-purple-500 text-white shadow-lg shadow-purple-500/25' : 'bg-chip text-muted hover:text-content hover:-translate-y-0.5')}>
                  {label}
                </button>
              ))}
            </div>
            {recError ? (
              <div className="rounded-lg bg-card p-4 text-sm text-muted">推荐加载失败：{recError}</div>
            ) : recLoading && recSongs.length === 0 ? (
              <div className="flex justify-center py-16"><Spinner size="lg" /></div>
            ) : (
              <>
                <div className={cn('grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-2.5', recLoading && 'opacity-60')}>
                  {recSongs.map((song, i) => {
                    const active = songsSource?.key === source?.key && currentSong?.id === song.id && songs[currentIndex]?.id === song.id;
                    return (
                      <button key={`${song.id}-${i}`} type="button" onClick={() => void playAt(i, recSongs)}
                        className="group text-left rounded-xl bg-card overflow-hidden transition-all hover:-translate-y-1 hover:shadow-xl hover:ring-1 hover:ring-accent/50">
                        <span className="relative block aspect-square bg-chip overflow-hidden">
                          {song.pic ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={song.pic} alt="" loading="lazy" referrerPolicy="no-referrer" className="w-full h-full object-cover transition-transform group-hover:scale-105" />
                          ) : (
                            <span className="w-full h-full flex items-center justify-center text-3xl text-faint">♪</span>
                          )}
                          <span className="absolute top-1.5 left-1.5 text-[10px] font-bold bg-black/60 text-white rounded px-1.5 py-0.5">{(recPage - 1) * 16 + i + 1}</span>
                          {active && <span className="absolute inset-0 bg-accent/25 flex items-center justify-center text-white text-sm font-semibold">{loadingSong ? '加载中' : playing ? '播放中' : '已暂停'}</span>}
                        </span>
                        <span className="block p-2">
                          <span className={cn('block text-[13px] font-medium truncate', active ? 'text-accent' : 'text-content')}>{song.name}</span>
                          <span className="block text-xs text-muted truncate mt-0.5">{song.artist}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex items-center justify-end gap-1.5 mt-5">
                  <button type="button" disabled={recPage <= 1 || recLoading} onClick={() => setRecPage((v) => v - 1)}
                    className="px-3 py-1.5 rounded-lg bg-chip text-sm text-muted disabled:opacity-40 hover:text-content">上一页</button>
                  <span className="text-sm text-muted px-1 tabular-nums">{recPage} / {recPageCount}</span>
                  <button type="button" disabled={recPage >= recPageCount || recLoading} onClick={() => setRecPage((v) => v + 1)}
                    className="px-3 py-1.5 rounded-lg bg-chip text-sm text-muted disabled:opacity-40 hover:text-content">下一页</button>
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <button type="button" onClick={() => setView('rec')} className="text-sm text-accent mb-3">← 返回推荐</button>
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
          </>
        )}

      </main>
      <SiteFooter />

      {/* 底部悬浮胶囊播放器 */}
      <div className="fixed bottom-0 inset-x-0 z-40 px-3 sm:px-6 pb-[max(env(safe-area-inset-bottom),12px)] pointer-events-none">
        <div className="max-w-4xl mx-auto pointer-events-auto">
          {showLrc && currentSong && (
            lrcLines.length > 0 ? (
              <div ref={lrcBoxRef} className="relative h-[54px] overflow-y-auto mb-1.5 text-center [mask-image:linear-gradient(to_bottom,transparent,black_25%,black_75%,transparent)]">
                {lrcLines.map((line, i) => (
                  <p key={`${line.time}-${i}`} className={cn('text-[13px] leading-[18px] transition-colors truncate drop-shadow', i === activeLine ? 'text-accent font-semibold' : 'text-muted/80')}>
                    {line.text}
                  </p>
                ))}
              </div>
            ) : (
              <div className="h-[54px] mb-1.5 flex items-center justify-center text-xs text-faint">{loadingSong ? '加载中...' : '暂无歌词'}</div>
            )
          )}
          {showPlaylist && songs.length > 0 && (
            <div className="mb-2 max-h-64 overflow-y-auto rounded-2xl bg-card/95 backdrop-blur border border-line/60 shadow-2xl p-1.5">
              {songs.map((song, i) => (
                <button
                  key={`pl-${song.id}-${i}`}
                  type="button"
                  onClick={() => { void playAt(i); setShowPlaylist(false); }}
                  className={cn('w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-sm', i === currentIndex ? 'bg-accent/10 text-accent' : 'text-content hover:bg-hover/60')}
                >
                  <span className="flex-1 min-w-0 truncate">{song.name} <span className="text-xs text-muted">· {song.artist}</span></span>
                  {song.duration ? <span className="text-xs text-faint tabular-nums">{fmtTime(song.duration)}</span> : null}
                </button>
              ))}
            </div>
          )}
          <div className="relative flex items-center gap-1 sm:gap-2 rounded-full bg-[#1c1c1e]/95 backdrop-blur border border-white/10 shadow-2xl pl-3 pr-3 sm:pl-5 sm:pr-5 pt-3 pb-2.5 text-white">
            {/* 进度条：胶囊内顶部细线 */}
            <div className="absolute top-0 left-6 right-6 flex items-center gap-2 -translate-y-1/2">
              <span className="text-[10px] text-white/50 tabular-nums bg-[#1c1c1e] px-1 rounded">{fmtTime(currentTime)}</span>
              <input
                type="range"
                className="flex-1 h-1 accent-accent cursor-pointer"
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
              <span className="text-[10px] text-white/50 tabular-nums bg-[#1c1c1e] px-1 rounded">{fmtTime(duration)}</span>
            </div>
            <button type="button" onClick={() => setShuffle((v) => !v)} aria-label="随机播放" title={shuffle ? '随机播放：开' : '随机播放：关'} aria-pressed={shuffle}
              className={cn('shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-colors', shuffle ? 'text-accent' : 'text-white/50 hover:text-white')}>
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/></svg>
            </button>
            <button type="button" onClick={() => step(-1)} disabled={songs.length === 0} aria-label="上一首" title="上一首"
              className="shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-white/80 hover:text-white disabled:opacity-30">
              <svg viewBox="0 0 24 24" className="w-6 h-6" fill="currentColor" aria-hidden="true"><path d="M6 5h2v14H6zM20 5v14L9.5 12z"/></svg>
            </button>
            <button type="button" onClick={togglePlay} disabled={!currentSong} aria-label={playing ? '暂停' : '播放'} title={playing ? '暂停' : '播放'}
              className="shrink-0 w-12 h-12 rounded-full flex items-center justify-center text-white hover:scale-105 transition-transform disabled:opacity-30">
              {loadingSong ? (
                <svg viewBox="0 0 24 24" className="w-8 h-8 animate-spin" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" strokeLinecap="round"/></svg>
              ) : playing ? (
                <svg viewBox="0 0 24 24" className="w-9 h-9" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>
              ) : (
                <svg viewBox="0 0 24 24" className="w-9 h-9 translate-x-[2px]" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
              )}
            </button>
            <button type="button" onClick={() => step(1)} disabled={songs.length === 0} aria-label="下一首" title="下一首"
              className="shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-white/80 hover:text-white disabled:opacity-30">
              <svg viewBox="0 0 24 24" className="w-6 h-6" fill="currentColor" aria-hidden="true"><path d="M16 5h2v14h-2zM4 5v14l10.5-7z"/></svg>
            </button>
            <button type="button" onClick={() => setRepeatOne((v) => !v)} aria-label="循环模式" title={repeatOne ? '单曲循环' : '列表循环'} aria-pressed={repeatOne}
              className={cn('relative shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-colors', repeatOne ? 'text-accent' : 'text-white/50 hover:text-white')}>
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>
              {repeatOne && <span className="absolute -top-0.5 -right-0.5 text-[9px] font-bold bg-accent text-white rounded-full w-3.5 h-3.5 flex items-center justify-center">1</span>}
            </button>
            <div className="flex-1 min-w-0 flex items-center gap-2.5 pl-1 sm:pl-3">
              {currentSong?.pic ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={currentSong.pic} alt="" referrerPolicy="no-referrer" className="w-10 h-10 rounded-lg object-cover shrink-0 bg-white/10" />
              ) : (
                <span className="w-10 h-10 rounded-lg bg-white/10 shrink-0 flex items-center justify-center text-white/60">
                  <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                </span>
              )}
              <span className="min-w-0">
                <span className="block text-sm font-medium truncate">{currentSong ? currentSong.name : '未在播放'}</span>
                {currentSong && <span className="block text-xs text-white/50 truncate">{currentSong.artist}</span>}
              </span>
            </div>
            <input type="range" className="w-16 accent-accent hidden lg:block shrink-0" aria-label="音量" min={0} max={1} step={0.01} value={volume}
              onChange={(e) => { const v = Number(e.target.value); setVolume(v); if (audioRef.current) audioRef.current.volume = v; }} />
            <button type="button" onClick={() => setShowLrc((v) => !v)} aria-label="歌词" title={showLrc ? '隐藏歌词' : '显示歌词'} aria-pressed={showLrc}
              className={cn('shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-colors', showLrc ? 'text-accent' : 'text-white/50 hover:text-white')}>
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/></svg>
            </button>
            <button type="button" onClick={() => setShowPlaylist((v) => !v)} aria-label="播放列表" title="播放列表" aria-pressed={showPlaylist}
              className={cn('shrink-0 w-9 h-9 rounded-full flex items-center justify-center transition-colors', showPlaylist ? 'text-accent' : 'text-white/50 hover:text-white')}>
              <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg>
            </button>
          </div>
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
        onEnded={handleEnded}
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
