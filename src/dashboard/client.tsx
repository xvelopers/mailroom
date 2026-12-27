import { hydrateRoot } from 'react-dom/client';
import { redirect, RouterProvider } from '@tanstack/react-router';
import type { MouseEvent } from 'react';
import { bindPageInteractions } from './interactions';
import { DASHBOARD_PAGE_TYPE, type DashboardPage } from './page-data';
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
  if (destination.pathname !== '/' && (!destination.pathname.startsWith('/p/') || destination.pathname.endsWith('/dns.txt'))) return;
  if (destination.pathname === location.pathname && destination.search === location.search) return;
  return destination.pathname + destination.search + destination.hash;
}

const dashboard = document.querySelector<HTMLElement>('#dashboard');
const content = dashboard?.querySelector('[data-page-content]');
if (dashboard && content && dashboard.dataset.shell && dashboard.dataset.title) {
  const initial: DashboardPage = {
    title: dashboard.dataset.title,
    shell: JSON.parse(dashboard.dataset.shell),
    html: content.innerHTML,
  };
  const initialPath = location.pathname + location.search;
  let initialPage: DashboardPage | undefined = initial;
  const router = createDashboardRouter({
    initialShell: initial.shell,
    mountPage: mountDashboardPage,
    updateTitle: (title) => { document.title = `${title} · Mailroom`; },
    getLinkDestination,
    preferences,
    loadPage: async (href, signal) => {
      const url = new URL(href, location.origin);
      if (initialPage && url.pathname + url.search === initialPath) {
        const page = initialPage;
        initialPage = undefined;
        return page;
      }

      const response = await fetch(url, { headers: { Accept: DASHBOARD_PAGE_TYPE }, signal, cache: 'no-store' });
      if (response.redirected) throw redirect({ href: response.url, reloadDocument: true, replace: true });
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith(DASHBOARD_PAGE_TYPE)) {
        throw new Error('Could not load the dashboard page');
      }
      return await response.json() as DashboardPage;
    },
  });
  // The initial loader data already came from the Worker with the server-rendered route.
  router.ssr = { manifest: undefined };
  await router.load();
  hydrateRoot(dashboard, <RouterProvider router={router} />);
}
