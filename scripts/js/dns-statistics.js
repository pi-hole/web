/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsInvestigation:false, bootstrap:false, dnsUi:false, dnsFailures:false, apiFailure:false, dnsInsights:false, dnsHistory:false */

"use strict";

$(() => {
  const server = document.querySelector("#dns-server");
  const refresh = document.querySelector("#dns-refresh");
  const error = document.querySelector("#dns-error");
  let snapshot;
  let unusedServers = 0;
  let tracking;
  const endpoint = row => dnsInsights.serverName(row, snapshot.upstreams);
  const {
    number,
    sum,
    total,
    percent,
    ms,
    mean,
    failures,
    repeated,
    dnsWarning,
    validationWarning,
    slowWarning,
    socketWarning,
    serverLocation,
    pressure,
    unansweredWarning,
    refreshError,
    refreshAdvice,
    poolName,
    pooled,
    setup,
    lowReuse,
    transportProblem,
    reuseAdvice,
  } = dnsInsights;

  const age = timestamp => dnsInsights.age(timestamp, snapshot.now);
  const chainAdvice = row =>
    ["network", "device"].includes(serverLocation(row))
      ? " If it is another Pi-hole, turn off its cache optimizer."
      : "";

  const percentile = n => `At most ${100 - n}% of replies were slower.`;
  const help = {
    "Upstream replies": "Replies Pi-hole used, including cache updates.",
    "Timed lookups": "Client lookups with both times.",
    "First reply": "Average time to the first reply.",
    "After first reply": "Average time to finish after it.",
    "To answer": "Average time to the answer.",
    "Switched server": "Answer verified from another server.",
    Mean: "Average reply time. A few slow replies raise it.",
    Median: "Half of the replies were faster than this.",
    "Slowest 10%": percentile(90),
    "Slowest 5%": percentile(95),
    "Slowest 1%": percentile(99),
    Max: "The slowest reply.",
    "Over 100 ms": "Share of replies slower than 100 ms.",
    "Last reply": "Time since the latest reply.",
    "Last duration": "How long the latest reply took.",
    Replies: "Answers from this server, including cache updates.",
    Sends: "Requests sent, including retries.",
    "DNS errors": "Error replies, not counting NXDOMAIN.",
    SERVFAIL: "The server could not complete the lookup.",
    Refused: "The server declined the request.",
    "Other errors": "Other error replies.",
    NXDOMAIN: "The name does not exist. Often normal.",
    Retries: "Extra attempts to complete a lookup.",
    "Socket errors": "Network errors while talking to the server.",
    Truncated: "The reply was too large and came back incomplete.",
    "Upstream expiry": "The server answered from its own expired cache.",
    "Checks stopped": "DNSSEC checks that did not finish.",
    "Upstream SERVFAIL": "DNSSEC failures caused by a server error.",
    "DNSSEC failures": "Answers Pi-hole could not verify.",
    "Share of replies": "Share of replies that failed DNSSEC.",
    "Error streak": "Errors in a row from this server.",
    Recoveries: "How often a good reply ended an error streak.",
    "Last good reply": "Time since the last good answer.",
    "Cache share": "Lookups answered from the cache.",
    "Ordinary cache": "Lookups answered from a record that was still valid.",
    "Cache optimizer": "Answered right away while Pi-hole fetched an update.",
    "Early evictions": "Valid records removed to make room.",
    "Share ≤ 30 s": "Share of replies with 30 s or less left.",
    "Positive TTL": "Replies that can be cached for a while.",
    "Zero TTL": "The reply cannot be cached.",
    "Expiry signal": "The server marked its answer as expired.",
    "DS failures": "Pi-hole could not verify a zone's link to its parent.",
    "DNSKEY failures": "Pi-hole could not verify a zone's keys.",
    "Reuse rate": "Share of exchanges on an already open connection.",
    "Mean setup": "Average time to open a new encrypted connection.",
    "Setup failures": "Connection attempts that failed.",
    "Failed reuse": "An open connection had stopped working.",
    "Resumption rate": "Share of new connections with a shorter handshake.",
    Fallback: "A saved session was declined, so a full handshake followed.",
  };

  const ui = dnsUi(queryActions, (box, kind, row) => tracking.attach(box, kind, row), help);
  const {
    sectionWithTitle,
    element,
    title,
    hint,
    note,
    metrics,
    check,
    insight,
    table,
    waits,
    networkLinks,
  } = ui;

  // One text-only tooltip for the current label, including labels on narrow screens.
  let tooltip;
  function hideHelp() {
    tooltip?.hide();
    tooltip?.dispose();
    tooltip = undefined;
  }

  const root = document.querySelector("#dns-stats");
  document.addEventListener("pointerdown", hideHelp);
  for (const event of ["mouseover", "focusin", "click"]) {
    root.addEventListener(event, e => {
      const button = e.target.closest(".dns-help");
      if (!button) {
        return;
      }

      hideHelp();
      tooltip = new bootstrap.Tooltip(button, {
        title: button.dataset.help,
        trigger: "manual",
        animation: false,
        container: "body",
      });
      tooltip.show();
    });
  }

  // A focused label keeps its tooltip until focus moves or Escape is pressed.
  root.addEventListener("mouseout", e => {
    if (e.target.matches(".dns-help") && e.target !== document.activeElement) {
      hideHelp();
    }
  });
  root.addEventListener("focusout", e => {
    if (e.target.matches(".dns-help")) {
      hideHelp();
    }
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      hideHelp();
    }
  });

  // Only compare cumulative counters from the same resolver process.
  // Never subtract rolling history or the resettable cache counters.
  let previous;
  function changeSinceRefresh(row, values, messages, describe) {
    if (!previous) {
      return "";
    }

    const encrypted = Boolean(row.transport);
    const rows = encrypted ? previous.encryption : previous.upstreams;
    const matches = rows.filter(item =>
      encrypted
        ? item.host === row.host &&
          item.port === row.port &&
          item.name === row.name &&
          item.transport === row.transport
        : item.endpoint === row.endpoint && item.port === row.port
    );
    if (matches.length !== 1) {
      return "";
    }

    const [before] = matches;
    const delta = values(row) - values(before);
    const count = messages(row) - messages(before);
    if (delta < 0 || count < 0 || delta > count) {
      return "";
    }

    if (!count) {
      return " Nothing new since refresh.";
    }

    if (describe) {
      return describe(delta, count);
    }

    if (count === 1) {
      return delta ? " Also in the latest result." : " The latest result was fine.";
    }

    return ` ${number(delta)} of ${number(count)} new since refresh.`;
  }

  function bars(labels, values) {
    const chart = element("div", undefined, "dns-bars");
    const count = total(values);
    for (const [i, label] of labels.entries()) {
      const track = element("div", undefined, "dns-track");
      const fill = element("div");
      fill.style.width = count ? (100 * values[i]) / count + "%" : "0";
      track.append(fill);
      chart.append(
        element("span", label),
        track,
        element("span", number(values[i]) + " · " + percent(values[i], count), "text-end")
      );
    }

    return chart;
  }

  function histogram(rows, key) {
    return Array.from({ length: snapshot[key + "_limits"].length + 1 }, (_, i) =>
      rows.reduce((n, row) => n + row[key][i], 0)
    );
  }

  // Combine bucket counts before taking quantiles, never average percentiles.
  function quantile(bins, fraction, max) {
    let rank = Math.ceil(total(bins) * fraction);
    if (!rank) {
      return "—";
    }

    const index = bins.findIndex(count => {
      rank -= count;
      return rank <= 0;
    });
    const limit = snapshot.latency_limits[index] ?? max;
    return "≤ " + ms(Math.ceil(Math.min(limit, max) * 100) / 100);
  }

  function hours(rows) {
    const chart = element("div", undefined, "dns-hours");
    const detail = hint("");
    detail.setAttribute("aria-live", "polite");
    const entries = rows.flatMap(row => row.history);
    const current = Math.floor(snapshot.now / 3600);
    const points = Array.from({ length: 24 }, (_, i) => {
      const timestamp = (current - 23 + i) * 3600;
      const matches = entries.filter(item => item.timestamp === timestamp);
      const count = sum(matches, "replies");
      return {
        time: new Date(timestamp * 1000),
        count,
        value: count ? sum(matches, "total_ms") / count : 0,
      };
    });
    const peak = Math.max(0.04, ...points.map(point => point.value));
    // Four intervals starting at zero, with readable tick values.
    const unit = 10 ** Math.floor(Math.log10(peak / 4));
    const step = unit * [1, 2, 2.5, 5, 10].find(factor => 4 * unit * factor >= peak);
    const scale = element("div", undefined, "dns-scale");
    for (let i = 4; i >= 0; i--) {
      scale.append(element("span", number(i * step) + " ms"));
    }

    const clock = time => time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    for (const point of points) {
      const button = element("button");
      button.type = "button";
      const label =
        clock(point.time) +
        " · " +
        (point.count
          ? ms(point.value) +
            " · " +
            number(point.count) +
            (point.count === 1 ? " reply" : " replies")
          : "No samples");
      button.setAttribute("aria-label", label);
      button.disabled = !point.count;
      if (point.count) {
        const column = element("span");
        column.style.height = (100 * point.value) / (4 * step) + "%";
        detail.textContent = label;
        button.append(column);
        const show = () => {
          detail.textContent = label;
        };

        button.addEventListener("focus", show);
        button.addEventListener("mouseenter", show);
        button.addEventListener("click", show);
      }

      chart.append(button);
    }

    const axis = element("div", undefined, "dns-hour-labels");
    for (const i of [0, 6, 12, 18, 23]) {
      const label = element("span", i === 23 ? "Now" : clock(points[i].time));
      label.style.gridColumn = String(i + 1);
      axis.append(label);
    }

    const plot = element("div", undefined, "dns-plot small text-body-secondary");
    plot.append(scale, chart, axis);
    const wrap = element("div", undefined, "col-lg-6");
    wrap.append(title("Hourly mean · last 24 hours"), plot, detail);
    return wrap;
  }

  function distributions(rows, bins) {
    const charts = element("div", undefined, "row gx-5");
    const distribution = element("div", undefined, "col-lg-6");
    const limits = [1, 10, 25, 50, 100, 500];
    const counts = Array.from({ length: limits.length + 1 }, () => 0);
    for (const [i, count] of bins.entries()) {
      const index = limits.findIndex(limit => limit >= snapshot.latency_limits[i]);
      counts[index === -1 ? limits.length : index] += count;
    }

    distribution.append(
      title("Reply times"),
      bars(
        ["≤ 1 ms", "1–10 ms", "10–25 ms", "25–50 ms", "50–100 ms", "100–500 ms", "> 500 ms"],
        counts
      )
    );
    charts.append(distribution, hours(rows));
    return charts;
  }

  // With all-servers, a server only wins the race when the others are slower still.
  const rarelyUsed = row => snapshot.all_servers && row.sent >= 20 && row.replies < row.sent * 0.05;

  function slowFinding(row) {
    const value = percent(row.slow, row.replies);
    if (!slowWarning(row)) {
      return value;
    }

    if (rarelyUsed(row)) {
      return check(value, "info", "Rarely used. Another server usually answers first.");
    }

    const timing = `${number(row.slow)} of ${number(row.replies)} replies were slow, the slowest took ${ms(row.max_ms)}. `;
    if (row.slow === row.refresh_slow) {
      return check(value, "info", timing + "All were cache updates. Clients were not affected.");
    }

    const recent = changeSinceRefresh(
      row,
      item => item.slow,
      item => item.replies,
      (slow, replies) =>
        ` Slow since refresh: ${number(slow)} of ${number(replies)} new ${replies === 1 ? "reply" : "replies"}.`
    );
    const advice = dnsInsights.delayAdvice(row, snapshot.all_servers);
    return check(value, "warning", timing + advice + recent, { watch: ["slow", row] });
  }

  // One bounded request per filter and snapshot, only after an explicit click.
  // Keep the summary, never the individual query records.
  const correlations = new Map();

  async function summarizeMatches(params) {
    const filters = new URLSearchParams(params);
    const until = Math.floor(snapshot.now);
    filters.set("until", until);
    filters.set("from", Math.min(until - 1, Math.max(until - 86_400, Number(filters.get("from")))));
    const data = await $.getJSON(document.body.dataset.apiurl + "/stats/dns/findings?" + filters);
    return dnsInsights.correlate(data, params);
  }

  function queryActions(params, all = false) {
    const subject = params.get("reply") ?? "DNSSEC failures";
    const scope = params.has("upstream") || all ? "" : " (all servers)";
    const actions = element("div", undefined, "mt-2");
    const button = element(
      "button",
      "Analyze " + subject + scope,
      "btn btn-link btn-sm p-0 text-reset"
    );
    button.type = "button";
    button.setAttribute("aria-label", "Analyze " + subject + scope + " in the Query Log");
    const link = element("a", "Query Log", "ms-3 small text-reset text-nowrap");
    link.setAttribute("aria-label", "Query Log · " + subject + scope);
    link.href = document.body.dataset.webhome + "queries?" + params;
    const result = element("div", undefined, "small mt-1");
    result.setAttribute("role", "status");
    button.addEventListener("click", async () => {
      button.disabled = true;
      result.textContent = "Checking the Query Log...";
      const key = params.toString();
      if (!correlations.has(key)) {
        correlations.set(key, summarizeMatches(params));
      }

      const request = correlations.get(key);
      try {
        result.textContent = await request;
        button.remove();
        link.classList.remove("ms-3");
      } catch {
        if (correlations.get(key) === request) {
          correlations.delete(key);
        }

        result.textContent = "Could not read the Query Log. Try again.";
        button.disabled = false;
      }
    });
    actions.append(button, link, result);
    return actions;
  }

  // Small samples are worth investigating even when no warning is warranted.
  function queryChecks(area, rows) {
    const filters = dnsInsights.queryFilters(rows);
    if (filters.length > 0) {
      const row = server.value ? rows[0] : undefined;
      area.append(
        sectionWithTitle(
          "Analyze Query Log",
          hint("Checks matches from the last 24 hours." + (row ? "" : " Includes all servers.")),
          ...filters.map(filter =>
            queryActions(dnsInsights.queryFilter(snapshot, row, filter), !row)
          )
        )
      );
    }
  }

  function dnsErrors(row) {
    const bad = failures(row);
    if (dnsWarning(row) && !row.abandoned && row.refresh_errors === bad) {
      return check(bad, "info", "Only cache updates failed. Clients were not affected.");
    }

    return check(
      bad,
      dnsWarning(row) && "warning",
      dnsInsights.dnsErrorAdvice(row) + changeSinceRefresh(row, failures, item => item.replies),
      {
        filter: dnsInsights.queryFilter(snapshot, row, dnsInsights.errorFilter(row)),
        watch: ["errors", row],
      }
    );
  }

  function validationFailures(row) {
    const updates = row.refresh_bogus === row.bogus;
    const text = updates
      ? "Unverified cache updates were dropped. Clients were not affected."
      : row.upstream_servfail
        ? `${number(row.upstream_servfail)} of ${number(row.bogus)} failures were server errors, not bad signatures. Check the server's log.`
        : `${number(row.bogus)} of ${number(row.replies)} replies failed DNSSEC. ` +
          (row.servfail ? "Some may also be SERVFAIL. " : "") +
          "Analyze them below.";
    return check(
      row.bogus,
      row.bogus >= 3 && (validationWarning(row) && !updates ? "warning" : "info"),
      text +
        changeSinceRefresh(
          row,
          item => item.bogus,
          item => item.replies
        ),
      {
        filter: updates ? undefined : dnsInsights.queryFilter(snapshot, row, "dnssec=BOGUS"),
        watch: ["validation", row],
      }
    );
  }

  function replyCount(row) {
    if (row.sent < 20 || row.replies >= row.sent * 0.1 || socketWarning(row)) {
      return row.replies;
    }

    return check(
      row.replies,
      "info",
      `Used ${number(row.replies)} of ${number(row.sent)} sends. ` +
        dnsInsights.parallelResult(row, snapshot)
    );
  }

  function healthyReplies(rows, replies) {
    return (
      replies >= 20 &&
      snapshot.now - Math.max(...rows.map(row => row.last_at)) <= 3600 &&
      !unansweredWarning(snapshot.resolver) &&
      sum(rows, "slow") < replies * 0.05 &&
      rows.every(
        row =>
          (!slowWarning(row) || rarelyUsed(row)) &&
          !failures(row) &&
          !row.bogus &&
          !row.abandoned &&
          !row.connection_errors
      )
    );
  }

  function retention() {
    const saved = snapshot.insights;
    const label = document.querySelector("#dns-retention");
    label.hidden = false;
    if (!saved.configured) {
      label.textContent = saved.partial
        ? "History is off, but saved history could not be deleted."
        : "History is off. Turn on database.insightsHistory to keep it.";
    } else if (saved.partial) {
      label.textContent = "Some hourly data is missing.";
    } else if (!saved.enabled) {
      label.textContent = "Hourly history is off, so these figures reset when FTL restarts.";
    } else {
      label.textContent =
        (saved.restored
          ? "Includes hourly data from before the last FTL restart."
          : "Hourly data is kept when FTL restarts.") + " Live counters start over.";
    }
  }

  const period = () => {
    const span = snapshot.insights.hours;
    return span === 1 ? "this hour" : `up to ${number(span)} hours`;
  };

  function upstreamHistory(area, rows) {
    const saved = snapshot.insights;
    if (!saved.restored) {
      return false;
    }

    // Private DoH paths are omitted. Do not mix indistinguishable pools
    // into the filtered view of a single upstream.
    const history = saved.upstreams.filter(
      row =>
        !server.value ||
        rows.some(
          item =>
            item.endpoint === row.endpoint &&
            item.port === row.port &&
            endpoint(item) === row.endpoint + "#" + row.port
        )
    );
    if (history.length === 0) {
      return false;
    }

    area.append(
      title("Hourly summary · " + period()),
      table(
        [
          "Server",
          "Replies",
          "Mean",
          "Slowest 5%",
          "Max",
          "Over 100 ms",
          "DNS errors",
          "DNSSEC failures",
        ],
        history.map(row => [
          row.endpoint + "#" + row.port,
          row.replies,
          mean(row),
          quantile(row.latency, 0.95, row.max_ms),
          ms(row.max_ms),
          percent(row.slow, row.replies),
          row.errors,
          row.bogus,
        ])
      ),
      distributions(history, histogram(history, "latency")),
      hint("Includes the current hour.")
    );
    return true;
  }

  let latestWaits;
  function showWaits(area, rows) {
    const current = snapshot;
    const until = Math.floor(current.now);
    const seconds = Math.min(86_400, current.recent.window);
    if (!seconds) {
      return;
    }

    const panel = element("section");
    const selected = server.value ? rows[0] : undefined;
    area.append(panel);
    // Reuse the aggregate for the server selector. Never fetch client details
    // or individual queries on the overview.
    const params = new URLSearchParams({ from: until - seconds, until, incidents: true });
    latestWaits ??= $.getJSON(document.body.dataset.apiurl + "/stats/dns/impact?" + params);
    latestWaits
      .done(data => {
        if (current !== snapshot || !panel.isConnected) {
          return;
        }

        const parts = waits(data, current, selected);
        if (parts.length > 0) {
          area.querySelector(".dns-success")?.remove();
          panel.append(...parts);
        }
      })
      .fail(() => {
        panel.append(hint("Long waits could not be checked. Refresh to try again."));
      });
  }

  function latencyMetrics(area, rows, replies) {
    if (!replies) {
      return;
    }

    const bins = histogram(rows, "latency");
    const max = Math.max(...rows.map(row => row.max_ms));
    const p95 = quantile(bins, 0.95, max);
    area.append(
      metrics([
        ["Upstream replies", number(replies)],
        ["Mean", ms(sum(rows, "total_ms") / replies)],
        ["Median", quantile(bins, 0.5, max)],
        ["Slowest 5%", p95],
      ])
    );
    return p95;
  }

  function latency() {
    const area = document.querySelector("#dns-latency");
    const rows = snapshot.upstreams.filter(row => !server.value || endpoint(row) === server.value);
    const replies = sum(rows, "replies");
    hideHelp();
    area.replaceChildren();
    if (unusedServers) {
      area.append(
        hint(
          unusedServers === 1
            ? "1 unused server hidden."
            : `${unusedServers} unused servers hidden.`
        )
      );
    }

    if (rows.length === 0) {
      area.append(note("No upstream replies since FTL started."));
      upstreamHistory(area, rows);
      showWaits(area, rows);
      return;
    }

    const p95 = latencyMetrics(area, rows, replies);

    function topic(heading, columns, optional = []) {
      const visible = Object.entries(columns);
      area.append(
        title(heading),
        table(
          ["Server", ...visible.map(([label]) => label)],
          rows.map(row => [endpoint(row), ...visible.map(([, value]) => value(row))]),
          optional
        )
      );
    }

    topic("Response times since startup", {
      Mean: mean,
      Median: row => quantile(row.latency, 0.5, row.max_ms),
      "Slowest 10%": row => quantile(row.latency, 0.9, row.max_ms),
      "Slowest 5%": row => quantile(row.latency, 0.95, row.max_ms),
      "Slowest 1%": row => quantile(row.latency, 0.99, row.max_ms),
      Max: row => ms(row.replies ? row.max_ms : undefined),
      "Over 100 ms": slowFinding,
    });
    if (!replies) {
      area.append(hint("No timed replies yet. Check Network traffic below."));
    } else if (replies < 20) {
      area.append(hint(`Only ${number(replies)} replies so far. Check again later.`));
    }

    if (snapshot.all_servers) {
      area.append(hint("Only the reply Pi-hole uses is timed."));
    }

    if (replies) {
      area.append(hint(`95% of replies took ${p95}. Times include retries.`));
    }

    ui.resultTimes(area, rows, topic);
    if (replies && !snapshot.insights?.restored) {
      area.append(distributions(rows, histogram(rows, "latency")));
    }

    area.append(...dnsUi().upstreamAttempts(snapshot.attempts, server.value ? rows[0] : undefined));
    topic("Replies", {
      Replies: replyCount,
      "DNS errors": dnsErrors,
      NXDOMAIN: row =>
        check(
          row.nxdomain,
          repeated(row.nxdomain, row.replies, 0.5) && "info",
          "Normal for typos. Check local records if a local name is missing.",
          {
            filter:
              row.nxdomain > row.refresh_nxdomain
                ? dnsInsights.queryFilter(snapshot, row, "reply=NXDOMAIN")
                : undefined,
          }
        ),
      SERVFAIL: row => row.servfail,
      Refused: row => row.refused,
      "Other errors": row => row.other_error,
    });
    topic("Network traffic", {
      Sends: row => row.sent,
      Retries: row =>
        check(
          row.retries,
          repeated(row.retries, row.sent, 0.05) && "info",
          `${number(row.retries)} retries in ${number(row.sent)} sends. Check the network if lookups are slow.`
        ),
      "Socket errors": row =>
        check(
          row.connection_errors,
          row.connection_errors >= 3 && (socketWarning(row) ? "warning" : "info"),
          `${number(row.connection_errors)} socket errors in ${number(row.sent)} sends.` +
            (socketWarning(row)
              ? " Check the server address and port."
              : " Check the connection if this continues."),
          { watch: ["socket", row] }
        ),
      "Upstream expiry": row =>
        check(
          row.stale,
          repeated(row.stale, row.replies) && "info",
          "The upstream answered from its own expired cache." + chainAdvice(row)
        ),
      Truncated: row =>
        check(
          row.truncated,
          repeated(row.truncated, row.replies, 0.05) && "info",
          "Replies were too large. Check that the firewall allows DNS over TCP."
        ),
    });
    topic(
      "DNSSEC",
      {
        Replies: row => row.replies,
        "DNSSEC failures": validationFailures,
        ...ui.validationOutcomes(rows),
        "Upstream SERVFAIL": row => row.upstream_servfail ?? 0,
        "Share of replies": row => percent(row.bogus, row.replies),
      },
      ["Switched server", "Checks stopped", "Upstream SERVFAIL"]
    );

    if (healthyReplies(rows, replies)) {
      area.prepend(
        insight(
          snapshot.all_servers
            ? "The replies Pi-hole used were fast"
            : "Upstream replies look good",
          `${percent(replies - sum(rows, "slow"), replies)} of replies took under 100 ms. Average ${ms(sum(rows, "total_ms") / replies)}.`,
          "success"
        )
      );
    }

    showWaits(area, rows);
    topic("Recovery", {
      "Last reply": row => age(row.last_at),
      "Last duration": row => ms(row.replies ? row.last_ms : undefined),
      "Error streak": row => row.consecutive,
      Recoveries: row => row.recoveries,
      "Last good reply": row => age(row.last_success),
    });
    area.append(hint("A good reply ends an error streak."));
    const ended = sum(rows, "recoveries");
    if (ended && !sum(rows, "consecutive")) {
      area.append(
        hint(
          ended === 1
            ? "One error streak has ended. None is active."
            : `${number(ended)} error streaks have ended. None is active.`
        )
      );
    }

    queryChecks(area, rows);
    if (snapshot.insights.restored && !upstreamHistory(area, rows) && replies) {
      area.append(distributions(rows, histogram(rows, "latency")));
    }
  }

  function upstreams() {
    const chosen = server.value;
    const rows = snapshot.upstreams;
    server.replaceChildren(new Option("All upstreams", ""));
    for (const row of rows) {
      server.add(new Option(endpoint(row), endpoint(row)));
    }

    server.value = rows.some(row => endpoint(row) === chosen) ? chosen : "";
    server.disabled = rows.length < 2;
    latency();
  }

  function cacheShare() {
    const { cached, optimized, forwarded, window: seconds } = snapshot.recent;
    const considered = cached + forwarded;
    const section = element("section");
    section.append(title("Cache hits"));
    if (!considered || !seconds) {
      section.append(hint(seconds ? "No recent lookups yet." : "Query history is off."));
      return section;
    }

    section.append(
      metrics([
        ["Cache share", percent(cached, considered)],
        ["Ordinary cache", number(cached - optimized)],
        ["Cache optimizer", number(optimized)],
        ["Forwarded", number(forwarded)],
      ]),
      hint(
        `${number(cached)} of ${number(considered)} lookups in the last ${number(seconds / 3600)} hours came from the cache.`
      )
    );
    if (optimized) {
      section.append(hint(`The cache optimizer answered ${percent(optimized, cached)} of these.`));
    }

    return section;
  }

  function refreshRow(row) {
    const count = row.refresh_replies;
    const explain = refreshError(row);
    const short = percent(row.refresh_short, row.refresh_positive);
    return [
      endpoint(row),
      count,
      row.refresh_positive,
      short,
      check(
        row.refresh_zero,
        repeated(row.refresh_zero, count, 0.1) && "info",
        `${number(row.refresh_zero)} of ${number(count)} updates cannot be cached.`
      ),
      check(
        row.refresh_expired,
        repeated(row.refresh_expired, count) && "info",
        `${number(row.refresh_expired)} of ${number(count)} updates were expired answers from the upstream.` +
          chainAdvice(row)
      ),
      check(
        row.refresh_errors,
        explain && row.refresh_errors && "info",
        `${number(row.refresh_errors)} of ${number(count)} updates failed. ` +
          refreshAdvice(row) +
          changeSinceRefresh(
            row,
            item => item.refresh_errors,
            item => item.refresh_replies
          )
      ),
      check(
        row.refresh_bogus,
        explain && row.refresh_bogus && "info",
        `${number(row.refresh_bogus)} of ${number(count)} updates failed DNSSEC. Clients were not affected.` +
          changeSinceRefresh(
            row,
            item => item.refresh_bogus,
            item => item.refresh_replies
          )
      ),
    ];
  }

  function optimizer(rows, resolver) {
    const section = element("section");
    section.append(title("Cache optimizer since startup"));
    if (!resolver.cache_size || resolver.optimizer < 0) {
      section.append(hint("The cache optimizer is off."));
      return section;
    }

    const replies = sum(rows, "refresh_replies");
    const sends = sum(rows, "refresh_sent");
    const slow = sum(rows, "refresh_slow");
    const positive = sum(rows, "refresh_positive");
    const negative = sum(rows, "refresh_nxdomain");
    const time =
      resolver.optimizer === 0
        ? "without an age limit"
        : `for up to ${number(resolver.optimizer)} seconds`;
    section.append(
      hint(`Pi-hole answers from expired records ${time} and updates them in the background.`)
    );
    if (!replies) {
      section.append(
        hint(sends ? `${number(sends)} updates sent, no replies yet.` : "No updates sent yet.")
      );
      return section;
    }

    const detail = slow
      ? `${number(slow)} of ${number(replies)} were slow, without affecting clients.`
      : `All ${number(replies)} arrived within 100 ms.`;
    section.append(
      element(
        "p",
        replies === 1
          ? `The update took ${ms(sum(rows, "refresh_ms"))}.`
          : `Updates averaged ${ms(sum(rows, "refresh_ms") / replies)}. ${detail}`
      )
    );
    if (negative) {
      section.append(hint(`${number(negative)} said the name does not exist.`));
    }

    section.append(
      table(
        [
          "Server",
          "Replies",
          "Positive TTL",
          "≤ 30 s",
          "Zero TTL",
          "Expiry signal",
          "DNS errors",
          "DNSSEC failures",
        ],
        rows.filter(row => row.refresh_replies).map(row => refreshRow(row)),
        ["Zero TTL", "Expiry signal", "DNS errors", "DNSSEC failures"]
      )
    );
    if (positive) {
      section.append(
        hint(
          `${number(positive)} of ${number(replies)} updates can be cached.` +
            (sum(rows, "refresh_expired")
              ? " Expiry signal: the upstream sent an expired record."
              : "")
        )
      );
    } else {
      section.append(hint("No update returned a cacheable address."));
    }

    return section;
  }

  function addressChanges(rows, suffix) {
    const section = element("section");
    const replies = sum(rows, "refresh_replies");
    const samples = rows.filter(row => row.refresh_compared > 0);
    if (samples.length > 0) {
      const compared = sum(samples, "refresh_compared");
      const changed = sum(samples, "refresh_changed");
      section.append(
        title("Address changes on refresh" + suffix),
        table(
          ["Server", "Compared", "Unchanged", "Changed", "Share changed"],
          samples.map(row => [
            dnsInsights.serverName(row, rows),
            row.refresh_compared,
            row.refresh_compared - row.refresh_changed,
            row.refresh_changed,
            percent(row.refresh_changed, row.refresh_compared),
          ])
        ),
        hint(
          changed
            ? `${number(changed)} of ${number(compared)} refreshes returned different addresses. This is often normal load balancing.`
            : "Every refresh returned the same addresses."
        )
      );
    } else if (replies) {
      section.append(hint("No address sets to compare yet."));
    }

    return section;
  }

  function lifetimes(rows, bins, suffix) {
    const section = element("section");
    const count = total(bins);
    if (!count) {
      return section;
    }

    function values(name, ttl) {
      const replies = total(ttl);
      const short = ttl[0] + ttl[1];
      return [name, replies, ttl[0], ttl[1], replies - short, percent(short, replies)];
    }

    const short = bins[0] + bins[1];
    const data = rows.map(row => values(dnsInsights.serverName(row, rows), row.ttl));
    if (rows.length > 1) {
      data.push(values("All upstreams", bins));
    }

    section.append(
      title("Address lifetimes" + suffix),
      table(["Server", "Address replies", "0 s", "1–30 s", "Over 30 s", "Share ≤ 30 s"], data),
      hint(
        `${number(short)} of ${number(count)} address replies (${percent(short, count)}) expire within 30 seconds. ` +
          (bins[0] >= count * 0.2
            ? "Many had already expired upstream. See Upstream expiry on the Upstreams tab."
            : "This is normal.")
      ),
      sectionWithTitle(
        "Remaining time to live (TTL)",
        bars(["0 s", "1–30 s", "31–60 s", "61–300 s", "301–3,600 s", "> 1 h"], bins),
        hint("Grouped by time left before expiry.")
      )
    );
    return section;
  }

  function cache() {
    const { upstreams: rows, resolver } = snapshot;
    const area = document.querySelector("#dns-cache");
    const saved = snapshot.insights;
    const historical = saved?.restored && saved.upstreams.length > 0;
    const measurements = historical ? saved.upstreams : rows;
    const suffix = historical ? " · " + period() : "";
    const bins = histogram(measurements, "ttl");
    const { cache_size: capacity, inserted, evicted } = resolver;
    const section = element("section");
    if (capacity) {
      section.append(
        title("Cache size"),
        table(
          ["Capacity", "Records inserted", "Early evictions"],
          [
            [
              number(capacity) + " entries",
              inserted,
              check(
                evicted,
                pressure(resolver) && "warning",
                `${number(evicted)} valid entries were removed early. Try a larger cache in Settings > All settings.`,
                { watch: ["evictions"] }
              ),
            ],
          ]
        ),
        hint(
          (pressure(resolver)
            ? ""
            : evicted
              ? "A few early removals are normal. "
              : inserted >= 100
                ? "The cache is large enough. "
                : "No early removals yet. ") + "Counts reset on reload."
        )
      );
    } else {
      section.append(hint("Caching is off. Turn it on in Settings > All settings."));
    }

    const validation = element("section");
    area.replaceChildren(
      cacheShare(),
      section,
      lifetimes(measurements, bins, suffix),
      optimizer(rows, resolver),
      addressChanges(measurements, suffix),
      ...networkLinks(snapshot, previous),
      validation
    );
    dnsFailures
      .recent(snapshot, { element, title, hint, table, insight, check })
      .then(parts => validation.append(...parts));
    const details = sectionWithTitle(
      "Resolver counters and refresh details",
      table(
        ["UDP traffic", "Local answers", "Forwards", "Cache optimizer", "Unanswered"],
        [
          [
            "Since startup",
            resolver.local,
            resolver.forwarded,
            resolver.stale,
            check(
              resolver.unanswered,
              resolver.unanswered >= 3 && (unansweredWarning(resolver) ? "warning" : "info"),
              `No reply to ${number(resolver.unanswered)} of ${number(resolver.forwarded)} forwards. Check Upstreams and Encryption for errors.`,
              { watch: ["missing"] }
            ),
          ],
        ]
      ),
      hint("These counters can overlap.")
    );
    if (rows.some(row => row.refresh_sent)) {
      details.append(
        table(
          ["Server", "Refresh sends", "NXDOMAIN", "Over 100 ms", "Mean"],
          rows
            .filter(row => row.refresh_sent)
            .map(row => [
              endpoint(row),
              row.refresh_sent,
              row.refresh_nxdomain,
              row.refresh_slow,
              row.refresh_replies ? ms(row.refresh_ms / row.refresh_replies) : "—",
            ])
        ),
        hint("One update can serve several clients.")
      );
    }

    area.append(details);
  }

  function transportRow(row) {
    const problem = transportProblem(row);
    const failed = check(
      row.failed,
      problem && "warning",
      dnsInsights.transportFailure(row) +
        changeSinceRefresh(
          row,
          item => item.failed,
          item => item.queries_total + item.failed
        ),
      { watch: ["transport", row] }
    );
    return [
      poolName(row),
      row.queries_total,
      failed,
      row.timeouts,
      check(
        row.setup_failed,
        !problem && repeated(row.setup_failed, row.conns_opened + row.setup_failed, 0.05) && "info",
        "Some new connections failed. If lookups fail, check that the firewall allows this port."
      ),
      check(
        pooled(row) ? percent(row.queries_reused, row.queries_total) : "Per query",
        lowReuse(row) && !problem && !row.conns_reaped_idle && "info",
        reuseAdvice(row)
      ),
      setup(row),
    ];
  }

  function encryptionHistory(area) {
    const saved = snapshot.insights;
    if (!saved?.restored || saved.encryption.length === 0) {
      return;
    }

    area.append(
      title("Hourly summary · " + period()),
      table(
        ["Encrypted upstream", "Successful", "Failed", "Timed out", "Reuse rate"],
        saved.encryption.map(row => [
          poolName(row),
          row.queries_total,
          row.failed,
          row.timeouts,
          pooled(row) ? percent(row.queries_reused, row.queries_total) : "Per query",
        ])
      ),
      hint("Includes earlier connections.")
    );
  }

  function encryption() {
    const area = document.querySelector("#dns-encryption");
    const pools = snapshot.encryption;
    if (pools.length === 0) {
      area.replaceChildren(note("No encrypted upstreams configured."));
      encryptionHistory(area);
      return;
    }

    const rows = pools.filter(row => row.active);
    const inactive = pools.filter(row => !row.active);
    area.replaceChildren();
    if (inactive.length > 0) {
      area.append(
        table(
          ["Encrypted upstream", "Status"],
          inactive.map(row => [
            poolName(row),
            check(
              "Inactive",
              "danger",
              "Pi-hole cannot use this server. Check the FTL log and the DNS settings.",
              { watch: ["transport", row] }
            ),
          ])
        )
      );
      if (rows.length === 0) {
        encryptionHistory(area);
        return;
      }
    }

    const successes = sum(rows, "queries_total");
    if (
      successes &&
      inactive.length === 0 &&
      rows.every(row => !(row.failed || row.setup_failed || row.timeouts || lowReuse(row)))
    ) {
      area.prepend(
        insight(
          "All encrypted exchanges completed",
          `No failures in ${number(successes)} encrypted ${successes === 1 ? "exchange" : "exchanges"}.`,
          "success"
        )
      );
    }

    const reusable = rows.filter(row => pooled(row));
    const count = sum(reusable, "queries_total");
    const reused = sum(reusable, "queries_reused");
    const resumed = sum(reusable, "handshakes_resumed");
    const tickets = resumed + sum(reusable, "handshakes_full_fallback");
    area.append(
      title("Encrypted queries since startup"),
      table(
        ["Pool", "Successful", "Failed", "Timed out", "Setup failures", "Reuse rate", "Mean setup"],
        rows.map(row => transportRow(row)),
        ["Timed out", "Setup failures"]
      ),
      hint("Mean setup includes the handshake.")
    );
    for (const plain of snapshot.upstreams) {
      if (plain.port !== 53 || !plain.sent) {
        continue;
      }

      const encrypted = rows.filter(row => row.host === plain.endpoint && row.queries_total);
      if (encrypted.length > 0) {
        area.append(
          hint(
            `${plain.endpoint} also got ${number(plain.sent)} unencrypted queries. Remove its plain DNS entry if unwanted.`
          )
        );
      }
    }

    if (reusable.length > 0) {
      area.append(
        title("When does Pi-hole save a handshake?"),
        element(
          "p",
          count
            ? `${number(reused)} of ${number(count)} exchanges (${percent(reused, count)}) reused an open connection.`
            : "No DoT or DoH exchanges yet."
        ),
        hint(
          tickets
            ? `${number(resumed)} of ${number(tickets)} new connections (${percent(resumed, tickets)}) used a shorter handshake.`
            : "No shorter handshakes yet."
        )
      );
    }

    if (reusable.length < rows.length) {
      area.append(hint("DoQ and DoH3 never reuse connections."));
    }

    const details = sectionWithTitle(
      "Handshake and connection lifetime details",
      table(
        ["Pool", "Opened", "Reused queries", "No ticket", "Resumed", "Fallback", "Resumption rate"],
        rows.map(row => [
          poolName(row),
          row.conns_opened,
          row.queries_reused,
          row.handshakes_fresh_cold,
          row.handshakes_resumed,
          check(
            row.handshakes_full_fallback,
            row.handshakes_full_fallback >=
              0.8 * (row.handshakes_resumed + row.handshakes_full_fallback) &&
              row.handshakes_resumed + row.handshakes_full_fallback >= 10 &&
              "info",
            "Most saved sessions were declined. This is normal when they expire."
          ),
          percent(row.handshakes_resumed, row.handshakes_resumed + row.handshakes_full_fallback),
        ])
      ),
      hint("A pool is the set of connections to one server."),
      table(
        ["Pool", "Closed", "Idle closures", "Failed reuse", "Mean queries", "Most queries"],
        rows.map(row => [
          poolName(row),
          row.sessions_closed,
          row.conns_reaped_idle,
          row.conns_dead_on_reuse,
          row.sessions_closed
            ? (row.queries_per_session_sum / row.sessions_closed).toFixed(1)
            : "—",
          row.sessions_closed ? row.queries_per_session_max : "—",
        ])
      ),
      hint(
        (sum(reusable, "sessions_closed")
          ? `${number(sum(reusable, "conns_reaped_idle"))} of ${number(sum(reusable, "sessions_closed"))} connections closed when idle. `
          : "") + "Counts cover closed connections only."
      )
    );
    area.append(details);
    encryptionHistory(area);
  }

  let analysisMounted = false;
  function update() {
    refresh.disabled = true;
    refresh.querySelector("i").classList.add("fa-spin");
    $.getJSON(document.body.dataset.apiurl + "/stats/dns")
      .done(data => {
        previous =
          snapshot &&
          data.uptime >= snapshot.uptime &&
          Math.abs(snapshot.now - snapshot.uptime - (data.now - data.uptime)) < 2
            ? snapshot
            : undefined;
        correlations.clear();
        latestWaits = undefined;
        // A server tried only briefly, e.g., before a settings change, adds empty rows.
        const unused = data.upstreams.filter(r => r.sent < 3 && data.now - r.last_at > 3600);
        unusedServers = unused.length;
        snapshot = { ...data, upstreams: data.upstreams.filter(r => !unused.includes(r)) };
        retention();
        error.hidden = true;
        tracking = dnsHistory.begin(snapshot, { element, hint });
        upstreams();
        cache();
        encryption();
        tracking.render();
        // Mount once so a refresh keeps a finished analysis.
        if (!analysisMounted) {
          dnsInvestigation.mount(
            { element, title, hint, table, metrics, insight, sectionWithTitle, waits },
            snapshot
          );
          analysisMounted = true;
        }

        const since = new Date((data.now - data.uptime) * 1000);
        document.querySelector("#dns-updated").textContent =
          "FTL started " +
          since.toLocaleString() +
          " · Updated " +
          new Date(data.now * 1000).toLocaleTimeString();
      })
      .fail(xhr => {
        error.hidden = false;
        error.textContent = snapshot
          ? "Refresh failed. Showing older data."
          : "Could not load DNS Insights.";
        if (!snapshot) {
          document.querySelector("#dns-updated").textContent = "Unavailable";
        }

        apiFailure(xhr);
      })
      .always(() => {
        refresh.querySelector("i").classList.remove("fa-spin");
        refresh.disabled = false;
      });
  }

  // Each tab has its own URL, e.g., dns/insights#traffic.
  const traffic = document.querySelector("#traffic-tab");
  const tabs = [...root.querySelectorAll('[role="tab"]')];
  const openTab = () => {
    const tab = tabs.find(item => "#" + item.id.slice(0, -4) === location.hash) ?? tabs[0];
    bootstrap.Tab.getOrCreateInstance(tab).show();
  };

  for (const tab of tabs) {
    tab.addEventListener("shown.bs.tab", () => {
      hideHelp();
      // The refresh and the verification history belong to the measurement tabs.
      const analyzing = tab === traffic;
      document.querySelector("#dns-history").hidden = analyzing;
      document.querySelector("#dns-snapshot").hidden = analyzing;
      const hash = tab === tabs[0] ? "" : "#" + tab.id.slice(0, -4);
      history.replaceState(null, "", location.pathname + location.search + hash);
    });
  }

  addEventListener("hashchange", openTab);
  openTab();
  server.addEventListener("change", latency);
  refresh.addEventListener("click", update);
  update();
});
