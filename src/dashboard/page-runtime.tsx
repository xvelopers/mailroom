import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import type { ActivityProps } from './activity';
import { ResourceDialog } from './resource-sheet';
import { mountSelects } from './mount-selects';
import { bindPageEditors } from './interactions';
import { mountInboxPush } from './inbox-push';
import { mailQuery } from './inbox-views';
import { formattedMail } from '../services/inboxFormat';
import type { SequenceFlowProps } from './sequence-flow';

function observeStacking(group: HTMLDivElement, divider: HTMLDivElement, setStacked: (stacked: boolean) => void) {
  const update = () => setStacked(getComputedStyle(divider).display === 'none');
  const observer = new ResizeObserver(update);
  observer.observe(group);
  update();
  return () => observer.disconnect();
}

/** Received mail renders in a sandboxed frame without scripts; grow it to its content so the page scrolls, not the frame. */
function fitMailFrame(frame: HTMLIFrameElement, signal: AbortSignal) {
  // Measuring the frame itself adds its previous height on every resize.
  const observer = new ResizeObserver(() => {
    const body = frame.contentDocument?.body;
    if (body) frame.style.height = `${body.scrollHeight}px`;
  });
  const observeBody = () => {
    observer.disconnect();
    const body = frame.contentDocument?.body;
    if (body) observer.observe(body);
  };
  frame.addEventListener('load', observeBody, { signal });
  observeBody();
  signal.addEventListener('abort', () => observer.disconnect());
}

// Restore the position when returning from the single-pane mobile reader.
let lastList: { url: string; top: number } | undefined;

function bindMailList(element: HTMLElement, signal: AbortSignal, navigate: (href: string) => void) {
  const url = element.querySelector<HTMLElement>('[data-list-url]')?.dataset.listUrl;
  const list = element.querySelector<HTMLElement>('[data-message-list]');
  if (!list || !url) return;
  list.scrollTop = lastList?.url === url ? lastList.top : 0;
  const reader = element.querySelector<HTMLElement>('.mail-reader');
  if (reader) reader.scrollTop = 0;
  list.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
  list.addEventListener('scroll', () => {
    if (list.clientHeight) lastList = { url, top: list.scrollTop };
  }, { signal });
  list.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const row = event.target instanceof Element && event.target.closest('li');
    if (!row) return;
    event.preventDefault();
    const sibling = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
    sibling?.querySelector('a')?.focus();
  }, { signal });
  const search = element.querySelector<HTMLFormElement>('form.mail-search');
  search?.addEventListener('mailroom-select', () => search.requestSubmit(), { signal });
  search?.addEventListener('submit', event => {
    event.preventDefault();
    const data = new FormData(search);
    const field = (name: string) => String(data.get(name) || '').trim();
    const folder = field('status');
    const label = folder.startsWith('label:') ? folder.slice(6) : undefined;
    navigate(new URL(search.action).pathname + mailQuery({
      status: folder === 'inbox' || label ? undefined : folder,
      mailbox: field('mailbox'), q: field('q'), unread: folder === 'sent' || folder === 'drafts' ? undefined : field('unread'), label,
    }));
  }, { signal });
  if (reader) bindMailMoves(reader, signal, navigate);
}

