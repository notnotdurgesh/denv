const BASE = import.meta.env.PROD 
  ? "/api" 
  : (import.meta as any).env.VITE_DENV_SERVER_URL || "http://localhost:2809";

// Use cookie-based auth by default (more secure for browser)
// Only use Authorization header for API-to-API calls or when cookies aren't available
let useCookieAuth = true;

export const setUseCookieAuth = (value: boolean) => {
  useCookieAuth = value;
};

export async function customFetch<T = any>(
  path: string,
  options: RequestInit & { responseType?: "json" } = {},
): Promise<T> {
  const { responseType, ...fetchOptions } = options;

  const headers = new Headers(fetchOptions.headers || {});
  
  // Only add Authorization header if NOT using cookie auth
  // This prevents double-auth and ensures consistent behavior
  if (!useCookieAuth) {
    // For non-cookie auth, we could add token here if needed
    // But for this app, we primarily use cookies
  }

  // Always set Content-Type for JSON requests
  if (fetchOptions.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const normalizedPath = path.startsWith("/api") ? path.slice(4) : path;

  const res = await fetch(`${BASE}${normalizedPath}`, {
    ...fetchOptions,
    headers,
    // Include cookies for both local dev (cross-origin port) and production proxy.
    credentials: 'include',
  });

  if (responseType === "json") {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data as T;
  }

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json().catch(() => ({}))) as T;
}

async function request(method: string, path: string, body?: any): Promise<any> {
  return customFetch(path, {
    method,
    body: body ? JSON.stringify(body) : undefined,
    responseType: "json",
    headers: body ? { "Content-Type": "application/json" } : {},
  });
}

