/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global utils:false, dnsTraffic:false */
"use strict";

// Keep the analysis independent of rendering and network access. The tables
// and their explanations use the same thresholds and snapshot.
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
      : value >= 1000
        ? (value / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " s"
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
      return "Just now";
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
    device: "Check the load on the Pi-hole host and its upstreams.",
    network: "Check the network link and load of this local server.",
    external: "Try a faster upstream.",
    unknown: "Check the network link, or try a faster upstream.",
  };

  function dnsErrorAdvice(row) {
    const errors = failures(row);
    const streak =
      row.consecutive > 1 ? ` The last ${number(row.consecutive)} replies were errors.` : "";
    const counts = `${number(errors)} of ${number(row.replies)} replies were errors.${streak} `;
    if (row.refused && row.refused >= errors / 2) {
      return counts + "Check that the server accepts queries from Pi-hole.";
    }

    if (row.servfail) {
      return (
        counts +
        "Analyze SERVFAIL below" +
        (row.bogus > row.refresh_bogus
          ? ", some may also fail DNSSEC."
          : " and check the server's log.")
      );
    }

    return counts + "Check the server's log for the affected name.";
  }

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
        return "The upstream returned SERVFAIL. Check its log.";
      }

      if (row.refused === row.refresh_errors) {
        return "The upstream refused them. Check its access rules.";
      }
    }

    return "The upstream returned errors. See Upstreams.";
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
      `${number(row.failed)} of ${number(row.queries_total + row.failed)} exchanges failed. ` +
      (row.timeouts ? "Check the firewall." : "Check the FTL log and the DNS settings.")
    );
  }

  const reuseAdvice = row =>
    row.conns_dead_on_reuse
      ? `${number(row.conns_dead_on_reuse)} connections had closed before reuse. Usually harmless.`
      : row.conns_reaped_idle
        ? `${number(row.conns_reaped_idle)} idle connections were closed.`
        : "Few queries can explain this.";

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

  function majorityName(names, count) {
    for (const [name, hits] of names) {
      if (hits > count / 2) {
        return hits === count
          ? `All were for ${name}.`
          : `${number(hits)} of ${number(count)} were for ${name}.`;
      }
    }
  }

  function querySummary({
    count,
    recordsFiltered,
    internal,
    names,
    clients,
    hiddenNames,
    hiddenClients,
  }) {
    const parts = [
      count < recordsFiltered
        ? `Newest ${number(count)} of ${number(recordsFiltered)} matches`
        : count === 1
          ? "1 logged query"
          : number(count) + " logged queries",
      hiddenNames
        ? "names hidden or incomplete"
        : number(names.size) + (names.size === 1 ? " name" : " names"),
    ];

    if (internal.length > 0) {
      const types = [...new Set(internal.map(q => q.type))].join(" and ");
      parts.push(
        number(internal.length) +
          " internal " +
          types +
          (internal.length === 1 ? " check" : " checks")
      );
    } else {
      parts.push(
        hiddenClients
          ? "client IPs hidden or incomplete"
          : number(clients.size) + (clients.size === 1 ? " client IP" : " client IPs")
      );
    }

    return parts;
  }

  function correlate({ queries, recordsFiltered }, filter) {
    const count = queries.length;
    if (!count) {
      return "No matching entries in the Query Log.";
    }

    const { names, clients, hiddenNames, hiddenClients, reverse, overlap } = queryCounts(queries);
    const internal = queries.filter(q => q.client && dnsTraffic.keyQuery(q));
    const parts = querySummary({
      count,
      recordsFiltered,
      internal,
      names,
      clients,
      hiddenNames,
      hiddenClients,
    });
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
      text.push("Often devices without a name. Check local records.");
    } else if (!hiddenNames && count > 1) {
      const main = majorityName(names, count);
      if (main) {
        text.push(main);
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
      `Check whether the upstream blocks ${types} requests. ` +
      (ds ? "An empty DS answer must be signed." : "Check the zone's keys.")
    );
  }

  // DoH paths are private. Two resolvers can have the same visible address.
  // Never attribute one pool's successes to an ambiguous upstream.
  // Only match a unique pool and a shared time interval. No names or query
  // identifiers cross the proxy boundary. Failure samples have second precision.
  function incidentEvidence(event, snapshot) {
    const servers = snapshot.upstreams.filter(
      row =>
        row.endpoint + "#" + row.port === event.upstream ||
        (row.endpoint.includes("://") && row.endpoint === event.upstream)
    );
    if (servers.length !== 1 || event.start < snapshot.now - snapshot.uptime) {
      return;
    }

    const pool = matchingPool(servers[0], snapshot);
    if (!pool?.failure_seconds) {
      return;
    }

    const samples = pool.failure_seconds.filter(
      item => item.at >= Math.floor(event.start) && item.at < Math.ceil(event.end)
    );
    const attempts = sum(samples, "setup");
    const exchanges = sum(samples, "exchanges");
    if (attempts || exchanges) {
      return {
        setup: attempts,
        exchanges,
        transport: pool.transport,
        ipv6: pool.host.includes(":"),
      };
    }
  }

  function linkChanges(link, before) {
    const delta = key => (before && link[key] >= before[key] ? link[key] - before[key] : 0);
    return {
      carrier: delta("carrier_changes"),
      errors: delta("rx_errors") + delta("tx_errors"),
      weak: link.running && link.wifi && link.dbm <= -75,
    };
  }

  function matchingPool(row, snapshot) {
    const [scheme, address] = row.endpoint.split("://");
    if (
      !address ||
      snapshot.upstreams.some(
        other => other !== row && other.endpoint === row.endpoint && other.port === row.port
      )
    ) {
      return;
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
    return matches.length === 1 && matches[0].active ? matches[0] : undefined;
  }

  function parallelResult(row, snapshot) {
    const pool = matchingPool(row, snapshot);
    if (!pool?.queries_total) {
      return "Another server may have answered first.";
    }

    return `${number(pool.queries_total)} ${pool.transport} exchanges with this server.`;
  }

  return {
    linkChanges,
    incidentEvidence,
    parallelResult,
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
    dnsErrorAdvice,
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
