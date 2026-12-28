import { ArrowLeft, ArrowRight, ArrowUpRight, List } from 'lucide-react';
import { docs, docsPath, type DocsEntry } from './docs-catalog';
import { buttonVariants } from './ui/button';

export function GuidePage({ entry, index, slug }: { entry: DocsEntry; index: number; slug?: string }) {
  const page = docs[index];
  const base = docsPath(slug);
  const links = entry.headings.filter(h => h.level <= 3).map(h =>
    <a key={h.id} href={'#' + h.id} className={h.level === 3 ? 'pl-5' : 'pl-3'}>{h.text}</a>);
  return (
    <>
      <header className="section-header">
        <div>
          <div className="mb-1.5 text-xs font-medium text-muted-foreground">{page.group}</div>
          <h1 className="page-heading">{entry.title}</h1>
        </div>
        <a href="/api-docs" target="_blank" rel="noopener" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          Campaign API explorer <ArrowUpRight />
        </a>
      </header>
      <div className="docs-layout">
        <article className="min-w-0">
          {!!links.length && <details className="docs-mobile">
            <summary><List className="mr-2 inline size-4" />On this page</summary>
            <nav className="docs-toc" aria-label="Article sections">{links}</nav>
          </details>}
          <div className="docs-article" dangerouslySetInnerHTML={{ __html: entry.html }} />
          <nav aria-label="Adjacent guides" className="mt-10 flex items-start justify-between gap-5 border-t pt-5 text-sm">
            {index > 0 && <a className="group min-w-0" href={base + docs[index - 1].id}>
              <span className="flex items-center gap-1 text-xs text-muted-foreground"><ArrowLeft className="size-3" />Previous</span>
              <span className="mt-1 block font-medium group-hover:underline">{docs[index - 1].label}</span>
            </a>}
            {index + 1 < docs.length && <a className="group ml-auto min-w-0 text-right" href={base + docs[index + 1].id}>
              <span className="flex items-center justify-end gap-1 text-xs text-muted-foreground">Next<ArrowRight className="size-3" /></span>
              <span className="mt-1 block font-medium group-hover:underline">{docs[index + 1].label}</span>
            </a>}
          </nav>
        </article>
        {!!links.length && <aside className="docs-outline">
          <h2 className="mb-3 flex items-center gap-2"><List className="size-4" />On this page</h2>
          <nav aria-label="On this page" className="docs-toc">{links}</nav>
        </aside>}
      </div>
    </>
  );
}
