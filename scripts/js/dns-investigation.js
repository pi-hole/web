/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsFailures:false, dnsDiagnostics:false, dnsTraffic:false, dnsInsights:false, utils:false */
"use strict";

globalThis.dnsInvestigation = (function () {
  const { number, clock, read } = dnsTraffic;
  const { ms, percent } = dnsInsights;
  const key = "dns-insights-comparison-v2-" + document.body.dataset.apiurl;
  const stamp = t => new Date(t * 1000).toLocaleString();
  const rate = (a, b) => (b ? percent(a, b) : "—");

  function logLink(label, filters) {
    const link = document.createElement("a");
    link.textContent = label;
    link.href = document.body.dataset.webhome + "queries?" + new URLSearchParams(filters);
    link.className = "me-3 small";
    return link;
  }

  // Use the entire interval for totals. Only examples are sampled.
  async function measure(range) {
    const result = await $.getJSON(
      document.body.dataset.apiurl + "/stats/dns/impact?" + new URLSearchParams(range)
    );
    if (result.from !== range.from || result.until !== range.until) {
      throw new Error("Unexpected measurement interval");
    }

    return result;
  }

  function coverage(current) {
    if (current.records === 0) {
      return "No Query Log entries for this period.";
    }

    return `Based on ${number(current.records)} Query Log ${current.records === 1 ? "entry" : "entries"}.`;
  }

  function clientShift(before, now) {
    if (before.partial || now.partial) {
      const missing =
        before.partial && now.partial
          ? "both periods"
          : before.partial
            ? "the earlier period"
            : "the current period";
      return `The Query Log is incomplete for ${missing}. Try a shorter period.`;
    }

    if (Math.min(before.count, now.count) < 20) {
      return "Not enough lookups to compare yet.";
    }

    const change = 100 * (now.slow / now.count - before.slow / before.count);
    const volume = Math.max(before.count, now.count) / Math.min(before.count, now.count);
    const mix = Math.abs(now.cached / now.count - before.cached / before.count);
    const advice = volume > 2 || mix > 0.15 ? " Traffic also changed a lot." : "";
    return (
      (Math.abs(change) < 0.1
        ? "Slow lookups stayed the same."
        : `Slow lookups ${change > 0 ? "rose" : "fell"} by ${number(Number(Math.abs(change).toFixed(2)))} percentage points.`) +
      advice
    );
  }

  function responseTime(value) {
    return value === null ? "—" : ms(value);
  }

  function clientRows(a, b) {
    return [
      ["Lookups", a.count, b.count],
      ["Over 100 ms", rate(a.slow, a.count), rate(b.slow, b.count)],
      ["Slowest 5%", responseTime(a.p95), responseTime(b.p95)],
      ["Cache share", rate(a.cached, a.count), rate(b.cached, b.count)],
      ["Cache optimizer", rate(a.optimized, a.count), rate(b.optimized, b.count)],
      ["Failed lookups", a.failed, b.failed],
      ["No reply", a.pending, b.pending],
    ];
  }

  const processRows = (a, b) => {
    const mean = s => (s.replies ? ms(s.ms / s.replies) : "—");
    const share = (label, n, d) => [label, rate(a[n], a[d]), rate(b[n], b[d])];
    return [
      ["Upstream replies", a.replies, b.replies],
      ["Average reply time", mean(a), mean(b)],
      share("Over 100 ms", "slow", "replies"),
      share("DNS errors", "errors", "replies"),
      share("DNSSEC failures", "bogus", "replies"),
      share("No reply", "missing", "forwards"),
      share("Reused connections", "reused", "exchanges"),
      share("Slow background updates", "slowRefreshes", "refreshes"),
    ];
  };

  function compare({ title, hint, table }, before, now) {
    const delta = dnsTraffic.difference(before, now);
    const small = delta && Math.min(before.totals.replies, delta.replies) < 20;
    const remaining = before.until - before.from - (now.until - now.from);
    const elements = [
      title("Changes since the baseline"),
      hint(`Baseline: ${stamp(before.from)} to ${stamp(before.until)}.`),
      table(["Client lookups", "Before", "After"], clientRows(before.clients, now.clients)),
      hint(
        remaining > 0
          ? `Still collecting. Ready at ${stamp(now.until + remaining)}.`
          : clientShift(before.clients, now.clients)
      ),
    ];
    if (!delta) {
      elements.push(hint("Counters were reset. Start a new comparison."));
      return elements;
    }

    elements.push(
      table(["Resolver", "Before", "After"], processRows(before.totals, delta)),
      hint(
        small || remaining > 0
          ? "Not enough upstream replies yet."
          : `Slow upstream replies went from ${rate(before.totals.slow, before.totals.replies)} to ${rate(delta.slow, delta.replies)}.`
      )
    );
    if (now.started >= before.until) {
      elements.push(hint("FTL restarted since the baseline."));
    }

    return elements;
  }

  function incidents({ element, hint }, forwarded, range, rules) {
    const groups = dnsTraffic.incidents(forwarded.rows, range.until);
    if (groups.length === 0) {
      return [hint("No recurring problems found.")];
    }

    const results = [];
    for (const group of groups.slice(0, 3)) {
      const { first, last, interval, kind, count, related, recovery } = group;
      const panel = element("section", undefined, "dns-note");
      const frequency = interval ? ` about every ${dnsTraffic.span(interval)}` : "";
      const when =
        clock(first.time) === clock(last.time)
          ? "at " + clock(first.time)
          : `from ${clock(first.time)} to ${clock(last.time)}`;
      panel.append(
        element("strong", kind + " · " + first.domain + " (" + first.type + ")"),
        element("p", `${number(count)} times from ${first.client.ip}${frequency} ${when}.`, "mb-1"),
        element(
          "p",
          recovery ? `Worked again at ${clock(recovery.time)}.` : "Has not worked again since.",
          "mb-1"
        )
      );
      const route = dnsTraffic.routeFor(first, rules);
      if (route) {
        panel.append(element("p", `Check the local record on ${route[2]}.`, "mb-1"));
      } else if (first.type === "PTR" && first.reply.type === "NXDOMAIN") {
        panel.append(hint("This address has no hostname."));
      } else if (dnsTraffic.failed(first) || !dnsTraffic.completed(first)) {
        panel.append(hint("Check the upstream server at these times."));
      } else {
        panel.append(hint("Check which app on this client keeps asking."));
      }

      if (related.matches) {
        const incomplete = related.keys.filter(q => dnsTraffic.unanswered(q)).length;
        const extra = related.withinTenSeconds >= 3 * count ? " They repeat often." : "";
        panel.append(
          element(
            "p",
            `${number(related.matches)} of ${number(count)} also needed DNSSEC lookups.` +
              (incomplete ? ` ${number(incomplete)} got no reply.` : "") +
              extra,
            "mb-1"
          )
        );
      }

      if (first.dnssec === "BOGUS") {
        const dependencies = dnsTraffic.relatedFailures(related.keys);
        panel.append(
          hint(
            "The first reply failed DNSSEC validation." +
              (dependencies.length > 0 ? " Failed: " + dependencies.join(", ") + "." : "")
          )
        );
      }

      panel.append(
        logLink("View client", { ...range, client_ip: first.client.ip }),
        logLink("View name", { ...range, domain: first.domain, type: first.type })
      );
      if (related.keys.length > 0) {
        panel.append(
          logLink("View DNSSEC lookups", {
            ...range,
            domain: related.keys[0].domain,
            client_ip: "::",
          })
        );
      }

      results.push(panel);
    }

    if (groups.length > 3) {
      results.push(hint(`Showing 3 of ${number(groups.length)}.`));
    }

    return results;
  }

  function timeline({ element, hint }, data, range) {
    const from = data.partial ? Math.floor(data.rows[0].time) : range.from;
    const bins = dnsTraffic.timeline(data.rows, from, range.until);
    const since = data.partial ? [hint(`Only since ${clock(from)}.`)] : [];
    if (bins.length === 0) {
      return [hint("No problems in this period."), ...since];
    }

    const largest = Math.max(...bins.map(b => b.count));
    const peak = bins.find(bin => bin.count === largest);
    const chart = element("div", undefined, "dns-timeline");
    for (const bin of bins) {
      const link = logLink(clock(bin.start) + " - " + clock(bin.end), {
        from: bin.start,
        until: bin.end,
        status: "FORWARDED",
      });
      const track = element("div", undefined, "dns-track");
      const fill = element("div");
      fill.style.width = (100 * bin.count) / largest + "%";
      track.append(fill);
      const counts = [
        [bin.missing, "no reply"],
        [bin.failed, "failed"],
        [bin.slow, "slow"],
        [bin.negative, "not found"],
      ]
        .filter(([n]) => n)
        .map(([n, label]) => number(n) + " " + label);
      chart.append(
        link,
        track,
        element("span", number(bin.count), "fw-semibold text-end"),
        element("div", counts.join(" · "), "small text-body-secondary")
      );
    }

    return [
      hint(
        `Busiest at ${clock(peak.start)} with ${number(largest)} ${largest === 1 ? "problem" : "problems"}.`
      ),
      ...since,
      chart,
    ];
  }

  function clientImpact(ui, data, previous, range) {
    const { element, hint, metrics, title, table, sectionWithTitle } = ui;
    const current = data.clients;
    const prior = previous;
    const parts = [
      title("Client lookup times"),
      hint(coverage(current)),
      hint(clientShift(prior, current)),
    ];
    if (current.count) {
      parts.push(
        metrics([
          ["Within 100 ms", percent(current.count - current.slow, current.count)],
          ["Slow lookups", number(current.slow)],
          ["Cache share", percent(current.cached, current.count)],
          ["Slowest 5%", ms(current.p95)],
        ]),
        element(
          "p",
          current.failed || current.pending
            ? `${number(current.failed)} address lookups failed and ${number(current.pending)} got no reply.`
            : "No failed address lookups.",
          "mt-2 mb-1"
        )
      );
    } else {
      parts.push(
        hint(
          current.records
            ? "No lookups from other devices. The privacy level may hide them."
            : "No client lookups to analyze."
        )
      );
    }

    if (current.count) {
      parts.push(hint("Address lookups from other devices."), ...dnsDiagnostics.paths(ui, current));
    }

    parts.push(
      ...dnsDiagnostics.devices(ui, current, range, { select: data.select, link: logLink }),
      sectionWithTitle(
        "Compared with the period before",
        table(["Client lookups", "Earlier", "Current"], clientRows(prior, current)),
        hint(`${stamp(2 * range.from - range.until)} to ${stamp(range.from)}. ${coverage(prior)}`)
      )
    );
    return parts;
  }

  function extraSignals(ui, snapshot, forwarded) {
    const { hint } = ui;
    const rows = snapshot.upstreams;
    const totals = dnsTraffic.counters(snapshot);
    const parts = [];
    if (totals.refreshes) {
      parts.push(
        hint(
          `Since startup, ${number(totals.slowRefreshes)} of ${number(totals.refreshes)} background updates were slow.`
        )
      );
    }

    const keys = forwarded.rows.filter(q => dnsTraffic.keyQuery(q));
    if (keys.length > 0) {
      const missing = keys.filter(q => dnsTraffic.unanswered(q)).length;
      parts.push(
        hint(
          `Pi-hole made ${number(keys.length)} DNSSEC lookups, ${number(missing)} without a reply.`
        )
      );
    }

    const groups = { IPv4: [], IPv6: [] };
    for (const row of rows) {
      const host = row.endpoint
        .split("://")
        .at(-1)
        .split("@")
        .at(-1)
        .replaceAll(/^\[|\]$/gu, "");
      if (utils.validateIPv4(host)) {
        groups.IPv4.push(row);
      } else if (utils.validateIPv6(host)) {
        groups.IPv6.push(row);
      }
    }

    if (groups.IPv4.length > 0 && groups.IPv6.length > 0) {
      const { sum } = dnsInsights;
      const v4 = sum(groups.IPv4, "replies");
      const v6 = sum(groups.IPv6, "replies");
      const diff = sum(groups.IPv4, "total_ms") / v4 - sum(groups.IPv6, "total_ms") / v6;
      parts.push(
        ui.table(
          ["IP version", "Replies", "Average", "Over 100 ms", "DNS errors"],
          Object.entries(groups).map(([name, group]) => {
            const count = sum(group, "replies");
            return [
              name,
              count,
              count ? ms(sum(group, "total_ms") / count) : "—",
              rate(sum(group, "slow"), count),
              sum(group, "servfail") + sum(group, "refused") + sum(group, "other_error"),
            ];
          })
        ),
        hint(
          "Since startup. " +
            (Math.min(v4, v6) < 20
              ? "Not enough replies to compare."
              : Math.abs(diff) < 1
                ? "IPv4 and IPv6 are equally fast."
                : `${diff > 0 ? "IPv6" : "IPv4"} replies were ${ms(Math.abs(diff))} faster on average.`)
        )
      );
    }

    return parts;
  }

  function baseline() {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      const valid = object =>
        object &&
        typeof object === "object" &&
        Object.values(object).every(n => Number.isFinite(n) || n === null);
      if (
        value &&
        value.clients?.partial === false &&
        valid(
          Object.fromEntries(Object.entries(value.clients).filter(([field]) => field !== "partial"))
        ) &&
        valid(value.totals) &&
        value.clients.count > 0 &&
        Number.isFinite(value.until) &&
        Number.isFinite(value.from) &&
        value.until > value.from &&
        value.until - value.from <= 86_400 &&
        Number.isFinite(value.started)
      ) {
        return value;
      }
    } catch {
      // The browser may disallow storage. Investigations remain available.
    }
  }

  function repeatAdvice(ui, data) {
    const repeats = dnsTraffic.possibleRetries(data.rows);
    if (repeats.length === 0) {
      return [];
    }

    return [
      ui.title("Repeated lookups after fast replies"),
      ui.table(
        ["Device", "Repeated lookups", "Names"],
        repeats.slice(0, 5).map(r => [r.ip, r.count, r.names])
      ),
      ui.hint(
        "These devices asked again within 3 seconds although Pi-hole answered fast. Check the device's Wi-Fi, or its log if it is a DNS server."
      ),
    ];
  }

  async function inspect(ui, range, data, snapshot) {
    const forwarded = await read({ ...range, status: "FORWARDED" });

    let rules;
    try {
      const config = await $.getJSON(document.body.dataset.apiurl + "/config/dns/revServers");
      rules = config.config.dns.revServers ?? [];
    } catch {
      // Configuration access is optional and may be restricted.
    }

    const context = range.client_ip || range.domain ? [] : extraSignals(ui, snapshot, forwarded);
    if (range.domain && range.client_ip) {
      try {
        data.device = await measure({
          from: range.from,
          until: range.until,
          client_ip: range.client_ip,
        });
      } catch {
        // The site result is useful even if the device comparison is unavailable.
      }
    }

    return [
      ...(await dnsDiagnostics.evidence(ui, range, data, logLink)),
      ...ui.waits(data.clients, snapshot),
      ...dnsFailures.validation(ui, data.clients),
      ...dnsFailures.blockedChecks(ui, data.clients),
      ...clientImpact(ui, data, data.prior, range),
      ...repeatAdvice(ui, data),
      ...(await dnsFailures.render(ui, range, data, { rules, link: logLink })),
      ui.title("Recurring problems"),
      ui.hint("Problems that repeat for the same client and name."),
      ...incidents(ui, forwarded, range, rules ?? []),
      ui.sectionWithTitle("Timeline", ...timeline(ui, forwarded, range)),
      ...(context.length > 0 ? [ui.sectionWithTitle("More details", ...context)] : []),
    ];
  }

  function ranges(end, seconds) {
    const until = Math.floor(end);
    const from = until - seconds;
    return { current: { from, until }, previous: { from: from - seconds, until: from } };
  }

  function rangeLabel({ current, previous }) {
    const date = t => new Date(t * 1000);
    const sameDay = date(previous.from).toDateString() === date(current.until).toDateString();
    const dst = date(previous.from).getTimezoneOffset() !== date(current.until).getTimezoneOffset();
    const format = new Intl.DateTimeFormat(undefined, {
      ...(!sameDay && { day: "numeric", month: "short" }),
      hour: "numeric",
      minute: "2-digit",
      ...(dst && { timeZoneName: "shortOffset" }),
    });
    const label = t => format.format(date(t));
    const start = label(previous.from);
    const middle = label(current.from);
    const end = label(current.until);
    return `${middle} - ${end}, compared with ${start} - ${middle}`;
  }

  function mount(ui, initial) {
    const { element } = ui;
    const root = document.querySelector("#dns-investigate");
    const toolbar = element("div", undefined, "d-flex align-items-center gap-2 flex-wrap");
    const period = element("select", undefined, "form-select form-select-sm w-auto mw-100");
    period.setAttribute("aria-label", "Analysis period");
    for (const minutes of [5, 15, 30, 60, 120, 240, 720]) {
      const label =
        minutes < 60
          ? `Last ${minutes} minutes`
          : minutes === 60
            ? "Last hour"
            : `Last ${minutes / 60} hours`;
      period.add(new Option(label, String(60 * minutes)));
    }

    const previousPeriod = root.querySelector("select")?.value;
    period.value = previousPeriod || "3600";

    const preview = element("div", undefined, "small text-body-secondary mt-2");
    preview.id = "dns-ranges";
    period.setAttribute("aria-describedby", preview.id);
    const loaded = performance.now();
    const updatePreview = (end = initial.now + (performance.now() - loaded) / 1000) => {
      preview.textContent = rangeLabel(ranges(end, Number(period.value)));
    };

    updatePreview();
    period.addEventListener("focus", () => {
      if (output.hidden) {
        updatePreview();
      }
    });
    period.addEventListener("change", () => {
      updatePreview();
      output.hidden = true;
      status.textContent = "";
    });
    const status = element("div", undefined, "small text-body-secondary mt-2");
    status.setAttribute("role", "status");
    const results = element("div");
    const output = element("section", undefined, "dns-investigation");
    output.hidden = true;
    const summary = element("div", undefined, "small text-body-secondary mt-1");
    const saved = baseline();
    const button = (label, action, style = "btn-outline-secondary") => {
      const control = element("button", label, "btn btn-sm " + style);
      control.type = "button";
      control.addEventListener("click", action);
      return control;
    };

    const bar = element(
      "div",
      undefined,
      "d-flex justify-content-between align-items-center flex-wrap gap-2"
    );
    const rangeText = element("span", undefined, "small text-body-secondary");
    bar.append(
      rangeText,
      button(
        "Close",
        () => {
          output.hidden = true;
          results.replaceChildren();
        },
        "btn-link"
      )
    );
    output.append(bar, results);
    toolbar.append(
      period,
      button("Analyze", () => run("inspect"), "btn-primary")
    );
    if (saved) {
      toolbar.append(
        button("Compare now", () => run("compare")),
        button(
          "Clear baseline",
          () => {
            try {
              localStorage.removeItem(key);
              mount(ui, initial);
            } catch {
              status.textContent = "Could not clear the baseline.";
            }
          },
          "btn-link"
        )
      );
      summary.textContent = "Baseline saved " + stamp(saved.until) + ".";
    } else {
      toolbar.append(button("Start comparison", () => run("save")));
      summary.textContent = "Save a baseline before you change something.";
    }

    const filter = dnsDiagnostics.controls(element, changed);
    const live = dnsDiagnostics.liveWatch(
      ui,
      filter.filters,
      logLink,
      () => initial.now + (performance.now() - loaded) / 1000
    );
    function changed() {
      live.stop();
      output.hidden = true;
      status.textContent = "";
      const scoped = Boolean(filter.client.value.trim() || filter.domain.value.trim());
      for (const control of [...toolbar.children].slice(2)) {
        control.hidden = scoped;
      }

      summary.hidden = scoped;
    }

    function select(ip) {
      filter.client.value = ip;
      filter.panel.open = true;
      changed();
      run("inspect");
    }

    const inputs = root.querySelectorAll(":scope .dns-scope input");
    filter.client.value = inputs[0]?.value ?? "";
    filter.domain.value = inputs[1]?.value ?? "";
    filter.panel.open = Boolean(filter.client.value || filter.domain.value);
    filter.panel.addEventListener("keydown", event => {
      if (!(event.key === "Enter" && event.target.tagName === "INPUT") || period.disabled) {
        return;
      }

      event.preventDefault();
      run("inspect");
    });
    changed();

    root.replaceChildren(toolbar, preview, summary, filter.panel, live.panel, status, output);

    function save(current, snapshot) {
      if (current.clients.partial) {
        status.textContent = "Not enough history. Try a shorter period.";
        return;
      }

      if (!current.clients.count) {
        status.textContent = "Nothing to save yet. Try a longer period.";
        return;
      }

      if (!root.contains(toolbar)) {
        return;
      }

      try {
        localStorage.setItem(key, JSON.stringify(current));
        mount(ui, snapshot);
      } catch {
        status.textContent = "Allow local storage to save a baseline.";
      }
    }

    async function run(mode) {
      output.hidden = true;
      const scope = filter.filters();
      if (!scope || period.disabled) {
        return;
      }

      const inspectClients = mode === "inspect";
      const controls = [...toolbar.children, filter.client, filter.domain, filter.reset];
      for (const control of controls) {
        control.disabled = true;
      }

      const spinner = element("span", undefined, "spinner-border spinner-border-sm me-2");
      spinner.setAttribute("aria-hidden", "true");
      status.replaceChildren(spinner, "Reading the Query Log...");
      output.setAttribute("aria-busy", "true");
      try {
        const snapshot = await $.getJSON(document.body.dataset.apiurl + "/stats/dns");
        const periods = ranges(snapshot.now, Number(period.value));
        const { until } = periods.current;
        updatePreview(snapshot.now);
        const started = Math.floor(snapshot.now - snapshot.uptime);
        const from =
          mode === "compare"
            ? Math.max(saved.until, until - (saved.until - saved.from))
            : periods.current.from;
        if (from >= until) {
          status.textContent = "No new data yet. Try again later.";
          return;
        }

        const range = { from, until, ...scope };
        const prior = inspectClients ? await measure({ ...periods.previous, ...scope }) : undefined;
        const data = inspectClients ? await read(range) : undefined;
        const clients = await measure(
          inspectClients ? { ...range, clients: true, validation: true, incidents: true } : range
        );
        if (inspectClients) {
          if (!Array.isArray(clients.clients)) {
            throw new TypeError("Missing client totals");
          }

          filter.addClients(clients.clients);
        }

        const current = {
          ...range,
          started,
          clients,
          totals: dnsTraffic.counters(snapshot),
        };
        if (mode === "save") {
          save(current, snapshot);
          return;
        }

        const parts =
          mode === "compare"
            ? compare(ui, saved, current)
            : await inspect(ui, range, { ...data, clients, prior, select }, snapshot);
        rangeText.textContent = stamp(from) + " - " + stamp(until);
        results.replaceChildren(...parts);
        status.textContent = "";
        output.hidden = false;
        output.tabIndex = -1;
        output.focus({ preventScroll: true });
      } catch {
        status.textContent = "Could not analyze this period.";
      } finally {
        output.setAttribute("aria-busy", "false");
        spinner.remove();
        for (const control of controls) {
          control.disabled = false;
        }
      }
    }
  }

  return { mount, ranges, rangeLabel };
})();
