/* Lightweight, cookie-free page view tracker.
 * Sends path + external referrer to the Cloudflare Worker; nothing is stored in the browser.
 */
(function () {
  var cfg = window.PORTFOLIO_ANALYTICS || {};
  var endpoint = cfg.endpoint || "";
  if (!endpoint || endpoint.indexOf("YOUR-SUBDOMAIN") !== -1) return;

  // Respect privacy signals.
  if (navigator.globalPrivacyControl === true || navigator.doNotTrack === "1") return;

  var payload = {
    path: location.pathname,
    referrer: document.referrer || "",
  };

  try {
    fetch(endpoint.replace(/\/$/, "") + "/api/track", {
      method: "POST",
      mode: "cors",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
      credentials: "omit",
    }).catch(function () {});
  } catch (e) {
    /* never break the page for analytics */
  }
})();
