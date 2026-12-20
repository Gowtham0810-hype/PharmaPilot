import { ZodError } from 'zod';

export function formatZodError(error: ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'input';
      return `${path}: ${issue.message}`;
    })
    .join(' | ');
}

export function parsePagination(searchParams: URLSearchParams, defaultPageSize = 25) {
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
  const pageSize = Math.min(
    100,
    Math.max(1, parseInt(searchParams.get('pageSize') || String(defaultPageSize), 10) || defaultPageSize)
  );
  return { page, pageSize, skip: (page - 1) * pageSize };
}

export function parseIstDateRange(
  dateFrom?: string | null,
  dateTo?: string | null
): { gte?: Date; lte?: Date } | undefined {
  const range: { gte?: Date; lte?: Date } = {};
  if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
    range.gte = new Date(`${dateFrom}T00:00:00.000+05:30`);
  }
  if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    range.lte = new Date(`${dateTo}T23:59:59.999+05:30`);
  }
  return range.gte || range.lte ? range : undefined;
}
