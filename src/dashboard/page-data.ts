import type { ShellProps } from './shell';

export const DASHBOARD_PAGE_TYPE = 'application/vnd.mailroom.dashboard+json';

export type DashboardPage = {
  title: string;
  shell: ShellProps;
  html: string;
};
