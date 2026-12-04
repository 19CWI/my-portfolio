import { ANALYTICS_BEACON_SELECTOR } from './analyticsIsolation';

/**
 * Whether this document loaded the analytics beacon, captured once when the app's module graph is
 * evaluated (ContactPage imports it; the browser evaluates the entry's whole static import graph
 * before it runs the next module script in document order). The app's entry and the beacon are both
 * non-async `type="module"` scripts, so they run in document order after parsing: the entry is in
 * <head> and the beacon before </body> (checked at build: bootOrderProblems), so the whole tag set
 * is in the DOM and none of the beacon's code has run yet when this line executes. The contact
 * guard reads only this value, never the live DOM.
 *
 * This defends against a tag removed after boot. It is not a browser security boundary: a
 * compromised vendor script is same-origin code and could still act on the site. The owner's
 * decision on that residual risk is recorded in the CSP plan.
 */
export const BEACON_LOADED_AT_BOOT: boolean =
  typeof document !== 'undefined' && document.querySelector(ANALYTICS_BEACON_SELECTOR) !== null;
