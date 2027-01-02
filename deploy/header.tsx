'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ThemeToggle } from './theme';
import dynamic from 'next/dynamic';
// 设置抽屉/历史面板体积大且低频打开，懒加载拆出首屏包
const SourceManagerDrawer = dynamic(() => import('./source-manager').then((m) => m.SourceManagerDrawer), { ssr: false });
const HistoryPanel = dynamic(() => import('./history-panel').then((m) => m.HistoryPanel), { ssr: false });
import { requestShowDownloadManager } from './download-manager';
import { Icon, type IconName } from './icon';
import { SearchHistoryDropdown, useSearchHistory } from './search-history';
import { useToast } from './toast';
import { cn } from '@/lib/utils';

/** 旧版设置按钮显隐的 localStorage 键：现改为自动隐藏，挂载时清理旧值，刷新必隐藏 */
const SETTINGS_VISIBLE_KEY = 'sandrass-settings-visible';
/** 设置按钮显示后自动隐藏的延时（设置抽屉打开期间不计时，关闭后重新计时） */
const SETTINGS_AUTO_HIDE_MS = 60_000;
/** logo 连点计数存 sessionStorage：跨页面跳转 Header 重挂载也不丢计数 */
const LOGO_TAP_KEY = 'sandrass-logo-taps';

