'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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

interface StoredSong {
  song: MusicSong;
  source: MusicSourceConfig;
  playedAt?: number;
}

type MusicView = 'home' | 'chart' | 'search' | 'recent' | 'liked';
type ChartCat = 'hot' | 'new' | 'rising' | 'pick';

const CHARTS: { key: ChartCat; label: string; desc: string }[] = [
  { key: 'hot', label: '热歌榜', desc: '大家都在听' },
  { key: 'new', label: '新歌榜', desc: '新鲜上架' },
  { key: 'rising', label: '飙升榜', desc: '上升最快' },
  { key: 'pick', label: '精选榜', desc: '编辑精选' },
];
const RECENT_KEY = 'sandrass-music-recent';
const LIKED_KEY = 'sandrass-music-liked';

function storedKey(item: StoredSong): string {
  return `${item.source.key}:${item.song.platform ?? ''}:${item.song.id}`;
}

function loadStoredSongs(key: string): StoredSong[] {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredSong =>
        !!item &&
        typeof item === 'object' &&
        !!(item as StoredSong).song?.id &&
        !!(item as StoredSong).source?.key
    );
  } catch {
    return [];
  }
}

function greetingText(): string {
  const hour = new Date().getHours();
  if (hour < 6) return '夜深了';
  if (hour < 12) return '上午好';
  if (hour < 14) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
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
  const [view, setView] = useState<MusicView>('home');
  const [recCat, setRecCat] = useState<ChartCat>('hot');
  const [recPage, setRecPage] = useState(1);
  const [recPageCount, setRecPageCount] = useState(1);
  const [recSongs, setRecSongs] = useState<MusicSong[]>([]);
  const [recLoading, setRecLoading] = useState(false);
  const [recError, setRecError] = useState('');
  const [searched, setSearched] = useState(false);
  const [error, setError] = useState('');
  const [homeData, setHomeData] = useState<Partial<Record<ChartCat, MusicSong[]>>>({});
  const [homeLoading, setHomeLoading] = useState(false);
  const [homeError, setHomeError] = useState('');
  const [recentSongs, setRecentSongs] = useState<StoredSong[]>([]);
  const [likedSongs, setLikedSongs] = useState<StoredSong[]>([]);
  const [storedLoaded, setStoredLoaded] = useState(false);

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
  const playlistSourcesRef = useRef<MusicSourceConfig[]>([]);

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
        playlistSourcesRef.current = res.list.map(() => source);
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
    if (!source || view !== 'chart') return;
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

  // 首页四榜一次拉齐（服务端 10 分钟缓存），分区展示；单榜失败不拖垮整页
  useEffect(() => {
    if (!source) return;
    let cancelled = false;
    setHomeLoading(true);
    setHomeError('');
    Promise.allSettled(CHARTS.map((c) => api.musicRecommend(c.key, 1, source)))
      .then((results) => {
        if (cancelled) return;
        const next: Partial<Record<ChartCat, MusicSong[]>> = {};
        let ok = 0;
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') {
            next[CHARTS[i].key] = r.value.list;
            ok += 1;
          }
        });
        setHomeData(next);
        if (ok === 0) setHomeError('推荐加载失败，可换个音乐源再试');
      })
      .finally(() => { if (!cancelled) setHomeLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source?.key]);

  useEffect(() => {
    setRecentSongs(loadStoredSongs(RECENT_KEY));
    setLikedSongs(loadStoredSongs(LIKED_KEY));
    setStoredLoaded(true);
  }, []);

  useEffect(() => {
    if (storedLoaded) localStorage.setItem(RECENT_KEY, JSON.stringify(recentSongs.slice(0, 60)));
  }, [recentSongs, storedLoaded]);

  useEffect(() => {
    if (storedLoaded) localStorage.setItem(LIKED_KEY, JSON.stringify(likedSongs.slice(0, 300)));
  }, [likedSongs, storedLoaded]);

  const isLiked = useCallback(
    (song: MusicSong, src?: MusicSourceConfig | null) => {
      const key = `${(src ?? source)?.key ?? ''}:${song.platform ?? ''}:${song.id}`;
      return likedSongs.some((item) => storedKey(item) === key);
    },
    [likedSongs, source]
  );

  const toggleLike = useCallback(
    (song: MusicSong, src?: MusicSourceConfig | null) => {
      const useSource = src ?? source;
      if (!useSource) return;
      const item: StoredSong = { song, source: useSource };
      setLikedSongs((prev) =>
        prev.some((x) => storedKey(x) === storedKey(item))
          ? prev.filter((x) => storedKey(x) !== storedKey(item))
          : [item, ...prev]
      );
    },
    [source]
  );

  const playAt = useCallback(
    async (index: number, listOverride?: MusicSong[], sourceOverride?: MusicSourceConfig, sourcesOverride?: MusicSourceConfig[]) => {
      const list = listOverride ?? songs;
      const song = list[index];
      if (listOverride) {
        setSongs(listOverride);
        setSongsSource(sourceOverride ?? source);
        playlistSourcesRef.current =
          sourcesOverride ?? listOverride.map(() => sourceOverride ?? source).filter(Boolean) as MusicSourceConfig[];
      }
      const src = sourceOverride ?? playlistSourcesRef.current[index] ?? songsSource ?? source;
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
        setRecentSongs((prev) => {
          const item: StoredSong = { song, source: src, playedAt: Date.now() };
          return [item, ...prev.filter((x) => storedKey(x) !== storedKey(item))].slice(0, 60);
        });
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

  const hotSongs = homeData.hot ?? [];
  const newSongs = homeData.new ?? [];
  const pickSongs = homeData.pick ?? [];
  const featuredSongs = hotSongs.slice(0, 6);
  const playlistGroups = [0, 1, 2, 3]
    .map((g) => pickSongs.slice(g * 4, g * 4 + 4))
    .filter((g) => g.length > 0);
  const greeting = greetingText();

  const cover = (song: MusicSong, className: string) =>
    song.pic ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={song.pic} alt="" loading="lazy" referrerPolicy="no-referrer" className={className} />
    ) : (
      <span className={cn(className, 'flex items-center justify-center bg-gradient-to-br from-blue-600/50 to-purple-600/50 text-4xl text-white/70')}>♪</span>
    );

  const likeButton = (song: MusicSong, src?: MusicSourceConfig | null, dark = true) => {
    const liked = isLiked(song, src);
    return (
      <button
        type="button"
        aria-label={liked ? '取消喜欢' : '我喜欢'}
        title={liked ? '取消喜欢' : '我喜欢'}
        onClick={(e) => { e.stopPropagation(); toggleLike(song, src); }}
        className={cn(
          'shrink-0 w-8 h-8 rounded-full flex items-center justify-center transition-colors',
          liked ? 'text-rose-500' : dark ? 'text-white/50 hover:text-rose-400' : 'text-zinc-400 hover:text-rose-400'
        )}
      >
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill={liked ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
        </svg>
      </button>
    );
  };

  const songCard = (song: MusicSong, index: number, list: MusicSong[], badge?: string) => {
    const active = currentSong?.id === song.id && songs[currentIndex]?.id === song.id;
    return (
      <div key={`${song.id}-${index}`} className="group relative rounded-[22px] overflow-hidden bg-[#1d1f26] ring-1 ring-white/5 transition-all hover:-translate-y-1 hover:shadow-2xl hover:ring-blue-500/40">
        <button type="button" onClick={() => void playAt(index, list)} className="block w-full text-left">
          <span className="relative block aspect-square overflow-hidden">
            {cover(song, 'w-full h-full object-cover transition-transform duration-300 group-hover:scale-105')}
            <span className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />
            {badge && <span className="absolute top-2.5 left-2.5 text-[11px] font-bold bg-blue-600 text-white rounded-full px-2 py-0.5">{badge}</span>}
            {active && <span className="absolute inset-0 bg-blue-600/25 flex items-center justify-center text-white text-sm font-semibold">{loadingSong ? '加载中' : playing ? '播放中' : '已暂停'}</span>}
            <span className="absolute inset-x-0 bottom-0 p-3">
              <span className={cn('block text-sm font-semibold truncate', active ? 'text-blue-300' : 'text-white')}>{song.name}</span>
              <span className="block text-xs text-white/65 truncate mt-0.5">{song.artist}</span>
            </span>
          </span>
        </button>
        <span className="absolute top-1.5 right-1.5">{likeButton(song)}</span>
      </div>
    );
  };

  const storedRow = (item: StoredSong, index: number, list: StoredSong[]) => {
    const song = item.song;
    const active = currentSong?.id === song.id;
    return (
      <li key={`${storedKey(item)}-${index}`}>
        <div className={cn('flex items-center gap-3 rounded-2xl p-2.5 transition-colors', active ? 'bg-blue-600/15 ring-1 ring-blue-500/40' : 'bg-[#1d1f26] hover:bg-[#24262f]')}>
          <button
            type="button"
            onClick={() => void playAt(index, list.map((x) => x.song), item.source, list.map((x) => x.source))}
            className="flex flex-1 min-w-0 items-center gap-3 text-left"
          >
            {cover(song, 'w-12 h-12 rounded-xl object-cover shrink-0')}
            <span className="flex-1 min-w-0">
              <span className={cn('block text-sm font-medium truncate', active ? 'text-blue-300' : 'text-white')}>
                {song.name}{active && (loadingSong ? ' · 加载中...' : playing ? ' · 播放中' : ' · 已暂停')}
              </span>
              <span className="block text-xs text-zinc-400 truncate">{song.artist}{song.album ? ` · ${song.album}` : ''}</span>
            </span>
            {song.duration ? <span className="text-xs text-zinc-500 tabular-nums shrink-0">{fmtTime(song.duration)}</span> : null}
          </button>
          {likeButton(song, item.source)}
        </div>
      </li>
    );
  };

  const sectionTitle = (title: string, action?: ReactNode) => (
    <div className="flex items-end justify-between gap-3 mt-9 mb-4">
      <h2 className="text-lg sm:text-xl font-bold text-white">{title}</h2>
      {action}
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#111216]">
      <Header />
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 xl:px-10 py-6 pb-56 text-white">
        {/* 顶部：标题 + 搜索 + 源切换（全宽主区，无左侧栏） */}
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold shrink-0">音乐</h1>
          <form
            className="flex flex-1 min-w-[260px] flex-wrap gap-2"
            onSubmit={(e) => { e.preventDefault(); void search(query); }}
          >
            <input
              className="flex-1 min-w-[180px] rounded-full bg-[#1d1f26] ring-1 ring-white/10 px-5 py-2.5 text-sm text-white placeholder:text-zinc-500 outline-none focus:ring-blue-500"
              aria-label="搜索歌曲"
              placeholder="搜索歌曲 / 歌手..."
              value={query}
              maxLength={100}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select
              className="rounded-full bg-[#1d1f26] ring-1 ring-white/10 px-4 py-2.5 text-sm text-zinc-200 outline-none focus:ring-blue-500"
              aria-label="音乐源"
              value={source?.key ?? ''}
              onChange={(e) => useAppStore.getState().setSelectedMusicSource(e.target.value)}
            >
              {sources.length === 0 && <option value="">无音乐源</option>}
              {sources.map((s) => (
                <option key={s.key} value={s.key}>{s.name}</option>
              ))}
            </select>
            <button type="submit" disabled={searching} className="rounded-full bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-6 py-2.5 text-sm font-semibold text-white transition-colors">
              {searching ? '搜索中...' : '搜索'}
            </button>
          </form>
        </div>

        {/* 横向入口（替代左侧导航） */}
        <nav className="flex flex-wrap gap-2 mt-5" aria-label="音乐栏目">
          {([
            ['home', '发现'],
            ['chart', '排行榜'],
            ['recent', `最近播放${recentSongs.length ? ` · ${recentSongs.length}` : ''}`],
            ['liked', `我喜欢的${likedSongs.length ? ` · ${likedSongs.length}` : ''}`],
          ] as [MusicView, string][]).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setView(key)}
              className={cn(
                'px-4 py-2 rounded-full text-sm font-medium transition-colors',
                view === key || (key === 'home' && view === 'search')
                  ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/25'
                  : 'bg-[#1d1f26] text-zinc-300 hover:text-white hover:bg-[#262833]'
              )}
            >
              {label}
            </button>
          ))}
        </nav>

        {view === 'home' && (
          <>
            {homeError && <div className="rounded-2xl bg-[#1d1f26] p-4 text-sm text-zinc-300 mt-6">{homeError}</div>}
            {homeLoading && featuredSongs.length === 0 ? (
              <div className="flex justify-center py-20"><Spinner size="lg" /></div>
            ) : (
              <>
                {/* 精选推荐：横向大卡轮播 */}
                {sectionTitle('精选推荐')}
                <div className="flex gap-4 overflow-x-auto pb-2 snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {featuredSongs.map((song, i) => {
                    const active = currentSong?.id === song.id;
                    return (
                      <div key={`feat-${song.id}-${i}`} className="group relative shrink-0 w-[78%] sm:w-[46%] lg:w-[32%] snap-start rounded-[26px] overflow-hidden bg-[#1d1f26] ring-1 ring-white/5 hover:ring-blue-500/40 transition-all">
                        <button type="button" onClick={() => void playAt(i, hotSongs)} className="block w-full text-left">
                          <span className="relative block aspect-[16/9] overflow-hidden">
                            {cover(song, 'w-full h-full object-cover transition-transform duration-300 group-hover:scale-105')}
                            <span className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent" />
                            <span className="absolute top-3 left-3 text-[11px] font-bold bg-blue-600 text-white rounded-full px-2.5 py-1">热歌 No.{i + 1}</span>
                            {active && <span className="absolute inset-0 bg-blue-600/25 flex items-center justify-center text-white font-semibold">{loadingSong ? '加载中' : playing ? '播放中' : '已暂停'}</span>}
                            <span className="absolute inset-x-0 bottom-0 p-4">
                              <span className="block text-lg font-bold truncate">{song.name}</span>
                              <span className="block text-sm text-white/70 truncate mt-0.5">{song.artist}{song.album ? ` · ${song.album}` : ''}</span>
                            </span>
                          </span>
                        </button>
                        <span className="absolute top-2 right-2">{likeButton(song)}</span>
                      </div>
                    );
                  })}
                </div>

                {/* 问候入口卡 */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mt-8">
                  <button type="button" onClick={() => { setRecCat('hot'); setRecPage(1); setView('chart'); }}
                    className="rounded-[24px] p-4 sm:p-5 text-left bg-gradient-to-br from-blue-600 to-indigo-700 hover:brightness-110 transition-all">
                    <span className="block text-base sm:text-lg font-bold">{greeting}</span>
                    <span className="block text-xs sm:text-sm text-white/75 mt-1">来听今日热歌 →</span>
                  </button>
                  <button type="button" onClick={() => { setRecCat('new'); setRecPage(1); setView('chart'); }}
                    className="rounded-[24px] p-4 sm:p-5 text-left bg-gradient-to-br from-violet-600 to-fuchsia-700 hover:brightness-110 transition-all">
                    <span className="block text-base sm:text-lg font-bold">新歌速递</span>
                    <span className="block text-xs sm:text-sm text-white/75 mt-1">刚上架的新鲜声音 →</span>
                  </button>
                  <button type="button" onClick={() => setView('recent')}
                    className="rounded-[24px] p-4 sm:p-5 text-left bg-[#1d1f26] ring-1 ring-white/5 hover:bg-[#24262f] transition-colors">
                    <span className="block text-base sm:text-lg font-bold">最近播放</span>
                    <span className="block text-xs sm:text-sm text-zinc-400 mt-1">{recentSongs.length ? `${recentSongs.length} 首，接着听 →` : '播放后会出现在这里'}</span>
                  </button>
                  <button type="button" onClick={() => setView('liked')}
                    className="rounded-[24px] p-4 sm:p-5 text-left bg-[#1d1f26] ring-1 ring-white/5 hover:bg-[#24262f] transition-colors">
                    <span className="block text-base sm:text-lg font-bold">我喜欢的</span>
                    <span className="block text-xs sm:text-sm text-zinc-400 mt-1">{likedSongs.length ? `${likedSongs.length} 首收藏 →` : '点爱心收藏喜欢的歌'}</span>
                  </button>
                </div>

                {/* 推荐歌单：竖卡横向轮播（精选榜分组） */}
                {playlistGroups.length > 0 && (
                  <>
                    {sectionTitle('推荐歌单')}
                    <div className="flex gap-4 overflow-x-auto pb-2 snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {playlistGroups.map((group, g) => (
                        <button
                          key={`pl-${g}`}
                          type="button"
                          onClick={() => void playAt(0, group)}
                          className="group relative shrink-0 w-[42%] sm:w-[24%] lg:w-[18%] snap-start rounded-[24px] overflow-hidden bg-[#1d1f26] ring-1 ring-white/5 hover:ring-blue-500/40 hover:-translate-y-1 transition-all text-left"
                        >
                          <span className="relative block aspect-[3/4] overflow-hidden">
                            {cover(group[0], 'w-full h-full object-cover transition-transform duration-300 group-hover:scale-105')}
                            <span className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/30 to-transparent" />
                            <span className="absolute inset-x-0 bottom-0 p-3.5">
                              <span className="block font-bold truncate">精选歌单 {g + 1}</span>
                              <span className="block text-xs text-white/65 truncate mt-0.5">{group.map((x) => x.artist).filter(Boolean).slice(0, 2).join(' / ')}</span>
                              <span className="block text-[11px] text-blue-300 mt-1.5">▶ {group.length} 首连播</span>
                            </span>
                          </span>
                        </button>
                      ))}
                      {pickSongs.slice(0, 8).map((song, i) => (
                        <div key={`pick-${song.id}-${i}`} className="shrink-0 w-[42%] sm:w-[24%] lg:w-[18%] snap-start">
                          {songCard(song, i, pickSongs)}
                        </div>
                      ))}
                    </div>
                  </>
                )}

                {/* 榜单精选：每榜前 3 */}
                {sectionTitle('榜单精选', (
                  <button type="button" onClick={() => setView('chart')} className="text-sm text-blue-400 hover:text-blue-300">全部榜单 →</button>
                ))}
                <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
                  {CHARTS.map((chart) => {
                    const list = homeData[chart.key] ?? [];
                    return (
                      <section key={chart.key} className="rounded-[24px] bg-[#1a1c22] ring-1 ring-white/5 p-4">
                        <button
                          type="button"
                          onClick={() => { setRecCat(chart.key); setRecPage(1); setView('chart'); }}
                          className="flex w-full items-baseline justify-between text-left"
                        >
                          <span className="font-bold">{chart.label}</span>
                          <span className="text-xs text-zinc-500">{chart.desc} →</span>
                        </button>
                        <ul className="mt-3 space-y-1">
                          {list.slice(0, 3).map((song, i) => (
                            <li key={`${chart.key}-${song.id}-${i}`}>
                              <button type="button" onClick={() => void playAt(i, list)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left hover:bg-white/5 transition-colors">
                                <span className={cn('w-5 text-center font-black tabular-nums', i === 0 ? 'text-blue-400' : 'text-zinc-500')}>{i + 1}</span>
                                {cover(song, 'w-10 h-10 rounded-lg object-cover shrink-0')}
                                <span className="flex-1 min-w-0">
                                  <span className="block text-sm font-medium truncate">{song.name}</span>
                                  <span className="block text-xs text-zinc-400 truncate">{song.artist}</span>
                                </span>
                              </button>
                            </li>
                          ))}
                          {list.length === 0 && <li className="text-sm text-zinc-500 px-2 py-3">暂无数据</li>}
                        </ul>
                      </section>
                    );
                  })}
                </div>

                {/* 新歌速递网格 */}
                {newSongs.length > 0 && (
                  <>
                    {sectionTitle('新歌速递', (
                      <button type="button" onClick={() => { setRecCat('new'); setRecPage(1); setView('chart'); }} className="text-sm text-blue-400 hover:text-blue-300">更多 →</button>
                    ))}
                    <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-3 sm:gap-4">
                      {newSongs.slice(0, 16).map((song, i) => songCard(song, i, newSongs, i < 3 ? 'NEW' : undefined))}
                    </div>
                  </>
                )}
              </>
            )}
          </>
        )}

        {view === 'chart' && (
          <>
            <div className="flex flex-wrap gap-2 mt-6 mb-5">
              {CHARTS.map((chart) => (
                <button key={chart.key} type="button"
                  onClick={() => { setRecCat(chart.key); setRecPage(1); }}
                  className={cn('px-4 py-2 rounded-full text-sm font-medium transition-colors',
                    recCat === chart.key ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/25' : 'bg-[#1d1f26] text-zinc-300 hover:text-white')}>
                  {chart.label}
                </button>
              ))}
            </div>
            {recError ? (
              <div className="rounded-2xl bg-[#1d1f26] p-4 text-sm text-zinc-300">榜单加载失败：{recError}</div>
            ) : recLoading && recSongs.length === 0 ? (
              <div className="flex justify-center py-20"><Spinner size="lg" /></div>
            ) : (
              <>
                <div className={cn('grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-3 sm:gap-4', recLoading && 'opacity-60')}>
                  {recSongs.map((song, i) => songCard(song, i, recSongs, `No.${(recPage - 1) * 16 + i + 1}`))}
                </div>
                <div className="flex items-center justify-end gap-1.5 mt-6">
                  <button type="button" disabled={recPage <= 1 || recLoading} onClick={() => setRecPage((v) => v - 1)}
                    className="px-3.5 py-1.5 rounded-full bg-[#1d1f26] text-sm text-zinc-300 disabled:opacity-40 hover:text-white">上一页</button>
                  <span className="text-sm text-zinc-400 px-1 tabular-nums">{recPage} / {recPageCount}</span>
                  <button type="button" disabled={recPage >= recPageCount || recLoading} onClick={() => setRecPage((v) => v + 1)}
                    className="px-3.5 py-1.5 rounded-full bg-[#1d1f26] text-sm text-zinc-300 disabled:opacity-40 hover:text-white">下一页</button>
                </div>
              </>
            )}
          </>
        )}

        {(view === 'recent' || view === 'liked') && (
          <>
            <div className="flex items-center justify-between mt-7 mb-4">
              <h2 className="text-lg sm:text-xl font-bold">{view === 'recent' ? '最近播放' : '我喜欢的'}</h2>
              {view === 'recent' && recentSongs.length > 0 && (
                <button type="button" onClick={() => setRecentSongs([])} className="text-sm text-zinc-400 hover:text-white">清空</button>
              )}
            </div>
            {(view === 'recent' ? recentSongs : likedSongs).length > 0 ? (
              <ul className="grid lg:grid-cols-2 gap-2">
                {(view === 'recent' ? recentSongs : likedSongs).map((item, i, list) => storedRow(item, i, list))}
              </ul>
            ) : (
              <p className="text-sm text-zinc-400 py-16 text-center">
                {view === 'recent' ? '还没有播放记录，点一首歌开始听。' : '还没有收藏，点歌曲卡片上的爱心添加。'}
              </p>
            )}
          </>
        )}

        {view === 'search' && (
          <>
            <button type="button" onClick={() => setView('home')} className="text-sm text-blue-400 mt-6 mb-3">← 返回发现</button>
            {error && (
              <div className="rounded-2xl bg-[#1d1f26] p-4 text-sm text-zinc-300 mb-4">
                搜索失败：{error}
                <span className="block text-xs text-zinc-500 mt-1">可换个关键词，或切换/添加其他音乐源再试。</span>
              </div>
            )}
            {searching ? (
              <div className="flex justify-center py-20"><Spinner size="lg" /></div>
            ) : songs.length > 0 ? (
              <ul className="grid lg:grid-cols-2 gap-2">
                {songs.map((song, i) => storedRow({ song, source: songsSource ?? source as MusicSourceConfig }, i, songs.map((x) => ({ song: x, source: songsSource ?? source as MusicSourceConfig }))))}
              </ul>
            ) : searched && !error ? (
              <p className="text-sm text-zinc-400 py-16 text-center">没有搜到，换个关键词试试。</p>
            ) : (
              <p className="text-sm text-zinc-400 py-16 text-center">输入歌名或歌手开始搜索{source ? `（当前源：${source.name}）` : ''}。</p>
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
            {currentSong && likeButton(currentSong, playlistSourcesRef.current[currentIndex] ?? songsSource)}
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
