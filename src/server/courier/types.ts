import type { CourierProvider } from "@/lib/domain";
import type { CourierEventInput } from "./events";

/**
 * Extension point for courier integrations (READ-ONLY by contract: no method
 * may create, modify or delete anything at the courier). ZR Express is the
 * only implementation (src/server/courier/zr/*); other couriers plug in here
 * later without touching the mapping, events or finance modules.
 */
export interface CourierStatusSource {
  provider: CourierProvider;
  /** Fetches the official state catalogue of OUR account (raw). */
  fetchCatalog(): Promise<{ workflowId: string; raw: unknown }>;
  /** Courier events for one parcel, oldest first, raw values preserved. */
  fetchParcelEvents(trackingNumber: string): Promise<CourierEventInput[]>;
}
