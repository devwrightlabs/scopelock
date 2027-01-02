export const JOBS_PER_PAGE = 8;

export function paginate<T>(items: readonly T[], requestedPage: number, pageSize: number) {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(Math.max(0, requestedPage), pageCount - 1);
  const start = page * pageSize;
  const visible = items.slice(start, start + pageSize);
  return {
    page,
    pageCount,
    start,
    end: start + visible.length,
    visible,
  };
}
