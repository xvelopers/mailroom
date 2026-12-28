import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import { docGroups, docs, docsPath, type SearchSection } from './docs-catalog';
import { Input } from './ui/input';

export function DocsNav({ slug, guide, row }: { slug?: string; guide: string; row: string }) {
  const base = docsPath(slug);
  const [query, setQuery] = useState('');
  const [sections, setSections] = useState<SearchSection[]>();
  const [failed, setFailed] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  // This component also renders in a Worker, whose HTMLDivElement has no DOM methods.
  function findLink(selector: string) {
    type LinkList = { querySelector(s: string): { click(): void; scrollIntoView(options: { block: 'nearest' }): void } | null };
    return (list.current as LinkList | null)?.querySelector(selector);
  }
  const search = query.trim().toLowerCase();
  useEffect(() => {
    if (!search || sections || failed) return;
    const controller = new AbortController();
    fetch('/assets/guides/search.json', { signal: controller.signal })
      .then(response => response.json() as Promise<SearchSection[]>)
      .then(setSections)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [!!search, sections, failed]);
  useEffect(() => {
    if (!search) findLink('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [guide, search]);

  const results = !search ? [] : docs.flatMap(page => {
    const matches = sections?.filter(s => s.page === page.id && (s.title + ' ' + s.text).toLowerCase().includes(search)) ?? [];
    const exact = matches.find(s => s.title.toLowerCase() === search);
    const heading = matches.find(s => s.title.toLowerCase().includes(search));
    const label = page.label.toLowerCase();
    const byName = label.includes(search);
    if (!byName && !matches.length) return [];
    const rank = label === search ? 0 : exact ? 1 : byName ? 2 : heading ? 3 : 4;
    return [{ ...page, rank, hit: rank === 0 || rank === 2 ? undefined : exact ?? heading ?? matches[0] }];
  }).sort((a, b) => a.rank - b.rank);
  return (
    <nav aria-label="Documentation" className="flex min-h-0 flex-1 flex-col gap-3 px-2.5 py-3">
      <a className={row} href={slug ? '/p/' + encodeURIComponent(slug) : '/'} aria-label="Back to dashboard" title="Back to dashboard">
        <ArrowLeft className="size-4" />Back to dashboard
      </a>
      <label className="relative mx-1 block">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
        <Input type="search" aria-label="Search documentation" placeholder="Search docs…" className="h-8.5 pl-8 md:text-[13px]"
          value={query} onChange={event => setQuery((event.target as unknown as { value: string }).value)}
          onKeyDown={event => {
            if (event.key === 'Escape') setQuery('');
            if (event.key === 'Enter' && search) findLink('a')?.click();
          }} />
      </label>
      <div ref={list} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain py-1">
        {search ? <div>
          <p role="status" className="mb-1 px-2.5 text-xs text-muted-foreground">
            {failed ? 'Searching titles only' : !sections ? 'Searching…' : results.length ? 'Results' : 'No matching guides'}
          </p>
          {results.map(({ id, label, hit }) =>
            <a key={id} href={base + id + (hit?.id ? '#' + hit.id : '')}
              className="block rounded-md px-2.5 py-2 text-[13px] hover:bg-accent" onClick={() => setQuery('')}>
              {label}{hit?.id && <span className="block truncate text-xs text-muted-foreground">{hit.title}</span>}
            </a>)}
        </div> : docGroups.map(group => <div key={group.title}>
          <div className="mb-1 px-2.5 text-xs text-muted-foreground">{group.title}</div>
          {group.pages.map(([id, label]) => <a key={id} href={base + id} className={row}
            title={label} aria-label={label} aria-current={guide === id ? 'page' : undefined}>
            <span className="truncate">{label}</span>
          </a>)}
        </div>)}
      </div>
    </nav>
  );
}
