# Meta Ads Integration & Deterministic Intelligence — Progress Log

> **Source of truth for this project.** Every milestone session starts by reading this file.
> It implements the "Meta Ads Integration & Deterministic Intelligence — Implementation Plan" (milestones 0–9), the **confirmed business requirements** (§0.0) and the **owner's decisions** (§0.8).

## Status

| # | Milestone | Model | Status |
|---|---|---|---|
| 0 | Codebase audit and architecture | Opus | ✅ Approved (Rev 3, 2026-11-29) |
| 1 | Database and backend architecture | Opus | ✅ Done (2026-11-29), see §M1 |
| 2 | Meta Pixel and Conversions API | Opus | ✅ Done (2026-11-29), see §M2 |
| 3 | Meta Marketing API integration (+ ZR Express read-only adapter, §C.2) | Opus | ✅ Done (2026-11-29), see §M3 |
| 4 | Financial and profitability engine | Opus | ✅ Done (2026-11-29), see §M4 |
| 5 | Deterministic intelligence engine | Opus | ✅ Done (2026-11-29), see §M5 |
| 6 | Admin dashboard and intelligence interface | Sonnet | ✅ Done (2026-11-30), see §M6 |
| 7 | Responsive UI/UX and refinement | Sonnet | ✅ Done (2026-11-30), see §M7–M8 |
| 8 | Integration, testing and validation | Sonnet | ✅ Done (2026-11-30), see §M7–M8 |
| 9 | Final critical audit | Opus | ✅ Done (2026-11-30), see §M9 |

**Revision history**
- **Rev 1** (2026-11-29): initial audit and architecture.
- **Rev 2** (2026-11-29): confirmed business requirements, plus the official ZR workflow retrieved through a read-only API call (§0.7).
- **Rev 3** (2026-11-29): the owner's answers (§0.8):
  - A read-only ZR API adapter, built now and enabled when credentials are added.
  - A different ZR account, so the EL catalogue is reference/test only.
  - Mapping v1 approved for real ZR values only.
  - A settlement architecture driven by evidence.
  - French for the **admin app only**.
  - FX per ad account.
  - No manual "refused".
  - Admin-only access.

**Next step:** all milestones done. Remaining work is owner-driven (§M9.4): credentials and live validation, the missing finance data-entry UIs, and owner decisions.

### Ground rules (apply to every milestone)

- Work inside the existing architecture. Don't redesign unrelated features.
- No TikTok. **Courier APIs: only ZR Express, read-only** (state catalogue, parcel states, payment and reconciliation data), and dormant until the owner adds credentials. Parcels are not created or modified from hanutek. Other couriers are out of scope, through the same adapter interface.
- No AI API. Everything is deterministic and explainable.
- No automatic budget changes, and no campaign or ad set changes. Future automation is limited to pausing individual ads and stays **disabled**.
- Don't assume Meta or ZR assets or credentials exist. Use documented placeholders.
- **The admin app is in French** (UI, errors, dialogs, tables, charts, CSV/MD/XLSX exports, reports). **The storefront stays as it is** (fr/ar). Code identifiers stay technical. `e2e/admin/french.spec.ts` guards the admin.
- **ZR Express:**
  - Only **real values from the hanutek ZR account** are used. Values are never guessed or substring-matched.
  - Raw values are preserved.
  - Unknown values are kept and flagged, never coerced.
- **Settlement ≠ delivery.** A delivered order is not settled until a transfer is recorded and reconciled.
- **No invented money definitions.** `encaisse` and `recouvert` keep no financial meaning. RTO fees, deductions and COD fees are never hard-coded, and they come only from entries or imports backed by evidence.
- **FX rates are manual only**, per ad account. No automatic fetch, no hard-coded rate, no assumed currency.
- **Reports are frozen and reproducible**: engine version plus input hash. New data never alters a generated report.
- Next.js here is **16.4.6**, which has breaking changes. Read `node_modules/next/dist/docs/` before using a Next API.

---

## 0.0 Confirmed business requirements (2026-11-29)

1. **ZR Express statuses.** The official values are authoritative and preserved raw. They map to the internal lifecycle only through an explicit, configurable mapping. Statuses ZR does not provide are never faked, and unknown values are kept until mapped. French labels appear in the admin. Internal ids are independent of labels. **`settled` is a financial state, not a delivery status.**
2. **Currency and FX.** The admin configures the ad account currency and effective-dated "1 <CUR> = X DZD" rates. History is preserved. A missing rate means **incomplete**. Rates are never fetched automatically or hard-coded.
3. **French language** for the whole **admin application** and everything it produces (§0.8-8).
4. **Courier money model.**
   - **Delivered order:** the customer pays product + shipping to the courier, the courier keeps the customer-paid shipping fee and transfers the product amount.
   - **RTO:** we pay the return fee.
   - The customer shipping fee retained by the courier is not our revenue.
   - All amounts stay separate, with no double-counting.
5. **Historical reports.** The data is frozen, with the engine version and input hash. Results are identical for identical inputs. A generated report is never silently modified.

---

## Milestone 0 — Audit (condensed)

### 0.1 Stack

| Area | What exists |
|---|---|
| Framework | Next.js 16.4.6 App Router, React 19.3, TypeScript strict, Tailwind 4, `motion` |
| DB | PostgreSQL via Drizzle 0.45. **PGlite** for dev, tests and e2e. SQL migrations in `/drizzle` (`0000_init`, `0001_newsletter`, `0002_carriers`). |
| Validation | zod 4 (`src/server/validation.ts`). Field error codes are translated to French by the admin. |
| Auth | JWT access tokens (15 min), rotating hashed refresh families, argon2, Google OIDC, `tokenVersion` invalidation. |
| RBAC | Code-defined permissions (`src/server/auth/rbac.ts`). Roles are `customer`, `staff` and `admin`. |
| API | `/api/v1/**` wrapped by `route()` (`src/server/lib/http.ts`): auth/RBAC, CSRF, Postgres rate limits, body cap, zod, `AppError` mapping, request ids, logs. |
| Audit | Append-only `audit_logs` via `audit(tx, …)`. |
| Logging | JSON to stdout. **No redaction.** |
| Admin app | `/admin/(console)/**`, custom UI kit (`src/admin/ui/*`), `DataTable`, `useApi`, command palette, `NAV`. French-only, with error-code → French maps in `src/admin/lib/client.ts`. |
| Storefront | `(store)`, bilingual fr/ar with RTL (`src/i18n/messages/{fr,ar}.ts`). **It stays as it is.** |
| Tests | Vitest 82/82 passing. Playwright e2e for store and admin. `tsc` clean. |
| Deploy | VPS (systemd + nginx + Postgres, `DEPLOYMENT.md`). A Vercel config also exists. |

### 0.2 Domain model relevant to this project

- Money is **integer DZD**. `orders.total = subtotal − discount + shippingFee` is the COD amount the courier collects. `shippingFee` = **the fee charged to the customer** (0 at checkout, set later by staff).
- Status enum: `pending, confirmed, packed, shipped, out_for_delivery, delivered, cancelled, returned`. Transitions are in `TRANSITIONS` (`src/server/services/orders.ts`). Restock happens on `cancelled` and `returned`. `delivered` sets `paymentStatus=paid`.
- `order_items` snapshot name, sku and unit price. `order_events` is an append-only status history.
- `carriers` holds names, tracking URL and contact only.
- `admin-analytics.ts`: "gross sales" and "collected" include the customer shipping fee (see the known issues).
- There are no product costs anywhere.

### 0.3 Where order status labels live today

- **Admin (to unify on one French module):** `src/admin/lib/meta.ts` (`ORDER_STATUS`, `TRANSITION_VERB`, `PAYMENT_STATUS`) and the CSV `STATUS_FR` / `PAY_FR` in `src/server/services/orders.ts`.
- **Storefront (left as is, but extended):** `src/lib/order-ui.ts`, `src/i18n/messages/{fr,ar}.ts`, and `stageOf` / `buildTimeline`. The new internal statuses need storefront keys in **both** existing locales so customer tracking keeps working. This is the minimum change required, and it doesn't redesign the store.

### 0.4 Missing infrastructure

1. Scheduled jobs.
2. Secret encryption at rest.
3. A resilient outbound HTTP client.
4. Consent management.
5. CSP opening for Meta.
6. Order attribution capture.
7. Cost, FX, courier, settlement and expense tables.
8. An XLSX writer.
9. Log redaction.
10. A shared French label layer for the admin.

### 0.5 Reusable pieces

`route()`, `audit()`, `AppError` with the French maps, the Postgres rate limiter, `csvCell`, the admin UI kit and `DataTable`, `localDayStart()` (UTC+1), the `freshDb()` / `Client` test harness, and the `order_items` snapshots.

### 0.6 Constraints and risks

| # | Constraint / risk | Consequence for the design |
|---|---|---|
| R1 | The ad account currency is not assumed. | The currency is configured **per ad account**, and FX rates are kept **per ad account** (§E.1). If the Meta-reported currency differs, show a blocking warning and don't override. |
| R2 | Ad account timezone may differ from Africa/Algiers. | Record it, state it in reports, and flag approximate cross-source joins. |
| R3 | Meta revises recent data. | Upserts plus a rolling re-sync, append-only snapshots, and an immature window. |
| R4 | COD outcomes and payouts lag, and **payout delay depends on the destination**. | Order cohorts with a maturity age. "Livrée, en attente de versement" is normal and shows its age. No fixed payout deadline is assumed (§E.3). |
| R5 | The courier money model (§0.0-4), with fees and deductions **not verified** per account. | Per-order money breakdown with an evidence trail (§E.2). Unverified values are always estimates, and nothing is hard-coded. |
| R6 | Enum migration in its own transaction. | Enum additions get a separate migration file. |
| R7 | Law 18-07. | Consent banner, Pixel and CAPI only with consent, hashed PII. Legal review belongs to the business. |
| R8 | Two deploy targets. | HTTP cron endpoint plus a Postgres lease lock. |
| R9 | Admin must be French. | Shared admin French label module, French error maps, French exports, and the French e2e guard extended. |
| R10 | Status labels are spread across several places (§0.3). | M1 unifies the admin labels and adds the new keys to the storefront locales. |
| R11 | The Graph API version changes. | Configurable version, zod-validated responses. |
| R12 | **ZR states are tenant workflow data**, not a fixed enum, and the hanutek account differs from EL. | The catalogue comes **from the hanutek tenant** (API, once credentials are set), versioned. No ZR states are shown before that. The EL snapshot is a **test fixture only**. |
| R13 | No ZR credentials yet. | A complete read-only adapter, tested with mocks built from the real response shapes (EL snapshot). It is dormant with "Identifiants ZR Express non configurés" until the owner enters credentials (encrypted). Nothing is claimed as live-validated. |
| R14 | ZR's API exposes payment fields whose meaning is undocumented (`labelingAmount`, `storage`, `totalRefundsCredited/Debited`, payment `status`, transaction `type`). | They are stored **raw**. Nothing is booked as a cost or revenue until the admin assigns a meaning **with evidence** (§E.2). |

### 0.7 ZR Express — official reference (retrieved 2026-11-29)

**Sources**
1. `old/EL/api/zr.json`: ZR's official OpenAPI 3.0.4 spec (`https://api.zrexpress.app`, 104 paths).
2. Read-only calls with the **EL reference account's** credentials (at the owner's request): `workflows/search`, plus aggregate counts only from `parcels/search` and `supplier-payment/search`.
3. Saved as reference and test fixtures (**not** seeded as hanutek data): `docs/reference/zr-express/workflows-search.raw.2026-11-29.json` and `docs/reference/zr-express/state-catalog.2026-11-29.json`.

**Authoritative structure (from the spec)**
- Auth headers: `X-Tenant` (tenant id) and `X-Api-Key`. Base URL `https://api.zrexpress.app/api/v1`.
- A parcel has `state {id uuid, name, description}`, `situation {id, name, slug, description, metadata}`, `lastStateUpdateAt`, `isReturn`, `type`, `originalParcelId`/`returnParcelId`, `deliveredAt`, `amount`, `deliveryPrice`, `returnPrice`, `trackingNumber` and `externalId`.
- Read endpoints:
  - `GET /parcels/{trackingNumber}`
  - `POST /parcels/search` (paged; `pageSize` ≤ 1000)
  - `GET /parcels/{id}/state-history`
  - `POST /workflows/search` (states, transitions, situations)
  - `POST /supplier-payment/search`
  - `POST /supplier-payment/{id}/details`
  - `GET /supplier-payment/supplier-balance`
  - `POST /treasury-transactions/search/supplier-payment/by-supplier-payment/{id}`
- Webhooks: `POST /webhooks/endpoints` with `eventTypes: string[]`. **Event type values are not documented in the spec.** The endpoint secret is used for signature verification, and the signature scheme is not documented.
- Settlement is a separate resource (supplier payments and treasury transactions).

**Reference workflow (EL account, "New Delivery Workflow")**, kept for the mapping template and tests. The hanutek account may differ.

