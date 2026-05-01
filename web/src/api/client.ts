const BASE = import.meta.env.PROD 
  ? "/api" 
  : (import.meta as any).env.VITE_DENV_SERVER_URL || "http://localhost:2809";

// Use cookie-based auth by default (more secure for browser)
// Only use Authorization header for API-to-API calls or when cookies aren't available
let useCookieAuth = true;

export const setUseCookieAuth = (value: boolean) => {
  useCookieAuth = value;
};

// Global request deduplication - prevent duplicate in-flight requests
const pendingRequests = new Map<string, Promise<any>>();

function getRequestKey(path: string, method: string, body?: any): string {
  return `${method}:${path}:${body ? JSON.stringify(body) : ''}`;
}

export async function customFetch<T = any>(
  path: string,
  options: RequestInit & { responseType?: "json"; skipDedup?: boolean } = {},
): Promise<T> {
  const { responseType, skipDedup, ...fetchOptions } = options;
  
  // Generate request key for deduplication
  const requestKey = getRequestKey(path, fetchOptions.method || 'GET', fetchOptions.body);
  
  // Check if there's already an identical request in flight
  if (!skipDedup && pendingRequests.has(requestKey)) {
    return pendingRequests.get(requestKey) as Promise<T>;
  }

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
  
  // Create the fetch promise
  const fetchPromise = (async (): Promise<T> => {
    try {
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
    } finally {
      // Remove from pending after completion (success or error)
      pendingRequests.delete(requestKey);
    }
  })();
  
  // Store in pending requests map (unless skipDedup)
  if (!skipDedup) {
    pendingRequests.set(requestKey, fetchPromise);
  }
  
  return fetchPromise;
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

  // Secrets & Assets - with cursor-based pagination
  listSecrets: (pid: string, env: string, options: { cursor?: string; limit?: number; branch?: string } = {}) => {
    const params = new URLSearchParams({ env });
    if (options.cursor) params.set("cursor", options.cursor);
    if (options.limit) params.set("limit", String(options.limit));
    if (options.branch) params.set("branch", options.branch);
    return request("GET", `/projects/${pid}/secrets?${params.toString()}`);
  },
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
  
  // IP Allowlist
  listIPAllowlist: (projectId: string) =>
    request("GET", `/projects/${projectId}/ip-allowlist`),
  addIPToAllowlist: (projectId: string, data: { ip_address: string; ip_range?: string; description?: string }) =>
    request("POST", `/projects/${projectId}/ip-allowlist`, data),
  removeIPFromAllowlist: (projectId: string, id: string) =>
    request("DELETE", `/projects/${projectId}/ip-allowlist/${id}`),

  // Secret Version History
  getSecretVersions: (projectId: string, secretId: string, page = 1, limit = 50) =>
    request("GET", `/projects/${projectId}/secrets/${secretId}/versions?offset=${(page - 1) * limit}&limit=${limit}`),
  rollbackSecret: (projectId: string, secretId: string, versionNumber: number) =>
    request("POST", `/projects/${projectId}/secrets/${secretId}/rollback/${versionNumber}`),
  
  // Secret Expiration
  setSecretExpiration: (projectId: string, secretId: string, expiresAt: string | null) =>
    request("PATCH", `/projects/${projectId}/secrets/${secretId}/expiration`, { expires_at: expiresAt }),
  
  // Secret Access Logs (Granular Auditing)
  getSecretAccessLogs: (projectId: string, secretId: string, page = 1, limit = 50) =>
    request("GET", `/projects/${projectId}/secrets/${secretId}/access-logs?offset=${(page - 1) * limit}&limit=${limit}`),

  // Secret Templates
  listSecretTemplates: (projectId: string) =>
    request("GET", `/projects/${projectId}/secret-templates`),
  createSecretTemplate: (projectId: string, data: { name: string; description?: string; template_data: any }) =>
    request("POST", `/projects/${projectId}/secret-templates`, data),
  deleteSecretTemplate: (projectId: string, id: string) =>
    request("DELETE", `/projects/${projectId}/secret-templates/${id}`),

  // Secret Access Requests (Approvals Workflow)
  listSecretAccessRequests: (projectId: string, status?: string) =>
    request("GET", `/projects/${projectId}/secret-requests${status ? `?status=${status}` : ''}`),
  createSecretAccessRequest: (projectId: string, data: { secret_id?: string; environment: string; branch?: string; reason?: string }) =>
    request("POST", `/projects/${projectId}/secret-requests`, data),
  approveSecretAccessRequest: (projectId: string, id: string, reason?: string, accessDuration?: string) =>
    request("POST", `/projects/${projectId}/secret-requests/${id}/approve`, { reason, grantSecretAccess: !!accessDuration, accessDuration }),
  denySecretAccessRequest: (projectId: string, id: string, reason?: string) =>
    request("POST", `/projects/${projectId}/secret-requests/${id}/deny`, { reason }),
  cancelSecretAccessRequest: (projectId: string, id: string) =>
    request("DELETE", `/projects/${projectId}/secret-requests/${id}`),

  // Audit Log Export (SIEM Integration)
  exportAuditLogs: (projectId: string, params: { format?: string; start_date?: string; end_date?: string; action?: string; limit?: number }) => {
    const queryParams = new URLSearchParams();
    if (params.format) queryParams.append('format', params.format);
    if (params.start_date) queryParams.append('start_date', params.start_date);
    if (params.end_date) queryParams.append('end_date', params.end_date);
    if (params.action) queryParams.append('action', params.action);
    if (params.limit) queryParams.append('limit', String(params.limit));
    return request("GET", `/projects/${projectId}/audit-logs/export?${queryParams.toString()}`);
  },
  getAuditLogActions: (projectId: string) =>
    request("GET", `/projects/${projectId}/audit-logs/export/actions`),
  
  // Organizations - no server-side pagination (orgs are small sets per user)
  listOrgs: () => 
    request("GET", `/orgs`),
  createOrg: (body: any) => request("POST", "/orgs", body),
  getOrg: (id: string) => request("GET", `/orgs/${id}`),
  deleteOrg: (id: string) => request("DELETE", `/orgs/${id}`),
  transferOrgOwnership: (id: string, newOwnerId: string) => 
    request("POST", `/orgs/${id}/transfer`, { newOwnerId }),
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
  getOrgInvitations: (orgId: string) =>
    request("GET", `/invitations/org/${orgId}`),
  cancelInvitation: (invitationId: string) =>
    request("POST", "/invitations/cancel", { invitationId }),
  acceptInvitation: (body: { token: string }) =>
    request("POST", "/invitations/accept", body),
  acceptInvitationByToken: (body: { token: string }) =>
    request("POST", "/invitations/accept-by-token", body),
  declineInvitation: (body: { token: string }) =>
    request("POST", "/invitations/decline", body),

  // Access Reviews
  listAccessReviews: (projectId: string) =>
    request("GET", `/projects/${projectId}/access-reviews`),
  createAccessReview: (projectId: string, data: { name: string; description?: string; reviewType?: string }) =>
    request("POST", `/projects/${projectId}/access-reviews`, data),
  getAccessReview: (projectId: string, id: string) =>
    request("GET", `/projects/${projectId}/access-reviews/${id}`),
  completeAccessReview: (projectId: string, id: string, findings?: any, recommendations?: string) =>
    request("POST", `/projects/${projectId}/access-reviews/${id}/complete`, { findings, recommendations }),

  // Session Logs & Active Session Management (Admin only)
  listSessionLogs: (options: { userId?: string; action?: string; search?: string; limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.userId) params.set('userId', options.userId);
    if (options.action) params.set('action', options.action);
    if (options.search) params.set('search', options.search);
    if (options.limit) params.set('limit', String(options.limit));
    if (options.offset) params.set('offset', String(options.offset));
    return request("GET", `/session-logs?${params.toString()}`);
  },
  getSessionStats: () => request("GET", "/session-logs/stats"),
  listActiveSessions: (options: { userId?: string; orgId?: string } = {}) => {
    const params = new URLSearchParams();
    if (options.userId) params.set('userId', options.userId);
    if (options.orgId) params.set('orgId', options.orgId);
    return request("GET", `/session-logs/active?${params.toString()}`);
  },
  terminateSession: (sessionId: string) => 
    request("POST", `/session-logs/${sessionId}/terminate`),
  listMySessions: () => request("GET", "/session-logs/my-sessions"),

  // User Profile & Settings
  updateProfile: (body: { name?: string; email?: string }) =>
    request("PUT", "/auth/profile", body),
  deleteAccount: () =>
    request("DELETE", "/auth/account"),
  getMySessions: () =>
    request("GET", "/session-logs/my-sessions"),

  // Org Management (Team Settings)
  updateOrg: (id: string, body: { name?: string; settings?: any }) =>
    request("PUT", `/orgs/${id}`, body),
  getOrgMembers: (id: string) =>
    request("GET", `/orgs/${id}/members`),
  inviteOrgMember: (id: string, body: { email: string; role?: string }) =>
    request("POST", `/orgs/${id}/invite`, body),

  // Secret Rotation
  listRotationPolicies: (projectId: string) =>
    request("GET", `/projects/${projectId}/rotation-policies`),
  createRotationPolicy: (projectId: string, data: any) =>
    request("POST", `/projects/${projectId}/rotation-policies`, data),
  updateRotationPolicy: (projectId: string, policyId: string, data: any) =>
    request("PATCH", `/projects/${projectId}/rotation-policies/${policyId}`, data),
  deleteRotationPolicy: (projectId: string, policyId: string) =>
    request("DELETE", `/projects/${projectId}/rotation-policies/${policyId}`),
  rotateSecret: (projectId: string, secretId: string, data?: { value?: string; reason?: string; emergency?: boolean }) =>
    request("POST", `/projects/${projectId}/secrets/${secretId}/rotate`, data),
  listRotationHistory: (projectId: string, options: { secretId?: string; limit?: number; offset?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.secretId) params.set('secretId', options.secretId);
    if (options.limit) params.set('limit', String(options.limit));
    if (options.offset) params.set('offset', String(options.offset));
    return request("GET", `/projects/${projectId}/rotation-history?${params.toString()}`);
  },
  listRotationWebhooks: (projectId: string) =>
    request("GET", `/projects/${projectId}/rotation-webhooks`),
  createRotationWebhook: (projectId: string, data: any) =>
    request("POST", `/projects/${projectId}/rotation-webhooks`, data),
  deleteRotationWebhook: (projectId: string, webhookId: string) =>
    request("DELETE", `/projects/${projectId}/rotation-webhooks/${webhookId}`),
  listRotationApprovals: (projectId: string) =>
    request("GET", `/projects/${projectId}/rotation-approvals`),
  approveRotation: (projectId: string, approvalId: string, comments?: string) =>
    request("POST", `/projects/${projectId}/rotation-approvals/${approvalId}/approve`, { comments }),
  rejectRotation: (projectId: string, approvalId: string, reason: string) =>
    request("POST", `/projects/${projectId}/rotation-approvals/${approvalId}/reject`, { reason }),
  getRotationStatus: (projectId: string) =>
    request("GET", `/projects/${projectId}/rotation-status`),
  bulkRotateSecrets: (projectId: string, data: { secretIds: string[]; reason?: string }) =>
    request("POST", `/projects/${projectId}/secrets/rotate`, data),

  // Custom request
  request: (method: string, path: string, body?: any) => request(method, path, body),
};
