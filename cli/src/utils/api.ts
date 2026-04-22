// Central wrapper for all server logic
const BASE_URL =
  process.env.SYNKRYPT_SERVER_URL || "https://synkrypt.abhilaksharora.com/api";

import { getSession } from "./config";

export async function request(method: string, path: string, body?: any) {
  let token;
  try {
    token = getSession();
  } catch {
    // some endpoints don't need auth (like login)
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!res.ok) {
    const body = await res.text();
    let err = body || `HTTP ${res.status}`;
    try {
      const data = JSON.parse(body);
      if (data.error) err = data.error;
    } catch {}
    throw new Error(err);
  }

  return res.json();
}

export const api = {
  login: (body: any) => request("POST", "/auth/login", body),
  getProjectByKey: (key: string) => request("GET", `/projects/by-key/${key}`),
  getProject: (id: string) => request("GET", `/projects/${id}`),
  listProjects: (orgId?: string) =>
    request("GET", orgId ? `/orgs/${orgId}/projects` : "/projects"),
  createProject: (body: any, orgId?: string) =>
    request("POST", orgId ? `/orgs/${orgId}/projects` : "/projects", body),
  pullSecrets: (projectId: string, env: string) =>
    request("GET", `/projects/${projectId}/secrets/pull?env=${env}`),
  runSecrets: (projectId: string, env: string) =>
    request("GET", `/projects/${projectId}/secrets/run?env=${env}`),
  bulkUpsertSecrets: (projectId: string, body: any) =>
    request("POST", `/projects/${projectId}/secrets/bulk`, body),
  getMe: () => request("GET", "/auth/me"),
  listOrgs: () => request("GET", "/orgs"),
  createOrg: (body: any) => request("POST", "/orgs", body),
};

export async function apiFetch<T = any>(path: string, options: any = {}): Promise<T> {
  let token;
  try {
    token = getSession();
  } catch {
    // some endpoints don't need auth (like login)
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...options.headers,
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  if (!res.ok) {
    const bodyText = await res.text();
    let err = bodyText || `HTTP ${res.status}`;
    try {
      const data = JSON.parse(bodyText);
      if (data.error) err = data.error;
    } catch {}
    throw new Error(err);
  }

  const text = await res.text();
  if (!text) return {} as T;
  return (JSON.parse(text) as T) || {} as T;
}
