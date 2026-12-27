import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import type { DashboardPage } from './page-data';
import { createDashboardRouter } from './router';
import { Alert } from './ui/alert';

export async function dashboardDocument(page: DashboardPage, href: string) {
  const router = createDashboardRouter({
    initialShell: page.shell,
    loadPage: async () => page,
  }, createMemoryHistory({ initialEntries: [href] }));
  await router.load();
  return documentHtml(<Layout title={page.title} dashboard={{ ...page, markup: renderToString(<RouterProvider router={router} />) }} />);
}

export function Layout({ title, children, dashboard }: { title: string; children?: ReactNode; dashboard?: DashboardPage & { markup: string } }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex" />
        <meta name="theme-color" content="#ffffff" />
        {/* Apply the saved palette before the stylesheet and React load. */}
        <script dangerouslySetInnerHTML={{ __html: `try {
          if (localStorage.getItem('mailroom.theme') === 'dark') {
            document.documentElement.classList.add('dark');
            document.querySelector('meta[name="theme-color"]').content = '#141414';
          }
        } catch {}` }} />
        <title>{`${title} · Mailroom`}</title>
        <link rel="icon" href="/assets/mailroom.svg" />
        {dashboard && <link rel="manifest" href="/assets/inbox.webmanifest" />}
        <link rel="stylesheet" href="/assets/dashboard.css" />
      </head>
      <body>
        {dashboard ? (
          <div id="dashboard" data-shell={JSON.stringify(dashboard.shell)} data-title={dashboard.title} dangerouslySetInnerHTML={{
            __html: dashboard.markup,
          }} />
        ) : (
          <main className="page-body public-page">{children}</main>
        )}
        <script type="module" src="/assets/dashboard.js" />
      </body>
    </html>
  );
}

export const documentHtml = (page: ReactNode) => '<!doctype html>' + renderToString(page);

export function Flash({ ok, err }: { ok?: string; err?: string }) {
  return (
    <>
      {ok && <Alert className="mb-4 border-success/20 bg-success-soft text-success" role="status">{ok}</Alert>}
      {err && <Alert className="mb-4 border-destructive/20 bg-destructive/5 text-destructive">{err}</Alert>}
    </>
  );
}
