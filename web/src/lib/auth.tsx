/**
 * CRIT-01: This file is DEPRECATED and must NOT be used.
 *
 * A previous version of this codebase had a second AuthProvider here that stored
 * JWT tokens in localStorage and called a non-existent `/api/auth/session` endpoint.
 * Using localStorage for auth tokens bypasses the HttpOnly cookie model, exposing
 * tokens to XSS.
 *
 * The ONLY active authentication provider is in:
 *   src/context/AuthContext.tsx
 *
 * All imports of useAuth / AuthProvider must come from that path.
 * This file intentionally re-exports from the correct source to prevent
 * silent breakage if it is accidentally imported.
 */

// Safe re-export: if this file is ever imported by mistake, it resolves to the
// correct, session-cookie-based implementation rather than the broken localStorage one.
export { useAuth, AuthProvider } from '../context/AuthContext';
