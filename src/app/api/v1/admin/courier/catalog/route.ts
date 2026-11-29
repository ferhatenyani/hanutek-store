import { asc, eq } from "drizzle-orm";
import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { courierSituations, courierStates } from "@/server/db/schema-courier";
import { activeCatalog } from "@/server/courier/catalog";

/** Active ZR Express status catalogue of our account (raw official values). Empty until synchronised. */
export const GET = route({ auth: { permission: "orders:read" } }, async () => {
  const db = await getDb();
  const v = await activeCatalog(db, "zr_express");
  if (!v) return { catalog: null, states: [], situations: [] };
  const [states, situations] = await Promise.all([
    db.select().from(courierStates).where(eq(courierStates.catalogVersionId, v.id)).orderBy(asc(courierStates.ranking), asc(courierStates.name)),
    db.select().from(courierSituations).where(eq(courierSituations.catalogVersionId, v.id)).orderBy(asc(courierSituations.stateName), asc(courierSituations.slug)),
  ]);
  return {
    catalog: { id: v.id, version: v.version, workflowId: v.workflowId, workflowName: v.workflowName, tenantRef: v.tenantRef, fetchedAt: v.fetchedAt.toISOString() },
    states,
    situations,
  };
});
