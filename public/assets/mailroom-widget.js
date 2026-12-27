(() => {
  const form = document.querySelector('form');
  const log = document.getElementById('thread');
  const status = document.querySelector('[role=status]');
  const key = 'mailroom.chat.' + location.pathname;
  let thread = {},
    busy = false,
    after = 0;
  if (log)
    try {
      thread = JSON.parse(sessionStorage.getItem(key) || '{}');
    } catch {}
  const request = async (send) => {
    if (busy || (!send && (!thread.thread || document.hidden))) return;
    const submit = form.querySelector('button[type=submit]');
    submit.disabled = true;
    busy = true;
    const data = send ? new FormData(form) : new FormData();
    if (thread.thread) {
      data.set('thread', thread.thread);
      data.set('token', thread.token);
      data.set('after', String(after));
    }
    try {
      const response = await fetch(location.pathname, { method: 'POST', body: data, credentials: 'omit' });
      if (!response.ok) {
        if (response.status === 404) thread = {};
        throw new Error();
      }
      const result = await response.json();
      status.textContent = '';
      if (!log) {
        status.textContent = 'Check your email to confirm your subscription.';
        form.reset();
        return;
      }
      if (send && !result.closed && form.elements.message.value === data.get('message'))
        form.elements.message.value = '';
      if (send && !thread.thread) log.replaceChildren();
      for (const msg of result.messages) {
        const p = document.createElement('p');
        p.textContent = (msg.staff ? 'Support' : 'You') + ' · ' + msg.body;
        log.append(p);
        after = msg.id;
      }
      if (result.messages.length) log.scrollTop = log.scrollHeight;
      thread = result.closed ? {} : { thread: result.thread, token: result.token };
      form.elements.name.hidden = !!thread.thread;
      if (result.closed) status.textContent = 'This chat was closed. Send a message to start a new one.';
      try {
        sessionStorage.setItem(key, JSON.stringify(thread));
      } catch {}
    } catch {
      status.textContent = 'Could not connect. Try again shortly.';
    } finally {
      busy = false;
      submit.disabled = false;
    }
  };
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void request(true);
  });
  if (log) {
    void request(false);
    setInterval(() => request(false), 5000);
  }
})();
