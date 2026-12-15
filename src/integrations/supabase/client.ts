import { createClient, type AuthChangeEvent, type Session, type User } from "@supabase/supabase-js";
import type { Database } from "./types";

type PublicSession = { user: User; expires_at: number } | null;
type AuthListener = (event: AuthChangeEvent, session: Session | null) => void;
const listeners = new Set<AuthListener>();
let cached: PublicSession | undefined;
let expires = 0;
let pending: Promise<PublicSession> | undefined;
let broadcast: BroadcastChannel | undefined;
let generation = 0;

function invalidateSessionRequests() {
  generation += 1;
  expires = 0;
  pending = undefined;
}

// Compatibility shape for existing components: contains no access or refresh credential.
function view(session: PublicSession): Session | null {
  return session
    ? {
        ...session,
        access_token: "",
        refresh_token: "",
        token_type: "bearer",
        expires_in: Math.max(0, (session.expires_at || 0) - Date.now() / 1000),
      }
    : null;
}
function notify(event: AuthChangeEvent, session: PublicSession) {
  listeners.forEach((listener) => listener(event, view(session)));
}
function clearLegacyStorage() {
  if (typeof window === "undefined") return;
  // Discard previous bearer tokens; this migration requires a fresh AD login.
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && /^sb-.*-auth-token(?:-code-verifier)?$/.test(key)) localStorage.removeItem(key);
    }
  } catch {
    /* Storage is optional: credentials are carried only in the HttpOnly cookie. */
  }
  if (!broadcast && typeof BroadcastChannel !== "undefined") {
    broadcast = new BroadcastChannel("finesa-session-events");
    broadcast.onmessage = () => {
      invalidateSessionRequests();
      void readSession(true).catch(() => {});
    };
  }
}
async function readSession(force = false): Promise<PublicSession> {
  if (typeof window === "undefined") return null;
  clearLegacyStorage();
  if (!force && cached !== undefined && expires > Date.now()) return cached;
  if (pending) return pending;
  const requestGeneration = generation;
  const operation = (async (): Promise<PublicSession> => {
    const response = await fetch("/api/session", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error("No se pudo verificar la sesión. Intente nuevamente.");
    const result = (await response.json()) as { user: User | null; expires_at?: number };
    // A response initiated before login/logout must never restore the previous identity.
    if (requestGeneration !== generation) return readSession();
    const previous = cached;
    if (result.user && !Number.isFinite(result.expires_at)) throw new Error("Sesión inválida.");
    const next: PublicSession = result.user
      ? { user: result.user, expires_at: result.expires_at! }
      : null;
    cached = next;
    expires = Date.now() + 10_000;
    if (previous !== undefined && previous?.user.id !== next?.user.id)
      notify(next ? "SIGNED_IN" : "SIGNED_OUT", next);
    return next;
  })().finally(() => {
    if (pending === operation) pending = undefined;
  });
  pending = operation;
  return operation;
}
export async function refreshBrowserIdentity() {
  invalidateSessionRequests();
  const session = await readSession(true);
  notify(session ? "SIGNED_IN" : "SIGNED_OUT", session);
  broadcast?.postMessage({ changed: true });
  return session;
}
export const checkBrowserIdentity = () => readSession(true);
const disabled = async () => ({
  data: null,
  error: new Error("La autenticación se administra mediante la cuenta corporativa."),
});
const browserAuth = {
  async getUser() {
    try {
      return { data: { user: (await readSession())?.user || null }, error: null };
    } catch (error) {
      return { data: { user: null }, error };
    }
  },
  async getSession() {
    try {
      return { data: { session: view(await readSession()) }, error: null };
    } catch (error) {
      return { data: { session: null }, error };
    }
  },
  async signOut() {
    const response = await fetch("/api/session", {
      method: "POST",
      credentials: "same-origin",
      headers: { "x-finesa-request": "1" },
    });
    if (!response.ok)
      return { error: new Error("No se pudo cerrar la sesión. Intente nuevamente.") };
    invalidateSessionRequests();
    cached = null;
    notify("SIGNED_OUT", null);
    broadcast?.postMessage({ changed: true });
    return { error: null };
  },
  onAuthStateChange(callback: AuthListener) {
    listeners.add(callback);
    void readSession()
      .then((session) => callback("INITIAL_SESSION", view(session)))
      .catch(() => {});
    return {
      data: {
        subscription: {
          unsubscribe: () => {
            listeners.delete(callback);
          },
        },
      },
    };
  },
  setSession: disabled,
  signInWithPassword: disabled,
  resetPasswordForEmail: disabled,
  updateUser: disabled,
};
function createSupabaseClient() {
  const origin = typeof window === "undefined" ? "http://server.invalid" : window.location.origin;
  return createClient<Database>(`${origin}/api/backend`, "browser-cookie-session", {
    accessToken: async () => null,
    global: {
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        headers.delete("apikey");
        headers.set("x-finesa-request", "1");
        return fetch(input, { ...init, headers, credentials: "same-origin", cache: "no-store" });
      },
    },
    auth: {
      storage: undefined,
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
let client: ReturnType<typeof createSupabaseClient> | undefined;
export const supabase = new Proxy({} as ReturnType<typeof createSupabaseClient>, {
  get(_, prop) {
    if (prop === "auth") return browserAuth;
    client ||= createSupabaseClient();
    const value = Reflect.get(client, prop);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
