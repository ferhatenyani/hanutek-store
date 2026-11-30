"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Script from "next/script";
import { usePathname } from "next/navigation";
import { useStore } from "@/lib/store";
import { useI18n } from "@/i18n";
import { CONSENT_OPEN_EVENT, captureAttribution, configureTracking, getConsent, installFbqStub, setConsent, subscribeConsent, trackPageView } from "@/lib/tracking";

/*
 * Meta tracking for the storefront:
 *  - records campaign parameters of the landing (first-party);
 *  - asks for marketing consent ONLY when Meta tracking is configured;
 *  - loads the Pixel ONLY after consent; one PageView per navigation (with an
 *    eventID shared with the Conversions API copy).
 * With nothing configured in the admin, this renders nothing.
 */

const useConsent = () => useSyncExternalStore(subscribeConsent, getConsent, () => null);

export function MetaTracking() {
  const { features, ready } = useStore();
  const pixelId = features.metaPixelId;
  const configured = Boolean(pixelId || features.metaCapi);
  const consent = useConsent();
  const pathname = usePathname();
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    captureAttribution();
  }, []);

  useEffect(() => {
    configureTracking({ pixelId, capi: features.metaCapi });
  }, [pixelId, features.metaCapi]);

  // Pixel init once consent is granted
  useEffect(() => {
    if (!pixelId || consent !== "granted") return;
    installFbqStub();
    window.fbq!("set", "autoConfig", false, pixelId); // no automatic events / form scraping
    window.fbq!("consent", "grant");
    window.fbq!("init", pixelId);
  }, [pixelId, consent]);

  // one PageView per route (after consent; server copy via the beacon).
  // Declared after the init effect: effects run in order, so fbq is initialised first.
  useEffect(() => {
    if (!ready || !configured || consent !== "granted") return;
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    trackPageView();
  }, [ready, configured, consent, pathname]);

  return (
    <>
      {pixelId && consent === "granted" && <Script id="meta-pixel" src="https://connect.facebook.net/en_US/fbevents.js" strategy="afterInteractive" />}
      {ready && configured && <ConsentBanner consent={consent} />}
    </>
  );
}

function ConsentBanner({ consent }: { consent: ReturnType<typeof getConsent> }) {
  const { m } = useI18n();
  const c = m.consent;
  const [reopened, setReopened] = useState(false);
  useEffect(() => {
    const open = () => setReopened(true);
    window.addEventListener(CONSENT_OPEN_EVENT, open);
    return () => window.removeEventListener(CONSENT_OPEN_EVENT, open);
  }, []);
  if (consent !== null && !reopened) return null;
  const choose = (v: "granted" | "denied") => {
    setConsent(v);
    setReopened(false);
  };
  return (
    <section
      role="region"
      aria-label={c.region}
      className="fixed inset-x-3 bottom-24 z-50 mx-auto max-w-xl rounded-2xl border border-line bg-background p-4 shadow-lg sm:inset-x-4 lg:bottom-6"
    >
      <h2 className="text-sm font-semibold">{c.title}</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-muted">{c.body}</p>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={() => choose("denied")} className="h-10 cursor-pointer rounded-full border border-line px-4 text-sm font-medium hover:bg-foreground/5">
          {c.refuse}
        </button>
        <button type="button" onClick={() => choose("granted")} className="h-10 cursor-pointer rounded-full bg-foreground px-4 text-sm font-medium text-background hover:opacity-90">
          {c.accept}
        </button>
      </div>
    </section>
  );
}

/** Footer link to change the choice (rendered only when tracking is configured). */
export function ManageCookiesButton({ className }: { className?: string }) {
  const { features } = useStore();
  const { m } = useI18n();
  if (!features.metaPixelId && !features.metaCapi) return null;
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(CONSENT_OPEN_EVENT))} className={className}>
      {m.consent.manage}
    </button>
  );
}
