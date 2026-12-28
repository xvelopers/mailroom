import { availableKey, keyFromName, type ResourceKind } from '../lib/resource-key';
import { cleanDomain } from '../lib/domain';

// Delegate once so help works in both server-rendered pages and new editor rows.
function bindInfoTips() {
  const tip = document.createElement('div');
  tip.setAttribute('role', 'tooltip');
  tip.className = 'fixed z-[100] w-72 max-w-[calc(100vw-1.5rem)] rounded-lg bg-popover px-3 py-2.5 text-[13px] leading-5 text-popover-foreground ring-1 ring-border';
  const title = document.createElement('strong');
  title.className = 'mb-0.5 block font-medium';
  const body = document.createElement('div');
  body.className = 'text-muted-foreground';
  tip.append(title, body);
  let active: HTMLElement | null = null;
  let pinned = false;
  let timer: number | undefined;
  const trigger = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLElement>('[data-info-tip]') : null;
  function hide() {
    clearTimeout(timer);
    tip.remove();
    active = null;
    pinned = false;
  }
  function show(button: HTMLElement, pin = false) {
    clearTimeout(timer);
    active = button;
    pinned = pin;
    title.textContent = button.dataset.infoLabel!;
    body.textContent = button.dataset.infoTip!;
    document.body.append(tip);
    position();
  }
  function position() {
    if (!active) return;
    const box = active.getBoundingClientRect();
    if (!active.isConnected || box.bottom <= 0 || box.top >= innerHeight) return hide();
    const x = box.left + (box.width - tip.offsetWidth) / 2;
    const y = box.bottom + 8 + tip.offsetHeight > innerHeight - 12 ? box.top - tip.offsetHeight - 8 : box.bottom + 8;
    tip.style.left = Math.max(12, Math.min(x, document.documentElement.clientWidth - tip.offsetWidth - 12)) + 'px';
    tip.style.top = Math.max(12, y) + 'px';
  }
  const leave = () => {
    if (!pinned && !active?.matches(':focus-visible')) timer = window.setTimeout(hide, 150);
  };
  tip.addEventListener('pointerenter', () => clearTimeout(timer));
  tip.addEventListener('pointerleave', leave);
  document.addEventListener('pointerover', (event) => {
    const button = trigger(event.target);
    if (button && event.pointerType === 'mouse' && !pinned) show(button);
  });
  document.addEventListener('pointerout', ({ target }) => {
    if (active && trigger(target) === active) leave();
  });
  document.addEventListener('focusin', ({ target }) => {
    const button = trigger(target);
    if (button?.matches(':focus-visible')) show(button);
  });
  document.addEventListener('focusout', ({ target }) => {
    if (target === active) hide();
  });
  document.addEventListener('click', ({ target }) => {
    const button = trigger(target);
    if (button && (button !== active || !pinned)) show(button, true);
    else if (!tip.contains(target as Node)) hide();
  });
  document.addEventListener('keydown', (event) => {
    if (active && event.key === 'Escape') {
      event.stopPropagation();
      hide();
    }
  }, true);
  document.addEventListener('scroll', (event) => {
    if (!active || (event.target instanceof Element && !event.target.contains(active))) return;
    if (pinned || active.matches(':focus-visible')) position();
    else hide();
  }, true);
  window.addEventListener('resize', hide);
  window.addEventListener('popstate', hide);
}