export const api = {
  // Auth
  setupStatus: () => request("GET", "/auth/setup-status"),
  register: (body: any) => request("POST", "/auth/register", body),
  login: (body: any) => request("POST", "/auth/login", body),
  verifyMfaLogin: (body: any) => request("POST", "/auth/login/mfa", body),
  setupMfa: () => request("POST", "/auth/mfa/setup"),
  verifyMfaSetup: (body: any) => request("POST", "/auth/mfa/verify", body),
  disableMfa: (body: any) => request("POST", "/auth/mfa/disable", body),
  logout: () => request("POST", "/auth/logout"),
  me: () => request("GET", "/auth/me"),
  getPrivateKey: () => request("GET", "/auth/key"),

  // Users & Team Management - server returns all users (client-side pagination)
  listUsers: () => 
    request("GET", `/users`),
  // CRIT-02 FIX: URL-encode the query parameter to prevent query string injection.
  searchUsers: (query: string) => request("GET", `/users/search?query=${encodeURIComponent(query)}`),
  createUser: (body: any) => request("POST", "/users", body),
  deleteUser: (id: string) => request("DELETE", `/users/${id}`),
  revokeAllAccess: (id: string) => request("POST", `/users/${id}/revoke`),
  resetPassword: (id: string, body: any) => request("POST", `/users/${id}/reset-password`, body),
  changePassword: (id: string, body: any) =>
    request("PUT", `/users/${id}/password`, body),

  // Access Presets
  listPresets: () => request("GET", "/access-presets"),
  createPreset: (body: any) => request("POST", "/access-presets", body),
  deletePreset: (id: string) => request("DELETE", `/access-presets/${id}`),

  // User Assets (The Vault) - with pagination (server uses offset/limit)
  listMyAssets: (page = 1, limit = 20) => 
    request("GET", `/user-assets?offset=${(page - 1) * limit}&limit=${limit}`),
  getAsset: (id: string) => request("GET", `/user-assets/${id}`),
  issueAsset: (body: any) => request("POST", "/user-assets", body),
  revokeAsset: (id: string) => request("DELETE", `/user-assets/${id}`),
  listUserAssets: (uid: string, page = 1, limit = 20) => 
    request("GET", `/user-assets/user/${uid}?offset=${(page - 1) * limit}&limit=${limit}`),

  // Projects - with pagination (server uses offset/limit)
  listProjects: (orgId?: string, page = 1, limit = 20) => {
    const base = orgId ? `/orgs/${orgId}/projects` : "/projects";
    return request("GET", `${base}?offset=${(page - 1) * limit}&limit=${limit}`);
  },
  createProject: (body: any, orgId?: string) =>
    request("POST", orgId ? `/orgs/${orgId}/projects` : "/projects", body),
  getProject: (id: string) => request("GET", `/projects/${id}`),
  updateProject: (id: string, body: any) =>
    request("PUT", `/projects/${id}`, body),
  deleteProject: (id: string) => request("DELETE", `/projects/${id}`),
  addProjectMember: (pid: string, body: any) =>
    request("POST", `/projects/${pid}/members`, body),
  removeProjectMember: (pid: string, uid: string) =>
    request("DELETE", `/projects/${pid}/members/${uid}`),

  // Secrets & Assets - with pagination (server uses offset/limit)
  listSecrets: (pid: string, env: string, page = 1, limit = 50) =>
    request("GET", `/projects/${pid}/secrets?env=${env}&offset=${(page - 1) * limit}&limit=${limit}`),
  upsertSecret: (pid: string, body: any) =>
    request("POST", `/projects/${pid}/secrets`, body),
  bulkUpsertSecrets: (pid: string, body: any) =>
    request("POST", `/projects/${pid}/secrets/bulk`, body),
  deleteSecret: (pid: string, sid: string) =>
    request("DELETE", `/projects/${pid}/secrets/${sid}`),
  
  // Audit Logs - with pagination (server uses offset/limit)
  listAuditLogs: (page = 1, limit = 50) => 
    request("GET", `/audit-logs?offset=${(page - 1) * limit}&limit=${limit}`),
  getAuditLogs: (projectId: string, page = 1, limit = 50) => 
    request("GET", `/audit-logs?projectId=${encodeURIComponent(projectId)}&offset=${(page - 1) * limit}&limit=${limit}`),

  // Sync
  syncSecrets: (pid: string, body: { fromEnv: string; toEnv: string }) =>
    request("POST", `/projects/${pid}/secrets/sync`, body),

  updateSecretVisibility: (projectId: string, secretId: string, canView: boolean) => 
    request("PATCH", `/projects/${projectId}/secrets/${secretId}/visibility`, { can_view: canView }),
  
  // Organizations - no server-side pagination (orgs are small sets per user)
  listOrgs: () => 
    request("GET", `/orgs`),
  createOrg: (body: any) => request("POST", "/orgs", body),
  getOrg: (id: string) => request("GET", `/orgs/${id}`),
  deleteOrg: (id: string) => request("DELETE", `/orgs/${id}`),
  addOrgMember: (id: string, body: any) => request("POST", `/orgs/${id}/members`, body),
  removeOrgMember: (id: string, uid: string) => request("DELETE", `/orgs/${id}/members/${uid}`),

  // Onboarding
  completeOnboarding: () => request("POST", "/auth/onboarding/complete"),

  // Invitations
  sendInvitation: (body: { email: string; orgId: string; orgName: string; role?: string; message?: string }) =>
    request("POST", "/invitations/send", body),
  checkUserExists: (email: string) =>
    request("GET", `/invitations/check-user?email=${encodeURIComponent(email)}`),
  getInvitationHistory: (limit = 50) =>
    request("GET", `/invitations/history?limit=${limit}`),
  getPendingInvitations: () =>
    request("GET", "/invitations/pending"),
  acceptInvitation: (body: { token: string }) =>
    request("POST", "/invitations/accept", body),
  acceptInvitationByToken: (body: { token: string }) =>
    request("POST", "/invitations/accept-by-token", body),
  declineInvitation: (body: { token: string }) =>
    request("POST", "/invitations/decline", body),

  // Custom request
  request: (method: string, path: string, body?: any) => request(method, path, body),
};
