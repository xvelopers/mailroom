import { hydrateRoot } from 'react-dom/client';
import { redirect, RouterProvider } from '@tanstack/react-router';
import type { MouseEvent } from 'react';
import { bindPageInteractions } from './interactions';
import { DASHBOARD_PAGE_TYPE, MAIL_LIST_HEADER, type DashboardPage, type ReaderUpdate } from './page-data';
import { mailLink } from './inbox-views';
import { mountDashboardPage } from './page-runtime';
import { createDashboardRouter } from './router';
import './styles.css';

bindPageInteractions();

function readPreference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function savePreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Storage may be disabled. */ }
}

function applyTheme(dark: boolean) {
  document.documentElement.classList.toggle('dark', dark);
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#141414' : '#ffffff';
}

const preferences = {
  isRail: () => readPreference('mailroom.sidebar') === 'rail',
  setRail: (rail: boolean) => savePreference('mailroom.sidebar', rail ? 'rail' : 'full'),
  isDark: () => document.documentElement.classList.contains('dark'),
  setDark(dark: boolean) {
    applyTheme(dark);
    savePreference('mailroom.theme', dark ? 'dark' : 'light');
  },
  onThemeChange(update: (dark: boolean) => void) {
    const sync = (event: StorageEvent) => {
      if (event.key !== 'mailroom.theme' && event.key !== null) return;
      const dark = readPreference('mailroom.theme') === 'dark';
      applyTheme(dark);
      update(dark);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  },
};

function getLinkDestination(event: MouseEvent<HTMLDivElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
  const destination = new URL(link.href);
  if (destination.origin !== location.origin) return;
  if (destination.pathname !== '/' && !destination.pathname.startsWith('/docs/') && (!destination.pathname.startsWith('/p/') || destination.pathname.endsWith('/dns.txt'))) return;
  if (destination.pathname === location.pathname && destination.search === location.search) {
    // Let fragment links open the reply/forward disclosures. Re-clicking an active mail
    // link must not fall through to a native document load (which also discards drafts).
    if (!destination.hash && /^\/p\/[^/]+\/inbox(?:\/[^/]+)?$/.test(location.pathname)) event.preventDefault();
    return;
  }
  return destination.pathname + destination.search + destination.hash;
}

const dashboard = document.querySelector<HTMLElement>('#dashboard');
const content = dashboard?.querySelector('[data-page-content]');
if (dashboard && content && dashboard.dataset.shell && dashboard.dataset.title) {
  const initial: DashboardPage = {
    title: dashboard.dataset.title,
    shell: JSON.parse(dashboard.dataset.shell),
    mail: dashboard.dataset.mail ? JSON.parse(dashboard.dataset.mail) : undefined,
    html: dashboard.dataset.mail ? content.querySelector('[data-reader-content]')?.innerHTML ?? '' : content.innerHTML,
  };
  const initialPath = location.pathname + location.search;
  let initialPage: DashboardPage | undefined = initial;
  const router = createDashboardRouter({
    initialShell: initial.shell,
    mountPage: mountDashboardPage,
    updateTitle: (title) => { document.title = `${title} · Mailroom`; },
    getLinkDestination,
    preferences,
    loadPage: async (href, signal): Promise<DashboardPage> => {
      const url = new URL(href, location.origin);
      if (initialPage && url.pathname + url.search === initialPath) {
        const page = initialPage;
        initialPage = undefined;
        return page;
      }

      const current = router.state.matches.at(-1)?.loaderData as DashboardPage | undefined;
      const mail = current?.mail;
      const list = mail?.view;
      const path = url.pathname + url.search;
      const row = list && !list.unread && list.rows.find(m => mailLink(list, m.id) === path);
      const headers = new Headers({ Accept: DASHBOARD_PAGE_TYPE });
      if (url.pathname.split('/')[3] === 'inbox') {
        headers.set(MAIL_LIST_HEADER, row && mail ? mail.view.status + ':' + mail.stamp : 'full');
      }
      const response = await fetch(url, { headers, signal, cache: 'no-store' });
      if (response.redirected) throw redirect({ href: response.url, reloadDocument: true, replace: true });
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith(DASHBOARD_PAGE_TYPE)) {
        throw new Error('Could not load the dashboard page');
      }
      const result = await response.json() as DashboardPage | ReaderUpdate;
      if (!('reader' in result)) return result;
      const { selected, counts, now, ...updates } = result.reader;
      if (!current || !mail || !list || !row || row.id !== selected) throw new Error('Inbox selection changed');
      const rows = row.read_at == null ? list.rows.map(m => m.id === selected ? { ...m, read_at: now } : m) : list.rows;
      return {
        title: result.title, shell: current.shell, html: result.html,
        mail: { ...mail, ...updates, view: { ...list, rows, counts, selected, now } },
      };
    },
  });
  // The initial loader data already came from the Worker with the server-rendered route.
  router.ssr = { manifest: undefined };
  await router.load();
  hydrateRoot(dashboard, <RouterProvider router={router} />);
}
