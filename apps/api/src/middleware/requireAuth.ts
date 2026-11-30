import type { FastifyRequest, FastifyReply } from "fastify";
import { verifySession } from "../session.js";
import { prisma } from "../db.js";
import { syncUser } from "../sync.js";
import { LAST_SEEN_WRITE_INTERVAL_MS, inactiveCutoff } from "../retention.js";

// A person opening an API URL directly in the browser (typed, bookmarked, or a
// stale tab) shouldn't see a raw JSON error: send them to the landing page to
// log in. Only real page navigations are redirected; the web app's fetch()
// calls and other API clients still get a 401 they can handle.
function isBrowserNavigation(req: FastifyRequest): boolean {
  const mode = req.headers["sec-fetch-mode"];
  if (mode) return mode === "navigate";
  // Older browsers without Fetch Metadata: a GET that asks for HTML.
  return req.method === "GET" && (req.headers.accept ?? "").includes("text/html");
}

function unauthorized(req: FastifyRequest, reply: FastifyReply, error: string) {
  // The response depends on these request headers: tell caches not to serve a
  // redirect to an API client (or a 401 to a browser) for the same URL.
  reply.header("Vary", "Sec-Fetch-Mode, Accept");
  if (isBrowserNavigation(req)) {
    // Fixed target from config, never from the request: no open redirect.
    const webBase = (process.env.CORS_ORIGIN ?? "").replace(/\/+$/, "");
    return reply.redirect(`${webBase}/`);
  }
  return reply.status(401).send({ error });
}

export async function requireAuth(req: FastifyRequest, reply: FastifyReply) {
  // Prefer the httpOnly session cookie; fall back to a Bearer header for
  // backwards compatibility with any non-browser client.
  const authHeader = req.headers.authorization;
  const bearer = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7)
    : undefined;
  const token = (req as any).cookies?.session ?? bearer;
  if (!token) {
    return unauthorized(req, reply, "Unauthorized");
  }
  let session;
  try {
    session = await verifySession(token);
  } catch {
    return unauthorized(req, reply, "Invalid or expired session");
  }

  // A JWT stays cryptographically valid after the user disconnects (or is
  // deleted via a Strava deauth webhook) on another device. Reject it once the
  // user row is gone so those devices are bounced to login instead of hitting
  // 404s / FK errors.
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, lastSeenAt: true },
  });
  if (!user) {
    reply.clearCookie("session", { path: "/" });
    return unauthorized(req, reply, "Session no longer valid");
  }

  // Record the visit (throttled), which keeps the user in the nightly sync.
  const now = Date.now();
  if (now - user.lastSeenAt.getTime() > LAST_SEEN_WRITE_INTERVAL_MS) {
    await prisma.user.update({
      where: { id: user.id },
      data: { lastSeenAt: new Date(now) },
    });
    // Returning after inactivity: their Strava data was dropped from the sync
    // (and possibly purged), so rebuild it now rather than waiting for 3 AM.
    if (user.lastSeenAt < inactiveCutoff(now)) {
      syncUser(user.id).catch((err) =>
        req.log.error({ err, userId: user.id }, "[retention] return sync failed"),
      );
    }
  }

  (req as any).session = session;
}
