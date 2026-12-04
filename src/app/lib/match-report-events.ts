/** Shared browser event used to refresh the unread-report badge after acknowledgement. */
export const MATCH_REPORT_VIEWED_EVENT = 'forge-rivals:match-report-viewed';

export function notifyMatchReportViewed(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(MATCH_REPORT_VIEWED_EVENT));
}
