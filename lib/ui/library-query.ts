import { caseStates } from '../history/lifecycle.ts';
export const LIBRARY_QUERY_KEY = 'evidence-desk.library-query.v1';
export interface LibraryQuery {
  pageSize?: number;
  sort?: 'eventTime' | 'plate' | 'road' | 'violationType';
  direction?: 'asc' | 'desc';
  search: string;
  date: string;
  status: string;
  submission: string;
  offset: number;
  batchId?: string;
  toDate?: string;
}
export const DEFAULT_LIBRARY_QUERY: LibraryQuery = {
  search: '',
  date: '',
  status: 'all',
  submission: 'all',
  offset: 0,
};
export function parseLibraryQuery(raw: string | null): LibraryQuery {
  try {
    const v = JSON.parse(raw ?? '{}');
    if (!v || typeof v !== 'object') return { ...DEFAULT_LIBRARY_QUERY };
    return {
      ...([20, 30, 50, 100].includes(v.pageSize)
        ? { pageSize: v.pageSize }
        : {}),
      ...(['eventTime', 'plate', 'road', 'violationType'].includes(v.sort)
        ? { sort: v.sort }
        : {}),
      ...(['asc', 'desc'].includes(v.direction)
        ? { direction: v.direction }
        : {}),
      search: typeof v.search === 'string' ? v.search.slice(0, 200) : '',
      date:
        typeof v.date === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(v.date) &&
        !Number.isNaN(Date.parse(v.date))
          ? v.date
          : '',
      ...(typeof v.batchId === 'string' && v.batchId
        ? { batchId: v.batchId }
        : {}),
      ...(typeof v.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.toDate)
        ? { toDate: v.toDate }
        : {}),
      status:
        v.status === 'confirmed'
          ? 'awaiting_export'
          : v.status === 'exported'
            ? 'awaiting_submission'
            : ['all', ...caseStates].includes(v.status)
              ? v.status
              : 'all',
      submission: ['all', 'not_submitted', 'submitted'].includes(v.submission)
        ? v.submission
        : 'all',
      offset: Number.isSafeInteger(v.offset) && v.offset >= 0 ? v.offset : 0,
    };
  } catch {
    return { ...DEFAULT_LIBRARY_QUERY };
  }
}

/** Shanghai calendar date range, exclusive next-midnight boundary. */
export function libraryDateBounds(
  from: string,
  to?: string,
): { from: string; before: string } {
  const last = to || from;
  const next = new Date(`${last}T00:00:00+08:00`);
  next.setTime(next.getTime() + 24 * 60 * 60 * 1000);
  return { from: `${from}T00:00:00+08:00`, before: next.toISOString() };
}
