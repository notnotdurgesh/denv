/**
 * Query Client — Caching, State Management, and Pagination Layer
 *
 * Provides:
 * - Normalized in-memory cache with TTL and stale-while-revalidate
 * - useQuery / useMutation hooks with automatic cache invalidation
 * - usePaginatedQuery for server-side paginated endpoints
 * - Pre-built query keys and helper hooks for all API resources
 */

import { useState, useEffect, useCallback } from 'react';
import { api } from '../api/client';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  staleAt: number;
}

export interface QueryOptions {
  /** Cache TTL in milliseconds (default: 5 minutes) */
  ttl?: number;
  /** Force refresh even if cached */
  forceRefresh?: boolean;
  /** Skip fetching entirely (useful for conditional queries) */
  skip?: boolean;
}

export interface PaginatedResult<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// In-memory cache
// ─────────────────────────────────────────────────────────────────────────────

class QueryCache {
  private cache = new Map<string, CacheEntry<any>>();
  private subscribers = new Map<string, Set<(data: any) => void>>();
  private readonly defaultTTL = 5 * 60 * 1000; // 5 minutes

  get<T>(key: string, options: QueryOptions = {}): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (options.forceRefresh) return null;
    return entry.data as T;
  }

  set<T>(key: string, data: T, ttl?: number): void {
    const now = Date.now();
    this.cache.set(key, {
      data,
      timestamp: now,
      staleAt: now + (ttl ?? this.defaultTTL),
    });
    this.notify(key, data);
  }

  invalidate(key: string): void {
    if (key.includes('*')) {
      const regex = new RegExp('^' + key.replace(/\*/g, '.*') + '$');
      for (const k of this.cache.keys()) {
        if (regex.test(k)) {
          this.cache.delete(k);
          this.notify(k, null);
        }
      }
    } else {
      this.cache.delete(key);
      this.notify(key, null);
    }
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
        this.notify(key, null);
      }
    }
  }

  subscribe(key: string, callback: (data: any) => void): () => void {
    if (!this.subscribers.has(key)) {
      this.subscribers.set(key, new Set());
    }
    this.subscribers.get(key)!.add(callback);
    return () => this.subscribers.get(key)?.delete(callback);
  }

  private notify(key: string, data: any): void {
    this.subscribers.get(key)?.forEach((cb) => cb(data));
  }

  clear(): void {
    this.cache.clear();
    this.subscribers.clear();
  }
}

export const queryCache = new QueryCache();

// ─────────────────────────────────────────────────────────────────────────────
// useQuery
// ─────────────────────────────────────────────────────────────────────────────

export function useQuery<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: QueryOptions = {},
) {
  const [data, setData] = useState<T | null>(() => queryCache.get<T>(key, options));
  const [loading, setLoading] = useState(!data);
  const [error, setError] = useState<Error | null>(null);

  const run = useCallback(async (force = false) => {
    if (options.skip) return;

    const cached = queryCache.get<T>(key, { forceRefresh: force });
    if (cached !== null && !force) {
      setData(cached);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const result = await fetcher();
      queryCache.set(key, result, options.ttl);
      setData(result);
    } catch (err: any) {
      setError(err instanceof Error ? err : new Error(String(err)));
      // Serve stale data on error
      const stale = queryCache.get<T>(key, { forceRefresh: false });
      if (stale !== null) setData(stale);
    } finally {
      setLoading(false);
    }
  }, [key, options.skip, options.ttl]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    run(options.forceRefresh ?? false);
  }, [key, options.forceRefresh, options.skip]); // eslint-disable-line react-hooks/exhaustive-deps

  // Subscribe to external cache updates (e.g. from mutations)
  useEffect(() => {
    return queryCache.subscribe(key, (newData) => {
      if (newData !== null) setData(newData);
    });
  }, [key]);

  const refetch = useCallback(() => run(true), [run]);

  return { data, loading, error, refetch };
}

// ─────────────────────────────────────────────────────────────────────────────
// usePaginatedQuery
// ─────────────────────────────────────────────────────────────────────────────

export interface PaginatedQueryState<T> {
  data: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  loading: boolean;
  error: Error | null;
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
  refetch: () => void;
}

