type PushAction =
  | { action: 'status' | 'disable'; endpoint: string }
  | { action: 'enable'; subscription: PushSubscriptionJSON };

function applicationKey(value: string) {
  const raw = atob(value.replace(/-/g, '+').replace(/_/g, '/'));
  if (raw.length !== 65 || raw.charCodeAt(0) !== 4) throw new Error('Invalid application key');
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

// The inbox page is outside /assets/. Waiting on navigator.serviceWorker.ready would
// wait for a worker controlling the page, possibly a different one or none at all.
async function inboxRegistration(signal: AbortSignal) {
  const registration = await navigator.serviceWorker.register('/assets/inbox-sw.js');
  signal.throwIfAborted();
  if (registration.active?.state === 'activated') return registration;
  const worker = registration.installing || registration.waiting || registration.active;
  if (!worker) throw new Error('No worker');
  await new Promise<void>((resolve, reject) => {
    const finish = () => {
      window.clearTimeout(timer);
      worker.removeEventListener('statechange', changed);
      signal.removeEventListener('abort', failed);
    };
    const failed = () => {
      finish();
      reject(new Error('Worker unavailable'));
    };
    const changed = () => {
      if (worker.state === 'redundant') failed();
      if (worker.state === 'activated') {
        finish();
        resolve();
      }
    };
    const timer = window.setTimeout(failed, 15_000);
    worker.addEventListener('statechange', changed);
    signal.addEventListener('abort', failed, { once: true });
    changed();
  });
  return registration;
}

export function mountInboxPush(root: ParentNode): () => void {
  const panel = root.querySelector<HTMLElement>('[data-inbox-push]');
  const button = panel?.querySelector<HTMLButtonElement>('[data-push-toggle]');
  const label = button?.querySelector<HTMLElement>('[data-push-label]');
  const status = panel?.querySelector<HTMLElement>('[data-push-status]');
  if (!panel || !button || !label || !status) return () => {};
  const { url, key } = panel.dataset;
  const controller = new AbortController();
  const { signal } = controller;
  const dispose = () => controller.abort();
  const render = (text: string, message: string, disabled = false) => {
    if (signal.aborted) return;
    button.disabled = disabled;
    button.toggleAttribute('data-disabled', disabled);
    button.setAttribute('aria-disabled', String(disabled));
    label.textContent = text;
    status.textContent = message;
  };
  if (!key || !url || !/^\/p\/[a-z0-9][a-z0-9._-]*\/inbox\/push$/.test(url)) {
    render('Unavailable', 'Inbox notifications are not configured.', true);
    return dispose;
  }
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !window.PushManager || !window.Notification) {
    render('Unavailable', 'Use a browser with Web Push over HTTPS. On iPhone or iPad, add Mailroom to your Home Screen and open it there.', true);
    return dispose;
  }
  const blocked = () => render('Blocked', 'Allow notifications in your browser settings, then reload this page.', true);
  if (Notification.permission === 'denied') {
    blocked();
    return dispose;
  }
  let publicKey: Uint8Array<ArrayBuffer>;
  try {
    publicKey = applicationKey(key);
  } catch {
    render('Unavailable', 'Check the notification settings for this deployment.', true);
    return dispose;
  }

  const send = async (data: PushAction): Promise<boolean> => {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(data),
    });
    if (response.redirected || !response.ok) throw new Error('Request failed');
    const result = await response.json() as { enabled?: unknown } | null;
    if (typeof result?.enabled !== 'boolean') throw new Error('Invalid notification response');
    return result.enabled;
  };

  let manager: PushManager;
  let subscription: PushSubscription | null;
  let enabled: boolean | undefined;
  const show = (value: boolean) => {
    enabled = value;
    const boundKey = subscription?.options?.applicationServerKey;
    if (!enabled && boundKey && (boundKey.byteLength !== publicKey.length ||
      new Uint8Array(boundKey).some((byte, i) => byte !== publicKey[i]))) {
      render('Unavailable', 'The notification key has changed. Reset notifications for this site in your browser settings.', true);
      return;
    }
    render(value ? 'Turn off' : 'Turn on', value
      ? 'Notifications are on for this inbox in this browser.'
      : 'Notifications are off for this inbox in this browser.');
  };
  const retry = () => {
    enabled = undefined;
    if (Notification.permission === 'denied') blocked();
    else render('Retry', 'Could not verify notification settings. Check your connection or sign in again.');
  };
  const check = async () => {
    render('Checking…', 'Checking notification settings…', true);
    manager = (await inboxRegistration(signal)).pushManager;
    signal.throwIfAborted();
    subscription = await manager.getSubscription();
    show(subscription ? await send({ action: 'status', endpoint: subscription.endpoint }) : false);
  };
  const toggle = async () => {
    if (enabled === undefined) return check();
    render('Updating…', 'Updating notification settings…', true);
    if (enabled && subscription) {
      // The subscription belongs to this browser. Other projects may still need it.
      show(await send({ action: 'disable', endpoint: subscription.endpoint }));
      return;
    }
    // Prompt directly from the click handler, before any asynchronous registration work.
    const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
    if (permission === 'denied') return blocked();
    if (permission !== 'granted') return show(false);
    signal.throwIfAborted();
    subscription ??= await manager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    show(await send({ action: 'enable', subscription: subscription.toJSON() }));
  };
  button.addEventListener('click', () => {
    if (!button.disabled) void toggle().catch(retry);
  }, { signal });
  void check().catch(retry);
  return dispose;
}
