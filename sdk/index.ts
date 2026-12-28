/** Standalone Mailroom client for server runtimes with Fetch. */
export interface MailroomOptions {
  /** Deployment origin, e.g. https://mail.example.com */
  baseUrl: string;
  apiKey: string;
  /** Expected project slug, sent with every request. */
  product: string;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

export type RequestOptions = { signal?: AbortSignal };
export type SendOptions = RequestOptions & { idempotencyKey?: string };
export type Identity = { product: { slug: string; name: string }; scope: 'full' | 'send' | 'read' | 'test' };
type Data = Record<string, unknown>;
type Id = string | number;

export type ContactInput = { email?: string; locale?: string | null; attributes?: Data };
type Preferences = {
  unsubscribed_all: boolean;
  topics: { key: string; name: string; description: string | null; subscribed: boolean }[];
};
export type Contact = {
  id: string | null; mailroom_id: string; email: string; locale: string | null;
  attributes: Data; preferences: Preferences;
};
export type ContactTimeline = {
  contact: Omit<Contact, 'attributes' | 'preferences'> & { created_at: number; updated_at: number };
  activity: Array<{ id: string; at: number } & (
    | { kind: 'message'; stream: string; template_key: string | null; status: string; to_email: string; updated_at: number }
    | { kind: 'inbound'; status: string; to_address: string }
    | { kind: 'event'; name: string }
    | { kind: 'sequence'; key: string; name: string; status: string; next_run_at: number | null; exit_reason: string | null }
  )>;
  preferences: Preferences;
  suppressions: { scope: 'global' | 'project'; reason: string; created_at: number }[];
};

export type TemplateData = { locale?: string; variant?: string; data?: Data };
export type Preview = { subject: string; html: string | null; text: string | null; locale: string; variant: string };
export type AuthEmail = TemplateData & { template: string } & (
  | { to: string; user?: ContactInput & { id?: Id } }
  | { to?: string; user: ContactInput & ({ id: Id } | { email: string }) }
);
export type AuthResult = {
  id: string; status: 'sent' | 'simulated' | 'suppressed'; to: string; template: string;
  reason?: string; ses_message_id?: string; locale?: string; variant?: string;
};
export type DirectEmail = {
  from: string; to: string; subject: string; reply_to?: string;
} & ({ html: string; text?: string } | { html?: string; text: string });
export type EventInput = { event: string; user: ContactInput & { id: Id }; properties?: Data };
export type EventResult =
  | { simulated: true; event: string; sequences: [] }
  | { simulated?: false; contact_id: string; exited: string[]; resumed: string[];
      sequences: Array<{ sequence: string } & (
        | { enrolled: true; enrollment_id: string; next_run_at: number }
        | { enrolled: false; reason: string }
      )> };

export type Condition = { source: 'contact' | 'event'; field: string } & (
  | { operator: 'exists' | 'not_exists'; value?: never }
  | { operator: 'equals' | 'not_equals' | 'contains'; value: string | number | boolean }
  | { operator: 'gt' | 'lt'; value: string | number }
);
type Delay = number | string;
type Paths = { then?: SequenceStep[]; else?: SequenceStep[] };
export type SequenceStep = { id?: string; delay?: Delay } & (
  | { template: string; variant_from?: string | null; condition?: never; wait_for?: never; then?: never; else?: never }
  | (Paths & { condition: Condition; template?: never; wait_for?: never })
  | (Paths & { wait_for: { event: string; timeout: Delay }; template?: never; condition?: never })
);
export type SequenceInput = {
  name?: string; description?: string | null; status?: 'paused' | 'active';
  trigger_event?: string; exit_events?: string[]; goal_event?: string | null;
  entry?: 'once' | 'every_time'; allow_reenroll?: boolean; resume_completed?: boolean; steps?: SequenceStep[];
};
export type Sequence = Required<SequenceInput> & {
  key: string; updated_at: number;
  enrollments: { active: number; completed: number; exited: number };
  goal: null | { event: string; window_days: number; enrolled: number; converted: number; rate: number | null };
};
export type SequenceSummary = Pick<Sequence, 'key' | 'name' | 'trigger_event' | 'status'> & { steps: number; active: number };

export type CampaignAudience =
  | { source: 'contacts'; segment?: string }
  | { source: 'connected_app'; segment?: string }
  | { source: 'csv'; consent: true; csv: string }
  | { source: 'direct'; consent: true; recipients: (string | { email: string; locale?: string; attributes?: Data })[] };
export type CampaignDraft = {
  name: string; template: string; audience: CampaignAudience;
  variant_a?: string; variant_b?: string; track?: boolean; goal?: string; topic_consent?: 'explicit' | 'preferences';
};
export type CampaignSummary = {
  id: string; name: string; segment_name: string; scheduled_at: number | null; created_at: number;
  status: 'draft' | 'scheduled' | 'running' | 'completed' | 'cancelled';
};
export type Campaign = CampaignSummary & {
  updated_at: number; template_key: string; audience_source: CampaignAudience['source']; audience_error: string | null;
  variant_a: string; variant_b: string | null; goal: string | null; track: number; topic: string | null;
  explicit_opt_ins: boolean; progress_batch: number;
  metrics: Array<{ variant: string } & Record<'eligible' | 'pending' | 'excluded' | 'sent' | 'delivered' | 'failed' |
    'suppressed' | 'uncertain' | 'opened' | 'clicked' | 'converted', number>>;
  exclusions: Array<{ reason: string; count: number }>;
};
export type CampaignRecipient = {
  contact_id: string; email: string; variant: string; status: string; reason: string | null; delivery: string | null;
};
type Page<T> = { data: T[]; next_page: number | null };

export class MailroomError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter: string | null;
  readonly messageId: string | undefined;