export function bindPageInteractions() {
  bindInfoTips();
  document.addEventListener('submit', (event) => {
    if (!(event.target instanceof HTMLFormElement)) return;
    const message = (event.submitter as HTMLElement | null)?.dataset.confirm || event.target.dataset.confirm;
    if (message && !window.confirm(message)) event.preventDefault();
  });
  document.addEventListener('change', ({ target }) => {
    if (target instanceof HTMLInputElement && target.hasAttribute('data-clean-domain')) target.value = cleanDomain(target.value);
  });
  document.addEventListener('click', async ({ target }) => {
    const action = target instanceof Element && target.closest<HTMLAnchorElement>('a[href="#reply"], a[href="#forward"]');
    if (action) {
      const composer = document.querySelector<HTMLDetailsElement>('details' + action.hash);
      if (composer) {
        composer.open = true;
        composer.querySelector<HTMLElement>('textarea:enabled, input[type="email"]:enabled')?.focus({ preventScroll: true });
      }
    }
    const button = target instanceof Element ? target.closest<HTMLButtonElement>('[data-copy]') : null;
    if (!button?.dataset.copy) return;
    const source = document.getElementById(button.dataset.copy);
    if (!source) return;
    const label = button.textContent;
    try {
      await navigator.clipboard.writeText(source.innerText.trim());
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Could not copy';
    }
    window.setTimeout(() => { button.textContent = label; }, 1500);
  });
}

export function bindPageEditors(content: HTMLElement, signal: AbortSignal) {
  for (const settings of content.querySelectorAll<HTMLDetailsElement>('[data-auto-key]')) {
    const name = settings.closest('form')?.querySelector<HTMLInputElement>('input[name="name"]');
    const key = settings.querySelector<HTMLInputElement>('input');
    if (!name || !key) continue;
    const kind = settings.dataset.autoKey as ResourceKind;
    const taken = new Set<string>(JSON.parse(settings.dataset.usedKeys || '[]'));
    const preview = () => {
      key.placeholder = name.value.trim() ? availableKey(keyFromName(name.value, kind), taken) : 'Generated from name';
      const custom = kind === 'project' ? key.value.toLowerCase() : key.value;
      key.setCustomValidity(taken.has(custom) ? 'Already in use. Choose another or leave blank to generate one.' : '');
    };
    name.addEventListener('input', preview, { signal });
    key.addEventListener('input', preview, { signal });
    key.addEventListener('invalid', () => { settings.open = true; }, { signal });
    preview();
  }
  const campaign = content.querySelector<HTMLFormElement>('[data-campaign-form]');
  if (campaign) {
    const review = campaign.querySelector<HTMLButtonElement>('[data-review]')!;
    const unavailable = review.disabled;
    const showAudience = () => {
      const source = String(new FormData(campaign).get('source') || 'contacts');
      for (const section of campaign.querySelectorAll<HTMLElement>('[data-source]')) {
        section.hidden = !section.dataset.source!.split(' ').includes(source);
        if (section instanceof HTMLFieldSetElement) section.disabled = section.hidden;
      }
      review.disabled = unavailable || (source === 'app' && !!campaign.querySelector('[data-setup-required]'));
    };
    campaign.addEventListener('mailroom-select', showAudience, { signal });
    campaign.addEventListener('change', showAudience, { signal });
    showAudience();
  }
  const topic = content.querySelector<HTMLElement>('[data-template-topic]');
  const template = topic?.closest('form');
  if (topic && template) {
    const extra = topic.querySelector<HTMLElement>('[data-new-topic]')!;
    const name = extra.querySelector('input')!;
    const showTopic = () => {
      const fields = new FormData(template);
      topic.hidden = fields.get('stream') === 'auth';
      extra.hidden = topic.hidden || fields.get('topic') !== '@new';
      name.disabled = extra.hidden;
      name.required = !extra.hidden;
    };
    template.addEventListener('mailroom-select', showTopic, { signal });
    template.addEventListener('change', showTopic, { signal });
    showTopic();
  }
  bindTemplateEditor(content, signal);
}

