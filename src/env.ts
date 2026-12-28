export interface Env {
  AI?: Ai;
  RESEND_API_KEY?: string;
  /** Per project secrets for billing and outbound notifications. */
  MAILROOM_INTEGRATIONS?: string;
  DB: D1Database;
  ASSETS: Fetcher;
  BRAND_ASSETS: R2Bucket;
  /** Private: raw received mail. Never give this bucket a public domain. */
  INBOX: R2Bucket;
  /** This Worker's script name, which Email Routing's catch-all rule hands mail to. */
  INBOX_WORKER: string;
  APP_URL: string;
  AWS_REGION: string;
  ALLOWED_EMAILS: string;
  LOGIN_FROM: string;
  SES_CONFIGURATION_SET: string;
  AWS_ACCESS_KEY_ID: string;
  AWS_SECRET_ACCESS_KEY: string;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_CONNECTION_KEY?: string;
  CLOUDFLARE_CLIENT_ID?: string;
  CLOUDFLARE_CLIENT_SECRET?: string;
  INBOX_ACCOUNT_ID?: string;
  /** Optional Web Push VAPID key pair. Only the public half goes to browsers. */
  INBOX_PUSH_KEYS?: string;
  APP_SECRET: string;
  BETTER_AUTH_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  ADMIN_API_KEY?: string;
  MCP_REGISTRY_PUBLIC_KEY?: string;
  DEV_LOG_MAGIC_LINKS?: string;
}

export type Stream = 'auth' | 'updates';
export const STREAMS: Stream[] = ['auth', 'updates'];

export interface Product {
  id: string;
  slug: string;
  name: string;
  domain: string;
  default_locale: string;
  from_name: string;
  auth_from_local: string;
  updates_from_local: string;
  reply_to: string | null;
  preferences_url: string | null;
  /** Where {{ login_url }} links point: the app's endpoint that checks the signature and signs the user in. */
  login_base_url: string | null;
  created_at: number;
  updated_at: number;
}

export interface Identity {
  id: string;
  product_id: string;
  stream: Stream;
  domain: string;
  mail_from_domain: string;
  verified: number;
  dkim_status: string | null;
  mail_from_status: string | null;
  dns_records: string;
  dns_pushed_at: number | null;
  last_checked_at: number | null;
  last_error: string | null;
}

export interface Template {
  id: string;
  product_id: string;
  key: string;
  name: string;
  stream: Stream;
  topic: string | null;
  description: string | null;
  sample_data: string;
  from_name: string | null;
  from_local: string | null;
  reply_to: string | null;
  created_at: number;
  updated_at: number;
}

export interface TemplateVariant {
  id: string;
  template_id: string;
  locale: string;
  variant: string;
  subject: string;
  html: string | null;
  text: string | null;
  updated_at: number;
}

export interface Contact {
  id: string;
  product_id: string;
  external_id: string | null;
  email: string;
  locale: string | null;
  attributes: string;
  unsubscribed_all: number;
  explicit_topics_only?: number;
  campaign_only?: number;
}

export interface Sequence {
  id: string;
  product_id: string;
  key: string;
  name: string;
  description: string | null;
  trigger_event: string;
  exit_events: string;
  goal_event?: string | null;
  status: 'active' | 'paused';
  allow_reenroll: number;
  entry: 'once' | 'every_time';
  resume_completed: number;
  created_at: number;
  updated_at: number;
}

export interface SequenceStep {
  id: string;
  sequence_id: string;
  position: number;
  delay_minutes: number;
  template_key: string;
  variant_from: string | null;
  parent_step_id?: string | null;
  branch?: 'then' | 'else' | null;
  condition?: string | null;
  wait_event?: string | null;
  timeout_minutes?: number | null;
}

export interface Enrollment {
  id: string;
  sequence_id: string;
  contact_id: string;
  status: 'active' | 'completed' | 'exited';
  last_step_id: string | null;
  last_position: number;
  last_sent_at: number | null;
  enrolled_at: number;
  next_run_at: number | null;
  data: string;
  exit_reason: string | null;
  attempts: number;
  progress?: string;
  advanced_at?: number | null;
  waiting_event?: string | null;
  event_cursor?: number;
  lease_until?: number | null;
}

export interface EventType {
  id: string;
  product_id: string;
  name: string;
  description: string | null;
  properties: string;
  received_count: number;
  last_received_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface InboxDomain {
  product_id: string;
  enabled_at: number;
  routing_status: string | null;
  catch_all_ok: number;
  last_checked_at: number | null;
  last_error: string | null;
}

export interface Mailbox {
  product_id: string;
  local_part: string;
  display_name: string | null;
  created_at: number;
}

export type InboxStatus = 'inbox' | 'archived' | 'spam';

export interface InboundMessage {
  id: string;
  product_id: string;
  thread_id: string;
  to_address: string;
  mailbox: string;
  from_email: string;
  from_name: string | null;
  subject: string | null;
  snippet: string | null;
  message_id: string | null;
  /** JSON: { filename, mimeType, size }[] in the order they appear in the message. */
  attachments: string;
  size: number;
  r2_key: string;
  spf: string | null;
  dkim: string | null;
  dmarc: string | null;
  status: InboxStatus;
  contact_id: string | null;
  read_at: number | null;
  received_at: number;
}
