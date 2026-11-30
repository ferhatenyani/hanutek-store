import { env } from "@/server/env";
import { AppError } from "@/server/lib/errors";
import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { safeEqual } from "@/server/lib/crypto";
import { JOBS } from "@/server/jobs/registry";
import { runJob } from "@/server/jobs/runner";

/**
 * Scheduled-job trigger (systemd timer on the VPS, or Vercel Cron).
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://…/api/v1/internal/cron/zr-catalog-sync
 * Disabled unless CRON_SECRET is set. Runs never overlap (Postgres lease).
 */
export const maxDuration = 300;

async function handle(req: Request, name: string) {
  const secret = env().CRON_SECRET;
  if (!secret) throw new AppError("NOT_CONFIGURED", "Cron is disabled (CRON_SECRET not set)");
  const authz = req.headers.get("authorization") ?? "";
  const token = authz.toLowerCase().startsWith("bearer ") ? authz.slice(7).trim() : "";
  if (!token || !safeEqual(token, secret)) throw new AppError("UNAUTHENTICATED", "Invalid cron secret");
  const job = Object.hasOwn(JOBS, name) ? JOBS[name] : undefined;
  if (!job) throw new AppError("NOT_FOUND", "Unknown job");
  return { job: name, result: await runJob(name, "cron", job) };
}

// auth "none": this endpoint authenticates with CRON_SECRET, never with a user session
export const POST = route<{ job: string }>({ auth: "none", limits: [{ limit: LIMITS.cron }] }, (ctx) => handle(ctx.req, ctx.params.job.slice(0, 60)));
// Vercel Cron issues GET requests
export const GET = POST;
