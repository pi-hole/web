/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global apiFailure:false, dnsUi:false, dnsInvestigation:false */
"use strict";

$(() => {
  const ui = dnsUi();
  const root = document.querySelector("#dns-investigate");
  function load() {
    $.getJSON(document.body.dataset.apiurl + "/stats/dns")
      .done(data => {
        dnsInvestigation.mount(ui, data);
      })
      .fail(xhr => {
        const retry = ui.element("button", "Try again", "btn btn-sm btn-outline-secondary");
        retry.type = "button";
        retry.addEventListener("click", () => {
          retry.disabled = true;
          load();
        });
        root.replaceChildren(ui.hint("Could not load DNS measurements."), retry);
        apiFailure(xhr);
      });
  }

  load();
});