| ranking | `name` (raw) | ZR label |
|---|---|---|
| 1 | `commande_recue` | Commande reçue |
| 2 | `en_traitement` | Commande en traitement |
| 3 | `appel_confirmation` | Appel de confirmation |
| 6 | `commande_confirmee` | Commande confirmée |
| 7 | `en_preparation` | En préparation |
| 8 | `pret_a_expedier` | Prêt à expédier |
| 9 | `confirme_au_bureau` | Confirmé au bureau |
| 9 | `confirme_chez_partenaire` | Confirmé chez le partenaire |
| 10 | `remboursement_reinjecte` | Remboursement Reinjecte |
| 11 | `dispatch` | Dispatch dans la même wilaya |
| 12 | `vers_wilaya` | Dispatch dans une autre wilaya |
| 13 | `en_livraison` | En livraison |
| 14 | `en_attente_dechange` | En attente d'échange |
| 15 | `colis_recupere` | Colis récupéré |
| 16 | `retour_sous_traitant` | Retour au sous-traitant |
| 17 | `attente_recuperation_fournisseur` | En attente récupération fournisseur |
| 18 | `reinjecte_dans_stock` | Réinjecté dans le stock |
| 19 | `recupere_par_fournisseur` | Récupéré par fournisseur |
| 20 | `sortie_en_livraison` | Sortie en livraison |
| 21 | `livre` | Livré |
| 22 | `encaisse` | Encaissé |
| 23 | `recouvert` | Recouvert |