/** 顶部导航：Logo、搜索框（首页外）、历史、设置 */
export function Header({ showSearch = false }: { showSearch?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** 移动端（<sm）折叠菜单：窄屏放不下 5 个导航项 + 3 个图标按钮 */
  const [menuOpen, setMenuOpen] = useState(false);
  const [query, setQuery] = useState('');
  // 设置按钮默认隐藏且自动隐藏：连续点击左上角 logo 5 次（间隔 2 秒内）显示，
  // 显示后 60 秒自动隐藏（抽屉打开期间不计时），不持久化，刷新/重开必隐藏
  const [settingsVisible, setSettingsVisible] = useState(false);
  const settingsHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { toast } = useToast();
  useEffect(() => {
    // 清理旧版持久化状态，避免曾经显示过设置按钮的浏览器一直露着
    try {
      localStorage.removeItem(SETTINGS_VISIBLE_KEY);
    } catch {
      /* localStorage 不可用时保持默认隐藏 */
    }
  }, []);
  // 自动隐藏计时：按钮可见且设置抽屉未打开时，60 秒后自动隐藏；
  // 打开抽屉暂停计时，关闭抽屉重新计 60 秒；手动隐藏/卸载时清计时器
  useEffect(() => {
    if (!settingsVisible || settingsOpen) return;
    settingsHideTimer.current = setTimeout(() => {
      setSettingsVisible(false);
    }, SETTINGS_AUTO_HIDE_MS);
    return () => {
      if (settingsHideTimer.current) clearTimeout(settingsHideTimer.current);
      settingsHideTimer.current = null;
    };
  }, [settingsVisible, settingsOpen]);

  const onLogoClick = (e: React.MouseEvent) => {
    // 单点回默认主页：清掉首页分类/页码/滚动的保持状态（最新更新第 1 页），
    // 并通知首页清搜索词/结果分页；5 连击切换设置按钮的计数照常进行，不受影响
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const key = sessionStorage.key(i);
        if (key?.startsWith('sandrass-home-state:')) sessionStorage.removeItem(key);
      }
      window.dispatchEvent(new Event('sandrass:reset-home'));
    } catch {
      /* 存储不可用时不影响回首页 */
    }
    if (pathname === '/' && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      // 已在首页：Link 跳同路径不会重置分类/搜索状态，改为手动清 ?s= 并回顶部
      e.preventDefault();
      router.replace('/', { scroll: false });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    // 连点计数（间隔 2 秒内累计 5 次切换设置按钮显隐）
    try {
      const now = Date.now();
      const prev = JSON.parse(sessionStorage.getItem(LOGO_TAP_KEY) || 'null') as {
        count: number;
        last: number;
      } | null;
      const count = prev && now - prev.last <= 2000 ? prev.count + 1 : 1;
      if (count >= 5) {
        sessionStorage.removeItem(LOGO_TAP_KEY);
        setSettingsVisible((v) => {
          const next = !v;
          if (!next) setSettingsOpen(false);
          toast(next ? '设置按钮已显示，60 秒后自动隐藏' : '设置按钮已隐藏', 'success');
          return next;
        });
      } else {
        sessionStorage.setItem(LOGO_TAP_KEY, JSON.stringify({ count, last: now }));
      }
    } catch {
      /* 存储不可用时不影响回首页 */
    }
  };
  // 「隐藏设置」按钮：立即隐藏设置按钮（含本按钮），5 连点 logo 可再显示
  const hideSettings = () => {
    setSettingsVisible(false);
    setSettingsOpen(false);
    toast('设置按钮已隐藏', 'success');
  };
  // 与首页搜索框共用同一套「最近搜索」下拉逻辑
  const searchHistory = useSearchHistory(query);

  const closeMenu = () => setMenuOpen(false);

  const submitSearch = (text: string) => {
    const q = text.trim().slice(0, 100);
    if (!q) return;
    searchHistory.close();
    closeMenu();
    router.push(`/?s=${encodeURIComponent(q)}`, { scroll: false });
    // 顶栏搜索一并写入最近搜索（此前只有首页会记录）
    searchHistory.record(q);
  };

  const pickHistory = (text: string) => {
    setQuery(text);
    submitSearch(text);
  };

  return (
    <>
      <header className="sticky top-0 z-40 header-glass border-b border-line/60">
        <div className="max-w-6xl mx-auto px-4 h-14 flex items-center gap-2 sm:gap-3">
          <Link href="/" aria-label="sandrass 首页" onClick={onLogoClick} className="flex items-center gap-2 shrink-0 group">
            <span className="logo-mark" aria-hidden="true">s</span>
            <span className="text-lg font-extrabold tracking-tight brand-gradient hidden xs:inline sm:inline">sandrass</span>
          </Link>

          {showSearch && (
            <form
              className="flex-1 max-w-xl hidden sm:block"
              onSubmit={(e) => {
                e.preventDefault();
                submitSearch(query);
              }}
            >
              <div ref={searchHistory.containerRef} className="relative">
                <input
                  className={cn(
                    'input w-full h-9',
                    // 展开时：上圆角与外框沿用聚焦样式，底边改为内部分隔线，与下拉拼成同一面板
                    searchHistory.visible &&
                      'rounded-b-none border-accent border-b-line bg-surface-raised focus-visible:ring-0'
                  )}
                  aria-label="搜索影片"
                  placeholder="搜索影片..."
                  value={query}
                  maxLength={100}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    searchHistory.resetActive();
                  }}
                  onFocus={searchHistory.onFocus}
                  onKeyDown={(e) => searchHistory.onKeyDown(e, pickHistory)}
                  role="combobox"
                  aria-expanded={searchHistory.visible}
                  aria-controls="header-search-history"
                  aria-autocomplete="list"
                  aria-activedescendant={
                    searchHistory.visible && searchHistory.activeIndex >= 0
                      ? `header-search-history-${searchHistory.activeIndex}`
                      : undefined
                  }
                />
                {searchHistory.visible && (
                  <SearchHistoryDropdown
                    id="header-search-history"
                    matches={searchHistory.matches}
                    activeIndex={searchHistory.activeIndex}
                    onPick={pickHistory}
                    onRemove={searchHistory.remove}
                    onClearAll={searchHistory.clearAll}
                  />
                )}
              </div>
            </form>
          )}

          {/* 窄屏占位：把导航推到右侧（桌面搜索框已用 flex-1 占位，这里只为 <sm 留白） */}
          <div className="flex-1 sm:hidden" />

          {/* 桌面 / 平板：完整导航 */}
          <nav className="hidden sm:flex items-center gap-1 ml-auto">
            <HeaderLink href="/" active={pathname === '/'}>
              点播
            </HeaderLink>
            <HeaderLink href="/live" active={pathname === '/live'}>
              直播
            </HeaderLink>
            <HeaderLink href="/music" active={pathname === '/music'}>
              音乐
            </HeaderLink>
            <HeaderLink href="/novel" active={pathname === '/novel'}>
              小说
            </HeaderLink>
            <HeaderLink href="/comic" active={pathname === '/comic'}>
              漫画
            </HeaderLink>
            <HeaderLink href="/game" active={pathname === '/game'}>
              游戏
            </HeaderLink>
            <HeaderLink href="/about" active={pathname === '/about'}>
              关于
            </HeaderLink>
            <ThemeToggle />
            <IconButton label="观看历史" onClick={() => setHistoryOpen(true)}>
              <Icon name="clock" />
            </IconButton>
            <IconButton label="下载管理" onClick={requestShowDownloadManager}>
              <Icon name="download" />
            </IconButton>
            {settingsVisible && (
              <>
                <IconButton label="设置" onClick={() => setSettingsOpen(true)}>
                  <Icon name="gear" />
                </IconButton>
                <HideSettingsButton onClick={hideSettings} />
              </>
            )}
          </nav>

          {/* 手机：设置直接露出（最常用），其余收进汉堡菜单 */}
          <div className="sm:hidden flex items-center gap-1 shrink-0">
            {/* 与菜单项一致：打开抽屉前先收起菜单，否则关掉设置后汉堡菜单还摊在那儿 */}
            {settingsVisible && (
              <>
                <IconButton
                  label="设置"
                  onClick={() => {
                    closeMenu();
                    setSettingsOpen(true);
                  }}
                >
                  <Icon name="gear" />
                </IconButton>
                <HideSettingsButton
                  onClick={() => {
                    closeMenu();
                    hideSettings();
                  }}
                />
              </>
            )}
            <IconButton
              label={menuOpen ? '关闭菜单' : '打开菜单'}
              expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <Icon name={menuOpen ? 'close' : 'menu'} />
            </IconButton>
          </div>
        </div>

        {/* 手机折叠菜单：链接 + 次要操作；点任一项后自动收起 */}
        {menuOpen && (
          <nav
            aria-label="主菜单"
            className="sm:hidden border-t border-line bg-surface/95 backdrop-blur px-3 py-2 pb-[calc(0.5rem_+_env(safe-area-inset-bottom))] animate-fade-in"
          >
            {/* 直播页顶栏有搜索框（<sm 隐藏）：这里补一个入口，进了直播页再搜频道 */}
            <div className="grid grid-cols-2 gap-1.5">
              <MenuRow href="/" active={pathname === '/'} icon="link" onNavigate={closeMenu}>
                点播
              </MenuRow>
              <MenuRow href="/live" active={pathname === '/live'} icon="bolt" onNavigate={closeMenu}>
                直播
              </MenuRow>
              <MenuRow href="/music" active={pathname === '/music'} icon="link" onNavigate={closeMenu}>
                音乐
              </MenuRow>
              <MenuRow href="/novel" active={pathname === '/novel'} icon="link" onNavigate={closeMenu}>
                小说
              </MenuRow>
              <MenuRow href="/comic" active={pathname === '/comic'} icon="link" onNavigate={closeMenu}>
                漫画
              </MenuRow>
              <MenuRow href="/game" active={pathname === '/game'} icon="link" onNavigate={closeMenu}>
                游戏
              </MenuRow>
              <MenuRow href="/about" active={pathname === '/about'} icon="alert" onNavigate={closeMenu}>
                关于
              </MenuRow>
              <MenuAction
                icon="clock"
                onClick={() => {
                  closeMenu();
                  setHistoryOpen(true);
                }}
              >
                观看历史
              </MenuAction>
              <MenuAction
                icon="download"
                onClick={() => {
                  closeMenu();
                  requestShowDownloadManager();
                }}
              >
                下载管理
              </MenuAction>
            </div>
            <div className="mt-1.5 flex items-center justify-between rounded-lg bg-chip px-3 py-2">
              <span className="text-xs text-muted">外观主题</span>
              <ThemeToggle />
            </div>
          </nav>
        )}
      </header>

      <SourceManagerDrawer open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <HistoryPanel open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </>
  );
}

function HeaderLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={cn(
        'px-2.5 py-1.5 rounded-md text-sm transition-colors',
        active ? 'text-content bg-hover' : 'text-muted hover:text-content'
      )}
    >
      {children}
    </Link>
  );
}

function IconButton({
  label,
  onClick,
  expanded,
  children,
}: {
  label: string;
  onClick: () => void;
  /** 展开态按钮（汉堡菜单）需要 aria-expanded 告知辅助技术 */
  expanded?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      className="p-2 rounded-md text-muted hover:text-content hover:bg-hover transition-colors"
      title={label}
      aria-label={label}
      aria-expanded={expanded}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** 设置按钮旁的「隐藏设置」：点击后设置按钮与本按钮一起消失 */
function HideSettingsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="px-2 py-1.5 rounded-md text-xs text-muted hover:text-content hover:bg-hover transition-colors whitespace-nowrap"
      title="隐藏设置按钮"
      aria-label="隐藏设置"
      onClick={onClick}
    >
      隐藏设置
    </button>
  );
}

/** 手机折叠菜单里的导航项（整行可点，40px 高） */
function MenuRow({
  href,
  active,
  icon,
  onNavigate,
  children,
}: {
  href: string;
  active: boolean;
  icon: IconName;
  onNavigate: () => void;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className={cn(
        'flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm transition-colors',
        active ? 'bg-hover text-content' : 'text-muted hover:bg-hover hover:text-content'
      )}
    >
      <Icon name={icon} className="w-4 h-4 shrink-0" />
      {children}
    </Link>
  );
}

/** 手机折叠菜单里的动作项（打开抽屉，不是跳转） */
function MenuAction({
  icon,
  onClick,
  children,
}: {
  icon: IconName;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2 rounded-lg px-3 py-2.5 text-sm text-muted hover:bg-hover hover:text-content transition-colors text-left"
    >
      <Icon name={icon} className="w-4 h-4 shrink-0" />
      {children}
    </button>
  );
}
