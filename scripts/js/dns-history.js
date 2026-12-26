/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsTraffic:false, dnsInsights:false */
"use strict";

// Only the visible resolver identity and aggregate counters enter browser storage.
// Keep DNS errors and DNSSEC failures separate even for a combined recommendation.
globalThis.dnsHistory = (function () {
  const { poolName, failures, percent } = dnsInsights;
  const metrics = new Map([
    ["slow", ["Slow replies", "replies", r => [r.slow, r.replies]]],
    ["validation", ["DNSSEC failures", "replies", r => [r.bogus, r.replies]]],
    ["errors", ["DNS errors", "replies", r => [failures(r), r.replies]]],
    ["socket", ["Socket errors", "sends", r => [r.connection_errors, r.sent]]],
    ["missing", ["Unanswered forwards", "forwards", r => [r.unanswered, r.forwarded]]],
    ["evictions", ["Early evictions", "inserts", r => [r.evicted, r.inserted]]],
    [
      "transport",
      ["Encrypted connection failures", "exchanges", r => [r.failed, r.failed + r.queries_total]],
    ],
  ]);
  const serverName = r => r.endpoint + "#" + r.port;
  const same = (a, b) => a.kind === b.kind && a.name === b.name;

  function sample(snapshot, { kind, name }) {
    let source = [snapshot.resolver];
    if (kind === "transport") {
      source = snapshot.encryption.filter(p => poolName(p) === name);
    } else if (name) {
      source = snapshot.upstreams.filter(r => serverName(r) === name);
    }

    if (source.length !== 1) {
      return;
    }

    const [events, total] = metrics.get(kind)[2](source[0]);
    return {
      kind,
      name,
      until: snapshot.now,
      started: snapshot.now - snapshot.uptime,
      totals: { events, total },
      inactive: source[0].active === false,
    };
  }

  function progress(before, current) {
    if (!current) {
      return "Server not found. Did the settings change?";
    }

    if (current.inactive) {
      return "Still inactive.";
    }

    const delta = dnsTraffic.difference(before, current);
    if (!delta || current.until < before.until) {
      return "Counters were reset. Start a new check.";
    }

    const { events, total } = delta;
    const prior = before.totals;
    // Require enough new observations to have expected at least three
    // occurrences at the previous rate before interpreting a quiet sample.
    const minimum = Math.max(20, prior.events ? Math.ceil((3 * prior.total) / prior.events) : 20);
    const since = current.started >= before.until ? "Since restart: " : "";
    if (total < minimum) {
      return since + "Waiting for more traffic.";
    }

    if (!events) {
      return since + (before.inactive ? "Active again." : "No new problems.");
    }

    const diff = events * prior.total - prior.events * total;
    const label = !prior.total
      ? "Failures observed"
      : diff === 0
        ? "Same rate"
        : diff < 0
          ? "Lower rate"
          : "Higher rate";
    const was = prior.total ? ", was " + percent(prior.events, prior.total) : "";
    return since + label + " (" + percent(events, total) + was + ")";
  }

  function read(key) {
    try {
      const data = JSON.parse(localStorage.getItem(key));
      return Array.isArray(data)
        ? data
            .filter(
              v =>
                metrics.has(v?.kind) &&
                typeof v.name === "string" &&
                [v.started, v.until, v.totals?.events, v.totals?.total].every(n =>
                  Number.isFinite(n)
                )
            )
            .slice(0, 20)
        : [];
    } catch {
      return [];
    }
  }

  function begin(snapshot, { element, hint }) {
    const key = "dns-insights-history-v1-" + document.body.dataset.apiurl;
    const area = document.querySelector("#dns-history");
    let records = read(key);
    let expanded = area.querySelector("button")?.ariaExpanded === "true";
    const write = () => {
      try {
        if (records.length > 0) {
          localStorage.setItem(key, JSON.stringify(records));
        } else {
          localStorage.removeItem(key);
        }

        return true;
      } catch {
        return false;
      }
    };

    function attach(box, watch, row, pool) {
      const name = row ? serverName(row) : pool ? poolName(pool) : "";
      const kinds = watch === "combined" ? ["errors", "validation"] : [watch];
      const samples = data => kinds.map(kind => sample(data, { kind, name }));
      const initial = samples(snapshot);
      if (initial.includes(undefined)) {
        box.append(hint("Cannot check this server on its own."));
        return;
      }

      for (const entry of initial) {
        if (records.every(r => !same(r, entry))) {
          records.unshift(entry);
        }
      }

      const button = element(
        "button",
        "Verify improvement",
        "btn btn-sm btn-outline-secondary ms-2 mt-1"
      );
      button.type = "button";
      const message = element("div", undefined, "small mt-1");
      message.setAttribute("role", "status");
      button.addEventListener("click", async () => {
        button.disabled = true;
        const spinner = element("span", undefined, "spinner-border spinner-border-sm me-2");
        spinner.setAttribute("aria-hidden", "true");
        message.replaceChildren(spinner, "Saving...");
        try {
          const fresh = await $.getJSON(document.body.dataset.apiurl + "/stats/dns");
          if (!box.isConnected) {
            return;
          }

          const latest = samples(fresh);
          if (latest.includes(undefined)) {
            message.textContent = "The server list changed. Refresh and try again.";
            return;
          }

          records = [...latest, ...records.filter(r => latest.every(item => !same(item, r)))].slice(
            0,
            20
          );
          expanded = true;
          const stored = render(fresh);
          message.textContent = stored
            ? "Saved. Make your change, then refresh."
            : "Allow local storage to save this check.";
        } catch {
          message.textContent = "Could not save. Try again.";
        } finally {
          button.disabled = false;
        }
      });
      box.append(button, message);
    }

    function render(current = snapshot) {
      area.replaceChildren();
      if (records.length === 0) {
        return;
      }

      records = records.slice(0, 20);
      const stored = write();
      const toggle = element("button", "Recommendation history", "btn btn-sm btn-link p-0");
      toggle.type = "button";
      const panel = element("div", undefined, "mt-2");
      panel.id = "dns-past-checks";
      toggle.setAttribute("aria-controls", panel.id);
      panel.hidden = !expanded;
      toggle.setAttribute("aria-expanded", String(expanded));
      toggle.addEventListener("click", () => {
        panel.hidden = !panel.hidden;
        toggle.setAttribute("aria-expanded", String(!panel.hidden));
      });
      panel.append(
        hint(stored ? "Saved in this browser." : "This browser could not save the checks.")
      );
      for (const record of records) {
        const title = metrics.get(record.kind)[0] + (record.name ? " · " + record.name : "");
        const date = new Date(record.until * 1000).toLocaleString();
        panel.append(
          element("strong", title),
          hint(date + " · " + progress(record, sample(current, record)))
        );
      }

      const clear = element("button", "Clear history", "btn btn-sm btn-outline-secondary");
      clear.type = "button";
      clear.addEventListener("click", () => {
        records = [];
        if (write()) {
          area.replaceChildren();
        } else {
          panel.append(hint("Could not clear the history."));
        }
      });
      panel.append(clear);
      area.append(toggle, panel);
      return stored;
    }

    return { attach, render };
  }

  return { begin, progress, sample };
})();
