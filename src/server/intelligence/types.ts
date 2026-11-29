import type { FinanceDataset } from "../finance/engine/types";

export const INTELLIGENCE_ENGINE_VERSION = "intelligence-1.0.0";

/** Configurable, versioned rules (intelligence_settings). Every threshold is explicit — no hidden constants. */
export interface IntelSettings {
  /** Confidence level of intervals / tests. */
  confidence: 0.9 | 0.95 | 0.99;
  minImpressions: number;
  minClicks: number;
  /** Meta-attributed purchases needed before judging an ad's CPA. */
  minConversions: number;
  minSpendDzd: number;
  /** Backend orders (attributed) needed before judging delivered CPA / delivery rate. */
  minBackendOrders: number;
  /** Most recent days excluded from conclusions (Meta attribution still moving). */
  attributionDelayDays: number;
  /** Older Meta data than this is "stale". */
  maxDataAgeHours: number;
  /** |robust z| at or above which a daily value is anomalous. */
  anomalyZ: number;
  /** Days of history used for trends / anomalies. */
  historyDays: number;
  fatigueFrequency: number;
  /** Relative change considered material (e.g. 0.2 = 20 %). */
  materialChange: number;
  minDeliveryRate: number;
  minConfirmationRate: number;
  /** Tolerated relative gap between Meta purchases and backend orders. */
  divergenceTolerance: number;
  /** Ad-set budget utilisation above which scaling can be considered. */
  scalingUtilisation: number;
  /** Automation readiness. */
  consecutiveFailuresToPause: number;
  cooldownHours: number;
  repeatProtectionHours: number;
}

export const DEFAULT_INTEL_SETTINGS: IntelSettings = {
  confidence: 0.95,
  minImpressions: 1000,
  minClicks: 50,
  minConversions: 5,
  minSpendDzd: 2000,
  minBackendOrders: 5,
  attributionDelayDays: 2,
  maxDataAgeHours: 26,
  anomalyZ: 3.5,
  historyDays: 28,
  fatigueFrequency: 3,
  materialChange: 0.2,
  minDeliveryRate: 0.65,
  minConfirmationRate: 0.7,
  divergenceTolerance: 0.3,
  scalingUtilisation: 0.8,
  consecutiveFailuresToPause: 3,
  cooldownHours: 72,
  repeatProtectionHours: 168,
};

export interface IdDaily {
  adAccountId: string;
  date: string;
  campaignId: string;
  adsetId: string;
  adId: string;
  spendAcct: string;
  impressions: number;
  reach: number | null;
  clicks: number;
  linkClicks: number;
  landingPageViews: number;
  viewContent: number;
  addToCart: number;
  initiateCheckout: number;
  purchases: number;
  purchaseValueAcct: string;
}

export interface IntelDataset {
  schema: 1;
  period: { from: string; to: string; compareFrom: string; compareTo: string; timezone: string };
  asOf: string;
  settings: IntelSettings;
  settingsVersion: number | null;
  entities: {
    campaigns: { id: string; name: string | null; effectiveStatus: string | null; dailyBudgetAcct: string | null }[];
    adsets: { id: string; campaignId: string; name: string | null; effectiveStatus: string | null; dailyBudgetAcct: string | null }[];
    ads: { id: string; adsetId: string; campaignId: string; name: string | null; effectiveStatus: string | null; creativeId: string | null }[];
    creatives: { id: string; title: string | null }[];
  };
  /** Per-ad daily Meta insights from (to − historyDays) or compareFrom (earliest) to `to`. */
  daily: IdDaily[];
  /** Finance dataset of the CURRENT period (backend orders, costs, FX). */
  finance: FinanceDataset;
  freshness: { metaInsights: string | null; zrParcels: string | null; zrConfigured: boolean; metaConfigured: boolean };
  /** Automation history used by the readiness guards. */
  automation: {
    settings: { globalEnabled: boolean; killSwitch: boolean; dryRun: boolean; scope: string };
    overrides: { adId: string; kind: string }[];
    recentActions: { adId: string; action: string; outcome: string; createdAt: string }[];
    previousFailures: Record<string, number>;
  };
}

export type Priority = "high" | "medium" | "low";
export type Confidence = "high" | "medium" | "low" | "insufficient";

export interface Recommendation {
  type: string;
  entityLevel: "account" | "campaign" | "adset" | "ad";
  entityId: string | null;
  entityName: string | null;
  priority: Priority;
  confidence: Confidence;
  findingKind: "confirmed" | "possible_explanation";
  title: string;
  reasoning: string;
  nextStep: string;
  metrics: Record<string, number | string | null>;
  comparison: { current: string; previous: string } | null;
  calculation: { formula: string; values: Record<string, number | string | null> }[];
  limitations: string[];
  missing: string[];
}