function bindMailEditor(editor: HTMLElement, signal: AbortSignal, refresh: () => Promise<void>, navigate: (href: string) => void) {
  // Keep the text and selected files in place when validation fails. Never retry a send automatically.
  const form = editor.closest('form')!;
  const error = editor.querySelector<HTMLElement>('[data-editor-error]')!;
  const submitters = Array.from(form.querySelectorAll<HTMLButtonElement>('button[type="submit"]:enabled'));
  let busy = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(form, event.submitter);
    if (data.get('intent') !== 'draft' && data.get('intent') !== 'send') return;
    busy = true;
    submitters.forEach(button => { button.disabled = true; });
    error.hidden = true;
    try {
      const response = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: data, signal });
      if (response.status === 413) throw new RangeError();
      const result = await response.json() as { error?: string; href?: string };
      if (signal.aborted) return;
      if (result.error) {
        error.textContent = result.error;
        error.hidden = false;
      } else if (result.href === location.pathname + location.search) await refresh();
      else if (result.href) navigate(result.href);
      else throw new Error();
    } catch (reason) {
      if (!signal.aborted) {
        error.textContent = reason instanceof RangeError ? 'Attachments must total 5 MB or less.'
          : 'Could not confirm the result. Check Drafts or Sent before trying again.';
        error.hidden = false;
      }
    } finally {
      busy = false;
      submitters.forEach(button => { button.disabled = false; });
    }
  }, { signal });
  const body = editor.querySelector('textarea')!;
  const rich = editor.querySelector<HTMLInputElement>('[name="rich"]')!;
  const preview = editor.querySelector<HTMLElement>('[data-rich-preview]')!;
  const update = () => {
    preview.hidden = !rich.checked;
    if (rich.checked) preview.querySelector('[data-preview-content]')!.innerHTML = formattedMail(body.value);
  };
  body.addEventListener('input', update, { signal });
  rich.addEventListener('change', update, { signal });
  const insert = (text: string) => {
    body.setRangeText(text, body.selectionStart, body.selectionEnd, 'end');
    body.focus();
    update();
  };
  editor.querySelectorAll<HTMLButtonElement>('[data-format]').forEach(button => {
    button.addEventListener('click', () => {
      const mark = button.dataset.format!;
      const selection = body.value.slice(body.selectionStart, body.selectionEnd);
      rich.checked = true;
      insert(mark === '- ' ? selection.replace(/^/gm, '- ') : mark + selection + mark);
      if (!selection && mark !== '- ') body.selectionEnd = body.selectionStart = body.selectionStart - mark.length;
    }, { signal });
  });
  const saved = editor.querySelector<HTMLSelectElement>('[data-insert]');
  saved?.addEventListener('change', () => {
    if (saved.value) {
      const signature = saved.selectedOptions[0]?.dataset.kind === 'signature';
      const before = body.value.slice(0, body.selectionStart);
      const separator = !signature || !before.trim() || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
      insert(separator + saved.value);
    }
    saved.selectedIndex = 0;
  }, { signal });
  const suggest = editor.querySelector<HTMLButtonElement>('[data-suggest]');
  if (!suggest) return;
  const output = editor.querySelector<HTMLElement>('[data-ai-output]')!;
  const actions = editor.querySelector<HTMLElement>('[data-ai-actions]')!;
  const clear = () => { output.textContent = ''; actions.hidden = true; };
  editor.querySelector('[data-dismiss-suggestion]')!.addEventListener('click', clear, { signal });
  editor.querySelector('[data-use-suggestion]')!.addEventListener('click', () => {
    insert(output.textContent ?? '');
    clear();
  }, { signal });
  suggest.addEventListener('click', async () => {
    suggest.disabled = true;
    actions.hidden = true;
    output.textContent = 'Drafting…';
    try {
      const response = await fetch(suggest.dataset.suggest!, {
        method: 'POST', headers: { Accept: 'application/json' }, signal,
      });
      if (!response.ok || response.redirected) throw new Error();
      const data = await response.json() as { suggestion: string };
      output.textContent = data.suggestion;
      actions.hidden = false;
    } catch {
      if (!signal.aborted) output.textContent = 'Could not generate a suggestion. You can still write your reply.';
    } finally { suggest.disabled = false; }
  }, { signal });
}

// Only enhance the reversible folder moves. Sending a reply or forward retains the normal form flow.
function bindMailMoves(reader: HTMLElement, signal: AbortSignal, navigate: (href: string) => void) {
  const buttons = reader.querySelectorAll<HTMLButtonElement>('[data-mail-move] button');
  const error = reader.querySelector<HTMLElement>('[data-mail-error]');
  let busy = false;
  reader.addEventListener('submit', async event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute('data-mail-move')) return;
    event.preventDefault();
    if (busy) return;
    busy = true;
    const previous = location.href;
    buttons.forEach(button => { button.disabled = true; });
    if (error) error.hidden = true;
    try {
      const response = await fetch(form.action, {
        method: 'POST', body: new FormData(form), headers: { Accept: 'application/json' }, signal,
      });
      if (response.redirected) return location.assign(response.url);
      if (!response.ok) throw new Error('Move failed');
      const { href } = await response.json() as { href: string };
      if (!signal.aborted && location.href === previous) navigate(href);
    } catch {
      if (!signal.aborted && error) {
        error.textContent = 'Could not confirm the move. Check the folder before trying again.';
        error.hidden = false;
      }
    } finally {
      busy = false;
      buttons.forEach(button => { button.disabled = false; });
    }
  }, { signal });
}