function bindTemplateEditor(content: HTMLElement, signal: AbortSignal) {
  const form = content.querySelector<HTMLFormElement>('#editor');
  const frame = content.querySelector<HTMLIFrameElement>('#pv-html');
  const text = content.querySelector<HTMLElement>('#pv-text');
  const subject = content.querySelector<HTMLElement>('#pv-subject');
  const status = content.querySelector<HTMLElement>('#pv-status');
  if (!form?.dataset.preview || !frame || !text || !subject || !status) return;

  const previewUrl = form.dataset.preview;
  const fields = ['subject', 'html', 'text', 'sample_data'];
  const test = content.querySelector<HTMLButtonElement>('[data-test-send]');
  const hint = content.querySelector<HTMLElement>('[data-test-hint]');
  const locale = form.querySelector<HTMLInputElement>('[name="locale"]')!;
  const variant = form.querySelector<HTMLInputElement>('[name="variant"]')!;
  const variantError = form.querySelector<HTMLElement>('#variant-error')!;
  const variants: [string, string][] = JSON.parse(form.dataset.variants || '[]');
  const original = new FormData(form);
  const validateVariant = () => {
    const lang = locale.value.trim().replace('_', '-');
    const name = variant.value.trim() || 'default';
    const unchanged = original.get('orig_locale') === lang && original.get('orig_variant') === name;
    const conflict = !unchanged && variants.some(([l, n]) => l === lang && n === name);
    const message = conflict ? 'That variant already exists in this language. Choose a different name.' : '';
    variant.setCustomValidity(message);
    variantError.textContent = message;
    variant.setAttribute('aria-invalid', String(conflict));
  };
  locale.addEventListener('input', validateVariant, { signal });
  variant.addEventListener('input', validateVariant, { signal });
  // The test endpoint uses the saved variant. Never silently send stale content.
  const requireSave = () => {
    if (test) test.disabled = true;
    if (hint) hint.textContent = 'Save your changes before sending a test.';
  };
  form.addEventListener('input', requireSave, { signal });
  form.addEventListener('mailroom-select', requireSave, { signal });
  const sample = form.elements.namedItem('sample_data');
  if (sample instanceof Element) sample.addEventListener('input', requireSave, { signal });
  let timer = 0;
  let revision = 0;
  signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
  async function renderPreview(current: number, edited = true) {
    if (!form || !frame || !text || !subject || !status) return;
    status.textContent = 'Rendering…';
    try {
      const body = Object.fromEntries(fields.map((name) => [name, (form.elements.namedItem(name) as HTMLInputElement).value]));
      const response = await fetch(previewUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      if (signal.aborted || current !== revision) return;
      const preview: { html?: string; text?: string; subject?: string; error?: string } = await response.json();
      if (signal.aborted || current !== revision) return;
      if (preview.error) { status.textContent = preview.error; return; }
      if (!response.ok) throw new Error('Preview failed');
      subject.textContent = preview.subject ?? '';
      text.textContent = preview.text || '(generated from HTML when sent)';
      const escaped = (preview.text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;');
      frame.srcdoc = preview.html || `<pre style="font:13px monospace;white-space:pre-wrap;padding:16px">${escaped}</pre>`;
      status.textContent = edited ? 'Unsaved preview' : '';
    } catch {
      if (!signal.aborted && current === revision) status.textContent = 'Preview failed';
    }
  }
  for (const name of fields) {
    const field = form.elements.namedItem(name);
    if (!(field instanceof Element)) continue;
    field.addEventListener('input', () => {
      const current = ++revision;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void renderPreview(current), 300);
    }, { signal });
  }
  for (const area of Array.from(form.elements)) {
    if (!(area instanceof HTMLTextAreaElement)) continue;
    area.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || event.shiftKey || !event.ctrlKey) return;
      event.preventDefault();
      area.setRangeText('  ', area.selectionStart, area.selectionEnd, 'end');
      area.dispatchEvent(new Event('input'));
    }, { signal });
  }
  const tabs = Array.from(content.querySelectorAll<HTMLButtonElement>('[data-view]'));
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      for (const item of tabs) {
        item.setAttribute('aria-pressed', String(item === tab));
      }
      const html = tab.dataset.view === 'html';
      frame.style.display = html ? '' : 'none';
      text.style.display = html ? 'none' : '';
    }, { signal });
  }
  void renderPreview(revision, false);
}
