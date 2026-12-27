import { cleanDomain } from '../lib/domain';

export function bindPageInteractions() {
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
    form.elements.namedItem(name)?.addEventListener('input', () => {
      const current = ++revision;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void renderPreview(current), 300);
    }, { signal });
  }
  for (const area of Array.from(form.elements)) {
    if (!(area instanceof HTMLTextAreaElement)) continue;
    area.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || event.shiftKey) return;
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