  constructor(status: number, code: string, message: string, retryAfter: string | null = null, messageId?: string) {
    super(message);
    this.name = 'MailroomError';
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.messageId = messageId;
  }
}

function segment(id: Id) {
  const value = String(id);
  if (!value || value === '.' || value === '..') throw new TypeError('Expected a non-empty ID or key.');
  return encodeURIComponent(value);
}

export class Mailroom {
  readonly #base: string;
  readonly #apiKey: string;
  readonly #product: string;
  readonly #fetch: NonNullable<MailroomOptions['fetch']>;

  constructor(options: MailroomOptions) {
    const url = new URL(options.baseUrl);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
        url.username || url.password || url.search || url.hash || !['/', '/v1', '/v1/'].includes(url.pathname)) {
      throw new TypeError('Use the Mailroom HTTPS origin or a local development URL.');
    }
    if (!options.apiKey?.trim() || /[\r\n]/.test(options.apiKey)) throw new TypeError('A Mailroom API key is required.');
    if (!options.product || !/^[a-z0-9][a-z0-9._-]{0,99}$/.test(options.product)) throw new TypeError('Specify the expected project slug.');
    this.#base = url.origin + '/v1';
    this.#apiKey = options.apiKey.trim();
    this.#product = options.product;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async #request<T>(method: string, path: string, payload?: unknown, options: SendOptions = {}): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: 'Bearer ' + this.#apiKey, 'X-Mailroom-Product': this.#product, Accept: 'application/json',
    };
    if (payload !== undefined) headers['Content-Type'] = 'application/json';
    if (options.idempotencyKey !== undefined) {
      const key = options.idempotencyKey;
      if (!/^[\x21-\x7e]{1,255}$/.test(key) || key.includes(',')) throw new TypeError('Invalid Idempotency-Key.');
      headers['Idempotency-Key'] = key;
    }
    const request = this.#fetch;
    const response = await request(this.#base + path, {
      method, headers, redirect: 'error', cache: 'no-store',
      ...(payload !== undefined && { body: JSON.stringify(payload) }),
      ...(options.signal && { signal: options.signal }),
    });
    const data = await response.json().catch(() => null) as {
      id?: string; status?: string; reason?: string; error?: { code?: string; message?: string };
    } | null;
    if (!response.ok) {
      const failed = data?.status === 'failed';
      throw new MailroomError(response.status, data?.error?.code ?? (failed ? 'send_failed' : 'http_error'),
        data?.error?.message ?? data?.reason ?? `Mailroom returned HTTP ${response.status}.`,
        response.headers.get('Retry-After'), data?.id);
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new MailroomError(response.status, 'invalid_response', 'Expected a JSON object from Mailroom.');
    }
    return data as T;
  }

  async whoami(options?: RequestOptions) {
    const identity = await this.#request<Identity>('GET', '/whoami', undefined, options);
    if (identity.product?.slug !== this.#product) throw new MailroomError(403, 'wrong_project', 'Unexpected Mailroom project.');
    return identity;
  }

  readonly campaigns = {
    segments: (options?: RequestOptions) =>
      this.#request<{ data: { id: string; name: string }[] }>('GET', '/segments', undefined, options),
    list: (page = 0, options?: RequestOptions) =>
      this.#request<Page<CampaignSummary & { sent: number }>>('GET', '/campaigns?page=' + encodeURIComponent(page), undefined, options),
    create: (input: CampaignDraft, options?: SendOptions) =>
      this.#request<Campaign>('POST', '/campaigns', input, options),
    get: (id: string, options?: RequestOptions) =>
      this.#request<Campaign>('GET', '/campaigns/' + segment(id), undefined, options),
    recipients: (id: string, page = 0, view: 'all' | 'eligible' | 'excluded' | 'skipped' = 'all', options?: RequestOptions) =>
      this.#request<Page<CampaignRecipient>>('GET', '/campaigns/' + segment(id) + '/recipients?page=' +
        encodeURIComponent(page) + '&view=' + encodeURIComponent(view), undefined, options),
    /** Live delivery. scheduled_at is Unix milliseconds. Omit for the next available tick. */
    schedule: (id: string, input: { confirm: true; scheduled_at?: number }, options?: RequestOptions) =>
      this.#request<Campaign>('POST', '/campaigns/' + segment(id) + '/schedule', input, options),
    cancel: (id: string, options?: RequestOptions) =>
      this.#request<Campaign>('POST', '/campaigns/' + segment(id) + '/cancel', {}, options),
  };

  sendAuth(email: AuthEmail, options?: SendOptions) {
    return this.#request<AuthResult>('POST', '/send', email, options);
  }

  async sendEmail(email: DirectEmail, options?: SendOptions) {
    if (typeof email.to !== 'string' || !/^[^\s<>,@]+@[^\s<>,@]+\.[^\s<>,@]+$/.test(email.to) ||
        typeof email.from !== 'string' || !/^(?:[^<>\r\n]*<[^<>\s,@]+@auth\.[^<>\s,@]+>|[^<>\s,@]+@auth\.[^<>\s,@]+)$/i.test(email.from.trim())) {
      throw new TypeError('Provide one recipient and one auth subdomain sender.');
    }
    if (!email.subject?.trim() || /[\r\n]/.test(email.from + email.subject + (email.reply_to ?? '')) || !(email.html || email.text)) {
      throw new TypeError('Provide single-line headers, a subject and HTML or text.');
    }
    return this.#request<{ id: string; test?: true }>('POST', '/emails', email, options);
  }

  trackEvent(input: EventInput, options?: SendOptions) {
    return this.#request<EventResult>('POST', '/events', input, options);
  }

  previewTemplate(key: string, data: TemplateData = {}, options?: RequestOptions) {
    return this.#request<Preview>('POST', '/templates/' + segment(key) + '/preview', data, options);
  }

  getContact(id: Id, options?: RequestOptions) {
    return this.#request<Contact>('GET', '/contacts/' + segment(id), undefined, options);
  }

  upsertContact(id: Id, contact: ContactInput, options?: RequestOptions) {
    return this.#request<Contact>('PUT', '/contacts/' + segment(id), contact, options);
  }

  setPreferences(id: Id, preferences: {
    topics?: Record<string, boolean>; unsubscribed_all?: boolean; email?: string; locale?: string;
  }, options?: RequestOptions) {
    return this.#request<Contact>('PATCH', '/contacts/' + segment(id) + '/preferences', preferences, options);
  }

  getContactTimeline(id: Id, options?: RequestOptions) {
    return this.#request<ContactTimeline>('GET', '/contacts/' + segment(id) + '/timeline', undefined, options);
  }

  listSequences(options?: RequestOptions) {
    return this.#request<{ sequences: SequenceSummary[] }>('GET', '/sequences', undefined, options);
  }

  getSequence(key: string, options?: RequestOptions) {
    return this.#request<Sequence>('GET', '/sequences/' + segment(key), undefined, options);
  }

  putSequence(key: string, sequence: SequenceInput, options?: RequestOptions) {
    return this.#request<Sequence>('PUT', '/sequences/' + segment(key), sequence, options);
  }
}
