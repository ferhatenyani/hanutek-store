import { z } from "zod";

/*
 * Response schemas derived from ZR Express's official OpenAPI 3.0.4 spec
 * (old/EL/api/zr.json, `components.schemas`). Only the fields we use are
 * declared; everything else is preserved in the raw payload we store.
 * Nullable everywhere the spec says nullable.
 */

const str = z.string().nullable().optional();
const num = z.number().nullable().optional();
const bool = z.boolean().nullable().optional();

/** StateDto (on a parcel / in a state history entry). */
export const zrStateDto = z.object({
  id: z.string(),
  name: str,
  description: str,
});

/** SituationDto. */
export const zrSituationDto = z.object({
  id: z.string().optional(),
  name: str,
  slug: str,
  description: str,
});

/** TransitionResponseDto. */
const zrTransition = z.object({ id: z.string().optional(), actionName: str, fromStateId: z.string(), toStateId: z.string() });

/** SituationResponseDto. */
const zrSituationResponse = z.object({
  id: z.string().optional(),
  name: str,
  slug: str,
  description: str,
  order: num,
  metadataType: str,
});

/** StateResponseDto (workflow definition). */
export const zrStateResponse = z.object({
  id: z.string(),
  name: str,
  description: str,
  ranking: num,
  requirements: z.array(z.string()).nullable().optional(),
  transitions: z.array(zrTransition).nullable().optional(),
  situations: z.array(zrSituationResponse).nullable().optional(),
});

/** WorkflowResponse. */
export const zrWorkflow = z.object({
  id: z.string(),
  name: str,
  isDefault: z.boolean().optional(),
  states: z.array(zrStateResponse).nullable().optional(),
});

const paged = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item).nullable().optional(),
    pageNumber: num,
    pageSize: num,
    totalCount: num,
    totalPages: num,
    hasNext: bool,
  });

/** PagedList_WorkflowResponse — POST /workflows/search. */
export const zrWorkflowPage = paged(zrWorkflow);

/** GetParcelResponse / SearchSupplierParcelResponse (fields we read). */
export const zrParcel = z.object({
  id: z.string(),
  trackingNumber: str,
  externalId: str,
  state: zrStateDto.nullable().optional(),
  situation: zrSituationDto.nullable().optional(),
  lastStateUpdateAt: str,
  isReturn: bool,
  type: str,
  deliveryType: str,
  amount: num,
  deliveryPrice: num,
  returnPrice: num,
  deliveredAt: str,
  originalParcelId: str,
  returnParcelId: str,
});
export const zrParcelPage = paged(zrParcel);

/** ParcelStateHistoryDto — GET /parcels/{parcelId}/state-history (array). */
export const zrStateHistoryEntry = z.object({
  id: z.string(),
  createdAt: z.string(),
  previousState: zrStateDto.nullable().optional(),
  newState: zrStateDto.nullable().optional(),
  comment: str,
  situations: z
    .array(z.object({ situationName: str, situationSlug: str, situationDescription: str, createdAt: z.string().optional() }))
    .nullable()
    .optional(),
});
export const zrStateHistory = z.array(zrStateHistoryEntry);

/** SupplierPaymentResponse — POST /supplier-payment/search. Money fields kept as-is; meanings unverified. */
export const zrSupplierPayment = z.object({
  id: z.string(),
  amount: num,
  totalParcelsDelivered: num,
  totalParcelsCancelled: num,
  totalRefundsCredited: num,
  totalRefundsDebited: num,
  labelingAmount: num,
  storage: num,
  createdAt: str,
  acceptedAt: str,
  referenceId: str,
  status: str,
});
export const zrSupplierPaymentPage = paged(zrSupplierPayment);

export type ZrWorkflow = z.infer<typeof zrWorkflow>;
export type ZrParcel = z.infer<typeof zrParcel>;
export type ZrStateHistoryEntry = z.infer<typeof zrStateHistoryEntry>;
export type ZrSupplierPayment = z.infer<typeof zrSupplierPayment>;
