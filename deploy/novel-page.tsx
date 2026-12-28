'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Header } from '@/components/header';
import { SiteFooter } from '@/components/site-footer';
import { Spinner } from '@/components/states';
import { useToast } from '@/components/toast';
import { api } from '@/lib/client-api';
import { allBookCollections, useAppStore } from '@/lib/store';
import type { BookSourceInfo, NovelBook, NovelChapter } from '@/lib/types';
import { cn } from '@/lib/utils';

/**
 * 小说页：选书源（合集展开，成人源受黄色过滤控制）、搜索书名、
 * 书籍详情、章节目录、正文阅读（上一章/下一章、字号调节）。
 * 书源合集在设置 → 源管理 → 书源增删，规则解析在服务端。
 */

type View =
  | { kind: 'search' }
  | { kind: 'info'; book: NovelBook; tocUrl: string }
  | { kind: 'toc'; book: NovelBook; chapters: NovelChapter[] }
  | { kind: 'read'; book: NovelBook; chapters: NovelChapter[]; index: number };

const FONT_KEY = 'sandrass-novel-font-size';

export default function NovelPage() {
  const bookEnvCollections = useAppStore((s) => s.bookEnvCollections);
  const customBookCollections = useAppStore((s) => s.customBookCollections);
  const selectedBookSource = useAppStore((s) => s.selectedBookSource);
  const yellowFilter = useAppStore((s) => s.yellowFilter);
  const { toast } = useToast();

  const collections = useMemo(
    () => allBookCollections({ bookEnvCollections, customBookCollections }),
    [bookEnvCollections, customBookCollections]
  );
  const customUrls = useMemo(
    () => customBookCollections.map((c) => c.url),
    [customBookCollections]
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
        selectedBookSource &&
        s.collection === selectedBookSource.collection &&
        s.name === selectedBookSource.name
    ) ?? visibleSources[0];

  const [view, setView] = useState<View>({ kind: 'search' });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NovelBook[]>([]);
  const [resultsSource, setResultsSource] = useState<BookSourceInfo | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);

  const [paragraphs, setParagraphs] = useState<string[]>([]);
  const [fontSize, setFontSize] = useState(18);
  const readTopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(FONT_KEY));
      if (saved >= 14 && saved <= 28) setFontSize(saved);
    } catch {
      /* 隐私模式忽略 */
    }
  }, []);

  const changeFont = (delta: number) => {
    setFontSize((prev) => {
      const next = Math.min(28, Math.max(14, prev + delta));
      try {
        localStorage.setItem(FONT_KEY, String(next));
      } catch {
        /* 忽略 */
      }
      return next;
    });
  };

  // 展开合集为书源清单（预置合集服务端已知，只传自加合集地址）
  useEffect(() => {
    let cancelled = false;
    setSourcesLoading(true);
    api
      .novelSources(customUrls)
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
          setSourcesError(err instanceof Error ? err.message : '书源清单加载失败');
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
        toast('还没有可用书源，请先到设置 → 书源添加合集', 'warning');
        return;
      }
      setBusy('search');
      setError('');
      try {
        const res = await api.novelSearch(q, source);
        setResults(res.list);
        setResultsSource(source);
        setSearched(true);
        setView({ kind: 'search' });
      } catch (err) {
        setError(err instanceof Error ? err.message : '搜索失败，换个书源试试');
        setResults([]);
        setSearched(true);
      } finally {
        setBusy('');
      }
    },
    [source, toast]
  );

  const openBook = useCallback(
    async (book: NovelBook) => {
      const src = resultsSource ?? source;
      if (!src) return;
      setBusy('info');
      setError('');
      try {
        const res = await api.novelInfo(book.bookUrl, book.name, src);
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
    [resultsSource, source, toast]
  );

  const openToc = useCallback(
    async (book: NovelBook, tocUrl: string) => {
      const src = resultsSource ?? source;
      if (!src) return;
      setBusy('toc');
      try {
        const res = await api.novelToc(tocUrl, src);
        if (res.list.length === 0) {
          toast('目录为空，这个书源可能解析不了该书', 'warning');
          return;
        }
        setView({ kind: 'toc', book, chapters: res.list });
      } catch (err) {
        toast(err instanceof Error ? err.message : '目录加载失败', 'error');
      } finally {
        setBusy('');
      }
    },
    [resultsSource, source, toast]
  );

  const openChapter = useCallback(
    async (book: NovelBook, chapters: NovelChapter[], index: number) => {
      const src = resultsSource ?? source;
      const chapter = chapters[index];
      if (!src || !chapter) return;
      setBusy('content');
      try {
        const res = await api.novelContent(chapter.url, src);
        if (res.paragraphs.length === 0) {
          toast('正文为空，这个书源可能解析不了该章', 'warning');
          return;
        }
        setParagraphs(res.paragraphs);
        setView({ kind: 'read', book, chapters, index });
        requestAnimationFrame(() =>
          readTopRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' })
        );
      } catch (err) {
        toast(err instanceof Error ? err.message : '正文加载失败', 'error');
      } finally {
        setBusy('');
      }
    },
    [resultsSource, source, toast]
  );

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-6">
        <h1 className="text-xl font-bold text-content mb-1">小说</h1>
        <p className="text-sm text-muted mb-4">
          选书源搜索书名，点开看详情、目录与正文。书源合集可在设置 → 源管理 → 书源增删。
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
            aria-label="搜索书名"
            placeholder="搜索书名 / 作者..."
            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
          <select
            className="input w-auto max-w-[220px]"
            aria-label="书源"
            value={source ? `${source.collection} ${source.name}` : ''}
            onChange={(e) => {
              const [collection, name] = e.target.value.split(' ');
              useAppStore.getState().setSelectedBookSource({ collection, name });
            }}
          >
            {visibleSources.length === 0 && (
              <option value="">{sourcesLoading ? '书源加载中...' : '无可用书源'}</option>
            )}
            {visibleSources.map((s) => (
              <option key={`${s.collection} ${s.name}`} value={`${s.collection} ${s.name}`}>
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
          <p className="text-sm text-muted mb-3">{sourcesError}，其余书源可正常使用。</p>
        )}
        {busy && busy !== 'search' && (
          <div className="flex items-center gap-2 text-sm text-muted mb-3">
            <Spinner /> 加载中...
          </div>
        )}

        {view.kind === 'search' && (
          <>
            {error && <p className="text-sm text-red-400 mb-3">{error}</p>}
            {searched && !error && results.length === 0 && busy !== 'search' && (
              <p className="text-sm text-muted">没有找到，换个关键词或书源试试。</p>
            )}
            <ul className="space-y-2">
              {results.map((book, i) => (
                <li key={`${book.bookUrl}-${i}`}>
                  <button
                    className="w-full text-left bg-card rounded-lg p-3 hover:bg-hover/50 transition-colors flex gap-3"
                    onClick={() => void openBook(book)}
                  >
                    {book.cover ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={book.cover}
                        alt=""
                        className="w-12 h-16 object-cover rounded shrink-0"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <div className="w-12 h-16 rounded bg-chip shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-content truncate">{book.name}</div>
                      <div className="text-xs text-muted truncate">
                        {[book.author, book.kind, book.wordCount].filter(Boolean).join(' · ')}
                      </div>
                      {book.lastChapter && (
                        <div className="text-xs text-faint truncate">最新：{book.lastChapter}</div>
                      )}
                      {book.intro && (
                        <div className="text-xs text-faint line-clamp-2 mt-1">{book.intro}</div>
                      )}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {view.kind === 'info' && (
          <div className="bg-card rounded-lg p-4">
            <button className="btn-ghost btn-sm mb-3" onClick={() => setView({ kind: 'search' })}>
              ← 返回搜索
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
                ← 返回搜索
              </button>
              <h2 className="text-base font-bold text-content truncate">
                {view.book.name} · 共 {view.chapters.length} 章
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
              <div className="flex items-center gap-1">
                <button className="btn-ghost btn-sm" onClick={() => changeFont(-1)} aria-label="减小字号">
                  A-
                </button>
                <span className="text-xs text-muted w-8 text-center">{fontSize}</span>
                <button className="btn-ghost btn-sm" onClick={() => changeFont(1)} aria-label="增大字号">
                  A+
                </button>
              </div>
            </div>
            <article
              className={cn('bg-card rounded-lg p-4 sm:p-6 text-content')}
              style={{ fontSize, lineHeight: 1.9 }}
            >
              {paragraphs.map((p, i) => (
                <p key={i} className="mb-4 indent-[2em] break-words">
                  {p}
                </p>
              ))}
            </article>
            <div className="flex justify-between gap-2 mt-4">
              <button
                className="btn-ghost"
                disabled={view.index <= 0 || busy === 'content'}
                onClick={() => void openChapter(view.book, view.chapters, view.index - 1)}
              >
                上一章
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
                下一章
              </button>
            </div>
          </div>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
