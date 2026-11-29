import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { testZrConnection } from "@/server/courier/zr/provider";

/** "Tester la connexion": one read-only call to ZR (POST /workflows/search, 1 item). */
export const POST = route({ auth: { permission: "integrations:manage" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async () => testZrConnection());
