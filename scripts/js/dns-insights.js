/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global utils:false, dnsTraffic:false */
"use strict";

// Keep the analysis independent of rendering and network access. The tables
// and recommendations use the same thresholds and the same snapshot.
globalThis.dnsInsights = (function () {
  const number = value => value.toLocaleString();
  const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
  const total = values => values.reduce((a, b) => a + b, 0);
  const percent = (part, whole) =>
    whole
      ? (part / whole).toLocaleString(undefined, { style: "percent", maximumFractionDigits: 2 })
      : "—";
  const ms = value =>
    value === undefined
      ? "—"
      : (value > 0 && value < 0.01
          ? "<0.01"
          : value.toLocaleString(undefined, { maximumFractionDigits: 2 })) + " ms";
  const mean = row => (row.replies ? ms(row.total_ms / row.replies) : "—");
  const age = (timestamp, now) => {
    if (!timestamp) {
      return "—";
    }

    const seconds = Math.max(0, now - timestamp);
    if (seconds < 1) {
      // Older FTL snapshots only provided whole Unix seconds.
      if (Number.isSafeInteger(timestamp) && Number.isSafeInteger(now)) {
        return "<1 s ago";
      }

      const elapsed = Math.floor(seconds * 1000 + 0.0005);
      return elapsed < 1 ? "<1 ms ago" : number(Math.min(elapsed, 999)) + " ms ago";
    }

    if (seconds < 60) {
      return Math.floor(seconds) + " s ago";
    }

    if (seconds < 3600) {
      return Math.floor(seconds / 60) + " min ago";
    }

    return Math.floor(seconds / 3600) + " h ago";
  };

  const serverName = (row, rows) => {
    const label = row.endpoint + "#" + row.port;
    // DoH paths are private. Distinguish pools sharing a visible endpoint.
    const peers = rows.filter(item => item.endpoint === row.endpoint && item.port === row.port);
    return peers.length > 1 ? label + " (" + (peers.indexOf(row) + 1) + ")" : label;
  };

  const failures = row => row.servfail + row.refused + row.other_error;
  const repeated = (count, samples, share = 0.01) =>
    count >= 3 && samples >= 20 && count >= share * samples;

  // Use the same sample for every upstream metric, including optimizer replies.
  const dnsWarning = row => row.consecutive >= 3 || repeated(failures(row), row.replies);
  const validationWarning = row => repeated(row.bogus, row.replies);
  const slowWarning = row => repeated(row.slow, row.replies, 0.05);
  const socketWarning = row =>
    row.connection_errors >= 3 && row.connection_errors >= row.sent * 0.01;
  // An encrypted endpoint can contain a certificate name before the address.
  // Hostnames and shared address space alone cannot tell us where the server runs.
  function serverLocation(row) {
    const host = row.endpoint
      .split("://")
      .at(-1)
      .split("@")
      .at(-1)
      .replaceAll(/^\[|\]$/gu, "")
      .split("%", 1)[0]
      .toLowerCase();
    if (["localhost", "::1", "0:0:0:0:0:0:0:1"].includes(host)) {
      return "device";
    }

    if (utils.validateIPv4(host)) {
      const [a, b] = host.split(".").map(Number);
      if (a === 127) {
        return "device";
      }

      if (
        a === 10 ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254)
      ) {
        return "network";
      }

      if (a === 100 && b >= 64 && b <= 127) {
        return "unknown";
      }

      return "external";
    }

    if (utils.validateIPv6(host)) {
      if (/^(?:f[cd][a-f0-9]{2}|fe[89ab][a-f0-9]):/u.test(host)) {
        return "network";
      }

      if (/^[23][a-f0-9]{3}:/u.test(host)) {
        return "external";
      }
    }

    return "unknown";
  }

  const slowAdvice = {
    device: "Check the load on this device.",
    network: "Check this server and your local network.",
    external: "Try another DNS provider.",
    unknown: "Check this server or try another provider.",
  };

  const slowCount = (slow, replies) =>
    `${number(slow)} of ${number(replies)} replies took over 100 ms.`;

  function dnsErrorStatus(row) {
    if (row.consecutive) {
      return row.consecutive > 1
        ? `${number(row.consecutive)} errors in a row. `
        : "The latest reply failed. ";
    }

    // Recovery is per server. The affected name may still fail.
    return row.recoveries ? "Later replies worked again. " : "";
  }

  const dnsErrorAdvice = row =>
    row.refused && row.refused >= failures(row) / 2
      ? "Allow Pi-hole on this server."
      : "Check the Query Log for the failing name.";
  function pressure(resolver) {
    return (
      resolver.inserted >= 100 &&
      resolver.evicted >= 10 &&
      resolver.evicted >= resolver.inserted * 0.01
    );
  }

  function refreshError(row) {
    return (
      repeated(row.refresh_errors + row.refresh_bogus, row.refresh_replies) ||
      row.refresh_bogus >= 3
    );
  }

  // These are expired forward records, which can include background work.
  function unansweredWarning(resolver) {
    return repeated(resolver.unanswered, resolver.forwarded);
  }

  function refreshAdvice(row) {
    // A code can be attributed to refreshes only if there is no ambiguity.
    if (row.refresh_errors && row.refresh_errors === failures(row)) {
      if (row.servfail === row.refresh_errors) {
        return "Check the Query Log for the failing name.";
      }

      if (row.refused === row.refresh_errors) {
        return "Allow Pi-hole on this server.";
      }
    }

    return "See the Upstreams tab for details.";
  }

  const poolName = row =>
    row.transport +
    " · " +
    row.name +
    (row.host === row.name ? "" : " @ " + row.host) +
    "#" +
    row.port;
  const pooled = row => row.transport === "DoT" || row.transport === "DoH";
  const setup = row => (row.conns_opened ? ms(row.setup_ms / row.conns_opened) : "—");
  const lowReuse = row =>
    pooled(row) && row.queries_total >= 20 && row.queries_reused < row.queries_total / 2;
  const transportProblem = row =>
    repeated(row.failed, row.queries_total + row.failed) || (!row.queries_total && row.failed >= 3);

  function transportFailure(row) {
    return (
      `${number(row.failed)} of ${number(row.queries_total + row.failed)} requests failed. ` +
      (row.timeouts ? "Check that the server is reachable." : "Check the server name and port.")
    );
  }

  const reuseAdvice = row =>
    row.conns_dead_on_reuse
      ? "The server or network closes idle connections."
      : row.conns_reaped_idle
        ? "This is normal when queries are far apart."
        : "The server closes connections after each reply.";

  function analyze(snapshot, add) {
    const { upstreams: rows, resolver, encryption: pools } = snapshot;
    for (const pool of pools) {
      transportAdvice(pool, add);
    }

    if (unansweredWarning(resolver)) {
      add(
        "cache",
        "Check for missing replies",
        `${number(resolver.unanswered)} of ${number(resolver.forwarded)} queries got no reply.`,
        { watch: "missing" }
      );
    }

    // Surface ongoing error streaks before less urgent timing checks.
    for (const row of rows.toSorted((a, b) => b.consecutive - a.consecutive)) {
      serverAdvice(row, add, snapshot);
    }

    cacheAdvice(resolver, rows, add);
  }

  function serverAdvice(row, add, snapshot) {
    const name = serverName(row, snapshot.upstreams);
    const checkServer = (heading, text, level, options) =>
      add("upstream", heading + " · " + name, text, { row, level, ...options });
    if (socketWarning(row)) {
      checkServer(
        "Check connectivity",
        `${number(row.connection_errors)} connection errors. Check the server address and port.`,
        "warning",
        { watch: "socket" }
      );
    }

    errorAdvice(row, checkServer);

    if (slowWarning(row)) {
      const updatesOnly = row.slow === row.refresh_slow;
      checkServer(
        updatesOnly ? "Slow cache updates" : "Check slow replies",
        updatesOnly
          ? "Clients were not affected."
          : slowCount(row.slow, row.replies) +
              ` The slowest took ${ms(row.max_ms)}. ` +
              slowAdvice[serverLocation(row)],
        updatesOnly ? "info" : "warning",
        { watch: "slow" }
      );
    }

    serverContext(row, checkServer, snapshot);
  }

  function queryFilter(snapshot, row, filter) {
    if (!filter) {
      return;
    }

    const params = new URLSearchParams(filter);
    // HTTP paths are private and absent from the statistics. Do not guess
    // which Query Log upstream matches a redacted endpoint.
    if (row && (!row.endpoint.includes("://") || row.endpoint.startsWith("tls://"))) {
      params.set("upstream", row.endpoint + "#" + row.port);
    }

    params.set("from", Math.floor(snapshot.now - snapshot.uptime));
    params.set("until", Math.ceil(snapshot.now));
    return params;
  }

  function queryFilters(rows) {
    const filters = [];
    if (rows.some(row => row.bogus > row.refresh_bogus)) {
      filters.push("dnssec=BOGUS");
    }

    for (const code of ["servfail", "refused"]) {
      if (rows.some(row => row[code] && failures(row) > row.refresh_errors)) {
        filters.push("reply=" + code.toUpperCase());
      }
    }

    if (rows.some(row => row.nxdomain > row.refresh_nxdomain)) {
      filters.push("reply=NXDOMAIN");
    }

    return filters;
  }

  function errorFilter(row) {
    if (failures(row) === row.refresh_errors) {
      return;
    }

    if (row.refused && row.refused >= failures(row) / 2) {
      return "reply=REFUSED";
    }

    return row.servfail ? "reply=SERVFAIL" : undefined;
  }

  // Count only attributes visible in the Query Log. FTL can mask one or both
  // columns, even for part of the window after a privacy setting changes.
  function queryCounts(queries) {
    const names = new Map();
    const clients = new Set();
    let hiddenNames = false;
    let hiddenClients = false;
    let reverse = 0;
    let overlap = 0;
    for (const query of queries) {
      const domain = query.domain?.toLowerCase();
      const ip = query.client?.ip;
      if (!dnsTraffic.known(domain)) {
        hiddenNames = true;
      } else {
        names.set(domain, (names.get(domain) ?? 0) + 1);
      }

      if (!dnsTraffic.visible(ip)) {
        hiddenClients = true;
      } else {
        clients.add(ip);
      }

      if (query.type === "PTR") {
        reverse++;
      }

      if (query.dnssec === "BOGUS" && query.reply.type === "SERVFAIL") {
        overlap++;
      }
    }

    return { names, clients, hiddenNames, hiddenClients, reverse, overlap };
  }

  function queryShare(part, count) {
    if (part < count) {
      return number(part) + " of " + number(count);
    }

    if (count === 1) {
      return "This query";
    }

    return count === 2 ? "Both" : "All " + number(count);
  }

  // Pi-hole's own DS and DNSKEY checks are never counted as devices.
  function requesters(internal, hiddenClients, clients) {
    if (internal.length > 0) {
      const types = [...new Set(internal.map(q => q.type))].join(" and ");
      return (
        number(internal.length) +
        " internal " +
        types +
        (internal.length === 1 ? " check" : " checks")
      );
    }

    if (hiddenClients) {
      return "clients hidden";
    }

    return number(clients.size) + (clients.size === 1 ? " client" : " clients");
  }

  function correlate({ queries, recordsFiltered }, filter) {
    const count = queries.length;
    if (!count) {
      return "No matching entries in the Query Log.";
    }

    const { names, clients, hiddenNames, hiddenClients, reverse, overlap } = queryCounts(queries);
    const parts = [
      count < recordsFiltered
        ? `Newest ${number(count)} of ${number(recordsFiltered)} matches`
        : count === 1
          ? "1 logged query"
          : number(count) + " logged queries",
      hiddenNames ? "names hidden" : number(names.size) + (names.size === 1 ? " name" : " names"),
    ];
    const internal = queries.filter(q => q.client && dnsTraffic.keyQuery(q));
    parts.push(requesters(internal, hiddenClients, clients));

    const text = [parts.join(" · ") + "."];
    if (overlap) {
      text.push(
        queryShare(overlap, count) +
          (filter.has("dnssec") ? " also returned SERVFAIL." : " also failed DNSSEC validation.")
      );
    }

    if (reverse) {
      text.push(
        count === 1
          ? "This was a reverse lookup (PTR)."
          : queryShare(reverse, count) + " were reverse lookups (PTR)."
      );
    }

    if (reverse > count / 2 && filter.get("reply") === "NXDOMAIN") {
      text.push("Most are devices without a hostname.");
    } else if (!hiddenNames && count > 1) {
      for (const [name, hits] of names) {
        if (hits > count / 2) {
          text.push(
            hits === count
              ? `All were for ${name}.`
              : `${number(hits)} of ${number(count)} were for ${name}.`
          );
          break;
        }
      }
    }

    if (filter.has("dnssec") && internal.length === count) {
      text.push(
        "These are Pi-hole's own DNSSEC checks.",
        keyAdvice(
          internal.some(q => q.type === "DS"),
          internal.some(q => q.type === "DNSKEY")
        )
      );
    }

    return text.join(" ");
  }

  function keyAdvice(ds, dnskey) {
    const types = ds && dnskey ? "DS and DNSKEY" : ds ? "DS" : "DNSKEY";
    return (
      `Check whether the upstream blocks ${types} requests from Pi-hole. ` +
      (ds
        ? "Without a DS record, it must send signed proof."
        : "Check that it returns the zone's keys and signatures.")
    );
  }

  // One response can carry a DNS error and fail local validation. Aggregate
  // counters cannot establish the overlap, so never add the counts together.
  function errorAdvice(row, show) {
    const validation = validationWarning(row);
    const errors = dnsWarning(row);
    const count = failures(row);
    if (validation && errors && row.refresh_bogus < row.bogus && row.refresh_errors < count) {
      show(
        "Check DNS and DNSSEC failures",
        `${dnsErrorStatus(row)}Check the Query Log for the failing name.`,
        "warning",
        { filter: "dnssec=BOGUS", watch: "combined" }
      );
      return;
    }

    if (validation) {
      const updatesOnly = row.refresh_bogus === row.bogus;
      show(
        updatesOnly ? "DNSSEC rejected cache updates" : "Investigate DNSSEC failures",
        `${number(row.bogus)} of ${number(row.replies)} replies failed DNSSEC validation. ` +
          (updatesOnly
            ? "Clients were not affected."
            : "Check the Query Log for the failing name."),
        updatesOnly ? "info" : "warning",
        { filter: updatesOnly ? undefined : "dnssec=BOGUS", watch: "validation" }
      );
    }

    if (errors) {
      const updatesOnly = count === row.refresh_errors;
      show(
        updatesOnly ? "Cache updates returned errors" : "Check DNS errors",
        `${number(count)} of ${number(row.replies)} replies contained DNS errors. ` +
          (updatesOnly ? refreshAdvice(row) : dnsErrorStatus(row) + dnsErrorAdvice(row)),
        updatesOnly ? "info" : "warning",
        { filter: errorFilter(row), watch: "errors" }
      );
    }
  }

  // DoH paths are private. Two resolvers can have the same visible address.
  // Never attribute one pool's successes to an ambiguous upstream.
  function parallelResult(row, snapshot) {
    const [scheme, address] = row.endpoint.split("://");
    const fallback = "Another server likely answered first.";
    if (
      !address ||
      snapshot.upstreams.some(
        other => other !== row && other.endpoint === row.endpoint && other.port === row.port
      )
    ) {
      return fallback;
    }

    const protocol = { tls: "DoT", https: "DoH", h3: "DoH3", doq: "DoQ", quic: "DoQ" }[scheme];
    const matches = snapshot.encryption.filter(pool => {
      const host = pool.host.includes(":") ? "[" + pool.host + "]" : pool.host;
      return (
        pool.port === row.port &&
        pool.transport === protocol &&
        (address === pool.name + "@" + host || (pool.name === pool.host && address === host))
      );
    });
    if (matches.length !== 1 || !matches[0].active || !matches[0].queries_total) {
      return fallback;
    }

    const pool = matches[0];
    return `The server answered ${number(pool.queries_total)} encrypted queries, but another one was faster.`;
  }

  function serverContext(row, show, snapshot) {
    if (
      snapshot.all_servers &&
      row.sent >= 20 &&
      row.replies < row.sent * 0.05 &&
      !socketWarning(row)
    ) {
      show(
        row.replies ? "Few replies selected" : "No replies selected",
        parallelResult(row, snapshot),
        "info"
      );
    }

    if (repeated(row.truncated, row.replies, 0.05)) {
      show("Large DNS replies", "If lookups fail, allow DNS over TCP in your network.", "info");
    }

    if (repeated(row.retries, row.sent, 0.05)) {
      show(
        "Retries add traffic",
        `${number(row.retries)} of ${number(row.sent)} queries were retried.`,
        "info"
      );
    }

    if (repeated(row.nxdomain, row.replies, 0.5)) {
      show(
        "Many names do not exist",
        `${number(row.nxdomain)} of ${number(row.replies)} names were not found.`,
        "info",
        { filter: row.nxdomain > row.refresh_nxdomain ? "reply=NXDOMAIN" : undefined }
      );
    }

    if (repeated(row.stale, row.replies)) {
      show(
        "The upstream used expired records",
        `${number(row.stale)} answers came from the server's expired cache.`,
        "info"
      );
    }
  }

  function cacheAdvice(resolver, rows, add) {
    const { cache_size: capacity, evicted } = resolver;
    if (!capacity) {
      add("cache", "Caching is off", "Every lookup goes to an upstream server.", { level: "info" });
      return;
    }

    if (pressure(resolver)) {
      add(
        "cache",
        "Review the cache size",
        `${number(evicted)} records were dropped early. Try a larger cache.`,
        { watch: "evictions" }
      );
    }

    const count = total(rows.map(row => total(row.ttl)));
    const brief = total(rows.map(row => row.ttl[0] + row.ttl[1]));
    if (repeated(brief, count, 0.5)) {
      add(
        "cache",
        "Short lifetimes limit reuse",
        `${number(brief)} of ${number(count)} answers expire within 30 seconds.`,
        { level: "info" }
      );
    }

    const refreshes = sum(rows, "refresh_replies");
    const short = sum(rows, "refresh_short");
    const positive = sum(rows, "refresh_positive");
    if (refreshes && repeated(short, positive, 0.5)) {
      add(
        "cache",
        "Updates often arrive close to expiry",
        `${number(short)} of ${number(positive)} updates expire within 30 seconds.`,
        { level: "info" }
      );
    }
  }

  function transportAdvice(row, add) {
    const name = poolName(row);
    if (!row.active) {
      add("encryption", "Inactive upstream · " + name, "Check its address in the DNS settings.", {
        level: "danger",
        pool: row,
        watch: "transport",
      });
      return;
    }

    if (transportProblem(row)) {
      add("encryption", "Check encrypted connections · " + name, transportFailure(row), {
        pool: row,
        watch: "transport",
      });
      return;
    }

    const explain = (heading, text) =>
      add("encryption", heading + " · " + name, text, { level: "info" });
    if (row.setup_failed >= 3) {
      explain(
        "Some connections needed another attempt",
        `${number(row.setup_failed)} connections failed at first.`
      );
    }

    if (!pooled(row)) {
      return;
    }

    if (lowReuse(row)) {
      explain("Few queries reused a connection", reuseAdvice(row));
    }

    const offered = row.handshakes_resumed + row.handshakes_full_fallback;
    if (offered >= 10 && row.handshakes_full_fallback >= offered * 0.8) {
      explain(
        "Most saved sessions needed a full handshake",
        `The server resumed ${number(row.handshakes_resumed)} of ${number(offered)} saved sessions.`
      );
    }
  }

  return {
    analyze,
    correlate,
    keyAdvice,
    errorFilter,
    queryFilters,
    queryFilter,
    number,
    sum,
    total,
    percent,
    ms,
    mean,
    age,
    serverName,
    failures,
    repeated,
    dnsWarning,
    validationWarning,
    slowWarning,
    socketWarning,
    serverLocation,
    slowAdvice,
    slowCount,
    dnsErrorAdvice,
    dnsErrorStatus,
    pressure,
    unansweredWarning,
    refreshError,
    refreshAdvice,
    poolName,
    pooled,
    setup,
    lowReuse,
    transportProblem,
    transportFailure,
    reuseAdvice,
  };
})();