const INBOX_POLL_MS = 60_000;

/**
 * The Inbox list stays current while it's open: once a minute while the tab is visible, and right away
 * when you come back to it. It asks only for a stamp and reloads the page data when that changed.
 */
function keepInboxLive(live: HTMLElement, element: HTMLDivElement, refresh: () => Promise<void>, signal: AbortSignal) {
  const url = live.dataset.inboxLive!;
  let busy = false;
  const check = async () => {
    if (busy || signal.aborted || document.visibilityState !== 'visible') return;
    // Don't redraw under someone typing in the filter.
    if (document.activeElement instanceof HTMLInputElement && element.contains(document.activeElement)) return;
    busy = true;
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' }, cache: 'no-store', signal });
      if (!response.ok || response.redirected) return;
      const { stamp } = await response.json() as { stamp: string };
      if (stamp !== live.dataset.stamp && !signal.aborted) await refresh();
    } catch {
      // Offline or navigating away: try again next time.
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(check, INBOX_POLL_MS);
  const onVisible = () => { if (document.visibilityState === 'visible') void check(); };
  document.addEventListener('visibilitychange', onVisible, { signal });
  signal.addEventListener('abort', () => clearInterval(timer));
}

function mountSheetFields(element: HTMLDivElement, source: HTMLTemplateElement) {
  element.replaceChildren(document.importNode(source.content, true));
  const controller = new AbortController();
  const { signal } = controller;
  const roots: Root[] = [];
  const article = element.querySelector<HTMLElement>('.docs-article');
  if (article) {
    const main = element.closest('main')!;
    const headings = [...article.querySelectorAll<HTMLElement>('[id]:is(h2,h3,h4)')].reverse();
    const links = element.querySelectorAll<HTMLAnchorElement>('.docs-toc a');
    let active: string | undefined;
    function highlight() {
      const top = Math.max(56, main.getBoundingClientRect().top) + 32;
      const id = (headings.find(h => h.getBoundingClientRect().top <= top) ?? headings.at(-1))?.id;
      if (id === active) return;
      active = id;
      for (const link of links) {
        if (link.hash === '#' + id) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }
    main.addEventListener('scroll', highlight, { passive: true, signal });
    window.addEventListener('scroll', highlight, { passive: true, signal });
    highlight();
  }
  bindPageEditors(element, signal);
  mountSelects(element, roots, signal);
  const start = element.querySelector<HTMLElement>('[data-flow-start]');
  if (start?.dataset.flowStart) {
    const options = JSON.parse(start.dataset.flowStart);
    void import('./flow-start').then(({ FlowStart }) => {
      if (signal.aborted) return;
      roots.push(hydrateRoot(start, <FlowStart {...options} />));
    });
  }
  return () => {
    controller.abort();
    queueMicrotask(() => roots.forEach(root => root.unmount()));
  };
}

export function mountDashboardPage(element: HTMLDivElement, refresh: () => Promise<void>, navigate: (href: string) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const roots: Root[] = [];

  queueMicrotask(() => {
    if (signal.aborted) return;
    for (const host of element.querySelectorAll<HTMLElement>('[data-resource-sheet]')) {
      const source = host.querySelector('template');
      if (!source) continue;
      const trigger = document.createElement('div');
      const fallback = host.querySelector('button')!;
      fallback.replaceWith(trigger);
      signal.addEventListener('abort', () => trigger.replaceWith(fallback), { once: true });
      const root = createRoot(trigger);
      roots.push(root);
      root.render(<ResourceDialog options={JSON.parse(host.dataset.resourceSheet!)}
        firstField={body => body.querySelector<HTMLElement>('input:enabled:not([type="hidden"]), [role="combobox"]')}
        mount={body => mountSheetFields(body, source)} navigate={navigate} />);
    }
    bindPageEditors(element, signal);
    const builder = element.querySelector<HTMLElement>('[data-email-builder]');
    const source = element.querySelector<HTMLTextAreaElement>('#field-html');
    if (builder && source) void import('./email-builder').then(({EmailBuilder}) => {
      if (signal.aborted) return;
      const root = createRoot(builder);
      roots.push(root);
      root.render(<EmailBuilder source={source}/>);
    }).catch(() => { /* The HTML editor is available without the optional builder. */ });
    const chat = element.querySelector<HTMLElement>('[data-chat-url]');
    if (chat) {
      const log = chat.querySelector<HTMLElement>('[role="log"]');
      if (log) log.scrollTop = log.scrollHeight;
      let busy = false;
      const timer = setInterval(async () => {
        if (busy || document.hidden || chat.querySelector<HTMLTextAreaElement>('textarea')?.value) return;
        busy = true;
        try {
          const res = await fetch(chat.dataset.chatUrl!,{signal,cache:'no-store'});
          if (!res.ok || res.redirected) return;
          const {revision} = await res.json() as {revision:string};
          if (revision !== chat.dataset.chatRevision && !signal.aborted && !chat.querySelector<HTMLTextAreaElement>('textarea')?.value) await refresh();
        } catch { /* Retry on the next interval. */ } finally { busy = false; }
      },5000);
      signal.addEventListener('abort',()=>clearInterval(timer));
    }
    bindMailList(element, signal, navigate);
    element.querySelectorAll<HTMLElement>('[data-inbox-editor]').forEach(editor => bindMailEditor(editor, signal, refresh, navigate));
    mountSelects(element, roots, signal);
    if (element.querySelector('[data-inbox-push]')) {
      signal.addEventListener('abort', mountInboxPush(element), { once: true });
    }
    const live = element.querySelector<HTMLElement>('[data-inbox-live]');
    if (live) keepInboxLive(live, element, refresh, signal);
    element.querySelectorAll<HTMLIFrameElement>('iframe[data-mail-frame]').forEach((frame) => fitMailFrame(frame, signal));
    const activity = element.querySelector<HTMLElement>('[data-activity]');
    if (activity?.dataset.activity) {
      const props: ActivityProps = JSON.parse(activity.dataset.activity);
      void import('./activity').then(({ ActivityPanel }) => {
        if (!signal.aborted) roots.push(hydrateRoot(activity, <ActivityPanel {...props} />));
      }).catch((error: unknown) => console.error('Could not load delivery activity', error));
    }

    const sequenceFlow = element.querySelector<HTMLElement>('[data-sequence-flow]');
    if (sequenceFlow?.dataset.sequenceFlow) {
      const props: SequenceFlowProps = JSON.parse(sequenceFlow.dataset.sequenceFlow);
      const original = sequenceFlow.querySelector<HTMLFormElement>('#seq-form');
      const name = document.querySelector<HTMLInputElement>('#sequence-name');
      const observeName = (update: (changed: boolean) => void) => {
        const sync = () => update(name?.value !== name?.defaultValue);
        name?.addEventListener('input', sync);
        name?.addEventListener('focusout', sync);
        sync();
        return () => {
          name?.removeEventListener('input', sync);
          name?.removeEventListener('focusout', sync);
        };
      };
      const status = document.querySelector<HTMLFormElement>('form[data-flow-status]');
      status?.addEventListener('submit', event => {
        if (props.active) return;
        if (original?.dataset.unsaved || name?.value !== name?.defaultValue) {
          event.preventDefault();
          window.alert('Save your changes before activating this flow.');
        }
      }, { signal });
      void Promise.all([import('./sequence-flow'), import('./flow-canvas').catch(() => null)]).then(([{ SequenceFlow }, canvas]) => {
        if (!signal.aborted) roots.push(hydrateRoot(sequenceFlow, <SequenceFlow {...props} observeName={observeName}
          Canvas={canvas?.FlowCanvas} unavailable={!canvas} />));
      }).catch((error: unknown) => console.error('Could not load the flow', error));
    }

    const panes = element.querySelector<HTMLElement>('[data-detail-panes]');
    const primary = panes?.querySelector('.detail-primary');
    const sidebar = panes?.querySelector('.detail-sidebar');
    if (panes && primary && sidebar) {
      void import('./detail-panes').then(({ DetailPanes }) => {
        if (signal.aborted) return;
        roots.push(hydrateRoot(panes, <DetailPanes
          primary={primary.innerHTML}
          sidebar={sidebar.innerHTML}
          sidebarLabel={sidebar.getAttribute('aria-label') ?? undefined}
          wideSidebar={panes.dataset.detailPanes === 'wide'}
          observeStacking={observeStacking}
        />));
      }).catch((error: unknown) => console.error('Could not load the resizable detail panes', error));
    }
  });

  return () => {
    controller.abort();
    // These roots sit inside server-rendered page HTML. Dispose them after the outer commit.
    queueMicrotask(() => roots.forEach((root) => root.unmount()));
  };
}
