import { hydrateRoot, type Root } from 'react-dom/client';
import type { ActivityProps } from './activity';
import { bindPageEditors } from './interactions';
import { mountInboxPush } from './inbox-push';
import type { ObserveSequenceSettings, SequenceFlowProps } from './sequence-flow';

function observeStacking(group: HTMLDivElement, divider: HTMLDivElement, setStacked: (stacked: boolean) => void) {
  const update = () => setStacked(getComputedStyle(divider).display === 'none');
  const observer = new ResizeObserver(update);
  observer.observe(group);
  update();
  return () => observer.disconnect();
}

/** Received mail renders in a sandboxed frame without scripts; grow it to its content so the page scrolls, not the frame. */
function fitMailFrame(frame: HTMLIFrameElement, signal: AbortSignal) {
  const fit = () => {
    const doc = frame.contentDocument;
    if (doc?.documentElement) frame.style.height = `${doc.documentElement.scrollHeight + 2}px`;
  };
  frame.addEventListener('load', fit, { signal });
  if (frame.contentDocument?.readyState === 'complete') fit();
  const observer = new ResizeObserver(fit);
  observer.observe(frame);
  signal.addEventListener('abort', () => observer.disconnect());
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

export function mountDashboardPage(element: HTMLDivElement, refresh?: () => Promise<void>) {
  const controller = new AbortController();
  const { signal } = controller;
  const roots: Root[] = [];

  queueMicrotask(() => {
    if (signal.aborted) return;
    bindPageEditors(element, signal);
    if (element.querySelector('[data-inbox-push]')) {
      signal.addEventListener('abort', mountInboxPush(element), { once: true });
    }
    const live = element.querySelector<HTMLElement>('[data-inbox-live]');
    if (live && refresh) keepInboxLive(live, element, refresh, signal);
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
      const observeSettings: ObserveSequenceSettings = (update) => {
        const sync = () => {
          const trigger = element.querySelector<HTMLSelectElement>('#sequence-trigger');
          const exits = element.querySelector<HTMLInputElement>('#sequence-exits');
          if (trigger && exits) update(trigger.value, exits.value);
        };
        const onInput = ({ target }: Event) => {
          if (target instanceof Element && target.matches('#sequence-trigger, #sequence-exits')) sync();
        };
        element.addEventListener('input', onInput);
        sync();
        return () => element.removeEventListener('input', onInput);
      };
      void import('./sequence-flow').then(({ SequenceFlow }) => {
        if (!signal.aborted) roots.push(hydrateRoot(sequenceFlow, <SequenceFlow {...props} observeSettings={observeSettings} />));
      }).catch((error: unknown) => console.error('Could not load the sequence flow', error));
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
