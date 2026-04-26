import type { Request } from 'express';

export interface CursorPaginationParams {
  cursor?: string;
  limit?: number;
  maxLimit?: number;
  defaultLimit?: number;
}

export interface CursorPaginatedResult<T> {
  data: T[];
  pagination: {
    nextCursor: string | null;
    hasMore: boolean;
    limit: number;
  };
}

interface DecodedCursor {
  createdAt: string;
  id: string;
}

export function decodeCursor(encodedCursor: string): DecodedCursor | null {
  try {
    const decoded = Buffer.from(encodedCursor, 'base64').toString('utf-8');
    const parsed = JSON.parse(decoded);
    if (parsed.createdAt && parsed.id) {
      return parsed as DecodedCursor;
    }
    return null;
  } catch {
    return null;
  }
}

export function encodeCursor(createdAt: Date | string, id: string): string {
  const payload = {
    createdAt: typeof createdAt === 'string' ? createdAt : createdAt.toISOString(),
    id
  };
  return Buffer.from(JSON.stringify(payload)).toString('base64');
}

export function parseCursorPagination(req: Request, options: CursorPaginationParams = {}): {
  cursor: DecodedCursor | null;
  limit: number;
} {
  const { cursor: cursorParam } = req.query;
  const maxLimit = options.maxLimit ?? 100;
  const defaultLimit = options.defaultLimit ?? 50;

  let limit = defaultLimit;
  if (req.query.limit !== undefined) {
    const parsed = parseInt(req.query.limit as string, 10);
    if (!isNaN(parsed) && parsed > 0) {
      limit = Math.min(parsed, maxLimit);
    }
  }

  let cursor: DecodedCursor | null = null;
  if (cursorParam && typeof cursorParam === 'string') {
    cursor = decodeCursor(cursorParam);
  }

  return { cursor, limit };
}

export function buildPaginatedResponse<T extends { created_at?: string | Date; id: string }>(
  data: T[],
  limit: number
): CursorPaginatedResult<T> {
  const hasMore = data.length > limit;
  const items = hasMore ? data.slice(0, limit) : data;

  let nextCursor: string | null = null;
  if (hasMore && items.length > 0) {
    const lastItem = items[items.length - 1]!;
    const createdAt = lastItem.created_at;
    if (createdAt) {
      nextCursor = encodeCursor(createdAt, lastItem.id);
    }
  }

  return {
    data: items,
    pagination: {
      nextCursor,
      hasMore,
      limit
    }
  };
}

export function applyCursorFilter<T extends { created_at?: string | Date; id: string }>(
  rows: T[],
  cursor: DecodedCursor | null
): T[] {
  if (!cursor) return rows;

  return rows.filter(row => {
    const rowCreatedAt = row.created_at;
    if (!rowCreatedAt) return false;

    const rowTime = new Date(rowCreatedAt).getTime();
    const cursorTime = new Date(cursor.createdAt).getTime();

    if (rowTime > cursorTime) return true;
    if (rowTime === cursorTime && row.id > cursor.id) return true;
    return false;
  });
}
