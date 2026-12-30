/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsInsights:false */
"use strict";

// Only the upstream tables offer Query Log drill-downs.
globalThis.dnsUi = function (queryActions, verify, help = {}) {
  const { number } = dnsInsights;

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

  function labelFor(label, mobile = false) {
    if (!Object.hasOwn(help, label)) {
      return element("span", label);
    }

    const button = element("button", mobile ? undefined : label, "dns-help");
    button.type = "button";
    button.setAttribute("aria-label", label);
    button.dataset.help = help[label];
    return button;
  }

  function metrics(items) {
    const grid = element("div", undefined, "dns-metrics");
    for (const [label, value] of items) {
      const cell = element("div");
      const name = labelFor(label);
      name.classList.add("small", "text-body-secondary");
      cell.append(name, element("strong", value));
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
  const check = (value, level, explanation, options) =>
    level ? { value, level, explanation, ...options } : value;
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

  function sectionWithTitle(label, ...contents) {
    const section = element("section");
    section.append(title(label), ...contents);
    return section;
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

      const th = element("th");
      th.append(labelFor(label));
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
      const th = element("th");
      th.append(name);
      th.scope = "row";
      row.append(th);
      for (const i of visible) {
        const item = cells[i];
        const cell = row.insertCell();
        cell.dataset.label = headers[i];
        const value = item.value ?? item;
        if (value?.tagName === "A") {
          cell.append(value);
        } else {
          cell.textContent = typeof value === "number" ? number(value) : value;
        }

        if (item.explanation) {
          const finding = element("li");
          finding.id = "dns-finding-" + ++findingId;
          const { level } = item;
          finding.append(
            marker(level),
            element("strong", levels[level].label + " · " + headers[i]),
            document.createTextNode(" - " + item.explanation)
          );
          if (item.filter && queryActions) {
            finding.append(queryActions(item.filter));
          }

          if (item.watch && level !== "info" && verify) {
            verify(finding, ...item.watch);
          }

          findings.append(finding);
          cell.classList.add("dns-flag", "dns-" + level);
          cell.setAttribute("aria-describedby", finding.id);
          cell.prepend(marker(level));
        }

        if (Object.hasOwn(help, headers[i])) {
          cell.prepend(labelFor(headers[i], true));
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

  function waitAdvice(match, event) {
    if (!match) {
      return event.names > 1
        ? " Check the router and the server at this time."
        : " Check whether other names were slow too.";
    }

    const counts = [];
    if (match.setup) {
      counts.push(
        `${number(match.setup)} failed ${match.setup === 1 ? "connection" : "connections"}`
      );
    }

    if (match.exchanges) {
      counts.push(
        `${number(match.exchanges)} failed ${match.transport} ${match.exchanges === 1 ? "lookup" : "lookups"}`
      );
    }

    return ` Pi-hole also saw ${counts.join(" and ")} to this server then. Check the router's ${match.ipv6 ? "IPv6 " : ""}connection at this time.`;
  }

  // Overlapping waits for one server. Other lookups may have worked meanwhile.
  function waits(data, snapshot, selected) {
    const events = (data?.incidents ?? []).filter(
      e =>
        !selected ||
        e.upstream === selected.endpoint + "#" + selected.port ||
        (selected.endpoint.includes("://") && e.upstream === selected.endpoint)
    );
    if (events.length === 0) {
      return [];
    }

    const seconds = value => value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + " s";
    const when = time =>
      snapshot.now - time < 86_400
        ? new Date(time * 1000).toLocaleTimeString()
        : new Date(time * 1000).toLocaleString();
    const rows = events.map(e => {
      const recovery = e.recovered ? "Fast again afterwards." : "No fast reply since.";
      return [
        when(e.start),
        e.upstream,
        e.count,
        seconds(e.longest),
        check(
          seconds(e.end - e.start),
          e.recovered || e.names === 1 ? "info" : "warning",
          recovery + waitAdvice(dnsInsights.incidentEvidence(e, snapshot), e)
        ),
      ];
    });
    return [
      title("Long waits for DNS replies"),
      table(["Started", "Server", "Lookups", "Longest lookup", "Time waiting"], rows),
      hint("Waits of 4 seconds or more in the Query Log. Other lookups may have worked meanwhile."),
    ];
  }

  // Shown only when it adds to the timing table: parallel sends or failures.
  function upstreamAttempts(data, selected) {
    const rows = data.servers.filter(
      r => !selected || (r.endpoint === selected.endpoint && r.port === selected.port)
    );
    const { ms, sum } = dnsInsights;
    if (!sum(rows, "parallel") && !sum(rows, "failed") && !sum(rows, "unobserved")) {
      return [];
    }

    const label = row => row.endpoint + "#" + row.port + (row.tcp ? " (TCP)" : "");
    // Columns marked optional are hidden while they are zero for every row.
    const columns = (all, values) => {
      const kept = all.filter(([, key, optional]) => !optional || sum(values, key) > 0);
      return [kept.map(c => c[0]), values.map(r => kept.map(c => c[3](r)))];
    };

    const [heads, cells] = columns(
      [
        ["Server", "endpoint", false, label],
        ["Sent", "sent", false, r => r.sent],
        ["Replied", "replies", false, r => r.replies],
        ["Used", "selected", false, r => (r.tcp ? "—" : r.selected)],
        ["Average", "total_ms", false, r => (r.replies ? ms(r.total_ms / r.replies) : "—")],
        ["Slowest", "max_ms", false, r => (r.replies ? ms(r.max_ms) : "—")],
        ["Failed", "failed", true, r => r.failed],
        ["No reply", "unobserved", true, r => r.unobserved],
      ],
      rows
    );
    const parts = [
      title("Replies from each server"),
      table(heads, cells),
      hint(
        data.dropped
          ? "Some results were lost during a burst."
          : "No reply often means another server answered first."
      ),
    ];

    const paired = rows.filter(r => r.compared || r.different || r.peer_failed);
    if (paired.length === 0) {
      return parts;
    }

    const [pairHeads, pairCells] = columns(
      [
        ["Server", "endpoint", false, label],
        ["Same answer", "compared", false, r => r.compared],
        ["Faster by 100 ms or more", "earlier", false, r => r.earlier],
        ["Other answer", "different", true, r => r.different],
        ["Other server failed", "peer_failed", true, r => r.peer_failed],
      ],
      paired
    );
    parts.push(
      title("Was asking several servers faster?"),
      table(pairHeads, pairCells),
      hint(
        sum(paired, "different")
          ? "Other answers can mean the servers filter differently."
          : "Lookups sent to two servers, listed under the one Pi-hole used."
      )
    );
    return parts;
  }

  // Pi-hole's own interfaces only. Counter changes need a refresh to compare.
  function networkLinks(snapshot, previous) {
    const parts = [];
    for (const link of snapshot.links ?? []) {
      const before = previous?.links?.find(item => item.name === link.name);
      const change = dnsInsights.linkChanges(link, before);
      if (change.weak) {
        parts.push(
          insight(
            "Pi-hole's Wi-Fi signal is weak",
            "If lookups are slow, move Pi-hole closer to the router or use a cable.",
            "warning"
          )
        );
      }

      if (change.carrier) {
        parts.push(
          insight(
            "Pi-hole's network connection dropped",
            `${number(change.carrier)} ${change.carrier === 1 ? "time" : "times"} on ${link.name} since the last refresh. Check the cable or Wi-Fi.`,
            "warning"
          )
        );
      }

      if (change.errors) {
        parts.push(
          insight(
            "New network errors on " + link.name,
            "Check the cable or Wi-Fi, then refresh to compare.",
            "warning"
          )
        );
      }
    }

    return parts.length > 0 ? [title("Pi-hole's network connection"), ...parts] : [];
  }

  function resultTimes(area, rows, topic) {
    if (rows.every(row => !row.paired)) {
      return;
    }

    const { ms } = dnsInsights;
    topic("Time to answer", {
      "Timed lookups": row => row.paired ?? 0,
      "First reply": row => ms(row.paired ? row.first_ms / row.paired : undefined),
      "After first reply": row =>
        ms(row.paired ? (row.result_ms - row.first_ms) / row.paired : undefined),
      "To answer": row => ms(row.paired ? row.result_ms / row.paired : undefined),
    });
    area.append(hint("Time after the first reply goes to DNSSEC and server switches."));
  }

  function validationOutcomes(rows) {
    return {
      ...(rows.some(row => row.secure_fallbacks) && {
        "Switched server": row =>
          check(
            row.secure_fallbacks,
            row.secure_fallbacks && "info",
            "Another server's verified answer was used."
          ),
      }),
      "Checks stopped": row =>
        check(row.abandoned ?? 0, row.abandoned && "info", "Check the FTL log."),
    };
  }

  return {
    element,
    title,
    hint,
    note,
    metrics,
    check,
    insight,
    sectionWithTitle,
    table,
    waits,
    networkLinks,
    resultTimes,
    validationOutcomes,
    upstreamAttempts,
  };
};
