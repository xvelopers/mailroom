import type { ShellProps } from './shell';
import type { MailData } from './mail-workspace';

export const DASHBOARD_PAGE_TYPE = 'application/vnd.mailroom.dashboard+json';
export const MAIL_LIST_HEADER = 'X-Mailroom-List';

export type DashboardPage = {
  title: string;
  shell: ShellProps;
  /** For the inbox, html holds only the server-rendered message, including its sandboxed frame. */
  mail?: MailData;
  html: string;
};

/** Sent only for a selection within an unchanged list in the same project. */
export type ReaderUpdate = Pick<DashboardPage, 'title' | 'html'> & {
  reader: Pick<MailData, 'canReply' | 'canForward' | 'stamp' | 'notice'> & {
    selected: string;
    counts: MailData['view']['counts'];
    now: number;
  };
};
