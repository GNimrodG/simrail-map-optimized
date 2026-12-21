/**
 * The visitor's consent choices, from the consent dialog injected into the page (its `zaraz` API; not part of this
 * build): it asks once per purpose and keeps the answers in the smo_data_unknown_gdpr_consent cookie.
 */

/** The dialog's "Error reporting" purpose: Sentry (error reports, performance data, session replays, usage stats) */
export const ERROR_REPORTING_PURPOSE = "SNTR";

const CONSENT_COOKIE = "smo_data_unknown_gdpr_consent";

interface ZarazConsent {
  APIReady?: boolean;
  get: (purposeId: string) => boolean | undefined;
}

interface Zaraz {
  consent?: ZarazConsent;
  showConsentModal?: () => void;
}

function getZaraz(): Zaraz | undefined {
  return (globalThis as { zaraz?: Zaraz }).zaraz;
}

/** Whether the visitor allowed the purpose in the consent dialog (false until they answer it) */
export function hasConsent(purposeId: string): boolean {
  const consent = getZaraz()?.consent;
  return consent?.APIReady === true && consent.get(purposeId) === true;
}

/** Calls the callback when the consent choices become readable or change; returns the unsubscribe function */
export function onConsentChange(callback: () => void): () => void {
  document.addEventListener("zarazConsentAPIReady", callback);
  document.addEventListener("zarazConsentChoicesUpdated", callback);
  return () => {
    document.removeEventListener("zarazConsentAPIReady", callback);
    document.removeEventListener("zarazConsentChoicesUpdated", callback);
  };
}

/** Whether the consent dialog can be opened (it's only injected on the live site) */
export function canOpenConsentSettings(): boolean {
  return typeof getZaraz()?.showConsentModal === "function";
}

/** Opens the consent dialog, to change the choices */
export function openConsentSettings() {
  getZaraz()?.showConsentModal?.();
}

/**
 * Removes the cookie the site's own cookie banner used to write ("true" / "false"). It had the dialog's cookie name
 * but no domain, so the browser kept both and sent the banner's first: the dialog couldn't read its choices from it
 * and asked again on every page load. The dialog's own cookie has a domain, so this doesn't touch it.
 */
export function removeLegacyConsentCookie() {
  const values = document.cookie.split("; ").filter((cookie) => cookie.startsWith(`${CONSENT_COOKIE}=`));
  if (!values.some((cookie) => cookie === `${CONSENT_COOKIE}=true` || cookie === `${CONSENT_COOKIE}=false`)) return;

  document.cookie = `${CONSENT_COOKIE}=; Max-Age=0; Path=/`;
  document.cookie = `${CONSENT_COOKIE}-legacy=; Max-Age=0; Path=/`;
}
