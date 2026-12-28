'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
import { Spinner } from '@/components/states';
import { useToast } from '@/components/toast';
import { api } from '@/lib/client-api';
import { allComicCollections, useAppStore } from '@/lib/store';
import type { BookSourceInfo, NovelBook, NovelChapter } from '@/lib/types';
import { SmartImage } from '@/components/smart-image';

/**
 * 漫画页：选漫画源（合集展开，成人源受黄色过滤控制）、搜索漫画名、
 * 漫画详情、章节目录、图片纵向滚动阅读（上一话/下一话）。
 * 漫画源合集在设置 → 源管理 → 漫画源增删，规则解析在服务端。
 */

type View =
  | { kind: 'search' }
  | { kind: 'info'; book: NovelBook; tocUrl: string }
  | { kind: 'toc'; book: NovelBook; chapters: NovelChapter[] }
  | { kind: 'read'; book: NovelBook; chapters: NovelChapter[]; index: number };


export default function ComicPage() {
  const comicEnvCollections = useAppStore((s) => s.comicEnvCollections);
  const customComicCollections = useAppStore((s) => s.customComicCollections);
  const selectedComicSource = useAppStore((s) => s.selectedComicSource);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const { toast } = useToast();

  const collections = useMemo(
    () => allComicCollections({ comicEnvCollections, customComicCollections }),
    [comicEnvCollections, customComicCollections]
  );
  const customUrls = useMemo(
    () => customComicCollections.map((c) => c.url),
    [customComicCollections]
  );

  const [sources, setSources] = useState<BookSourceInfo[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [sourcesError, setSourcesError] = useState('');

  const visibleSources = useMemo(
    () => sources.filter((s) => !(yellowFilter && s.adult)),
    [sources, yellowFilter]
  );
  const source: BookSourceInfo | undefined =
    visibleSources.find(
      (s) =>
        selectedComicSource &&
        s.collection === selectedComicSource.collection &&
        s.name === selectedComicSource.name
    ) ?? visibleSources[0];

  const [view, setView] = useState<View>({ kind: 'search' });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NovelBook[]>([]);
  const [resultsSource, setResultsSource] = useState<BookSourceInfo | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);
  // 发现页（影视式海报网格）：分类标签 + 当前分类漫画，16 本/页
  const [categories, setCategories] = useState<{ title: string }[]>([]);
  const [cat, setCat] = useState(0);
  const [exploreBooks, setExploreBooks] = useState<NovelBook[]>([]);
  const [exploreSource, setExploreSource] = useState<BookSourceInfo | null>(null);
  const [exploreLoading, setExploreLoading] = useState(false);
  const [exploreError, setExploreError] = useState('');
  const [upstreamPage, setUpstreamPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [gridPage, setGridPage] = useState(1);
  const [searchPage, setSearchPage] = useState(1);

  const [images, setImages] = useState<string[]>([]);
  const readTopRef = useRef<HTMLDivElement | null>(null);


  // 展开合集为漫画源清单（预置合集服务端已知，只传自加合集地址）
  useEffect(() => {
    let cancelled = false;
    setSourcesLoading(true);
    api
      .comicSources(customUrls)
      .then((res) => {
        if (cancelled) return;
        setSources(res.list);
        setSourcesError(
          res.failures.length > 0
            ? `${res.failures.length} 个合集拉取失败`
            : ''
        );
      })
      .catch((err) => {
        if (!cancelled) {
          setSourcesError(err instanceof Error ? err.message : '漫画源清单加载失败');
        }
      })
      .finally(() => {
        if (!cancelled) setSourcesLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // collections 变化（预置下发/自加增删）时重新展开
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collections.length, customUrls.join(',')]);

  const search = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q) return;
      if (!source) {
        toast('还没有可用漫画源，请先到设置 → 漫画源添加合集', 'warning');
        return;
      }
      setBusy('search');
      setError('');
      try {
        const res = await api.comicSearch(q, source);
        setResults(res.list);
        setSearchPage(1);
        setResultsSource(source);
        setSearched(true);
        setView({ kind: 'search' });
      } catch (err) {
        setError(err instanceof Error ? err.message : '搜索失败，换个漫画源试试');
        setResults([]);
        setSearched(true);
      } finally {
        setBusy('');
      }
    },
    [source, toast]
  );

  const loadExplore = useCallback(
    async (src: BookSourceInfo, catIdx: number, pageNo: number, append: boolean) => {
      setExploreLoading(true);
      if (!append) setExploreError('');
      try {
        const res = await api.comicExplore(src, catIdx, pageNo);
        setCategories(res.categories);
        setCat(res.cat < 0 ? 0 : res.cat);
        setExploreSource(src);
        setUpstreamPage(res.page);
        setHasMore(res.hasMore);
        setExploreBooks((prev) => {
          if (!append) return res.list;
          const seen = new Set(prev.map((b) => b.bookUrl));
          return [...prev, ...res.list.filter((b) => !seen.has(b.bookUrl))];
        });
        if (!append) setGridPage(1);
      } catch (err) {
        if (!append) {
          setExploreError(err instanceof Error ? err.message : '发现页加载失败，换个漫画源试试');
          setExploreBooks([]);
          setCategories([]);
        }
        setHasMore(false);
      } finally {
        setExploreLoading(false);
      }
    },
    []
  );

  // 漫画源就绪/切换时加载发现页（未搜索时默认展示）
  const sourceKey = source ? `${source.collection} ${source.name}` : '';
  useEffect(() => {
    if (!source) return;
    setSearched(false);
    setResults([]);
    void loadExplore(source, 0, 1, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  const openBook = useCallback(
    async (book: NovelBook) => {
      const src = (searched ? resultsSource : exploreSource) ?? resultsSource ?? source;
      if (!src) return;
      setBusy('info');
      setError('');
      try {
        const res = await api.comicInfo(book.bookUrl, book.name, src);
        setView({
          kind: 'info',
          book: { ...book, ...res.book, name: res.book.name || book.name },
          tocUrl: res.tocUrl,
        });
      } catch (err) {
        toast(err instanceof Error ? err.message : '详情加载失败', 'error');
      } finally {
        setBusy('');
      }
    },
    [resultsSource, exploreSource, searched, source, toast]
  );

  const openToc = useCallback(
    async (book: NovelBook, tocUrl: string) => {
      const src = (searched ? resultsSource : exploreSource) ?? resultsSource ?? source;
      if (!src) return;
      setBusy('toc');
      try {
        const res = await api.comicToc(tocUrl, src);
        if (res.list.length === 0) {
          toast('目录为空，这个漫画源可能解析不了该书', 'warning');
          return;
        }
        setView({ kind: 'toc', book, chapters: res.list });
      } catch (err) {
        toast(err instanceof Error ? err.message : '目录加载失败', 'error');
      } finally {
        setBusy('');
      }
    },
    [searched, resultsSource, exploreSource, source, toast]
  );

  const openChapter = useCallback(
    async (book: NovelBook, chapters: NovelChapter[], index: number) => {
      const src = (searched ? resultsSource : exploreSource) ?? resultsSource ?? source;
      const chapter = chapters[index];
      if (!src || !chapter) return;
      setBusy('content');
      try {
        const res = await api.comicContent(chapter.url, src);
        if (res.images.length === 0) {
          toast('章节图片为空，这个漫画源可能解析不了该章', 'warning');
          return;
        }
        setImages(res.images);
        setView({ kind: 'read', book, chapters, index });
        requestAnimationFrame(() =>
          readTopRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' })
        );
      } catch (err) {
        toast(err instanceof Error ? err.message : '章节加载失败', 'error');
      } finally {
        setBusy('');
      }
    },
    [searched, resultsSource, exploreSource, source, toast]
  );

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-6">
        <h1 className="text-xl font-bold text-content mb-4">漫画</h1>

        <form
          className="flex flex-wrap gap-2 mb-4"
          onSubmit={(e) => {
            e.preventDefault();
            void search(query);
          }}
        >
          <input
            className="input flex-1 min-w-[180px]"
            aria-label="搜索漫画名"
            placeholder="搜索漫画名 / 作者..."
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="input w-auto max-w-[220px]"
            aria-label="漫画源"
            value={source ? `${source.collection}\u0001${source.name}` : ''}
            onChange={(e) => {
              const [collection, name] = e.target.value.split('\u0001');
              useAppStore.getState().setSelectedComicSource({ collection, name });
            }}
          >
            {visibleSources.length === 0 && (
              <option value="">{sourcesLoading ? '漫画源加载中...' : '无可用漫画源'}</option>
            )}
            {visibleSources.map((s) => (
              <option key={`${s.collection}\u0001${s.name}`} value={`${s.collection}\u0001${s.name}`}>
                {s.name}
                {s.adult ? ' (18+)' : ''}
              </option>
            ))}
          </select>
          <button type="submit" className="btn-primary" disabled={busy === 'search'}>
            {busy === 'search' ? '搜索中...' : '搜索'}
          </button>
        </form>

        {sourcesError && (
          <p className="text-sm text-muted mb-3">{sourcesError}，其余漫画源可正常使用。</p>
        )}
        {busy && busy !== 'search' && (
          <div className="flex items-center gap-2 text-sm text-muted mb-3">
            <Spinner /> 加载中...
          </div>
        )}

        {view.kind === 'search' && !searched && (
          <>
            {categories.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 mb-4" role="tablist" aria-label="漫画分类">
                {categories.map((c, i) => (
                  <button
                    key={`${c.title}-${i}`}
                    role="tab"
                    aria-selected={cat === i}
                    className={`cat-chip px-3 py-1.5 rounded-full text-xs ${
                      cat === i
                        ? 'bg-accent text-on-accent'
                        : 'bg-chip text-muted hover:text-content hover:bg-hover'
                    }`}
                    onClick={() => {
                      if (source && i !== cat) void loadExplore(source, i, 1, false);
                    }}
                  >
                    {c.title}
                  </button>
                ))}
                {source && <span className="ml-1 text-xs text-faint">{source.name}</span>}
              </div>
            )}
            {exploreError ? (
              <div className="text-center text-sm text-faint py-8">
                {exploreError}
                <button
                  className="btn-ghost btn-sm ml-2"
                  onClick={() => source && void loadExplore(source, cat, 1, false)}
                >
                  重试
                </button>
              </div>
            ) : exploreLoading && exploreBooks.length === 0 ? (
              <BookGridSkeleton />
            ) : exploreBooks.length === 0 ? (
              <p className="text-sm text-muted py-8 text-center">该分类暂无漫画，换个分类或漫画源试试。</p>
            ) : (
              <>
                <BookGrid
                  books={exploreBooks.slice((gridPage - 1) * 16, gridPage * 16)}
                  onOpen={(b) => void openBook(b)}
                />
                <Pager
                  page={gridPage}
                  pageCount={Math.ceil(exploreBooks.length / 16) + (hasMore ? 1 : 0)}
                  onChange={(p) => {
                    setGridPage(p);
                    // 翻到已加载内容之外时拉上游下一页追加
                    if (p * 16 > exploreBooks.length && hasMore && source && !exploreLoading) {
                      void loadExplore(source, cat, upstreamPage + 1, true);
                    }
                  }}
                />
              </>
            )}
          </>
        )}

        {view.kind === 'search' && searched && (
          <>
            <div className="flex items-center gap-2 mb-4">
              <button
                className="btn-ghost btn-sm"
                onClick={() => {
                  setSearched(false);
                  setResults([]);
                }}
              >
                ← 返回发现
              </button>
              <span className="text-sm text-muted">
                「{query}」共 {results.length} 部
              </span>
            </div>
            {error && <p className="text-sm text-red-400 mb-3">{error}</p>}
            {!error && results.length === 0 && busy !== 'search' && (
              <p className="text-sm text-muted">没有找到，换个关键词或漫画源试试。</p>
            )}
            {results.length > 0 && (
              <>
                <BookGrid
                  books={results.slice((searchPage - 1) * 16, searchPage * 16)}
                  onOpen={(b) => void openBook(b)}
                />
                <Pager
                  page={searchPage}
                  pageCount={Math.ceil(results.length / 16)}
                  onChange={setSearchPage}
                />
              </>
            )}
          </>
        )}

        {view.kind === 'info' && (
          <div className="bg-card rounded-lg p-4">
            <button className="btn-ghost btn-sm mb-3" onClick={() => setView({ kind: 'search' })}>
              ← 返回
            </button>
            <div className="flex gap-4">
              {view.book.cover && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={view.book.cover}
                  alt=""
                  className="w-24 h-32 object-cover rounded shrink-0"
                  referrerPolicy="no-referrer"
                />
              )}
              <div className="min-w-0">
                <h2 className="text-lg font-bold text-content">{view.book.name}</h2>
                <div className="text-sm text-muted mt-1">
                  {[view.book.author, view.book.kind, view.book.wordCount]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                {view.book.lastChapter && (
                  <div className="text-sm text-faint mt-1">最新：{view.book.lastChapter}</div>
                )}
              </div>
            </div>
            {view.book.intro && (
              <p className="text-sm text-muted leading-relaxed mt-4 whitespace-pre-wrap">
                {view.book.intro}
              </p>
            )}
            <button
              className="btn-primary mt-4"
              disabled={busy === 'toc'}
              onClick={() => void openToc(view.book, view.tocUrl)}
            >
              {busy === 'toc' ? '目录加载中...' : '查看目录'}
            </button>
          </div>
        )}

        {view.kind === 'toc' && (
          <div>
            <div className="flex items-center gap-2 mb-3">
              <button className="btn-ghost btn-sm" onClick={() => setView({ kind: 'search' })}>
                ← 返回
              </button>
              <h2 className="text-base font-bold text-content truncate">
                {view.book.name} · 共 {view.chapters.length} 话
              </h2>
            </div>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {view.chapters.map((chapter, i) => (
                <li key={`${chapter.url}-${i}`}>
                  <button
                    className="w-full text-left bg-card rounded-lg px-3 py-2 text-sm text-content hover:bg-hover/50 truncate"
                    onClick={() => void openChapter(view.book, view.chapters, i)}
                  >
                    {chapter.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {view.kind === 'read' && (
          <div ref={readTopRef}>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <button
                className="btn-ghost btn-sm"
                onClick={() => setView({ kind: 'toc', book: view.book, chapters: view.chapters })}
              >
                ← 目录
              </button>
              <h2 className="text-base font-bold text-content truncate flex-1 min-w-[160px]">
                {view.chapters[view.index]?.name}
              </h2>
            </div>
            <div className="mx-auto max-w-3xl">
              {images.map((src, i) => (
                <ComicImage key={`${src}-${i}`} src={src} index={i} />
              ))}
            </div>
            <div className="flex justify-between gap-2 mt-4">
              <button
                className="btn-ghost"
                disabled={view.index <= 0 || busy === 'content'}
                onClick={() => void openChapter(view.book, view.chapters, view.index - 1)}
              >
                上一话
              </button>
              <button
                className="btn-ghost"
                onClick={() => setView({ kind: 'toc', book: view.book, chapters: view.chapters })}
              >
                目录
              </button>
              <button
                className="btn-primary"
                disabled={view.index >= view.chapters.length - 1 || busy === 'content'}
                onClick={() => void openChapter(view.book, view.chapters, view.index + 1)}
              >
                下一话
              </button>
            </div>
          </div>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}

/** 章节图片：代理优先，失败回退直连（SmartImage 内部处理）；本站代理图直出 */
function ComicImage({ src, index }: { src: string; index: number }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="bg-chip text-faint text-xs text-center py-10 mb-1">
        第 {index + 1} 页加载失败
      </div>
    );
  }
  // 原生源图片已是本站 /api/comic?action=image 代理（含 XOR 解密），不再二次代理
  if (src.startsWith('/api/comic?')) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt={`第 ${index + 1} 页`}
        loading="lazy"
        className="w-full h-auto block mb-1"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <SmartImage
      url={src}
      mode={imageProxyMode === 'custom' && customImageProxy ? 'custom' : 'proxy'}
      customProxy={customImageProxy}
      alt={`第 ${index + 1} 页`}
      className="w-full h-auto block mb-1"
      onExhausted={() => setFailed(true)}
    />
  );
}

/** 影视首页同款海报网格：3/4/6/8 列，16 本/页由调用方切片 */
function BookGrid({ books, onOpen }: { books: NovelBook[]; onOpen: (b: NovelBook) => void }) {
  return (
    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-2.5">
      {books.map((book, i) => (
        <BookCard key={`${book.bookUrl}-${i}`} book={book} onClick={() => onOpen(book)} />
      ))}
    </div>
  );
}

/** 漫画海报卡：2:3 封面（代理优先）、右上角最新章节角标、漫画名+作者 */
function BookCard({ book, onClick }: { book: NovelBook; onClick: () => void }) {
  const imageProxyMode = useAppStore((s) => s.imageProxyMode);
  const customImageProxy = useAppStore((s) => s.customImageProxy);
  const [imgFailed, setImgFailed] = useState(false);
  const badge = book.lastChapter
    ? book.lastChapter.replace(/^最新[章节]?[:：]?\s*/, '').slice(0, 12)
    : '';
  const sub = [book.author, book.kind].filter(Boolean).join(' · ');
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
        {book.cover && !imgFailed ? (
          book.cover.startsWith('/api/comic?') ? (
            // 原生源封面已走本站代理（含 XOR 解密），直出不二次代理
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={book.cover}
              alt={book.name}
              loading="lazy"
              className="w-full h-full object-cover"
              onError={() => setImgFailed(true)}
            />
          ) : (
          <SmartImage
            url={book.cover}
            mode={imageProxyMode === 'custom' && customImageProxy ? 'custom' : 'proxy'}
            customProxy={customImageProxy}
            alt={book.name}
            className="w-full h-full object-cover"
            onExhausted={() => setImgFailed(true)}
          />
          )
        ) : (
          <div className="w-full h-full flex items-center justify-center p-2">
            <span className="text-xs text-faint text-center break-words">{book.name}</span>
          </div>
        )}
        {badge && (
          <span className="absolute top-1.5 right-1.5 tag bg-black/70 text-accent font-medium max-w-[85%] truncate">
            {badge}
          </span>
        )}
      </div>
      <div className="p-2">
        <div className="text-xs font-medium text-content truncate" title={book.name}>
          {book.name}
        </div>
        {sub && <div className="text-[11px] text-faint truncate mt-0.5">{sub}</div>}
      </div>
    </div>
  );
}

function BookGridSkeleton() {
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

/** 分页控件：右下角，与影视首页一致 */
function Pager({
  page,
  pageCount,
  onChange,
}: {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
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
