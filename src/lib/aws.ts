import { AwsClient } from 'aws4fetch';
import type { Env } from '../env';
import { HttpError } from './util';

const client = (env: Env, retries?: number) => {
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new HttpError(500, 'AWS credentials are not configured', 'aws_not_configured');
  return new AwsClient({ accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, region: env.AWS_REGION, retries });
};

export class AwsError extends Error {
  constructor(public status: number, public type: string, message: string) {
    super(`${type}: ${message}`);
  }
}

// ---------- SES v2 (REST/JSON) ----------

async function ses<T = any>(env: Env, method: string, path: string, body?: unknown, retries?: number): Promise<T> {
  const res = await client(env, retries).fetch(`https://email.${env.AWS_REGION}.amazonaws.com${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    aws: { service: 'ses' },
  } as RequestInit);
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const type = res.headers.get('x-amzn-errortype')?.split(':')[0] || json.__type || 'SESError';
    throw new AwsError(res.status, type, json.message || json.Message || text || res.statusText);
  }
  return json as T;
}

export interface SendArgs {
  from: string;
  to: string;
  replyTo?: string | null;
  subject: string;
  html?: string | null;
  text?: string | null;
  attachments?: {
    FileName: string;
    ContentType: string;
    RawContent: string;
    ContentDisposition: 'ATTACHMENT';
    ContentTransferEncoding: 'BASE64';
  }[];
  headers?: Record<string, string>;
  tags?: Record<string, string>;
  /** Set to zero when a second send after an ambiguous error could duplicate a reply. */
  retries?: number;
}

export async function sesSend(env: Env, a: SendArgs): Promise<string> {
  const body: Record<string, unknown> = {};
  if (a.html) body.Html = { Data: a.html, Charset: 'UTF-8' };
  if (a.text) body.Text = { Data: a.text, Charset: 'UTF-8' };
  const res = await ses<{ MessageId: string }>(env, 'POST', '/v2/email/outbound-emails', {
    FromEmailAddress: a.from,
    Destination: { ToAddresses: [a.to] },
    ReplyToAddresses: a.replyTo ? [a.replyTo] : undefined,
    Content: {
      Simple: {
        Subject: { Data: a.subject, Charset: 'UTF-8' },
        Body: body,
        Attachments: a.attachments?.length ? a.attachments : undefined,
        Headers: a.headers ? Object.entries(a.headers).map(([Name, Value]) => ({ Name, Value })) : undefined,
      },
    },
    ConfigurationSetName: env.SES_CONFIGURATION_SET || undefined,
    EmailTags: a.tags
      ? Object.entries(a.tags).map(([Name, Value]) => ({ Name, Value: Value.replace(/[^A-Za-z0-9_\-.@]/g, '_').slice(0, 256) }))
      : undefined,
  }, a.retries);
  return res.MessageId;
}

export interface SesIdentity {
  IdentityType: string;
  VerifiedForSendingStatus: boolean;
  DkimAttributes?: { Status?: string; Tokens?: string[]; SigningEnabled?: boolean };
  MailFromAttributes?: { MailFromDomain?: string; MailFromDomainStatus?: string; BehaviorOnMxFailure?: string };
  ConfigurationSetName?: string;
}

export const sesGetIdentity = (env: Env, domain: string) => ses<SesIdentity>(env, 'GET', `/v2/email/identities/${encodeURIComponent(domain)}`);

export async function sesEnsureIdentity(env: Env, domain: string): Promise<SesIdentity> {
  try {
    return await sesGetIdentity(env, domain);
  } catch (e) {
    if (!(e instanceof AwsError && e.status === 404)) throw e;
  }
  await ses(env, 'POST', '/v2/email/identities', {
    EmailIdentity: domain,
    ConfigurationSetName: env.SES_CONFIGURATION_SET || undefined,
  });
  return sesGetIdentity(env, domain);
}

export const sesSetMailFrom = (env: Env, domain: string, mailFrom: string) =>
  ses(env, 'PUT', `/v2/email/identities/${encodeURIComponent(domain)}/mail-from`, {
    MailFromDomain: mailFrom,
    BehaviorOnMxFailure: 'USE_DEFAULT_VALUE',
  });

export const sesSetIdentityConfigSet = (env: Env, domain: string, name: string) =>
  ses(env, 'PUT', `/v2/email/identities/${encodeURIComponent(domain)}/configuration-set`, { ConfigurationSetName: name });

export const sesDeleteIdentity = (env: Env, domain: string) => ses(env, 'DELETE', `/v2/email/identities/${encodeURIComponent(domain)}`);

export const sesGetAccount = (env: Env) =>
  ses<{
    ProductionAccessEnabled: boolean;
    SendingEnabled: boolean;
    EnforcementStatus: string;
    SendQuota?: { Max24HourSend: number; MaxSendRate: number; SentLast24Hours: number };
  }>(env, 'GET', '/v2/email/account');

export async function sesEnsureConfigSet(env: Env, name: string) {
  try {
    await ses(env, 'GET', `/v2/email/configuration-sets/${encodeURIComponent(name)}`);
  } catch (e) {
    if (!(e instanceof AwsError && e.status === 404)) throw e;
    await ses(env, 'POST', '/v2/email/configuration-sets', { ConfigurationSetName: name });
  }
}

export async function sesEnsureSnsDestination(env: Env, configSet: string, topicArn: string) {
  const destName = 'mailroom-sns';
  const dest = {
    Enabled: true,
    MatchingEventTypes: ['SEND', 'DELIVERY', 'BOUNCE', 'COMPLAINT', 'REJECT', 'DELIVERY_DELAY', 'RENDERING_FAILURE'],
    SnsDestination: { TopicArn: topicArn },
  };
  const list = await ses<{ EventDestinations: { Name: string }[] }>(
    env,
    'GET',
    `/v2/email/configuration-sets/${encodeURIComponent(configSet)}/event-destinations`,
  );
  if (list.EventDestinations?.some((d) => d.Name === destName)) {
    await ses(env, 'PUT', `/v2/email/configuration-sets/${encodeURIComponent(configSet)}/event-destinations/${destName}`, { EventDestination: dest });
  } else {
    await ses(env, 'POST', `/v2/email/configuration-sets/${encodeURIComponent(configSet)}/event-destinations`, {
      EventDestinationName: destName,
      EventDestination: dest,
    });
  }
}

/**
 * Safety net for Mailroom's own traffic only (configuration set level; the account-wide
 * setting other apps rely on is left alone): SES refuses addresses that hard-bounced.
 * Complaints are handled by Mailroom, so a spam report on a newsletter never blocks
 * that user's password-reset emails.
 */
export const sesSetConfigSetSuppression = (env: Env, configSet: string) =>
  ses(env, 'PUT', `/v2/email/configuration-sets/${encodeURIComponent(configSet)}/suppression-options`, { SuppressedReasons: ['BOUNCE'] });

// ---------- SNS (Query API, XML) ----------

async function sns(env: Env, params: Record<string, string>): Promise<string> {
  const res = await client(env).fetch(`https://sns.${env.AWS_REGION}.amazonaws.com/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, Version: '2010-03-31' }).toString(),
    aws: { service: 'sns' },
  } as RequestInit);
  const text = await res.text();
  if (!res.ok) {
    const code = text.match(/<Code>(.*?)<\/Code>/)?.[1] || 'SNSError';
    const msg = text.match(/<Message>(.*?)<\/Message>/)?.[1] || text;
    throw new AwsError(res.status, code, msg);
  }
  return text;
}

export async function snsCreateTopic(env: Env, name: string): Promise<string> {
  const xml = await sns(env, { Action: 'CreateTopic', Name: name });
  const arn = xml.match(/<TopicArn>(.*?)<\/TopicArn>/)?.[1];
  if (!arn) throw new Error('SNS CreateTopic returned no TopicArn');
  return arn;
}

export async function snsAllowSes(env: Env, topicArn: string) {
  const account = topicArn.split(':')[4];
  const policy = {
    Version: '2012-10-17',
    Statement: [
      {
        Sid: 'AllowSESPublish',
        Effect: 'Allow',
        Principal: { Service: 'ses.amazonaws.com' },
        Action: 'SNS:Publish',
        Resource: topicArn,
        Condition: { StringEquals: { 'AWS:SourceAccount': account } },
      },
    ],
  };
  await sns(env, { Action: 'SetTopicAttributes', TopicArn: topicArn, AttributeName: 'Policy', AttributeValue: JSON.stringify(policy) });
}

export async function snsSubscribeHttps(env: Env, topicArn: string, endpoint: string) {
  await sns(env, { Action: 'Subscribe', TopicArn: topicArn, Protocol: 'https', Endpoint: endpoint, ReturnSubscriptionArn: 'true' });
}
