const BASE = "/";

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: "include", // send the httpOnly session cookie
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  if (res.status === 401) {
    // Session cookie missing or expired — bounce back to the landing page so
    // the user can reconnect. replace(), not assign(): the page that got the
    // 401 must not stay in the history, or Back returns to it and bounces here
    // again (covered by e2e/tests/navigation.spec.ts).
    if (window.location.pathname !== "/") {
      window.location.replace("/");
    }
    throw new Error("Session expired");
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Request failed" }));
    throw new Error((err as any).error ?? "Request failed");
  }
  return res.json();
}
