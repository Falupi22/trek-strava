import type { FastifyRequest, FastifyReply } from "fastify";
import { verifySession } from "../session.js";
import { prisma } from "../db.js";

// People sometimes open API URLs directly in the browser (typed, bookmarked, a
// stale tab). They should land on a page of the app, not raw JSON. Only real
// page navigations are redirected; the web app's fetch() calls and other API
// clients keep getting the JSON status they can handle.

export function isBrowserNavigation(req: FastifyRequest): boolean {
  const mode = req.headers["sec-fetch-mode"];
  if (mode) return mode === "navigate";
  // Older browsers without Fetch Metadata: a GET that asks for HTML.
  return req.method === "GET" && (req.headers.accept ?? "").includes("text/html");
}

/** The response depends on these request headers, so caches must key on them. */
export function varyOnNavigation(reply: FastifyReply): void {
  reply.header("Vary", "Sec-Fetch-Mode, Accept");
}

/** A page of the web app. Fixed target from config, never from the request: no open redirect. */
export function webPage(path: "/" | "/dashboard"): string {
  return `${(process.env.CORS_ORIGIN ?? "").replace(/\/+$/, "")}${path}`;
}

/** The session JWT from the httpOnly cookie, or a Bearer header for non-browser clients. */
export function sessionToken(req: FastifyRequest): string | undefined {
  const auth = req.headers.authorization;
  return (req as any).cookies?.session ?? (auth?.startsWith("Bearer ") ? auth.slice(7) : undefined);
}

// Signed in = a valid session for a user that still exists (same rule as requireAuth).
async function isSignedIn(req: FastifyRequest): Promise<boolean> {
  if ((req as any).session) return true; // requireAuth already ran for this route
  const token = sessionToken(req);
  if (!token) return false;
  try {
    const { userId } = await verifySession(token);
    return !!(await prisma.user.findUnique({ where: { id: userId }, select: { id: true } }));
  } catch {
    return false;
  }
}

// onSend hook: a browser visit that would get a 404 (unknown URL, or a bike or
// component that isn't the user's) goes to the dashboard when signed in, else
// to the landing page. Unknown paths and resources the user doesn't own look
// identical, so this reveals nothing new.
export async function redirectBrowserNotFound(
  req: FastifyRequest,
  reply: FastifyReply,
  payload: unknown,
): Promise<unknown> {
  if (reply.statusCode !== 404) return payload;
  varyOnNavigation(reply);
  if (!isBrowserNavigation(req)) return payload;
  const to = webPage((await isSignedIn(req)) ? "/dashboard" : "/");
  reply.code(302).header("location", to).header("content-type", "text/plain; charset=utf-8");
  return "";
}
