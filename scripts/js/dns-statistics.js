/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsFailures:false, apiFailure:false, dnsInsights:false, dnsTraffic:false, dnsInvestigation:false, dnsHistory:false */

"use strict";

$(() => {
  const server = document.querySelector("#dns-server");
  const refresh = document.querySelector("#dns-refresh");
  const error = document.querySelector("#dns-error");
  let snapshot;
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
    slowAdvice,
    slowCount,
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

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) {
      node.textContent = text;
    }

    if (className) {
      node.className = className;
    }

    return node;
  }

  const title = text => element("h2", text, "h5 mt-4 mb-2");
  const hint = text => element("p", text, "text-body-secondary small mb-2");
  const note = text => element("p", text, "dns-note");

  function metrics(items) {
    const grid = element("div", undefined, "dns-metrics");
    for (const [label, value] of items) {
      const cell = element("div");
      cell.append(element("span", label, "small text-body-secondary"), element("strong", value));
      grid.append(cell);
    }

    return grid;
  }

  // A highlighted value always has a matching, visible explanation.
  // Never infer a timeout from an unselected response.
  let findingId = 0;
  // Observations explain behavior. Reserve warnings for checks the operator
  // can perform, and errors for a confirmed unavailable component.
  const levels = {
    success: { symbol: "✓", label: "Good" },
    info: { symbol: "i", label: "Info" },
    warning: { symbol: "!", label: "Check" },
    danger: { symbol: "×", label: "Unavailable" },
  };
  const check = (value, level, explanation, filter) =>
    level ? { value, level, explanation, filter } : value;
  function marker(level) {
    const symbol = element("span", levels[level].symbol, "dns-marker dns-" + level);
    symbol.setAttribute("aria-hidden", "true");
    return symbol;
  }

  function insight(heading, text, level) {
    const box = element("div", undefined, "dns-note");
    const titleText = element("strong", heading);
    if (level) {
      box.classList.add("dns-" + level);
      titleText.prepend(
        marker(level),
        element("span", levels[level].label + ". ", "visually-hidden")
      );
    }

    box.append(titleText, element("div", text));
    return box;
  }

  function more(label, ...contents) {
    const details = element("details", undefined, "dns-more");
    details.append(element("summary", label), ...contents);
    return details;
  }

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
      return " No new replies since the last refresh.";
    }

    if (describe) {
      return describe(delta, count);
    }

    if (count === 1) {
      return delta ? " The newest reply had this issue too." : " The newest reply was fine.";
    }

    return ` New since the last refresh: ${number(delta)} of ${number(count)}.`;
  }

  function table(headers, rows, optional = []) {
    const panel = element("div");
    const wrap = element("div", undefined, "table-responsive");
    const grid = element("table", undefined, "table table-hover align-middle mb-2");
    const header = grid.createTHead().insertRow();
    // Hide optional columns when every value is zero.
    const empty = new Set(
      optional.filter(label => rows.every(row => row[headers.indexOf(label)] === 0))
    );
    for (const label of headers) {
      if (empty.has(label)) {
        continue;
      }

      const th = element("th", label);
      th.scope = "col";
      header.append(th);
    }

    const body = grid.createTBody();
    const visible = headers
      .map((_, index) => index)
      .filter(index => index > 0 && !empty.has(headers[index]));
    for (const cells of rows) {
      const findings = element("ul", undefined, "dns-findings list-unstyled");
      const [name] = cells;
      const row = body.insertRow();
      const th = element("th", name);
      th.scope = "row";
      row.append(th);
      for (const i of visible) {
        const item = cells[i];
        const cell = row.insertCell();
        cell.dataset.label = headers[i];
        const value = item.value ?? item;
        cell.textContent = typeof value === "number" ? number(value) : value;
        if (item.explanation) {
          const finding = element("li");
          finding.id = "dns-finding-" + ++findingId;
          const { level } = item;
          finding.append(
            marker(level),
            element("strong", levels[level].label + " · " + headers[i]),
            document.createTextNode(" - " + item.explanation)
          );
          if (item.filter) {
            finding.append(queryActions(item.filter));
          }

          findings.append(finding);
          cell.classList.add("dns-flag", "dns-" + level);
          cell.setAttribute("aria-describedby", finding.id);
          cell.prepend(marker(level));
        }
      }

      if (findings.childElementCount) {
        const advice = body.insertRow().insertCell();
        advice.colSpan = visible.length + 1;
        advice.className = "dns-advice-cell";
        advice.append(findings);
      }
    }

    wrap.append(grid);
    panel.append(wrap);

    return panel;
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

    const clock = time =>
      time.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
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
          : "No replies");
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
    wrap.append(title("Average per hour · last 24 hours"), plot, detail);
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
        ["≤ 1 ms", "1-10 ms", "10-25 ms", "25-50 ms", "50-100 ms", "100-500 ms", "> 500 ms"],
        counts
      )
    );
    charts.append(distribution, hours(rows));
    return charts;
  }

  const rate = count =>
    snapshot.uptime >= 60
      ? ((60 * count) / snapshot.uptime).toLocaleString(undefined, { maximumFractionDigits: 2 })
      : "—";

  function slowFinding(row) {
    const value = percent(row.slow, row.replies);
    if (!slowWarning(row)) {
      return value;
    }

    if (row.slow === row.refresh_slow) {
      return check(value, "info", "Only background updates were slow.");
    }

    const recent = changeSinceRefresh(
      row,
      item => item.slow,
      item => item.replies,
      (slow, replies) => ` New since the last refresh: ${number(slow)} of ${number(replies)} slow.`
    );
    const advice = slowAdvice[serverLocation(row)];
    return check(value, "warning", advice + recent);
  }

  function errorSummary(rows) {
    const socket = rows.find(row => socketWarning(row));
    if (socket) {
      return insight(
        "Cannot reach an upstream",
        `${endpoint(socket)} · ${number(socket.connection_errors)} connection errors.`,
        "warning"
      );
    }

    const invalid = rows.filter(row => validationWarning(row) && row.bogus > row.refresh_bogus);
    if (invalid.length > 0) {
      const count = sum(invalid, "bogus");
      const samples = sum(invalid, "replies");
      const scope =
        invalid.length === 1 ? endpoint(invalid[0]) : number(invalid.length) + " upstreams";
      return insight(
        "Some replies failed DNSSEC validation",
        `${scope} · ${number(count)} of ${number(samples)} replies.`,
        "warning"
      );
    }

    const dns = rows.find(row => dnsWarning(row) && failures(row) > row.refresh_errors);
    if (dns) {
      return insight(
        "An upstream returned DNS errors",
        `${endpoint(dns)} · ${number(failures(dns))} of ${number(dns.replies)} replies.`,
        "warning"
      );
    }
  }

  function timingSummary(rows, replies, lead) {
    if (!replies) {
      return note("No upstream replies yet.");
    }

    if (replies < 20) {
      return insight("Still collecting data", `${number(replies)} of 20 replies so far.`);
    }

    if (lead) {
      const location = serverLocation(lead);
      const box = insight(
        "Slow replies from " + endpoint(lead),
        slowCount(lead.slow, lead.replies),
        "warning"
      );
      if (location === "external") {
        const link = element("a", "Open DNS settings", "text-reset");
        link.href = document.body.dataset.webhome + "settings/dns#lblDNSupstreams";
        box.lastElementChild.append(document.createTextNode(" "), link);
      }

      return box;
    }

    const slow = sum(rows, "slow");
    const last = Math.max(...rows.map(row => row.last_at));
    if (snapshot.now - last > 3600) {
      return note(`Last reply ${age(last)}.`);
    }

    if (rows.some(row => slowWarning(row) || dnsWarning(row) || validationWarning(row))) {
      return insight("Only background updates had issues", "Clients were not affected.", "info");
    }

    if (slow >= replies * 0.05) {
      return note(slowCount(slow, replies));
    }

    const fast = slow
      ? `${percent(replies - slow, replies)} of replies arrived within 100 ms.`
      : `All ${number(replies)} replies arrived within 100 ms.`;
    if (Math.max(total(rows.map(row => failures(row))), sum(rows, "bogus")) >= replies * 0.05) {
      return insight("Replies are fast, but some lookups failed", fast, "info");
    }

    if (
      !server.value &&
      (unansweredWarning(snapshot.resolver) ||
        snapshot.encryption.some(row => !row.active || transportProblem(row)))
    ) {
      return insight(
        "Upstream response times look good",
        "Check the other tabs for failed requests.",
        "info"
      );
    }

    return insight("Upstream response times look good", fast, "success");
  }

  // One bounded request per filter and snapshot, only after an explicit click.
  // Keep the summary, never the individual query records.
  const correlationLimit = dnsTraffic.limit;
  const correlations = new Map();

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
        const url =
          document.body.dataset.apiurl + "/queries?" + key + "&length=" + correlationLimit;
        correlations.set(
          key,
          $.getJSON(url).then(data => dnsInsights.correlate(data, params))
        );
      }

      const request = correlations.get(key);
      try {
        result.textContent = await request;
        button.replaceWith(element("span", subject + scope, "small fw-semibold"));
      } catch {
        if (correlations.get(key) === request) {
          correlations.delete(key);
        }

        result.textContent = "Could not read the Query Log.";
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
        more(
          "Analyze Query Log",
          hint("Find the names behind these replies."),
          ...filters.map(filter =>
            queryActions(dnsInsights.queryFilter(snapshot, row, filter), !row)
          )
        )
      );
    }
  }

  function dnsErrors(row) {
    const bad = failures(row);
    if (dnsWarning(row) && row.refresh_errors === bad) {
      return check(bad, "info", "Only background updates failed.");
    }

    return check(
      bad,
      dnsWarning(row) && "warning",
      dnsInsights.dnsErrorStatus(row) +
        dnsInsights.dnsErrorAdvice(row) +
        changeSinceRefresh(row, failures, item => item.replies),
      dnsInsights.queryFilter(snapshot, row, dnsInsights.errorFilter(row))
    );
  }

  function validationFailures(row) {
    return check(
      row.bogus,
      row.bogus >= 3 &&
        (validationWarning(row) && row.refresh_bogus !== row.bogus ? "warning" : "info"),
      (row.refresh_bogus === row.bogus
        ? "Only background updates failed."
        : "Check the Query Log for the failing name.") +
        changeSinceRefresh(
          row,
          item => item.bogus,
          item => item.replies
        ),
      row.refresh_bogus === row.bogus
        ? undefined
        : dnsInsights.queryFilter(snapshot, row, "dnssec=BOGUS")
    );
  }

  function latency() {
    const area = document.querySelector("#dns-latency");
    const rows = snapshot.upstreams.filter(row => !server.value || endpoint(row) === server.value);
    const replies = sum(rows, "replies");
    const detailed = document.querySelector("#dns-details").checked;
    // Focus on the server contributing the most slow replies, even if a
    // busier, faster server masks its impact in the overall percentage.
    const problem = errorSummary(rows);
    const lead = problem
      ? undefined
      : rows
          .filter(row => slowWarning(row) && row.slow > row.refresh_slow)
          .toSorted((a, b) => b.slow - a.slow)[0];
    area.replaceChildren(problem ?? timingSummary(rows, replies, lead));
    if (rows.length === 0) {
      return;
    }

    if (replies) {
      const bins = histogram(rows, "latency");
      const max = Math.max(...rows.map(row => row.max_ms));
      area.append(
        metrics([
          ["Upstream replies", number(replies)],
          ["Average", ms(sum(rows, "total_ms") / replies)],
          ["Typical", quantile(bins, 0.5, max)],
          ["Slowest 5%", quantile(bins, 0.95, max)],
        ])
      );
    }

    // Keep headings and values together so toggling details never shifts a
    // value into the wrong column, including on narrow screens.
    function topic(heading, columns, extra) {
      const visible = Object.entries(detailed ? { ...columns, ...extra } : columns);
      area.append(
        title(heading),
        table(
          ["Server", ...visible.map(([label]) => label)],
          rows.map(row => [endpoint(row), ...visible.map(([, value]) => value(row))])
        )
      );
    }

    topic(
      "Response times",
      {
        Average: mean,
        "Slowest 5%": row => quantile(row.latency, 0.95, row.max_ms),
        Slowest: row => ms(row.replies ? row.max_ms : undefined),
        "Over 100 ms": slowFinding,
        "Last reply": row => age(row.last_at),
      },
      {
        Typical: row => quantile(row.latency, 0.5, row.max_ms),
        "Slowest 10%": row => quantile(row.latency, 0.9, row.max_ms),
        "Slowest 1%": row => quantile(row.latency, 0.99, row.max_ms),
        "Last duration": row => ms(row.replies ? row.last_ms : undefined),
      }
    );
    if (snapshot.all_servers) {
      area.append(hint("Only the reply Pi-hole uses is timed."));
    }

    if (replies) {
      area.append(distributions(rows, histogram(rows, "latency")));
    }

    topic(
      "Replies",
      {
        Replies: row => row.replies,
        "DNS errors": dnsErrors,
        "Not found": row => row.nxdomain,
        Retries: row => row.retries,
        "Connection errors": row =>
          check(
            row.connection_errors,
            row.connection_errors >= 3 && (socketWarning(row) ? "warning" : "info"),
            socketWarning(row)
              ? "Check the server address and port."
              : "Some queries could not connect."
          ),
      },
      {
        Sent: row => row.sent,
        SERVFAIL: row => row.servfail,
        Refused: row => row.refused,
        "Other errors": row => row.other_error,
        Truncated: row => row.truncated,
      }
    );
    if (detailed || sum(rows, "bogus")) {
      topic(
        "DNSSEC",
        {
          "DNSSEC failures": validationFailures,
          Share: row => percent(row.bogus, row.replies),
        },
        {
          Replies: row => row.replies,
          "Per minute": row => rate(row.bogus),
        }
      );
    }

    queryChecks(area, rows);
    if (detailed) {
      topic("Recovery", {
        "Errors in a row": row => row.consecutive,
        Recoveries: row => row.recoveries,
        "Last good reply": row => age(row.last_success),
      });
      area.append(hint("A recovery is a good reply after errors in a row."));
      const ended = sum(rows, "recoveries");
      if (ended && !sum(rows, "consecutive")) {
        area.append(hint(ended === 1 ? "The error run has ended." : "All error runs have ended."));
      }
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

  function cacheSummary(rows, resolver, bins) {
    const { cache_size: capacity, inserted, evicted } = resolver;
    if (!capacity) {
      return insight("The DNS cache is off", "Every lookup goes to an upstream server.");
    }

    if (pressure(resolver)) {
      return insight(
        "The cache may be too small",
        `${number(evicted)} records were dropped early to make room.`,
        "warning"
      );
    }

    if (unansweredWarning(resolver)) {
      return insight(
        "Missing replies",
        `${number(resolver.unanswered)} of ${number(resolver.forwarded)} queries got no reply.`,
        "warning"
      );
    }

    if (resolver.optimizer >= 0 && rows.some(row => refreshError(row))) {
      const errors = sum(rows, "refresh_errors") + sum(rows, "refresh_bogus");
      const replies = sum(rows, "refresh_replies");
      const type = sum(rows, "refresh_bogus")
        ? sum(rows, "refresh_errors")
          ? "DNS or validation errors"
          : "DNSSEC validation errors"
        : "DNS errors";
      return insight(
        "Some background updates failed",
        `${number(errors)} of ${number(replies)} had ${type}, but clients were not affected.`,
        "info"
      );
    }

    const count = total(bins);
    if (!inserted && !count) {
      return insight("Waiting for cache activity", "Check again after some use.");
    }

    const short = bins[0] + bins[1];
    if (count >= 20 && short >= count / 2) {
      return insight(
        "Short lifetimes limit cache reuse",
        `${percent(short, count)} of answers expire within 30 seconds, so a larger cache will not help.`,
        "info"
      );
    }

    if (!evicted && inserted < 100) {
      return insight("Too early to judge cache size", "Check again after a busy period.");
    }

    if (!evicted) {
      return insight("The cache size is fine", "No records were dropped early.");
    }

    return insight(
      "A few records were dropped early",
      "This is normal after a burst of new names."
    );
  }

  function cacheShare() {
    const { cached, optimized, forwarded, window: seconds } = snapshot.recent;
    const considered = cached + forwarded;
    const section = element("section");
    section.append(title("Answered from cache"));
    if (!considered || !seconds) {
      section.append(hint(seconds ? "No queries yet." : "Query history is off."));
      return section;
    }

    section.append(
      metrics([
        ["Cache share", percent(cached, considered)],
        ["From cache", number(cached - optimized)],
        ["Cache optimizer", number(optimized)],
        ["Forwarded", number(forwarded)],
      ]),
      hint(`Last ${number(seconds / 3600)} hours, without blocked queries.`)
    );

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
      check(
        short,
        row.refresh_positive >= 20 && row.refresh_short >= row.refresh_positive / 2 && "info",
        "The upstream sets these short lifetimes."
      ),
      check(
        row.refresh_zero,
        repeated(row.refresh_zero, count, 0.1) && "info",
        "These answers cannot be cached."
      ),
      check(
        row.refresh_expired,
        repeated(row.refresh_expired, count) && "info",
        "The upstream answered from its own expired cache."
      ),
      check(
        row.refresh_errors,
        explain && row.refresh_errors && "info",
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
        "Pi-hole discarded updates that failed DNSSEC validation." +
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
    section.append(title("Cache optimizer"));
    if (!resolver.cache_size || resolver.optimizer < 0) {
      section.append(hint("The cache optimizer is off."));
      return section;
    }

    const replies = sum(rows, "refresh_replies");
    const sends = sum(rows, "refresh_sent");
    const slow = sum(rows, "refresh_slow");
    const positive = sum(rows, "refresh_positive");
    const negative = sum(rows, "refresh_nxdomain");
    section.append(hint("Expired records are answered right away and updated in the background."));
    if (!replies) {
      section.append(
        hint(sends ? "No replies to background updates yet." : "No background updates yet.")
      );
      return section;
    }

    const detail = slow
      ? `${number(slow)} of ${number(replies)} updates took over 100 ms.`
      : `All ${number(replies)} updates arrived within 100 ms.`;
    section.append(
      element("p", replies === 1 ? `The update took ${ms(sum(rows, "refresh_ms"))}.` : detail)
    );
    if (negative) {
      section.append(hint(`${number(negative)} names were not found.`));
    }

    section.append(
      table(
        [
          "Server",
          "Replies",
          "Cacheable",
          "30 s or less",
          "Not cacheable",
          "Upstream expired",
          "DNS errors",
          "DNSSEC failures",
        ],
        rows.filter(row => row.refresh_replies).map(row => refreshRow(row)),
        ["Not cacheable", "Upstream expired", "DNS errors", "DNSSEC failures"]
      )
    );
    if (!positive) {
      section.append(hint("No update returned a cacheable address."));
    }

    return section;
  }

  function cache() {
    const { upstreams: rows, resolver } = snapshot;
    const area = document.querySelector("#dns-cache");
    const bins = histogram(rows, "ttl");
    const count = total(bins);
    const { cache_size: capacity, inserted, evicted } = resolver;
    const section = element("section");
    if (capacity) {
      section.append(
        title("Cache size"),
        table(
          ["Size", "Added", "Dropped early"],
          [
            [
              number(capacity) + " entries",
              inserted,
              check(evicted, pressure(resolver) && "warning", "Try a slightly larger cache size."),
            ],
          ]
        )
      );
    }

    area.replaceChildren(
      cacheSummary(rows, resolver, bins),
      cacheShare(),
      section,
      optimizer(rows, resolver)
    );
    if (count) {
      area.append(
        more(
          "Answer lifetimes",
          bars(["0 s", "1-30 s", "31-60 s", "61-300 s", "301-3,600 s", "> 1 h"], bins),
          table(
            ["Server", "Answers", "Not cacheable", "Upstream expired"],
            rows.map(row => [endpoint(row), total(row.ttl), row.ttl[0], row.stale])
          )
        )
      );
    }

    const details = more(
      "More counters",
      table(
        ["UDP traffic", "Local answers", "Forwarded", "Cache optimizer", "No reply"],
        [
          [
            "Since startup",
            resolver.local,
            resolver.forwarded,
            resolver.stale,
            check(
              resolver.unanswered,
              resolver.unanswered >= 3 && (unansweredWarning(resolver) ? "warning" : "info"),
              "Check for timeouts on the Upstreams tab."
            ),
          ],
        ]
      )
    );
    if (rows.some(row => row.refresh_sent)) {
      details.append(
        table(
          ["Server", "Updates sent", "Not found", "Over 100 ms", "Average"],
          rows
            .filter(row => row.refresh_sent)
            .map(row => [
              endpoint(row),
              row.refresh_sent,
              row.refresh_nxdomain,
              row.refresh_slow,
              row.refresh_replies ? ms(row.refresh_ms / row.refresh_replies) : "—",
            ])
        )
      );
    }

    if (unansweredWarning(resolver)) {
      details.open = true;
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
        )
    );
    return [
      poolName(row),
      row.queries_total,
      failed,
      row.timeouts,
      check(
        row.setup_failed,
        !problem && row.setup_failed >= 3 && "info",
        "A retry can still succeed."
      ),
      check(
        pooled(row) ? percent(row.queries_reused, row.queries_total) : "Per query",
        lowReuse(row) && !problem && "info",
        reuseAdvice(row)
      ),
      setup(row),
    ];
  }

  function transportSummary(rows) {
    const problems = rows.filter(row => transportProblem(row));
    if (problems.length > 0) {
      const first = problems[0];
      return insight(
        "Some encrypted queries failed",
        `${poolName(first)} · ${dnsInsights.transportFailure(first)}`,
        "warning"
      );
    }

    if (rows.some(row => row.setup_failed >= 3)) {
      return insight("Some connection attempts failed", "A retry can still succeed.", "info");
    }

    const successes = sum(rows, "queries_total");
    if (!successes) {
      return note("No encrypted queries yet.");
    }

    const failed = sum(rows, "failed");
    if (failed) {
      return insight(
        "Some encrypted queries failed",
        `${number(failed)} of ${number(failed + successes)} failed.`
      );
    }

    const reusable = rows.filter(row => pooled(row));
    const count = sum(reusable, "queries_total");
    if (!count) {
      return note(`All ${number(successes)} encrypted queries succeeded.`);
    }

    const limited = reusable.some(row => lowReuse(row));
    return insight(
      limited ? "Few connections are reused" : "All encrypted queries succeeded",
      `${number(successes)} encrypted queries without failures.`,
      limited ? "info" : undefined
    );
  }

  function encryption() {
    const area = document.querySelector("#dns-encryption");
    const pools = snapshot.encryption;
    if (pools.length === 0) {
      area.replaceChildren(note("No encrypted upstreams are configured."));
      return;
    }

    const rows = pools.filter(row => row.active);
    const inactive = pools.filter(row => !row.active);
    area.replaceChildren();
    if (inactive.length > 0) {
      area.append(
        insight(
          inactive.length === 1
            ? "An encrypted upstream is inactive"
            : "Some encrypted upstreams are inactive",
          "Pi-hole cannot use these servers.",
          "danger"
        ),
        table(
          ["Encrypted upstream", "Status"],
          inactive.map(row => [
            poolName(row),
            check("Inactive", "danger", "Check its address in the DNS settings."),
          ])
        )
      );
      if (rows.length === 0) {
        return;
      }
    } else {
      area.append(transportSummary(rows));
    }

    const reusable = rows.filter(row => pooled(row));
    const count = sum(reusable, "queries_total");
    const reused = sum(reusable, "queries_reused");
    const resumed = sum(reusable, "handshakes_resumed");
    const tickets = resumed + sum(reusable, "handshakes_full_fallback");
    area.append(
      title("Encrypted queries"),
      table(
        [
          "Server",
          "Succeeded",
          "Failed",
          "Timed out",
          "Connect failures",
          "Reused",
          "Connect time",
        ],
        rows.map(row => transportRow(row)),
        ["Timed out", "Connect failures"]
      )
    );
    for (const plain of snapshot.upstreams) {
      if (plain.port !== 53 || !plain.sent) {
        continue;
      }

      const encrypted = rows.filter(row => row.host === plain.endpoint && row.queries_total);
      if (encrypted.length > 0) {
        area.append(
          hint(`Remove the unencrypted entry for ${plain.endpoint} to always use encryption.`)
        );
      }
    }

    if (reusable.length > 0) {
      area.append(
        title("Connection reuse"),
        element(
          "p",
          count
            ? `${number(reused)} of ${number(count)} queries reused an open connection.`
            : "No DoT or DoH queries yet."
        ),
        hint(
          tickets
            ? `The server resumed ${number(resumed)} of ${number(tickets)} saved sessions.`
            : "No saved sessions used yet."
        )
      );
    }

    if (reusable.length < rows.length) {
      area.append(hint("DoQ and DoH3 never reuse connections."));
    }

    const details = more(
      "Connection details",
      table(
        ["Server", "Opened", "Reused", "New session", "Resumed", "Not resumed"],
        rows.map(row => [
          poolName(row),
          row.conns_opened,
          row.queries_reused,
          row.handshakes_fresh_cold,
          row.handshakes_resumed,
          row.handshakes_full_fallback,
        ])
      ),
      table(
        [
          "Server",
          "Closed",
          "Closed when idle",
          "Broken on reuse",
          "Average queries",
          "Most queries",
        ],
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
      )
    );
    area.append(details);
  }

  // Rank actionable checks separately from observations that can explain a
  // measurement. Always use all servers, even if the Upstreams tab is filtered.
  async function recommendations() {
    const area = document.querySelector("#dns-findings");
    const badge = document.querySelector("#dns-count");
    const requested = snapshot;
    area.replaceChildren(hint("Checking DNSSEC..."));
    badge.hidden = true;
    const { checks, context } = await dnsFailures.recent(snapshot, {
      element,
      title,
      hint,
      table,
      more,
      insight,
    });
    if (requested !== snapshot) {
      return;
    }

    const tracking = dnsHistory.begin(snapshot, { element, hint });
    const rows = snapshot.upstreams;
    function add(tab, heading, text, { row, level = "warning", filter, watch, pool } = {}) {
      const box = insight(heading, text, level);
      const button = element(
        "button",
        row
          ? "View this upstream"
          : "View " + document.querySelector("#" + tab + "-tab").textContent,
        "btn btn-link btn-sm p-0 mt-1 text-reset"
      );
      button.type = "button";
      button.addEventListener("click", () => {
        if (row) {
          server.value = endpoint(row);
          latency();
        }

        const target = document.querySelector("#" + tab + "-tab");
        target.click();
        target.focus();
      });
      box.append(button);
      if (level !== "info" && watch) {
        tracking.attach(box, watch, row, pool);
      }

      if (filter) {
        box.append(queryActions(dnsInsights.queryFilter(snapshot, row, filter)));
      }

      if (level === "info") {
        context.push(box);
      } else if (level === "danger") {
        checks.unshift(box);
      } else {
        checks.push(box);
      }
    }

    dnsInsights.analyze(snapshot, add);
    tracking.render();
    badge.hidden = checks.length === 0;
    badge.textContent = number(checks.length);
    area.replaceChildren();
    if (checks.length > 0) {
      area.append(
        title(
          checks.length === 1 ? "One thing to check" : number(checks.length) + " things to check"
        ),
        ...checks
      );
    } else {
      const latest = Math.max(0, ...rows.map(row => row.last_at));
      const replies = sum(rows, "replies");
      if (replies < 20) {
        area.append(note("Not enough traffic to judge yet."));
      } else if (snapshot.now - latest > 3600) {
        area.append(note(`Last upstream reply ${age(latest)}.`));
      } else {
        area.append(insight("No changes recommended", "No problems found.", "success"));
      }
    }

    if (context.length > 0) {
      area.append(more("Other notes", ...context));
    }
  }

  function update() {
    refresh.disabled = true;
    refresh.querySelector("i").classList.add("fa-spin");
    $.getJSON(document.body.dataset.apiurl + "/stats/dns")
      .done(data => {
        if (!data.recent) {
          error.hidden = false;
          error.textContent = "This page needs a newer FTL version.";
          document.querySelector("#dns-updated").textContent = "Update required";
          return;
        }

        previous =
          snapshot &&
          data.uptime >= snapshot.uptime &&
          Math.abs(snapshot.now - snapshot.uptime - (data.now - data.uptime)) < 2
            ? snapshot
            : undefined;
        correlations.clear();
        snapshot = data;
        error.hidden = true;
        upstreams();
        cache();
        encryption();
        recommendations();
        dnsInvestigation.mount({ element, title, hint, table, metrics, more, insight }, data);
        const since = new Date((data.now - data.uptime) * 1000);
        document.querySelector("#dns-updated").textContent =
          "Since FTL started " +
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

  document.querySelector("#dns-details").addEventListener("change", latency);
  server.addEventListener("change", latency);
  refresh.addEventListener("click", update);
  update();
});