Situations (by `slug`): `ne_repond_pas_1/2/3`, `injoignable`, `commande_anullee` (ZR's spelling), `en_attente_du_client`, `appel_telephonique`, `sms_envoye`, `reporter_a_une_date_ulterieure`, `changement_stopdesk`, `commune_erronee`, `rendez-vous-client`.

**Observations on the EL account (aggregate counts, not documented semantics)**
- There is no refused, returned or RTO state. A return is a parcel with `isReturn = true` moving through ordinary states, mostly ending at `recupere_par_fournisseur`.
- Non-return parcels ended at `recouvert` or `encaisse`.
- `type` values: `standard`, `exchange`, `exchange-return`. Payment status seen: `credited`, which is not the full set.
- `treasury-transactions` returned HTTP 400, so its `type` values are unknown.

> ⚠️ **Security finding (EL project, not hanutek):** a real ZR API key and tenant id are committed as defaults in `old/EL/api/src/main/resources/config/application.yml` (`github.com/oussamabenberkane/esprit-livre-api`). **Rotate that key.**

### 0.8 Owner decisions (2026-11-29)

| # | Decision | Effect on the design |
|---|---|---|
| 1 | The owner will add ZR API credentials **later**. Build the appropriate implementation now. | A **read-only ZR adapter**: catalogue sync, parcel state polling, state history, payment and reconciliation fetch, and a webhook receiver (§C.2). It is dormant until credentials are entered and is tested with mocks. |
| 2 | **Different ZR account** from EL. | The EL catalogue is **never seeded** as hanutek data. The hanutek catalogue is fetched from its own tenant. |
| 3 | Mapping v1 approved **provided it uses real ZR statuses**. | Mapping v1 is a **template**. A row becomes active only if its exact `state_name` / `situation_slug` exists in the **hanutek** catalogue. Template rows that don't match stay inactive. Catalogue values with no template row are *non mappé* until an admin maps them. |
| 4/7 | Settlement per verified ZR facts (owner-supplied brief, below). | §E.2–E.4. |
| 8 | **French = the admin app only. The store stays as it is.** | The admin French label module covers the admin plus its exports and reports. The storefront keeps fr/ar, and only gets keys for the new statuses in both locales. |
| 9 | **A separate FX rate history per ad account.** | `fx_rates` are keyed by `ad_account_id` (§E.1). |
| 10 | **No manual "refused".** | `refused` is not an outcome reason. Refusal is not measured. The engine reports the **RTO rate**, and documents that refusals can't be told apart from other return causes unless ZR provides a situation. |
| 11 | (Not answered) Exchange parcels. | Default: out of scope. Preserved raw and unmapped. |
| 12 | **Admins only** can access the marketing and finance pages. | The new permissions go to `admin` only. |

**Owner-supplied ZR brief (4/7).** These are **marketing claims, not proof** of this account's terms:
- 0% COD collection commission is advertised.
- Cash payouts, daily withdrawals, advance withdrawal requests and scheduled collection dates.
- Payout delays depend on the destination.
- CSV exports and API-based reconciliation are available.
- Standard delivery pricing depends on the account and destination.
- **Unverified:** the meaning of `encaisse` vs `recouvert`, the RTO charges, and the additional deductions.

---

## Milestone 0 — Target architecture (Rev 3)

### A. Module layout (new code)

```
src/admin/lib/labels-fr.ts    ADMIN French labels (statuses, reasons, settlement, courier fallbacks,
                              metrics, units, glossary) — admin UI + CSV/MD/XLSX + reports
src/admin/lib/format-fr.ts    Intl fr-DZ formatting (shared with server-side report renderers via src/lib if needed)
src/lib/order-ui.ts + src/i18n/messages/{fr,ar}.ts   storefront: only new status keys added, both locales
src/server/
  lib/secrets.ts · lib/http-client.ts · jobs/
  courier/
    types.ts                  CourierProvider interface (read-only): fetchCatalog, fetchParcel(s), fetchStateHistory,
                              fetchPayments, fetchPaymentDetails, verifyWebhook
    catalog.ts                versioned catalogue (per provider + tenant), loaded only from the provider
    mapping.ts                PURE: (raw event, mapping version, catalogue) → status | unmapped | …
    events.ts                 ingest raw courier events, apply mapping with safety rules
    zr/                       ZR adapter: client (X-Tenant/X-Api-Key, retry, paging), zod schemas from zr.json,
                              catalogue sync, parcel poller, payment fetcher, webhook receiver — DORMANT w/o creds
  meta/                       graph.ts, auth.ts, sync/, capi/, attribution.ts
  finance/
    fx.ts                     per-ad-account currency + manual effective-dated rates
    costs.ts                  product costs, order cost snapshots, overrides
    courier-fees.ts           fee schedule entries (unverified/verified) + evidence → expected values only
    courier-money.ts          per-order money breakdown, deductions with evidence
    settlements/              transfers, allocations, reconciliation, import framework (parsers registry)
    engine/ · loaders.ts
  intelligence/ · reports/
src/app/api/v1/
  track/ · internal/cron/[job]/ · webhooks/zr-express/ (dormant)
  admin/marketing/** · admin/finance/** · admin/courier/** · admin/intelligence/** · admin/reports/**
```

### B. Data flows

```mermaid
flowchart LR
  subgraph Browser
    PX[Meta Pixel]:::ext
    ST[Storefront]
  end
  subgraph Server
    BEACON[/api/v1/track/]
    ORD[/orders POST · placeOrder tx/]
    OUTBOX[(capi_events)]
    ATTR[(order_attributions)]
    SYNC[Meta sync]
    INS[(meta_* · insights · snapshots)]
    ZRAD[ZR adapter read-only<br/>dormant until creds]
    CAT[(courier catalogue<br/>hanutek tenant)]
    CEV[(courier_events RAW<br/>+ mapping result)]
    ORDST[(orders.status)]
    TRF[(courier_transfers<br/>allocations · imports)]
    FX[(fx per ad account<br/>manual)]
    FIN[(costs · fees+evidence · expenses)]
    FRZ[Freeze dataset]
    ENG[Finance + Intelligence pure]
    RPT[(report_snapshots)]
  end
  META[(Meta Graph API)]:::ext
  ZR[(ZR Express API)]:::ext
  ST -- consent --> PX
  ST --> BEACON --> OUTBOX --> META
  ST -- utm/fbclid --> ORD --> ATTR
  ORD -- Purchase once --> OUTBOX
  SYNC <--> META
  SYNC --> INS
  ZR -- workflows/search --> ZRAD --> CAT
  ZR -- parcels · state-history · webhook --> ZRAD --> CEV -- mapped & allowed --> ORDST
  ZR -- supplier-payment (raw) --> ZRAD --> TRF
  ADM[Admin manual entry / CSV import] --> TRF & FIN & FX
  INS & ORDST & CEV & TRF & FX & FIN & ATTR --> FRZ --> ENG --> RPT
  classDef ext fill:#eee,stroke:#999
```

### C. Integrations

#### C.1 Meta (unchanged from Rev 2)

- System User token (`ads_read`), validated by `debug_token`, encrypted, with `appsecret_proof`.
- Insights at `level=ad`, daily, configurable attribution windows, breakdowns, async reports, backoff, sync runs and freshness.
- Pixel after consent. CAPI outbox written in the `placeOrder` transaction with `unique(order_id, event_name)`, so **Purchase = submitted COD order, exactly once**. Optional custom lifecycle events are off by default and never named Purchase.
- Meta money is stored in the account currency (`*_acct`), and DZD exists only through §E.1.

#### C.2 ZR Express read-only adapter (new in Rev 3; built in M3 next to the Meta sync, foundations in M1)

- **Credentials:** the admin enters the tenant id and API key under **Paramètres → Intégrations → ZR Express**. They are stored encrypted (`integration_secrets`, provider `zr_express`) and never returned to the browser. "Tester la connexion" calls `POST /workflows/search` (pageSize 1). There are no env defaults and nothing is committed.
- **Catalogue sync:** `POST /workflows/search` (paged) creates `courier_catalog_versions` (provider, tenant, workflow id and name, fetched_at, raw jsonb, sha256). A new version is created only when the hash changes. The admin sees "Nouveaux statuts ZR à mapper" when a version adds values.
- **Order ↔ parcel link:** staff enter the ZR **tracking number** on the order (existing `tracking_number` field). An optional setting matches on ZR `externalId` = our order number, if the staff fill it in ZR. hanutek never creates parcels in ZR.
- **State updates:** a cron job polls `POST /parcels/search` (filtered by tracking numbers of open orders, paged) or `GET /parcels/{trackingNumber}`, then `GET /parcels/{id}/state-history` when the state changed, giving one `courier_events` row per history entry. Polling is rate-limited and backs off, every run is logged in `sync_runs` (provider `zr_express`), and freshness shows per order and globally.
- **Webhook receiver** (`/api/v1/webhooks/zr-express`) is **disabled until verified**, because ZR's spec doesn't document the event type values or the signature scheme. It is enabled only after real payloads from the hanutek account are captured in diagnostic mode (stored raw, not applied). Polling stays the source of truth.
- **Payment data:** `supplier-payment/search`, `…/{id}/details` and `treasury-transactions` are fetched and stored **raw** into `courier_transfers` and `courier_transfer_lines` with `source='api'`, `verification_status='pending_verification'` (§E.3). Field meanings are assigned only through admin-approved field mappings backed by evidence.
- **Testing:** zod schemas are derived from `zr.json`. Mocks use the real response shapes (the EL reference files, with ids changed). The documentation will state that **live validation requires the owner's credentials**.

### D. Order lifecycle — three independent axes

| Axis | Stored in | Owner | Examples |
|---|---|---|---|
| **1. Fulfilment status** (internal) | `orders.status` | Staff + **mapped** courier events | `pending … delivered`, `return_in_progress`, `returned`, `cancelled` |
| **2. Courier state** (raw, official) | `courier_events` + `orders.courier_state_*` | ZR adapter | `sortie_en_livraison` / situation `ne_repond_pas_2` |
| **3. Settlement status** (financial) | `orders.settlement_status` + allocations | Finance (transfers + reconciliation) | `not_applicable`, `awaiting_transfer`, `settled`, … |

#### D.1 Internal fulfilment statuses

French labels for the admin live in `src/admin/lib/labels-fr.ts`. Storefront fr/ar keys are added in the existing i18n files.

| id | Admin label (FR) | Notes |
|---|---|---|
| `pending` | Soumise | Submitted (the Meta Purchase event) |
| `confirmed` | Confirmée | |
| `packed` | Préparée | |
| `shipped` | Remise au transporteur | |
| `in_transit` | En transit | **new** |
| `out_for_delivery` | En cours de livraison | |
| `delivered` | Livrée | Not "paid to us" |
| `return_in_progress` | Retour en cours | **new** (RTO under way) |
| `returned` | Retournée | Back with us. Restock happens here. |
| `cancelled` | Annulée | Before handover |

`TRANSITIONS`:
- `pending` → confirmed, cancelled
- `confirmed` → packed, cancelled
- `packed` → shipped, cancelled
- `shipped` → in_transit, out_for_delivery, delivered, return_in_progress
- `in_transit` → out_for_delivery, delivered, return_in_progress
- `out_for_delivery` → delivered, in_transit, return_in_progress
- `delivered` → return_in_progress
- `return_in_progress` → returned
- `returned` and `cancelled` are terminal.
- Restock happens only on `cancelled` and `returned`.

**Outcome reason** (`orders.issue_reason`) is set **only** from official ZR situations, through the mapping. **There is no manual entry** (§0.8-10).

| id | Admin label | Source |
|---|---|---|
| `unreachable` | Client injoignable | situations `injoignable`, `ne_repond_pas_1/2/3`, if present in the hanutek catalogue |
| `cancelled_by_customer` | Annulée par le client | situation `commande_anullee`, if present |
| `wrong_address` | Commune erronée | situation `commune_erronee`, if present |
| `unknown` | Non précisée | Default for a return without a mapped situation |

`paymentStatus` is kept for the customer and storefront display only. Finance ignores it.

#### D.2 Courier catalogue, events and mapping

- **`courier_catalog_versions`** and the derived **`courier_states`** and **`courier_situations`** are per provider and tenant, versioned, and loaded **only from the provider API**. The EL files are test fixtures.
- **`courier_events`** is append-only, with:
  - provider, source (`api` / `webhook`), external_parcel_id, tracking_number
  - **raw** `state_id`, `state_name`, `state_label`, `situation_slug`, `situation_label`, `is_return`, `parcel_type`
  - occurred_at, received_at, raw jsonb
  - catalog_version_id, mapping_version_id, mapped_status, mapped_reason, `mapping_result` (`applied` / `no_change` / `unmapped` / `blocked_transition` / `stale` / `unknown_value`)
  - A unique key on (provider, external_parcel_id, state_history_id or state_id+occurred_at) makes polling idempotent.
- Denormalised on `orders`: `courier_provider`, `courier_state_name`, `courier_state_label`, `courier_situation_slug`, `courier_updated_at`.
- **`courier_status_mappings`** is versioned, audited, admin-only, and can **only reference values present in the active catalogue**. Matches on (`state_name`, `is_return` true/false/any, `parcel_type`/any, `situation_slug`/any) give `internal_status` and/or `issue_reason`.

**Safety rules**
1. A mapped status is applied only if `TRANSITIONS` allows it. Otherwise the result is `blocked_transition` and goes to the review queue.
2. It goes through the same `applyTransition` path (restock, audit, `order_events`) with actor `system:zr-express`.
3. Staff can always change the internal status manually, with an audit entry.
4. An event older than the last applied one is `stale` and never moves the status backwards.
5. An unmapped or unknown value is preserved, the status is unchanged, and the admin sees "Statut ZR non mappé : `<name>` (<label>)" in a "Statuts à mapper" queue.

**Mapping template v1 (approved; activates only for values that exist in the hanutek catalogue)**

| `state_name` | `is_return` | → status |
|---|---|---|
| `commande_recue`, `en_traitement`, `appel_confirmation` | false | — (unmapped; our confirmation is authoritative) |
| `commande_confirmee` | false | `confirmed` |
| `en_preparation`, `pret_a_expedier` | false | `packed` |
| `confirme_au_bureau`, `confirme_chez_partenaire` | false | `shipped` (when it follows `sortie_en_livraison`, it gives `in_transit` plus a failed-attempt flag) |
| `dispatch`, `vers_wilaya` | false | `in_transit` |
| `en_livraison`, `sortie_en_livraison` | false | `out_for_delivery` |
| `livre`, `encaisse`, `recouvert` | false | `delivered`. **No financial effect** (§E.4). |
| other states | true | `return_in_progress` |
| `recupere_par_fournisseur`, `reinjecte_dans_stock` | true | `returned` |
| `remboursement_reinjecte`, `en_attente_dechange`, `colis_recupere`, `retour_sous_traitant`, `attente_recuperation_fournisseur`; any state of `parcel_type` `exchange`/`exchange-return` | any | — (unmapped, out of scope) |

Situation → reason template: `injoignable`, `ne_repond_pas_1/2/3` → `unreachable`. `commande_anullee` → `cancelled_by_customer`. `commune_erronee` → `wrong_address`. The other situations are informational only.

Courier states are displayed in the admin with **ZR's own label exactly as received**, next to the internal French status. An optional admin display override never alters the raw value.

#### D.3 Settlement status (financial axis)

Derived **only** from transfer allocations (§E.3), never from a delivery or courier state:

| id | Admin label | Rule |
|---|---|---|
| `not_applicable` | Sans objet | Not delivered |
| `awaiting_transfer` | En attente de versement | Delivered, nothing allocated |
| `partially_settled` | Versement partiel | Σ allocations < expected amount |
| `settled` | Versé | Σ allocations = expected amount (and the expected amount is verified, or the admin accepts the allocation as final) |
| `discrepancy` | Écart à vérifier | Σ allocations > expected, or the admin flagged an issue |

### E. Finance (Rev 3)

#### E.1 Ad currency and manual exchange rates, per ad account

- `meta_ad_accounts.configured_currency` is ISO 4217, set by an admin, with **no default**. `meta_reported_currency` comes from the API and is used only for the mismatch warning. Changing the configured currency is audited and only affects days **after** the change date (`ad_account_currency_history`).
- **`fx_rates`** is append-only. Columns: id, **`ad_account_id`**, `currency`, `rate_dzd` (`numeric(18,6)` > 0, meaning "1 <currency> = rate_dzd DZD" for this ad account), `effective_from` (date, Africa/Algiers), `note`, `created_by`, `created_at`, `supersedes_id`. No UPDATE or DELETE.
- **Resolution** for spend on day D of account A: the latest non-superseded row with `ad_account_id = A`, the currency in force for A on D, and the largest `effective_from ≤ D`.
- **Never:** an automatic fetch, a hard-coded rate, a default currency, or borrowing another account's rate.
- **Missing rate:** the DZD figure is null and shown as **Incomplet — taux de change manquant (compte <nom>, <CUR>, à partir du <date>)**. Every dependent figure is marked incomplete and lists the uncovered days and spend.
- Each trace shows the rate, its effective date and the row id. Frozen reports keep the rate they used.

#### E.2 Courier fees and deductions: evidence-based, nothing hard-coded

- **`courier_fee_schedule`** is optional and admin-entered. It is used **only to compute expected amounts**. Columns: provider, fee_type (`delivery`, `return_rto`, `cod_commission`, `other:<label>`), scope (any, or wilaya, or delivery type `home`/`pickup-point`), amount or rate, `valid_from`, **`verification_status`** (`pending_verification` / `verified`), **`evidence_type`** (`zr_contract`, `zr_statement`, `zr_invoice`, `zr_api`, `zr_csv_export`, `other`), `evidence_ref` (document reference or uploaded file), note.
  - **The table is empty by default.** No values are seeded, including the advertised 0% COD commission, which is **not** entered as fact.
  - Expected amounts computed from a `pending_verification` entry are labelled **Estimation non vérifiée**.
- **Per-order money breakdown** (`order_courier_money`, with audited history). Each amount carries `basis` (`expected` / `actual` / `missing`), and actual values carry their evidence reference.

| Field | Meaning | Revenue | Cost |
|---|---|---|---|
| `product_amount` | subtotal − discount | **Yes**, recognised once at `delivered` | — |
| `customer_shipping_fee` | `orders.shippingFee` | **No** (pass-through retained by the courier, §0.0-4) | **No** |
| `courier_collected_amount` | product_amount + customer_shipping_fee (expected), or the actual value from evidence | cash flow | — |
| `courier_retained_shipping` | the customer fee kept by the courier | — | **No** |
| `courier_deductions[]` | itemised actual deductions from a transfer, each with type and evidence | — | **Yes**, only `actual` ones |
| `rto_fee` | return fee for RTO orders: actual (statement, invoice, API) or expected (schedule) | — | **Yes**, actual > expected > **missing** |
| `expected_transfer` | product_amount − known deductions | — | — |
| `allocated_transfer` | Σ allocations (§E.3) | — | — |

- **Double-counting rules (code, DB constraints and tests)**
  1. The customer shipping fee is never revenue and its retention is never a cost.
  2. Product revenue is recognised once. Transfers are **cash reconciliation**, never revenue.
  3. One recognition per (order, deduction type, evidence): a unique index on (order_id, deduction_type, basis='actual'). An actual value supersedes the expected one.
  4. A deduction that appears both on a transfer line and on an invoice must be linked to a single record (`deduction_id` referenced by both sources).
  5. An RTO fee with `basis = missing` makes the order's contribution **incomplete**. It is never assumed to be 0.
- **`encaisse` / `recouvert`** have **no financial meaning in the system**. They are raw courier states mapped to `delivered` only. They don't change settlement status, cash or costs. The admin sees them as "état transporteur (signification financière non vérifiée)".

#### E.3 Transfers, allocations and reconciliation

The design is ZR-agnostic, because payouts can be daily, advance withdrawals or scheduled collections.

- **`courier_transfers`** (one cash payout received):
  - provider, `transfer_date`, `received_at`, `amount` (DZD received), `method` (`cash` / `bank` / `other`), `kind` (`regular` / `advance` / `scheduled` / `unknown`)
  - `external_ref` (for example ZR `referenceId`), `external_status_raw` (for example `credited`, exactly as received)
  - `source` (`manual` / `csv_import` / `api`), `verification_status`, evidence_ref, raw jsonb, created_by
- **`courier_transfer_lines`** (optional detail from a statement, import or API): transfer_id, tracking_number or order_id, raw amounts as provided (collected, delivery price, return price, other columns), raw jsonb, and `match_status` (`matched` / `unmatched` / `ambiguous`).
- **`transfer_allocations`**: transfer_id, order_id, `amount`, `allocated_by` (`line_match` / `manual`), created_by, created_at.
  - Constraints: Σ allocations of a transfer ≤ transfer amount, and the remainder stays **Non affecté** (an advance withdrawal can sit unallocated).
  - An order can receive several allocations (partial or advance payments).
  - The table is append-only, and a reversal is a negative allocation linked to the original.
- **Reconciliation workflow (manual first):**
  1. Record a transfer.
  2. The system proposes delivered orders `awaiting_transfer` (matching on tracking numbers from lines, or the admin selects orders).
  3. Allocate.
  4. Discrepancies are shown: allocated vs expected, unallocated remainder, delivered orders waiting N days. The age is shown, with no fixed deadline because the delay depends on the destination. An admin can optionally configure "délai de versement attendu" per wilaya, labelled as their own assumption.
- **Import framework**, ready for a future CSV or API format:
  - `settlement_imports` holds file name, sha256 (re-import is idempotent), parser id and version, status, row counts and errors.
  - Each row is stored raw before any interpretation.
  - The **parser registry is empty** until a real ZR export sample is provided. Parsers are declarative column mappings (admin-approved and versioned), never guessed from headers.
  - The API source (§C.2) writes the same tables with `source='api'`.
- Every money field from the API whose meaning is undocumented (`labelingAmount`, `storage`, `totalRefundsCredited/Debited`, transaction `type`) is stored raw. It is booked as a deduction only after an admin creates a **field interpretation** (`courier_field_interpretations`: provider, field path, meaning = deduction type, evidence_ref, verified_by), which is audited.

#### E.4 Engine rules

- Revenue stages (never merged):
  - **Valeur soumise**: pipeline only.
  - **CA livré**: Σ product_amount of delivered orders, excluding customer shipping fees.
  - **Versé**: Σ allocations.
  - **En attente de versement**: CA livré − Versé for those orders.
  - **Non affecté**: unallocated transfers.
- Contribution per delivered order = product_amount − product cost − packaging − handling − actual (or expected, flagged) courier deductions.
- Contribution per RTO order = −(rto_fee + packaging + handling + overrides). It is **incomplete** if rto_fee is missing.
- Break-even CPA and ROAS, submitted versus delivered CPA, **delivery rate and RTO rate** by mature cohort (refusal rate not available, §0.8-10), and net profit. Net profit is computed **only on the explicit button** for the selected period, with the full French trace.
- Every figure carries **Réel / Estimé / Estimation non vérifiée / Manquant** and the completeness flags: FX, costs, courier fees, transfers, and unmapped courier statuses.

### F. Intelligence

Unchanged from Rev 1: stats, reliability gates, analyses, rule-based recommendations with every required field, confirmed findings vs possible explanations, and disabled automation (dry-run, kill switch, cooldowns, ad-level only).

Rev 3 additions:
- RTO analysis uses `return_in_progress` / `returned` and `issue_reason` from ZR situations only. **No refusal-specific conclusions.**
- Unmapped courier statuses, unverified fees and missing transfers lower confidence and are listed as limitations.
- All recommendation text is generated from French templates.

### G. Reports: frozen and reproducible

Unchanged from Rev 2:
- Immutable `report_snapshots` (canonical denormalised dataset gzip, `inputs_hash`, `engine_version`, config including the mapping, catalogue and FX row ids, `outputs_hash`) and `report_artifacts` (MD/XLSX bytes).
- Deterministic renderers (no clock or random values; fixed XLSX metadata). "Régénérer" creates a new snapshot with a diff summary. No UPDATE or DELETE. Old snapshots render with their own engine version.
- Reports and workbooks are entirely in French and separate Estimé / Réel / Manquant. Customer PII is excluded.

### H. Security

- Meta **and ZR** secrets are encrypted at rest, never sent to the browser, redacted from logs (including `X-Api-Key`), never in env defaults or committed config, and support rotation.
- The ZR webhook is disabled until signature verification is documented and validated.
- RBAC: `marketing:read`, `marketing:write`, `finance:read`, `finance:write`, `integrations:manage`, `automation:manage` go to **admin only** (§0.8-12). Staff keep their current order permissions. The new courier columns on an order (raw ZR state) are visible to staff, but financial columns are not.
- Everything is audited: FX, currency, fees, evidence, mappings, field interpretations, transfers, allocations, imports, credentials and automation.
- The formula-injection guard applies to CSV and XLSX. Exports contain no PII.

### I. French language (admin app)

- **Scope:** the whole admin, including settings, analytics, intelligence, finance explanations, statuses, validation and errors, toasts and dialogs, tables, filters, charts, CSV/MD/XLSX and reports. **The storefront is unchanged** apart from adding fr/ar keys for the new statuses.
- **One admin label source:** `src/admin/lib/labels-fr.ts`. The CSV export's `STATUS_FR` / `PAY_FR` and `src/admin/lib/meta.ts` are migrated to it.
- **Formatting:** `fr-DZ` → `1 234 DA`, `12,5 %`, `29/11/2026`, Africa/Algiers. Foreign amounts as `12,40 $US` / `10,00 €`.
- **Errors:** every new `AppError` code is added to `CODE_MESSAGE` and every new field code to `FIELD_ERROR`.
- **Glossary:**

  | Technical | French |
  |---|---|
  | spend | Dépenses publicitaires |
  | CPA | Coût par commande (CPA) |
  | ROAS | ROAS (retour sur dépenses publicitaires) |
  | break-even | Seuil de rentabilité |
  | contribution margin | Marge sur coûts variables |
  | RTO | Retour à l'expéditeur (RTO) |
  | transfer | Versement |
  | allocation | Affectation |
  | reconciliation | Rapprochement |
  | ad / ad set / campaign | Publicité / Ensemble de publicités / Campagne |
  | creative | Création publicitaire |
  | frequency | Répétition |
  | reach | Couverture |
  | attribution window | Fenêtre d'attribution |
  | confidence | Fiabilité |
  | dry-run | Mode simulation |
  | kill switch | Arrêt d'urgence |
  | pending verification | À vérifier |

- **Tests:** label exhaustiveness for every id, the French e2e guard on the new pages, and checks that export headers are French.

### J. Remaining open points (none block M1)

| # | Point | Handling until resolved |
|---|---|---|
| O1 | The hanutek ZR credentials and catalogue | Adapter dormant. No courier states shown. Internal statuses are managed manually as today. |
| O2 | ZR webhook event types and signature scheme | Webhook disabled. Polling is used. Diagnostic capture is enabled once credentials exist. |
| O3 | ZR CSV export format (parcels, payments) | Import framework without parsers. A parser is added when a real sample is provided. |
| O4 | Meaning of `encaisse` / `recouvert`, `labelingAmount`, `storage`, refunds and transaction types | Raw only. Interpreted only with evidence through `courier_field_interpretations`. |
| O5 | This account's actual delivery, RTO and COD fees and deductions | Fee schedule empty. Values are entered with evidence. RTO fee missing means incomplete. |
| O6 | Exchange parcels (not answered) | Out of scope. Preserved raw and unmapped. |
| O7 | Deploy target for scheduling | VPS + systemd timer (documented in M3), with Vercel cron as an alternative |

### Milestone 0 — files changed

- `META_INTEGRATION_PROGRESS.md`: Rev 1, then Rev 2, then this Rev 3.
- `docs/reference/zr-express/workflows-search.raw.2026-11-29.json` and `docs/reference/zr-express/state-catalog.2026-11-29.json`: the EL reference account's official workflow, **used as a test fixture and mapping template only**.
- **No application code was changed.**

### Milestone 0 — known issues (pre-existing, not fixed)

- `orders.shippingFee` defaults to 0, and older orders may lack it.
- `delivered` sets `paymentStatus=paid`, and finance ignores it.
- The dashboard's "gross sales" and "collected" include the customer shipping fee. M4 adds correct figures, and M6 relabels or replaces these KPIs.
- Admin status labels are duplicated (§0.3).
- Analytics hard-code UTC+1.
- No log redaction exists.
- The EL project has a committed ZR API key (§0.7).

---

## M1 — Database and backend architecture (done 2026-11-29)

### M1.1 What was built

**Infrastructure**

| Piece | Where | Notes |
|---|---|---|
| Env placeholders | `src/server/env.ts`, `.env.example` | `SECRETS_ENC_KEY`, `SECRETS_ENC_KEY_PREVIOUS`, `CRON_SECRET`, `META_APP_ID`, `META_APP_SECRET`, `META_GRAPH_VERSION` (default `v24.0`, **re-verify in M3**). ZR credentials are **not** env variables: they are entered in the admin and encrypted. |
| Encryption at rest | `src/server/lib/secrets.ts` | AES-256-GCM with a key id, so the key can be rotated through `SECRETS_ENC_KEY_PREVIOUS`. In production the key is checked **lazily** (only when a credential is saved or read), so deployments without integrations keep booting. |
| Log redaction | `src/server/lib/logger.ts` | Masks keys matching token/secret/password/api-key/authorization/cookie/x-tenant, and scrubs `access_token=`, `Bearer …` and `X-Api-Key` from strings. |
| Integration store | `src/server/integrations/store.ts` | `integration_secrets` (ciphertext only, one active per provider and kind, audited, never returned). `integration_settings` holds per-provider zod-validated config (ZR: `tenantId`, `baseUrl`, `matchByExternalId`, `webhookDiagnostics`; Meta: pixel, attribution windows, resync days, timezone, CAPI flag). |
| Jobs | `src/server/jobs/runner.ts`, `registry.ts`, `src/app/api/v1/internal/cron/[job]/route.ts` | A Postgres lease (`job_leases`) plus `job_runs`. Bearer `CRON_SECRET` with timing-safe compare, rate-limited. It answers 409 `NOT_CONFIGURED` when unset. The only M1 job is `zr-catalog-sync`, which is skipped while ZR is not configured. The systemd timer is documented in `DEPLOYMENT.md` §8b. |
| Error codes | `src/server/lib/errors.ts`, `src/admin/lib/client.ts` | `NOT_CONFIGURED` (409) and `UPSTREAM_ERROR` (502), with French messages for every new code, conflict message and field code. |
| RBAC | `src/server/auth/rbac.ts`, `src/admin/shell/session.tsx`, `src/admin/lib/meta.ts` | `marketing:read/write`, `finance:read/write`, `integrations:manage`, `automation:manage` are **admin only**, with French permission labels. |

**Shared ids and French labels**
- `src/lib/domain.ts` is the single source of internal ids: order statuses, issue reasons, settlement statuses, mapping results, evidence types, charge types and more. It is used by the DB enums, zod, the API types and the labels.
- `src/admin/lib/labels-fr.ts` is the single source of French admin labels: `ORDER_STATUS`, `TRANSITION_VERB`, `PAYMENT_STATUS`, `ISSUE_REASON`, `SETTLEMENT_STATUS`, `MAPPING_RESULT`, `VERIFICATION_STATUS`, `EVIDENCE_TYPE`, `COURIER_CHARGE_TYPE`, `CHARGE_SETTLEMENT`, `TRANSFER_KIND/METHOD`, `DATA_SOURCE`, `COST_TYPE`, `BASIS`.
- `src/admin/lib/meta.ts` re-exports from it.
- The CSV export no longer has its own `STATUS_FR` / `PAY_FR`.
- `src/admin/lib/format.ts` gained `moneyIn(value, currency)` and `fxRate()`.

**Database:** migrations `0003_order_lifecycle_enum`, then `0004_meta_courier_finance_core`.
- **0003:** `order_status` gets `in_transit` and `return_in_progress`. drizzle-kit regenerates the type through `text` and back, which is safe inside a transaction, so the R6 concern no longer applies. `settled` is **not** an order status.
- **0004:** 46 tables and 15 enums.
  - Orders gain the columns `shipped_at`, `returned_at`, `issue_reason`, `failed_delivery_attempts`, `courier_provider`, `courier_parcel_id`, `courier_state_name`, `courier_state_label`, `courier_situation_slug`, `courier_updated_at`, `settlement_status` (default `not_applicable`), `settlement_closed_at` and `settlement_closed_by`, plus the indexes `orders_settlement_idx` and `orders_tracking_idx`.
  - A hand-written backfill sets delivered orders to `awaiting_transfer` and fills `shipped_at` / `returned_at` from `order_events`.
  - New schema files are registered in `drizzle.config.ts` and `src/server/db/client.ts`:

  | File | Tables |
  |---|---|
  | `schema-system.ts` | `integration_secrets`, `integration_settings`, `sync_runs`, `sync_errors`, `job_leases`, `job_runs` |
  | `schema-meta.ts` | `meta_ad_accounts`, `ad_account_currency_history`, `fx_rates` (per account, append-only, `supersedes_id` unique, `> 0`, ISO check), `meta_campaigns/adsets/ads/creatives`, `meta_insights_daily`, `meta_insights_breakdowns`, `meta_insight_snapshots`, `capi_events` (`unique(order_id, event_name)`), `order_attributions` |
  | `schema-courier.ts` | `courier_catalog_versions` (hash-versioned per tenant), `courier_states`, `courier_situations`, `courier_mapping_versions`, `courier_status_mappings`, `courier_events` (raw, idempotent by external id or natural key with `coalesce(situation_slug,'')`) |
  | `schema-finance.ts` | `product_costs` (effective-dated, null = unknown), `order_cost_snapshots` (one per item, immutable), `order_cost_overrides`, `courier_fee_schedule` (empty; evidence + verification), `courier_charges` (**partial unique: one live charge per order and type**), `courier_transfers`, `courier_transfer_lines`, `transfer_allocations` (append-only; reversal = a negative row, `reverses_id` unique; sign check), `settlement_imports`, `courier_field_interpretations`, `expenses`, `profit_runs` |
  | `schema-intel.ts` | `intelligence_settings`, `intelligence_runs`, `recommendations`, `automation_settings` (singleton, safe defaults, `scope = 'ad'` check), `automation_rules/evaluations/entity_overrides/actions`, `report_snapshots` (bytea gzip dataset, hashes), `report_artifacts` |

**Order lifecycle** (`src/server/services/orders.ts`)
- New `TRANSITIONS`, with `in_transit` and `return_in_progress`.
- `stageOf`: `in_transit` → "shipped". `return_in_progress` → "cancelled", the same customer stage as `returned`.
- `applyTransition` is exported and is the single path for staff, customers and the courier mapping. It:
  - stamps `shipped_at` / `returned_at`;
  - restocks on `cancelled` / `returned` only;
  - **freezes costs on confirmation** (`snapshotOrderCosts`);
  - **recomputes the settlement status** when entering or leaving `delivered`.
- The closed-order guard now includes `return_in_progress`.
- Analytics and carrier "in transit" counts include `in_transit`.
- Admin tabs and lanes include the new statuses ("En transit" = shipped + in_transit + out_for_delivery; "Retours et annulations").
- `AuditActor.id` may be `null` (system actor).

**Courier (ZR Express, read-only, dormant without credentials)**
- `courier/zr/schemas.ts`: zod schemas derived from `zr.json` (workflows, parcels, state history, supplier payments).
- `courier/zr/client.ts`: `X-Tenant` / `X-Api-Key` headers, timeout, retry on 429/5xx/network with backoff + jitter + `Retry-After`, zod validation, no credential in errors. Methods: `searchWorkflows`, `getParcelByTracking`, `searchParcels`, `getStateHistory`, `searchSupplierPayments`.
- `courier/zr/provider.ts`: credentials from the store, `testZrConnection`, and `syncZrCatalog` (logged in `sync_runs` / `sync_errors`).
- `courier/catalog.ts`: canonical-JSON sha256 versioning. On a new version, previous rules are carried over when their values still exist, otherwise template v1 is activated. `replaceMapping` refuses any value not in the catalogue (`not_in_catalog`).
- `courier/mapping-template.ts`: the approved template v1.
- `courier/mapping.ts` (pure): `resolveMapping`, `decide` (applied / no_change / unmapped / blocked_transition / stale / unknown_value) and `activateTemplate`.
- `courier/events.ts`: `ingestCourierEvent`. It stores the raw event (idempotent), applies only allowed transitions through `applyTransition` (system actor, audited), keeps the latest raw state on the order, sets `issue_reason` from official situations only, and counts failed delivery attempts.
- `courier/types.ts`: the `CourierStatusSource` extension point.

**Finance**
- `finance/fx.ts`:
  - per-account currency (history, ISO check via `Intl.supportedValuesOf`);
  - manual rates with corrections by supersession;
  - pure `resolveFxRate` / `currencyOn` / `convertSpend`, which return `missing_currency` / `missing_rate` and never guess;
  - **exact BigInt decimal multiplication** (`mulDecimalsToInt`, half away from zero).
- `finance/costs.ts`: product costs, `resolveProductCost` (variant beats product default), `snapshotOrderCosts` (idempotent; missing = null), overrides.
- `finance/courier-money.ts` (pure): the courier money breakdown.
  - Revenue = product amount, once, at delivery.
  - The customer shipping fee is pass-through (neither revenue nor cost).
  - Deductions are actual values only.
  - The RTO fee is actual, then expected (labelled unverified when it is), then **missing**, never 0.
- `finance/settlement.ts`: pure `deriveSettlementStatus` plus `refreshSettlementStatus`. The expected transfer is product amount − live deducted charges.
- `finance/courier-ledger.ts`: fee schedule, charges (double-count guard plus DB index, void), transfers (+ lines matched by exact tracking number), allocations (locked transfer, ≤ unallocated, delivered orders only), reversal, `closeSettlement`, `awaitingTransfer` (age in days, no deadline), CSV import (raw, `awaiting_parser`, sha256 dedupe), field interpretations (evidence required), expenses.

**Admin API (26 routes, all French-mapped, all audited writes)**
- `admin/integrations/zr-express` (GET/PUT/DELETE) and `…/test`.
- `admin/courier/catalog`, `…/catalog/sync`, `admin/courier/mappings` (GET/PUT), `admin/courier/events` (the review queue).
- `admin/finance/ad-accounts`, `…/[id]/currency`, `…/[id]/fx-rates`, `fx-rates/[id]/correct`.
- `admin/finance/product-costs`, `orders/[number]`, `…/cost-overrides`, `…/settlement/close`.
- `admin/finance/courier-fees`, `courier-charges`, `…/[id]/void`.
- `admin/finance/transfers`, `…/[id]`, `…/[id]/allocations`, `allocations/[id]/reverse`.
- `admin/finance/awaiting-transfer`, `imports`, `field-interpretations`, `expenses`, `…/[id]/void`.
- Request schemas live in `src/server/validation-finance.ts`.

### M1.2 Decisions and deviations from Rev 3 (for the record)

1. **Direct `returned` is kept** from `shipped`, `in_transit`, `out_for_delivery` and `delivered`, so staff can record a parcel that came back without the intermediate "Retour en cours". It also keeps existing workflows and e2e flows working.
2. **Courier money is derived, not stored.**
   - There is no `order_courier_money` table. The pure `computeCourierMoney()` computes it from orders, `courier_charges`, the fee schedule and allocations. This avoids drift and makes it reproducible.
   - The Rev 1 `cost_ledger` is replaced by cost snapshots, overrides and `courier_charges`.
3. **One live charge per (order, charge type).** If a courier ever bills two charges of the same type for one order, void the charge and enter the total, with evidence.
4. **Skipped steps are blocked.** If ZR reports a state that is more than one allowed transition ahead (for example order `confirmed`, ZR says `livre`), the event is `blocked_transition` and goes to review. Intermediate statuses are never auto-walked.
5. **No webhook route yet.** ZR's event types and signature are undocumented, so polling (M3) stays the source of truth.
6. **Storefront unchanged.** No new i18n keys were needed: the store renders stages, and the new statuses map onto existing stages.
7. **Ad accounts can be registered manually** (`act_…` id plus a name) so currency and rates can be configured before the M3 Meta sync. The sync will enrich the same row.
8. **Existing admin labels changed** as approved:
   - `pending` "En attente" → **"Soumise"**
   - `shipped` "Expédiée" → **"Remise au transporteur"**
   - `out_for_delivery` "En livraison" → **"En cours de livraison"**
   - The tab "Annulées et retournées" → **"Retours et annulations"**
   - `e2e/admin/orders.spec.ts` is updated accordingly.
9. `format-fr.ts` was not created. The existing `src/admin/lib/format.ts` was extended instead, to avoid duplication.

### M1.3 Tests

- Unit and integration (Vitest, PGlite): **129 / 129 passing**. The 82 existing tests are unchanged and green, plus 47 new ones:

  | File | Tests | Covers |
  |---|---|---|
  | `tests/lifecycle.test.ts` | 8 | transitions, stages, timestamps, restock once, settlement axis on deliver and return, frozen costs, missing = null, French CSV |
  | `tests/courier.test.ts` | 15 | template activation (only real catalogue values), mapping cases, `decide` safety rules, mocked ZR client (headers, retries, auth, shape), encrypted credentials never returned, staff 403, hash-versioned catalogue, mapping edits limited to catalogue values, event ingestion (applied / duplicate / unknown / stale / blocked) |
  | `tests/finance.test.ts` | 15 | FX per account (isolation, supersession, no backward extrapolation, currency switch), exact rounding, FX API (no default currency, mismatch refused, correction once), cost resolution, the courier money model (no double counting, RTO missing ≠ 0), settlement derivation, fee schedule empty plus evidence rule, live-charge guard, transfers (partial / exact / reversal / cap / advance remainder / close), raw CSV import, field interpretations, expenses |
  | `tests/m1-infra.test.ts` | 9 | AES-GCM round trip, tamper and rotation, log redaction, lease exclusivity and expiry, cron auth, French label exhaustiveness, admin-only permissions, nothing seeded |

- `tsc --noEmit` is clean. `eslint` reports 0 errors (the 21 warnings were already there, none in new code).
- **ZR live API: NOT validated.** Only mocked HTTP, shaped from the real EL reference responses. Live validation needs the owner's hanutek credentials.
- E2E (Playwright): see M1.5.

### M1.4 Known issues and limitations

- **No admin UI yet** for the new endpoints. That is M6 (Sonnet). The APIs and their French error messages are ready.
- The order-detail "Marquer livrée" dialog still says "Marque X comme encaissé (paiement à la livraison)", which describes the customer-side payment flag. **M6 should reword it** so it isn't confused with the courier transfer (settlement).
- The dashboard KPIs "gross sales" / "collected" still include the customer shipping fee (already listed as a pre-existing issue). They are corrected in M4/M6.
- Parcel polling, payment fetching from the ZR API, the Meta sync and CAPI are not implemented yet (M2/M3). The tables exist.
- `settlement_imports` keeps the rows in jsonb (≤ 20 000 rows per file). A parser is added once a real ZR export sample is provided.
- `META_GRAPH_VERSION` defaults to `v24.0` and must be re-checked against Meta's changelog in M3.
- The EL project still contains a committed ZR API key (§0.7). **Rotate it.**

### M1.5 E2E run

- `admin-desktop` + `store-desktop` (production build, fresh seeded DB): **144/145 passed** on the first run.
- The one failure was an expected label change: the ship toast is built from the status label and now reads **"Commande remise au transporteur"** instead of "Commande expédiée". The spec was updated, and the re-run of `e2e/admin/orders.spec.ts` gives **19/19 passed**.
- Not re-run this milestone: the responsive, mobile and cross-browser projects (`admin-responsive`, `store-mobile`, `store-iphone*`, `store-ipad`, `store-android`, `store-firefox`). No storefront or layout code changed, but they should run in M8.

---

## M2 — Meta Pixel and Conversions API (done 2026-11-29)

### M2.1 What was built

**Consent (Law 18-07)**
- First-party cookie `hk_consent` = `granted` | `denied`, kept 6 months.
- The banner (`src/components/meta-tracking.tsx`) appears **only once Meta tracking is configured** in the admin, so with no configuration the storefront looks exactly as before.
- Banner text is in fr/ar through the store's existing i18n (`messages.consent`), and a "Gérer les cookies" link is added to the footer.
- **Without consent nothing reaches Meta**: no Pixel script, no beacon, and no CAPI payload. A Purchase leaves a payload-less `skipped_no_consent` row so diagnostics can show the consent rate.
- Refusing after accepting calls `fbq('consent','revoke')`, deletes `_fbp` / `_fbc`, and strips any stored `fbclid`.

**Attribution (backend, separate from Meta's attribution)**
- `utm_*` values from the landing are stored in the first-party cookie `hk_attr` (first and last touch, 30 days).
- `fbclid` is stored **only after consent**. Before that it stays in this tab's `sessionStorage` only.
- At checkout, `order_attributions` is written inside the `placeOrder` transaction. Campaign / ad set / ad ids are resolved from the recommended Meta URL parameters: `utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}` (returned by `GET /admin/integrations/meta` as `urlParameters`).

**Pixel**
- Loaded with `next/script` from `connect.facebook.net`, only when `pixelEnabled` is on, a Pixel id is set and consent is granted.
- `autoConfig=false`, so there are no automatic events and no form scraping.
- Events:

  | Event | Fired |
  |---|---|
  | PageView | per route |
  | ViewContent | product page |
  | AddToCart | after the cart write |
  | InitiateCheckout | first focus in the checkout form |
  | Purchase | after `POST /orders` |

  Each event carries an `eventID`.

**CSP:** `next.config.ts` builds two policies. Storefront pages add exactly `connect.facebook.net` (script) and `www.facebook.com` (img/connect). `/admin`, `/admin/*` and `/api/*` keep the strict same-origin policy, because later header rules override earlier ones (per the Next docs).

**Conversions API**
- **Dedup contract:** the browser and the server use the same id.
  - `Purchase`: `purchase:<order number>`, deterministic and returned as `metaEventId` by `POST /orders`.
  - `AddToCart`: the browser's uuid in the `x-event-id` header of `POST /cart/items`.
  - PageView / ViewContent / InitiateCheckout: the browser's uuid in `POST /api/v1/track`.
- **Purchase = submitted COD order.**
  - It is queued in `capi_events` **inside the `placeOrder` transaction, on first creation only**. Idempotent replays return early and never reach it.
  - `unique(order_id, event_name)` makes a second Purchase impossible (tested at DB level).
  - `value` = product amount (subtotal − discount, DZD). The customer shipping fee is excluded (§0.0-4).
- **COD lifecycle:** status changes never produce a Purchase. The optional custom events `OrderDelivered` / `OrderReturned` (`action_source: system_generated`) are **off by default** (`lifecycleEvents`), only for orders placed with consent, and limited to one per order.
- **Server-derived values:** AddToCart uses the server cart's unit price × quantity. ViewContent uses the DB price by slug. InitiateCheckout uses the server cart. **Client-sent values are never accepted.** The beacon always answers 204, is rate-limited (`track:ip`, 600 / 10 min), capped at 2 KB, and validated with zod. A page URL is kept only if it is same-origin.
- **user_data** (`src/server/meta/hashing.ts`):
  - Meta normalisation, then SHA-256: `em`; `ph` (Algerian `0…` → `213…`); `fn` / `ln` (split from the contact name, punctuation removed, any script kept); `ct` (commune); `zp`; `country` (`dz`); `external_id` (`u:<user id>` or `ph:<phone>`).
  - `client_ip_address` (only when a trusted proxy gives a real IP), `client_user_agent`, `fbp` and `fbc` are sent unhashed, as Meta requires.
  - `fbc` is rebuilt from a consented `fbclid` when the `_fbc` cookie is missing.
  - `matchKeys` (admin setting) allows sending fewer keys.
  - The state `st` is not sent, because wilaya codes are not in Meta's expected format.
- **Tracking never breaks a sale:** tracking writes run in a **SAVEPOINT** (`inSavepoint`), so a failure rolls back only the tracking rows and is logged. The checkout or status change still commits.
- **Dispatcher** (`src/server/meta/capi/dispatch.ts`):
  - Claims rows with `FOR UPDATE SKIP LOCKED` and a 10-minute claim lease, so the `after()` attempt and the cron never double-send.
  - Batches ≤ 1000 per `test_event_code`. Retryable errors (network, 429, 5xx, Meta codes 1/2/4/17/32/102/190/341/368/613/80004) back off 1 min → 24 h.
  - Dead-letters after 8 attempts.
  - A non-retryable rejection of a batch is **retried event by event** to isolate the bad event.
  - Events older than 7 days are dead-lettered unsent.
  - Meta's response (`events_received`, `fbtrace_id`, error) is stored per row.
  - First attempt: `after()` right after the `POST /orders`, `POST /cart/items` or `POST /track` response.
  - Retries: job `capi-dispatch` (cron).
- **Graph transport** (`src/server/meta/graph.ts`): Bearer header (never a token in the URL), `appsecret_proof` when `META_APP_SECRET` is set, timeout, redacted errors. M3 extends it.

**Admin API**
- `GET/PUT/DELETE /admin/integrations/meta` (`integrations:manage`): pixel id, `pixelEnabled`, `capiEnabled`, `testEventCode`, `lifecycleEvents`, `matchKeys`, and the CAPI token (**write-only**, encrypted). Turning CAPI on needs a pixel id and a token.
- `GET /admin/marketing/capi/diagnostics` (`marketing:read`): queue by event and status, the last 20 errors, `duplicatePurchases` (always 0), Purchase coverage, purchases without consent, orders attributed to an ad, oldest pending event.
- `POST /admin/marketing/capi/dispatch` (`marketing:write`): manual run under the same job lease.
- The session (`POST /auth/session`) exposes only `features.metaPixelId` (public) and `features.metaCapi`.

### M2.2 Decisions

1. **Purchase `value` = product amount** (subtotal − discount), not the order total. It is the submitted value: Meta ROAS stays platform-reported and is never treated as business profitability (M4).
2. **Content ids = product slug**, used the same way in every event (no Meta catalogue is assumed).
3. The **consent banner is hidden until Meta tracking is configured**: asking for consent with nothing to consent to would be misleading.
4. **Legal review** of the banner text is the business's responsibility (R7).

### M2.3 Tests

- `tests/capi.test.ts`, **16 tests**:
  - hashing vectors and data minimisation;
  - strict attribution parsing;
  - admin settings (token write-only, CAPI requires a token, session flags);
  - one Purchase across an idempotent replay;
  - the DB unique constraint;
  - hashed payload with no clear-text PII;
  - `value` = product amount;
  - backend attribution from the URL parameters;
  - the no-consent path (`skipped_no_consent`, identifiers dropped, campaign parameters kept);
  - CAPI off;
  - AddToCart with the header id and server value;
  - beacon gating, server values, foreign URL ignored, strict input;
  - dispatcher with mocked Graph (Bearer header, no token in the URL, `test_event_code`, backoff, dead-letter, per-event isolation, 7-day expiry);
  - lifecycle events (off by default, never a second Purchase, `system_generated`);
  - diagnostics `duplicatePurchases = 0`;
  - CSP per area.
- Full suite: **145 / 145 passing**. `tsc` is clean, `eslint` has 0 errors.
- **Live Meta delivery: NOT validated.** Only mocked Graph responses were used. To validate live: configure the pixel and token, set a `testEventCode`, and check Events Manager → *Tester les événements*.
- E2E: see M2.4.

### M2.4 E2E

- `admin-desktop` + `store-desktop` (production build, fresh seeded DB): **145/145 passed**.
- Meta tracking is not configured in the e2e seed, so the storefront renders exactly as before: no banner and no Pixel. This confirms the "invisible until configured" behaviour.

### M2.5 Known limitations

- No admin UI yet for the Meta settings and diagnostics (M6). The APIs and French error messages are ready.
- The Pixel script is loaded from `connect.facebook.net/en_US/fbevents.js`. Meta controls that script, and the CSP restricts it to that origin.
- The consent cookie is per browser. Consent given on one device does not apply to another.

---

## M3 — Meta Marketing API + ZR parcel polling (done 2026-11-29)

### M3.1 What was built

**Marketing API client** (`src/server/meta/client.ts`, read-only)
- The token goes in the Authorization header, with `appsecret_proof` when `META_APP_SECRET` is set.
- Paging uses **cursors only**. The client never follows `paging.next`, which can embed a token.
- **Usage headers** (`X-Business-Use-Case-Usage`, `X-Ad-Account-Usage`, `X-App-Usage`) are parsed. At 90 % or more (configurable) the sync stops with status **`partial`** and a `rate_limit` error, before Meta blocks the account.
- Transient and throttling errors are retried with backoff (honouring Meta's regain time, capped). Every response is zod-validated.
- **Error taxonomy** (`categorize`): `auth` (190/102/401), `permission` (10, 200–299, 403), `rate_limit` (4/17/32/613/80000–80014/429), `validation` (100), `upstream` (5xx, 1/2), `unknown`. The category and `fbtrace_id` are stored in `sync_errors`.

**Token** (`PUT/DELETE /admin/integrations/meta/token`, `integrations:manage`)
- A Business Manager System User token, validated with `GET /me` + `/me/permissions`.
- **`ads_read` is required.** `ads_management` is not requested, since nothing is written at Meta.
- It is stored encrypted (`meta` / `system_user_token`), with its scopes, the Meta user id and the check date as metadata. It is never returned.

**Sync** (`src/server/meta/sync.ts`)

| Step | What happens |
|---|---|
| Accounts (`syncAccounts`) | Name, **Meta-reported currency**, timezone and status. The admin-configured currency is **never overwritten**, and a mismatch is returned (`currencyMismatch`) and flagged in `GET /admin/finance/ad-accounts`. |
| `discoverAdAccounts` | `/me/adaccounts`, so the admin can register the right account. |
| Entities | Campaigns, ad sets, ads and creatives, upserted with raw data. **Budgets are converted from Meta's minor units** (`"5000"` = 50.00 USD; zero-decimal currencies kept as-is). Creatives get a `spec_digest` of `object_story_spec` to detect creative changes. |
| Insights | `level=ad`, `time_increment=1`, the configured attribution windows (stored as `attribution_setting`, e.g. `7d_click,1d_view`). Ranges above 31 days use an **async report** (POST, poll `async_status`, read). Upserted per ad and day. **Every sync also appends `meta_insight_snapshots`**, a history of what Meta reported at each sync (Meta revises recent days). |
| Breakdowns | `age,gender`, `publisher_platform,platform_position`, `device_platform`, `region`, stored in `meta_insights_breakdowns`. |
| Default range | The last `resyncDays` (7) days in the **account's timezone**. `meta-resync` covers 28 days. |

- **Overlapping action types** (`omni_purchase` / `purchase` / `offsite_conversion.fb_pixel_purchase`, and the same for ATC/IC/VC/LPV) are picked **once** by priority, so nothing is double counted.
- Spend and values are exact `numeric(16,4)` strings in the **account currency**.
- **Freshness** (`freshness()`): the last successful run per (provider, scope), its age in hours, and a `stale` flag (> 26 h). Exposed by `GET /admin/marketing/sync-runs` together with the run history.

**Meta-attributed reporting** (`GET /admin/marketing/insights?level=account|campaign|adset|ad&from&to`)
- Sums plus ratios derived from the sums (CTR, link CTR, CPC, CPM, `cpaMeta`, `roasMeta`, funnel rates). A division by 0 gives `null`, never 0 or Infinity.
- The response is labelled `basis: "meta_attributed"`, so these are **never** backend orders or profitability.
- Reach and frequency are not summed across days.

**ZR Express polling** (`src/server/courier/zr/sync.ts`, read-only, dormant without credentials)
- **Parcels (`zr-parcel-sync`):**
  - Covers open orders with a tracking number whose carrier is ZR (`courier_provider = zr_express` or carrier name starting with "ZR"), in statuses packed through return-in-progress, plus delivered orders for 45 days (late returns).
  - Calls `GET /parcels/{tracking}`, then `GET /parcels/{id}/state-history` **only when the state changed**.
  - Each history entry becomes **one raw courier event** (idempotent on the history id), applied through the M1 mapping and safety rules.
  - A **return parcel** (`returnParcelId`, `isReturn = true`) is followed and linked to the same order.
- **Payments (`zr-payment-sync`):**
  - `supplier-payment/search` results are stored as `courier_transfers` with `source = api`, **`pending_verification`**, the raw payload, and the raw status (e.g. `credited`).
  - Amounts are rounded to whole dinars. Zero or empty payments are skipped.
  - They are **never allocated automatically**, and undocumented fields (`labelingAmount`, `storage`, …) are kept raw and not booked.

**Jobs** (`src/server/jobs/registry.ts`; every one is `skipped` until configured): `capi-dispatch`, `meta-sync`, `meta-resync`, `meta-breakdowns`, `zr-catalog-sync`, `zr-parcel-sync`, `zr-payment-sync`. The systemd timers for all of them are in `DEPLOYMENT.md` §8b.

**Admin API**

| Route | Permission |
|---|---|
| `PUT/DELETE /admin/integrations/meta/token` | `integrations:manage` |
| `GET /admin/marketing/ad-accounts/discover` | `integrations:manage` |
| `POST /admin/marketing/sync` (`scope` accounts / entities / insights / breakdowns / all, optional account and range ≤ 400 days; same lease as the cron) | `marketing:write` |
| `GET /admin/marketing/sync-runs` | `marketing:read` |
| `GET /admin/marketing/entities?level=` | `marketing:read` |
| `GET /admin/marketing/insights` | `marketing:read` |
| `POST /admin/courier/parcels/sync` | `integrations:manage` |
| `POST /admin/courier/payments/sync` | `finance:write` |

### M3.2 Decisions

1. **Read-only at Meta.** Only `ads_read` is needed. `ads_management` will only be requested if the owner wants the manual pause/resume buttons in M6.
2. **Meta-attributed values stay separate.** Purchases and values from insights are stored as Meta reported them and never mixed with backend orders.
3. **Polling is the source of truth** for ZR states. The webhook stays disabled (§C.2).
4. **The ZR return parcel is linked through `returnParcelId`.** This follows the OpenAPI schema and the EL reference observations. It must be **confirmed on the hanutek account** once credentials exist.

### M3.3 Tests

- `tests/meta-sync.test.ts`, **14 tests**:
  - usage-header parsing, error taxonomy, minor-unit budgets, exact decimals, no double counting of action types, derived metrics without division by zero;
  - token validation (`ads_read` required, write-only);
  - Meta-reported vs configured currency (never overwritten, mismatch flagged);
  - entities with cursor paging (never the `next` URL);
  - insights upsert plus append-only snapshots across a revision;
  - async report;
  - throttling → `partial` plus `rate_limit`, and auth error → `failed` with `fbtrace`;
  - Meta-attributed insights API and freshness;
  - ZR jobs skipped while unconfigured;
  - ZR parcel polling (history ingested once, delivered → awaiting transfer, return parcel → returned + reason `unreachable`, re-poll adds nothing);
  - ZR payments stored raw, `pending_verification`, never allocated.
- Full suite: **159 / 159 passing**. `tsc` is clean, `eslint` has 0 errors.
- **Live Meta and ZR synchronisation: NOT validated** (mocked HTTP only).

### M3.4 Known limitations

- `META_GRAPH_VERSION` is pinned to `v24.0`. Check it against Meta's changelog when credentials are added. If it has been retired, set the env variable to a current version; no code change is needed.
- Insight dates are calendar days in the **ad account's timezone**. If that differs from Africa/Algiers, cross-source daily joins are approximate, and the finance engine (M4) flags it.
- Breakdowns are not snapshotted (only the main daily insights are). That is enough for the M5 comparisons.
- No admin UI yet (M6).

---

## M4 — Financial and profitability engine (done 2026-11-29)

### M4.1 What was built

- **A pure engine** `src/server/finance/engine/compute.ts` (`finance-1.0.0`): `computeFinance(dataset, config)`. It has no DB access, no clock and no randomness, and its outputs are sorted, so the **same inputs give byte-identical results** (tested with reversed input order).
- **Dataset** (`engine/types.ts`, built by `finance/loaders.ts`):
  - The cohort is the orders **placed** in the period (inclusive Africa/Algiers days), with lines, frozen costs, overrides, courier charges, allocations, every status reached, backend attribution and courier review flags.
  - Plus the fee schedule, ad accounts with their currency history and manual FX rows, Meta insights spend for the **current attribution setting only** (no double counting), non-voided expenses, entity names, and `asOf` (the read time, used for cohort maturity instead of the clock).

**Order economics** (`orderEconomics`)

| Order state | Revenue | Costs |
|---|---|---|
| **Delivered** | Product amount (subtotal − discount). The customer shipping fee is **excluded** (retained by the courier) and reported separately as `courierRetainedShipping`. | Frozen purchase cost (or override) + packaging + handling + other overrides + **actual** courier charges + a **transfer shortfall** when the settlement was closed below the expected transfer (expected = product amount − deducted charges). A missing purchase cost → `contribution = null`, and the order is excluded and reported. |
| **RTO** (return in progress / returned) | 0 | Return fee (actual charge, then fee-schedule estimate labelled `expected_unverified` when not verified, then **missing → incomplete**, never 0) + packaging + handling + other charges. The product goes back to stock (no purchase cost unless an override records a loss). |
| **Cancelled** | 0 | Only any charges or overrides recorded. |
| **Open** (pending → out for delivery) | Pipeline only | None |

- **Unset** packaging or handling counts as 0 **with a warning**. A missing purchase cost or return fee is **blocking** (incomplete).

**Result** (all DZD integers; ratios are `null` when the denominator is 0)

| Area | Contents |
|---|---|
| Counts | submitted / confirmed / shipped / delivered / RTO / cancelled / open |
| Cohort maturity | Shipped-but-unresolved share ≤ 5 % **and** youngest order ≥ 21 days, otherwise flagged provisional |
| Revenue | Submitted value (**never revenue**), delivered revenue, cash received (allocations), awaiting transfer, courier-retained shipping |
| Costs | Each figure with a basis (`actual` / `expected` / `expected_unverified` / `missing` / `mixed`) and a missing count |
| Contribution | Amount and margin |
| Ad spend | DZD via manual per-account rates; **missing currency or rate → `dzd: null`, `complete: false`**, uncovered lines listed |
| Rates | Confirmation, cancellation, delivery, RTO |
| CPA | Per submitted order and per delivered order |
| Break-even | CPA per submitted order, CPA per delivered order, ROAS needed (backend revenue), ROAS needed (Meta value) |
| Meta-reported | Purchases, value and ROAS, **labelled platform-reported** |
| Breakdowns | By product (order amounts split by line value, largest remainder), campaign / ad set / ad (backend attribution + a **"Non attribué"** bucket, spend joined per entity), day |
| Per order | The economics of every order |
| Issues | `blocking` / `warning` / `info`, in French, with examples |
| Trace | The full **French calculation trace** (label, formula, values, result) |

**Net profit = contribution − ad spend − other expenses of the period. It is computed only when `includeNetProfit` is set**, which only `POST /admin/finance/profit-runs` does.

**Frozen reports** (`src/server/reports/snapshots.ts`, `src/server/lib/canonical.ts`)
- A canonical JSON dataset (sorted keys) is gzipped and its sha256 becomes the **inputs hash**, stored with the engine version, config and **outputs hash** in `report_snapshots`. It is written once and never updated.
- `loadSnapshot` re-checks the inputs hash (integrity).

**Profit runs** (`src/server/finance/profit-runs.ts`)

| Route | Permission | Does |
|---|---|---|
| `GET /admin/finance/summary?from&to` | `finance:read` | Live view. **Never includes net profit.** |
| `POST /admin/finance/profit-runs {from, to}` | `finance:write` | "Calculer le bénéfice net": loads, computes **with** net profit, freezes the snapshot, stores the `profit_run`, audits. |
| `GET /admin/finance/profit-runs` / `[id]` | `finance:read` | List / the stored result, exactly as computed. |
| `POST /admin/finance/profit-runs/[id]/verify` | `finance:read` | Recomputes from the frozen snapshot. Matching hashes prove reproducibility. A changed engine version is **reported** instead of silently re-rendered. |

Periods are validated (from ≤ to, ≤ 400 days).

### M4.2 Decisions

1. **Cohort = orders placed in the period.** Spend and orders of the same period are compared. Delivery outcomes of young cohorts are therefore provisional, and maturity is flagged.
2. **The owner's courier model is the default** (the courier retains the customer fee and transfers the product amount). Other courier costs are counted **only** from evidence (charges) or from a settlement closed short of the expected amount. A customer shipping fee of 0 on a delivered order raises a warning.
3. **Unset packaging / handling counts as 0 with a warning**, so that not tracking them does not block every report. **A missing purchase cost or return fee is blocking.**
4. Ad spend is joined on calendar days. If an account's timezone differs from Africa/Algiers, a `timezone_mismatch` warning is raised.

### M4.3 Tests

- `tests/finance-engine.test.ts`, **9 tests**:
  - golden delivered-order economics (shortfall, retained fee excluded);
  - RTO with an unverified schedule fee, and missing fee → incomplete;
  - totals, CPA, break-even, delivery rate, Meta-reported values, net profit only on request;
  - missing FX + missing cost → incomplete with blocking issues, nothing guessed, timezone warning;
  - breakdowns by ad with the "Non attribué" bucket;
  - immature cohort;
  - determinism and the largest-remainder split;
  - **DB**: summary without net profit, staff 403, a profit run with frozen inputs + `verify` = reproducible, **new data after a run never changes it** (verify still passes, a new run has a new inputs hash), and period validation.
- Full suite: **168 / 168 passing**. `tsc` is clean, `eslint` has 0 errors.

### M4.4 Known limitations

- Expense allocation to products or campaigns is stored but not yet spread in the breakdowns. Net profit uses the period total.
- No UI yet (M6). The French trace and issues are ready to display.

---

## M5 — Deterministic intelligence engine (done 2026-11-29)

### M5.1 What was built

**Statistics** (`src/server/intelligence/stats.ts`, pure)

| Function | Method |
|---|---|
| `normalCdf` | Abramowitz & Stegun |
| `wilson` | Wilson score interval for proportions |
| `poisson` | Garwood interval via Wilson–Hilferty |
| `cpaInterval` | spend / [upper, lower] of the Poisson interval; no conversion → no upper bound, **never "0"** |
| `twoProportion` | Pooled z-test with p-value |
| `median` / `mad` / `robustZ` | Median / MAD. **MAD = 0 falls back to the mean absolute deviation**, because steady daily budgets make more than half the history identical |
| `theilSen` | Robust slope |
| `ewma`, `relChange`, `round` | Helpers |

**Dataset** (`IntelDataset`, loaded by `intelligence/runs.ts`, frozen in `report_snapshots` with `kind=intelligence`):
- Per-ad daily Meta insights for the current period, the comparison period and the history (current attribution setting only).
- Entities (status, budgets).
- The **finance dataset** of the period, which gives break-even CPA, backend attribution per ad and delivery rates.
- Freshness of the last successful Meta / ZR syncs.
- Automation state (switches, overrides, last 30 days of actions, consecutive failures from **earlier windows only**, so re-running a period never counts twice).
- Versioned settings.

**Engine** (`src/server/intelligence/engine.ts`, `intelligence-1.0.0`, pure; the French number formatting is its own, so output does not depend on the runtime's ICU data)
- **Window:** the current period minus the last `attributionDelayDays` days (default 2), which are reported as excluded. The comparison is the previous period of the same length unless given.
- **Per-ad analysis:**
  - current vs previous sums;
  - CTR, CPM, frequency and funnel rates (LPV/click, ATC, checkout, purchase, CVR);
  - **reliability gates**: impressions, clicks, Meta purchases, DZD spend (a missing FX rate is a failed gate);
  - CPA interval in DZD;
  - two-proportion tests for CTR and CVR;
  - **fatigue** over three consecutive 7-day windows (frequency ↑ with CTR ↓ and frequency ≥ threshold);
  - **anomalies** on the last mature day (spend, CTR, purchases; robust z ≥ 3.5 against `historyDays`);
  - CTR Theil–Sen trend;
  - backend results per ad from the finance engine.
- **Ad-set budget utilisation** = spend / (daily budget × days).
- **Account-level checks:**
  - Meta not configured;
  - **stale data** (> 26 h);
  - **missing FX**;
  - **COD delivery rate** below threshold (Wilson interval);
  - **confirmation rate** below threshold;
  - **Meta purchases vs backend-attributed orders divergence**.

**Recommendation catalogue**

| Type | When | Finding |
|---|---|---|
| `wait_for_data` | Gates not met, or break-even unknown | — (confidence `insufficient`) |
| `consider_pause` | The **lower** CPA bound is above break-even; high confidence if the previous period was also above | confirmed |
| `scaling_opportunity` | The **upper** CPA bound is below break-even **and** backend delivered CPA is below its own break-even with ≥ N orders **and** ad-set utilisation ≥ 80 % | confirmed |
| `test_further` | Profitable in the worst case without backend confirmation, **or** an estimate below break-even whose interval crosses it ("too good to be true") | confirmed / possible_explanation |
| `investigate_conversion` | A significant CVR drop without a CTR drop | confirmed |
| `investigate_landing` | LPV/click < 60 % | possible_explanation |
| `investigate_checkout` | A significant ATC → checkout drop | confirmed |
| `creative_fatigue` | The fatigue pattern above | possible_explanation |
| `anomaly` | Robust z above threshold; the cause is explicitly "not established" | confirmed |
| `continue_monitoring` | Gates met, no signal | confirmed |
| `review_cod`, `attribution_divergence`, `data_stale`, `missing_fx`, `meta_not_configured` | Account-level checks | confirmed |

- **Every recommendation** carries: target entity, priority, confidence (`high` / `medium` / `low` / `insufficient`), `findingKind` (`confirmed` vs `possible_explanation`), French title / reasoning / next step, supporting metrics, the comparison period, calculation details (formula + values), missing information and limitations (excluded days, immature cohort, incomplete finance, "Meta-attributed ≠ real orders").
- The sort order is priority, then **account-level before ad-level**, then type and entity.
- **Profitability decisions are never made** when break-even or DZD spend is unknown.

**Automation readiness** (`intelligence/automation.ts`)
- An ad "fails" when `consider_pause` is high-confidence, and consecutive failures are counted across distinct windows.
- Guards: `scope_ad`, `global_switch` (default OFF), `kill_switch`, `manual_override`, `data_fresh`, `consecutive_failures` (default 3), `cooldown` (72 h), `repeat_protection` (168 h).
- Outcome is `none`, `skipped_guard` or `dry_run`. **Even with every guard passing, it is only a simulation.** `executeAutomationAction()` refuses unconditionally, and no Meta write permission is requested.
- Every proposal is logged in `automation_evaluations` / `automation_actions` with all guards. Scope is enforced as `'ad'` by a DB check.

**Runs** (`intelligence/runs.ts`)
- `createIntelligenceRun`: load → **freeze** → compute → store the run, recommendations and automation log, then audit.
- `verifyIntelligenceRun` recomputes from the snapshot, and matching outputs hashes prove reproducibility.
- Recommendation status: `open` / `acknowledged` / `dismissed`, audited.
- Settings are versioned (`intelligence_settings`) and audited.

**Reports** (`src/server/reports/`)
- **Markdown** (`renderMarkdown`), entirely in French:
  1. Contexte (business, ad accounts with configured vs Meta currency and timezone, analysed window and excluded days, comparison);
  2. Sources and freshness;
  3. Definitions and method;
  4. Meta-attributed performance;
  5. Real-order profitability and the COD cycle (each cost with Réel / Estimé / Manquant);
  6. Trends, anomalies, diagnostics;
  7. Recommendations with all their evidence;
  8. Automation (simulation);
  9. Missing data and limitations;
  10. Reproducibility (snapshot id, inputs / outputs SHA-256).
- **Excel** (`renderXlsx`) with French sheets: Résumé, Données Meta brutes, Indicateurs normalisés, Calculs financiers, Comparaisons, Cycle des commandes COD, Historique, Anomalies, Recommandations, Définitions.
- The XLSX writer is **in-house, dependency-free and deterministic** (`reports/xlsx.ts`: SpreadsheetML + ZIP with fixed timestamps; strings are inline strings, never formulas, so formula injection is impossible).
- **No customer PII**: aggregates and order numbers only.
- **Artifacts are rendered once** from the frozen run and stored in `report_artifacts` (unique per snapshot and format). Later downloads serve the stored bytes unchanged (`x-content-sha256` header).

**Admin API**

| Route | Permission |
|---|---|
| `GET/POST /admin/intelligence/runs` (period ≤ 180 days, optional comparison) | `marketing:read` / `marketing:write` |
| `GET /admin/intelligence/runs/[id]` (run + recommendations) | `marketing:read` |
| `POST …/[id]/verify` | `marketing:read` |
| `GET …/[id]/export?format=md\|xlsx` | `marketing:read` |
| `PATCH /admin/intelligence/recommendations/[id]` | `marketing:write` |
| `GET/PUT /admin/intelligence/settings` (strict, bounded fields; a new version per change) | `marketing:read` / `marketing:write` |
| `GET/PUT /admin/intelligence/automation` (always `executionEnabled: false`) | `automation:manage` |
| `POST/DELETE /admin/intelligence/automation/overrides` | `automation:manage` |

Job: `intelligence-run` (daily, last 7 days vs the 7 before; skipped without Meta).

### M5.2 Decisions

1. **Break-even reference = finance break-even CPA per submitted order**, because Meta's "Purchase" is a submitted order. Scaling additionally requires the **backend delivered CPA** to be below the delivered break-even.
2. **Thresholds are explicit settings** (no hidden constants), versioned and audited. The defaults are in `DEFAULT_INTEL_SETTINGS`.
3. **No causal claims.** Statistically supported changes are "constats". Causes are only "explications possibles".
4. **Automation stays a simulation.** There is no executor and no `ads_management` scope. Manual pause/resume in M6 would be a separate, explicit owner decision.

### M5.3 Tests

- `tests/intelligence.test.ts`, **14 tests**:
  - stats reference values (normal CDF, Wilson, Garwood, CPA interval without conversions, two-proportion, robust z including the MAD = 0 fallback, Theil–Sen robustness);
  - engine scenarios: consider pause (high confidence across both periods, manual-only wording), scaling (backend-confirmed, saturated budget), wait for data (unmet gates listed), fatigue = possible explanation, anomaly = confirmed with no assumed cause, stale data first, missing FX → no profitability conclusion, determinism;
  - automation: defaults block, all guards → only `dry_run`, executor refuses, kill switch / override / cooldown;
  - Markdown (required French sections, evidence, hashes, no English labels, deterministic);
  - Excel (valid zip, French sheet names, byte-identical re-render, French status labels);
  - **DB**: staff 403, a run from stored insights + finance, verify reproducible, export stored once (same sha256), recommendation status, versioned settings with strict validation, automation switches never enabling execution.
- Full suite: **182 / 182 passing**. `tsc` is clean, `eslint` has 0 errors.
- **No live Meta / ZR validation** (mocked data only).
- E2E after M3–M5 (production build, `admin-desktop` + `store-desktop`): **145 / 145 passed**. Everything compiles and the existing store and admin behave unchanged.

### M5.4 Known limitations

- Audience breakdowns are synchronised (M3) but not yet analysed by the recommendation rules. Creative comparison is available through the per-ad tables. A deeper breakdown analysis can be added in M9 if needed.
- Thresholds are reasonable defaults, not calibrated on hanutek's own history. They should be reviewed once real data exists.
- No UI yet (M6).

---

## M6 handoff brief (for the Sonnet sessions: M6 → M8)

**Rules to keep:**
- Admin **French only**; the storefront stays fr/ar.
- Reuse the admin UI kit (`src/admin/ui/*`, `DataTable`, `useApi`, `PageHeader`, `Badge` tones, `Dialog` / `Drawer` / `Select` / `DatePicker`, charts).
- Labels come **only** from `src/admin/lib/labels-fr.ts` (statuses, settlement, courier, basis Réel / Estimé / Estimation non vérifiée / Manquant). Formatting comes from `src/admin/lib/format.ts` (`dzd`, `moneyIn`, `fxRate`, `pct`).
- Every new `AppError` code / conflict message / field code needs a French entry in `src/admin/lib/client.ts`.
- New pages get permission-gated `NAV` entries (`marketing:read`, `finance:read`, `integrations:manage`, `automation:manage`) and are added to `e2e/admin/french.spec.ts`.

**Backend APIs ready for the UI (all under `/api/v1/admin`):**

| Area | Endpoints |
|---|---|
| Integrations | `integrations/zr-express` (+ `/test`), `integrations/meta` (pixel / CAPI / matchKeys / lifecycle; `urlParameters` to show), `integrations/meta/token`, `marketing/ad-accounts/discover` |
| Sync & freshness | `marketing/sync` (POST), `marketing/sync-runs` (freshness + history), `courier/parcels/sync`, `courier/payments/sync` |
| Meta data | `marketing/entities?level=`, `marketing/insights?level=&from&to` (**label it "attribué par Meta"**) |
| CAPI | `marketing/capi/diagnostics`, `marketing/capi/dispatch` |
| Courier | `courier/catalog`, `courier/catalog/sync`, `courier/mappings` (editor: values picked only from the catalogue), `courier/events?result=unmapped,unknown_value,blocked_transition` (the "Statuts à mapper" queue) |
| Finance master data | `finance/ad-accounts` (+ `/[id]/currency`, `/[id]/fx-rates`), `finance/fx-rates/[id]/correct`, `finance/product-costs`, `finance/courier-fees`, `finance/courier-charges` (+ `/[id]/void`), `finance/expenses` (+ void), `finance/field-interpretations` |
| Settlement | `finance/transfers` (+ `/[id]`, `/[id]/allocations`), `finance/allocations/[id]/reverse`, `finance/awaiting-transfer`, `finance/imports`, `finance/orders/[number]` (+ `/cost-overrides`, `/settlement/close`) |
| Profitability | `finance/summary?from&to` (live, **no net profit**), `finance/profit-runs` (POST = the explicit **"Calculer le bénéfice net"** button; GET list), `finance/profit-runs/[id]` (+ `/verify`) |
| Intelligence | `intelligence/runs` (+ `/[id]`, `/[id]/verify`, `/[id]/export?format=md\|xlsx`), `intelligence/recommendations/[id]` (PATCH status), `intelligence/settings`, `intelligence/automation` (+ `/overrides`) |

**UI must-haves from the plan and the owner:**
- Keep **estimated vs actual** visibly distinct (badges from `BASIS`).
- Show every **incomplete** figure and issue (`issues[]`, French messages).
- Show the **freshness** of Meta / ZR data.
- Show the full **calculation trace** of a profit run.
- **Automation controls** (global switch, kill switch, dry-run, overrides, action log) with a permanent notice that execution is disabled.
- **Manual pause/resume** of ads would need the `ads_management` scope and a Meta write call. This is **not implemented and not requested**. Ask the owner before adding it.
- **Order detail:** show the raw ZR state (official label + raw value), the outcome reason, the settlement status, the courier money breakdown, and the allocations. Reword "Marquer livrée … comme encaissé" so it is not confused with the courier transfer.
- Dashboard KPIs "gross sales / collected" include the customer shipping fee. Relabel or replace them with finance-engine figures.

---

## M6 — Admin dashboard and intelligence interface (done 2026-11-30)

### M6.1 What was built (all French, admin only)

New sidebar section **Croissance** (`src/admin/shell/nav.ts`), shortcuts `g u / g f / g n / g j`. Code in `src/admin/views/growth/`, routes in `src/app/admin/(console)/{marketing,finance,intelligence,integrations}`, each wrapped in `RequirePermission`.

| Page | Permission | Content |
|---|---|---|
| **Publicité Meta** `/admin/marketing` | `marketing:read` | Freshness strip, "Synchroniser maintenant" (`marketing:write`), period presets, KPI tiles all badged **Attribué par Meta**, per level (campagnes / ensembles / publicités) table in the account currency. Amounts of different currencies are **never added**. Empty state when no ad account. |
| **Rentabilité** `/admin/finance` | `finance:read` | **Synthèse** (live engine, no net profit): order cycle, delivery / RTO rates with cohort maturity, money stages kept separate (valeur soumise, CA livré, versé, en attente, frais de livraison retenus), ad spend DA ("Incomplet" + Manquant badge when FX is missing), CPA and break-even, cost table with Réel / Estimé / Estimation non vérifiée / Manquant badges, Meta-vs-real comparison, **issues list**, per campaign / ad set / ad / product table. **Versements du transporteur**: awaiting-transfer orders with age, transfers list, "Enregistrer un versement", allocation drawer (allocate / reverse as negative row). **Bénéfice net**: explicit "Calculer le bénéfice net" button, stored runs, detail dialog with the full French **calculation trace** and "Vérifier la reproductibilité". |
| **Intelligence** `/admin/intelligence` | `marketing:read` | Launch an analysis on a period, run header (engine version, rules version, inputs hash), recommendations with priority / fiabilité / **Constat vs Explication possible** badges, reasoning, next step, limitations, expandable indicators and formula; acknowledge / dismiss / reopen; Markdown and Excel export (stored bytes); reproducibility check; **Seuils et règles** drawer (all 19 thresholds, versioned, note required). Tab **Automatisation (simulation)** (`automation:manage`): permanent notice "L’exécution est désactivée", kill switch, global switch, dry-run, exclusions per ad id, proposal log with every guard. |
| **Intégrations** `/admin/integrations` | `integrations:manage` | **ZR Express**: tenant id + API key (write-only, last 4 only), test, delete, manual sync of catalogue / parcels / payments, "Identifiants ZR Express non configurés" notice. **Meta**: system-user token (validated), Pixel id and switches, CAPI token and test code, lifecycle events, URL parameters to copy, CAPI health. **Comptes publicitaires et change**: register / fetch accounts, currency per account (effective-dated), manual FX rates per account (append-only, history shown, no auto-fetch). **Statuts transporteur**: catalogue, "Statuts à mapper" queue, rules table and a version-creating editor that only offers catalogue values. |

**Existing pages changed**
- Order detail: new **Statut du transporteur** card (official ZR label + raw value, situation, outcome reason, failed attempts) and **Argent et versement** card (settlement status, product amount, customer shipping retained, deductions with basis badges, RTO fee, allocated). "Marquer livrée" dialog and the paid note reworded so they are not confused with the courier transfer. `GET /admin/orders/[number]` gains a `courier` object.
- Dashboard: "Ventes brutes" → **Valeur des commandes** (hint says it includes customer shipping fees and is neither delivered revenue nor cash), "Encaissé" → "Marquées payées à la livraison", "Encaissements en cours de livraison" → "Montants à payer au livreur, colis en livraison".

### M6.2 Decisions

1. No new backend routes. Only the order DTO gained `courier`.
2. Manual pause / resume of ads is **not built** (needs `ads_management`; owner decision pending).
3. Mapping editor offers only state rules with an optional internal status; situation → reason rules are kept as loaded and can be toggled / removed, not authored yet.
4. Chose not to add UIs for product costs, courier fee schedule, courier charges, expenses, imports and field interpretations (APIs exist). They are needed to make net profit complete; see gaps.

### M6.3 Tests

- `tsc` clean, `eslint` 0 errors. Vitest **182 / 182**.
- `e2e/admin/french.spec.ts` now scans the four new pages (pass). `e2e/admin/growth.spec.ts` (new, 5 tests): empty states, separate money stages, net profit only on demand, automation notice and switches off, ZR "non configurés", staff gets no menu entries and a 403. `orders.spec.ts` updated for the reworded texts. admin-desktop: french + orders + growth pass.
- No live Meta / ZR validation. Pages were checked only against empty data in e2e; the populated states (tables, run detail, trace, allocations) are **not exercised by tests yet** (M8).

### M6.4 Known gaps for M7 / M8

- Missing UI for: product costs, courier fee schedule, courier charges (RTO fee, deductions), expenses, CSV imports, field interpretations, cost overrides and "close settlement" per order. Without product costs every delivered order is "Manquant" in the profit engine.
- No charts yet on the new pages (tables and tiles only); the shared `TrendChart` fits `byDay` in the finance result.
- Populated-data e2e (seeded Meta insights, transfers, runs) and mobile layout of the new tables are untested.
- Not committed.

---

## M7–M8 — Responsive refinement, integration and validation (done 2026-11-30, run together at the owner request)

### Changes
- **Responsive:** the four new pages are in `e2e/admin/responsive.spec.ts` (12 viewports, breakpoints included). Fixes: `Segmented` now scrolls inside its own box instead of widening the page (it overflowed at 320 px on Rentabilité); the chart's screen-reader table is wrapped in an `sr-only` div (a `<table>` ignores clipping and widened the dashboard); the test now ignores screen-reader tables when checking table → card switching.
- **UX:** Rentabilité gets a "Chiffre d’affaires livré par jour de commande" trend chart.
- **Populated-data e2e** (`growth.spec.ts`, 6 tests): registers an ad account, currency and a French-typed FX rate (`250,5`), a transfer, a profit run and an intelligence run through the API, then checks the pages show them, the profit trace opens, and both runs verify as reproducible.

### Validation results
- Vitest **182/182**, `tsc` clean, eslint 0 errors.
- Full Playwright run (225 tests, all projects): 208 passed, 17 failed on the first pass.
  - 6 admin-responsive failures were real and are fixed (above); the whole admin-responsive project now passes 19/19.
  - 8 `store-firefox` failures are `browserType.launch` timeouts: Firefox does not start on this machine, so they say nothing about the code. **Not validated: store on Firefox.**
  - 3 `store-iphone` / `store-iphone-se` compat failures were flaky: all 19 pass on re-run.
  - After the fixes only the affected projects were re-run (admin-responsive, iphone, iphone-se), not the full suite again.

### Known gaps carried to M9
- Still no UI for product costs, courier fee schedule, courier charges, expenses, imports, field interpretations, cost overrides, "close settlement". Net profit stays "incomplete" until product costs exist.
- Situation → reason rules cannot be authored in the mapping editor.
- No live Meta / ZR validation anywhere; all data in tests is mocked or empty.
- Manual ad pause/resume not built (owner decision).
- Firefox not validated. M6–M8 uncommitted.

---

## M9 — Final critical audit (done 2026-11-30)

### M9.1 Scope
Targeted review of the highest-risk paths: RBAC on every new route, the cron trigger, courier event ingestion and mapping, ZR polling, settlement and allocations, the finance engine's order economics, and the staff order DTO (no financial leak). Not a line-by-line review of all ~6 700 lines.

### M9.2 Verified correct
- **RBAC:** every new admin route carries the planned permission (finance/marketing/integrations/automation = admin only; courier catalogue/events read = `orders:read`). The staff order DTO exposes only raw courier state, never money.
- **Cron:** disabled without `CRON_SECRET`, timing-safe bearer check, rate-limited, lease-protected.
- **Allocations:** transfer row locked, capped by unallocated amount, delivered orders only, reversals as negative rows, settlement derived only from allocations and deducted charges.
- **Engine:** customer shipping fee never revenue nor cost; RTO fee missing → incomplete (never 0); closed-short settlement booked once as a shortfall.

### M9.3 Fixed
| # | Issue | Fix |
|---|---|---|
| 1 | **First ZR poll flooded "Statuts à mapper".** The full state history is replayed oldest first, so steps the order had already passed (e.g. `commande_confirmee` → confirmed while the order is `shipped`) were `blocked_transition`. | `decide()` returns `no_change` when the order already reached a later status from the mapped one (BFS over `TRANSITIONS`). Real skips (e.g. `confirmed` → `delivered`) stay blocked. Test added. |
| 2 | **Courier transitions dated at poll time.** `deliveredAt` / `returnedAt` / `shippedAt` used `now`, skewing settlement ageing, RTO fee dating and cost snapshots. | `applyTransition` takes an optional `at` (never in the future); courier ingestion passes the ZR event time. Test added. |
| 3 | A tracking number shared by two orders silently linked the event to one of them. | Linked only when exactly one order matches; otherwise stored unlinked for review. |
| 4 | `closeSettlement` could be repeated (double audit, moved close date). | Refused with "Settlement already closed" (French message added). |
| 5 | Cron job lookup used a plain object index (`constructor` etc. resolved). | `Object.hasOwn`. |

Tests: Vitest **182/182**, `tsc` clean, eslint 0 errors. E2E not re-run (no UI change).

### M9.4 Open items (owner-driven, not code defects)
- **Live validation** of Meta (token, Pixel/CAPI test events, sync) and ZR (catalogue, parcels, payments, `returnParcelId` linkage) needs real credentials. Nothing is live-validated.
- **Finance data-entry UIs missing** (APIs exist): product costs, fee schedule, courier charges, expenses, CSV imports, field interpretations, cost overrides, close settlement. Net profit stays incomplete until product costs are entered.
- Situation → reason rules cannot be authored in the mapping editor.
- Manual ad pause/resume: not built (needs `ads_management`, owner decision).
- ZR CSV parser: waiting for a real export sample. Webhook: waiting for documented event types/signature.
- Intelligence thresholds: recalibrate on real history. `META_GRAPH_VERSION` (`v24.0`): re-check when credentials are added.
- Store on Firefox not validated (browser does not launch on the dev machine).
- **Rotate the ZR key committed in the EL project** (§0.7).