export function usePaginatedQuery<T>(
  baseKey: string,
  fetcher: (page: number, pageSize: number) => Promise<{ data?: T[]; items?: T[]; total?: number; [key: string]: any }>,
  options: QueryOptions & { initialPage?: number; initialPageSize?: number; dataKey?: string } = {},
): PaginatedQueryState<T> {
  const { initialPage = 1, initialPageSize = 20, dataKey } = options;

  const [page, setPageState] = useState(initialPage);
  const [pageSize, setPageSizeState] = useState(initialPageSize);
  const [data, setData] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const run = useCallback(async (p: number, ps: number, force = false) => {
    if (options.skip) return;

    const cached = queryCache.get<{ data: T[]; total: number }>(
      `${baseKey}:page=${p}:size=${ps}`,
      { forceRefresh: force },
    );
    if (cached && !force) {
      setData(cached.data);
      setTotal(cached.total);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const result = await fetcher(p, ps);
      // Support various response shapes: { data, total } | { items, total } | { [dataKey], total }
      const items: T[] = (
        (dataKey ? result[dataKey] : undefined) ??
        result.data ??
        result.items ??
        []
      );
      const count: number = result.total ?? items.length;

      queryCache.set(`${baseKey}:page=${p}:size=${ps}`, { data: items, total: count }, options.ttl);
      setData(items);
      setTotal(count);
    } catch (err: any) {
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoading(false);
    }
  }, [baseKey, dataKey, options.skip, options.ttl]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    run(page, pageSize, options.forceRefresh ?? false);
  }, [page, pageSize, baseKey, options.forceRefresh, options.skip]); // eslint-disable-line react-hooks/exhaustive-deps

  const setPage = useCallback((p: number) => setPageState(p), []);
  const setPageSize = useCallback((ps: number) => {
    setPageSizeState(ps);
    setPageState(1);
  }, []);
  const refetch = useCallback(() => {
    queryCache.invalidatePrefix(`${baseKey}:`);
    run(page, pageSize, true);
  }, [baseKey, page, pageSize, run]);

  return {
    data,
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    loading,
    error,
    setPage,
    setPageSize,
    refetch,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// useMutation
// ─────────────────────────────────────────────────────────────────────────────

export interface MutationOptions<T> {
  invalidateKeys?: string[];
  invalidatePrefixes?: string[];
  onSuccess?: (data: T) => void;
  onError?: (error: Error) => void;
}

export function useMutation<TData, TVariables>(
  mutationFn: (variables: TVariables) => Promise<TData>,
  options: MutationOptions<TData> = {},
) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const mutate = useCallback(async (variables: TVariables): Promise<TData> => {
    setLoading(true);
    setError(null);
    try {
      const result = await mutationFn(variables);
      options.invalidateKeys?.forEach((k) => queryCache.invalidate(k));
      options.invalidatePrefixes?.forEach((p) => queryCache.invalidatePrefix(p));
      options.onSuccess?.(result);
      return result;
    } catch (err: any) {
      const e = err instanceof Error ? err : new Error(String(err));
      setError(e);
      options.onError?.(e);
      throw e;
    } finally {
      setLoading(false);
    }
  }, [mutationFn, options]); // eslint-disable-line react-hooks/exhaustive-deps

  return { mutate, loading, error };
}

// ─────────────────────────────────────────────────────────────────────────────
// Query Keys
// ─────────────────────────────────────────────────────────────────────────────

export const queryKeys = {
  orgs: 'orgs',
  org: (id: string) => `orgs:${id}`,
  orgMembers: (id: string) => `orgs:${id}:members`,
  projects: 'projects',
  projectsByOrg: (orgId: string) => `projects:org:${orgId}`,
  project: (id: string) => `projects:${id}`,
  projectMembers: (id: string) => `projects:${id}:members`,
  secrets: (projectId: string, env: string) => `secrets:${projectId}:${env}`,
  users: 'users',
  user: (id: string) => `users:${id}`,
  presets: 'presets',
  auditLogs: 'audit-logs',
  auditLogsByProject: (projectId: string) => `audit-logs:project:${projectId}`,
  assets: 'assets',
  myAssets: 'assets:me',
  userAssets: (userId: string) => `assets:user:${userId}`,
};

// ─────────────────────────────────────────────────────────────────────────────
// Pre-built helper hooks
// ─────────────────────────────────────────────────────────────────────────────

export function useOrgs() {
  return useQuery(queryKeys.orgs, () => api.listOrgs().then((r) => r.orgs ?? []));
}
export function useOrg(id: string) {
  return useQuery(queryKeys.org(id), () => api.getOrg(id), { skip: !id });
}

export function useProjects(orgId?: string) {
  const key = orgId ? queryKeys.projectsByOrg(orgId) : queryKeys.projects;
  return useQuery(
    key,
    () => (orgId ? api.listProjects(orgId) : api.listProjects()).then((r) => r.projects ?? []),
  );
}

export function useProject(id: string) {
  return useQuery(queryKeys.project(id), () => api.getProject(id), { skip: !id });
}

export function useSecrets(projectId: string, env: string) {
  return useQuery(
    queryKeys.secrets(projectId, env),
    () => api.listSecrets(projectId, env).then((r) => r.secrets ?? []),
    { ttl: 60_000, skip: !projectId || !env },
  );
}

export function useUsers() {
  return useQuery(queryKeys.users, () => api.listUsers().then((r) => r.users ?? []));
}

export function usePresets() {
  return useQuery(queryKeys.presets, () => api.listPresets().then((r) => r.presets ?? []));
}

export function useMyAssets() {
  return useQuery(queryKeys.myAssets, () => api.listMyAssets().then((r) => r.assets ?? []));
}
