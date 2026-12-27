/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

"use strict";

// Shared by DNS Insights and individual queries. No polling and no DNS probes.
globalThis.dnsTraffic = (function () {
  const limit = 1000;
  const number = value => value.toLocaleString();
  const clock = time => new Date(time * 1000).toLocaleTimeString();
  const span = seconds =>
    seconds >= 120 ? number(Math.round(seconds / 60)) + " minutes" : number(seconds) + " seconds";
  const known = name => Boolean(name && name !== "hidden" && !name.includes("*"));
  const visible = ip => Boolean(ip && ip !== "0.0.0.0" && ip !== "::");
  const remote = q =>
    visible(q.client.ip) && q.client.ip !== "::1" && !q.client.ip.startsWith("127.");
  const completed = q => !["NONE", "UNKNOWN"].includes(q.reply.type);
  // A truncated UDP reply is followed by the same request over TCP.
  const unanswered = q => !completed(q) && q.dnssec !== "TRUNCATED";
  // Validating resolvers, browsers and reverse lookups ask for names that
  // may not exist. A missing name is the expected answer there.
  const routine = q =>
    q.reply.type === "NXDOMAIN" &&
    (["DS", "DNSKEY", "PTR"].includes(q.type) || /^_\d+\._[a-z]+\./u.test(q.domain));
  const timed = q => completed(q) && q.reply.time > 0;
  const slow = q => timed(q) && q.reply.time > 0.1;
  const failed = q => ["REFUSED", "SERVFAIL"].includes(q.reply.type) || q.dnssec === "BOGUS";
  const keyQuery = q => q.client.ip === "::" && ["DS", "DNSKEY"].includes(q.type);
  const keyFor = q => JSON.stringify([q.domain.toLowerCase(), q.type, q.client.ip]);
  const median = values => {
    const sorted = values.toSorted((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };

  // Use only recorded Extended DNS Errors. Indeterminate and bogus
  // are intentionally less specific than missing signatures or proofs.
  function validationReason(code) {
    const meanings = {
      1: "Unsupported key algorithm.",
      2: "Unsupported DS digest.",
      5: "Validation was inconclusive.",
      6: "Validation failed. A server error can cause this too.",
      7: "A signature expired. Check the clock.",
      8: "A signature is not valid yet. Check the clock.",
      9: "A key was missing.",
      10: "A signature was missing.",
      11: "No usable signing key.",
      12: "A proof of absence was missing.",
      13: "A cached error.",
      22: "No server was reachable.",
      23: "A network error.",
      24: "The reply contained invalid data.",
      25: "The signature dates are invalid.",
      27: "Unsupported NSEC3 settings.",
    };
    return meanings[code] ?? "Another validation error.";
  }

  function relatedFailures(keys) {
    return [
      ...new Set(
        keys
          .filter(q => q.dnssec === "BOGUS")
          .map(q => q.type + " for " + q.domain + (q.upstream ? " via " + q.upstream : ""))
      ),
    ].slice(0, 3);
  }

  async function read(filters) {
    const params = new URLSearchParams({ ...filters, length: limit });
    const result = await $.getJSON(document.body.dataset.apiurl + "/queries?" + params);
    const rows = result.queries.toSorted((a, b) => a.time - b.time);
    return { rows, total: result.recordsFiltered, partial: result.recordsFiltered > rows.length };
  }

  function group(rows, key) {
    const groups = new Map();
    for (const q of rows) {
      const id = key(q);
      if (!groups.has(id)) {
        groups.set(id, []);
      }

      groups.get(id).push(q);
    }

    return Array.from(groups, ([, items]) => items);
  }

  // A candidate dependency must have the same DNS suffix, label by label,
  // and start near the original lookup. Never count it twice in a burst.
  function dependencies(requests, rows) {
    const keys = rows.filter(q => keyQuery(q));
    const nearby = new Set();
    const followups = new Set();
    let matches = 0;
    for (const q of requests) {
      const name = q.domain.toLowerCase();
      if (!known(name)) {
        continue;
      }

      let found = false;
      for (const check of keys) {
        const delay = check.time - q.time;
        const zone = check.domain.toLowerCase();
        if (
          delay >= 0 &&
          delay <= 10 &&
          known(zone) &&
          (name === zone || name.endsWith("." + zone))
        ) {
          followups.add(check);
          if (delay <= 1) {
            nearby.add(check);
            found = true;
          }
        }
      }

      if (found) {
        matches++;
      }
    }

    return { matches, keys: [...nearby], withinTenSeconds: followups.size };
  }

  function cadence(rows) {
    if (rows.length < 4) {
      return;
    }

    const gaps = rows.slice(1).map((q, i) => q.time - rows[i].time);
    const typical = median(gaps);
    const regular = gaps.filter(gap => Math.abs(gap - typical) <= typical * 0.15);
    if (typical >= 1 && regular.length >= 0.75 * gaps.length) {
      return Math.round(typical);
    }
  }

  // A missing log reply can also be work in progress. Give it time to finish.
  function issue(q, until) {
    if (!completed(q)) {
      return unanswered(q) && until - q.time >= 30 ? "No recorded reply" : "";
    }

    if (failed(q)) {
      return "Failed lookup";
    }

    if (q.reply.type === "NXDOMAIN") {
      return routine(q) ? "" : "Name not found";
    }

    return slow(q) ? "Slow lookup" : "";
  }

  function incidents(rows, until) {
    const candidates = rows.filter(q => remote(q) && known(q.domain) && issue(q, until));
    const groups = group(candidates, q => keyFor(q) + issue(q, until));
    const results = [];
    for (const items of groups) {
      const first = items[0];
      const last = items.at(-1);
      const kind = issue(first, until);
      if (items.length < 3 && !(items.length >= 2 && failed(first))) {
        continue;
      }

      const identity = keyFor(first);
      const recovery = rows.find(
        q =>
          q.time > last.time &&
          keyFor(q) === identity &&
          completed(q) &&
          !failed(q) &&
          q.reply.type !== "NXDOMAIN" &&
          (kind !== "Slow lookup" || (timed(q) && !slow(q)))
      );
      results.push({
        first,
        last,
        kind,
        count: items.length,
        interval: cadence(items),
        recovery,
        related: dependencies(items, rows),
      });
    }

    return results.toSorted((a, b) => b.count - a.count);
  }

  // Only short names that repeatedly fail on the same client. A matching
  // fully qualified answer nearby often just means a search suffix worked.
  function serviceMisses(rows, recent) {
    const short = rows.filter(
      q =>
        remote(q) &&
        known(q.domain) &&
        !q.domain.includes(".") &&
        ["A", "AAAA"].includes(q.type) &&
        q.reply.type === "NXDOMAIN" &&
        ["CACHE", "CACHE_STALE", "FORWARDED", "SPECIAL_DOMAIN"].includes(q.status)
    );
    const hits = new Set(
      recent
        .filter(
          q => q.reply.type === "IP" && ["CACHE", "CACHE_STALE", "FORWARDED"].includes(q.status)
        )
        .map(q => JSON.stringify([q.client.ip, q.domain.toLowerCase().split(".", 1)[0]]))
    );
    const byName = q => JSON.stringify([q.client.ip, q.domain.toLowerCase()]);
    const results = [];
    for (const items of group(short, byName)) {
      if (items.length < 6 || hits.has(byName(items[0]))) {
        continue;
      }

      // A and AAAA in a single attempt are not separate retries.
      const attempts = [];
      for (const q of items.toSorted((a, b) => a.time - b.time)) {
        if (attempts.length === 0 || q.time - attempts.at(-1).time >= 1) {
          attempts.push(q);
        }
      }

      if (attempts.length >= 5 && attempts.at(-1).time - attempts[0].time >= 60) {
        results.push({
          first: attempts[0],
          count: items.length,
          attempts: attempts.length,
          interval: cadence(attempts),
        });
      }
    }

    return results.toSorted((a, b) => b.count - a.count);
  }

  // A DNS response time ends at Pi-hole. A repeat is a clue, not proof
  // that a packet was lost. Ignore parallel opens and normal A/AAAA pairs.
  function possibleRetries(rows) {
    const positive = rows.filter(
      q =>
        remote(q) &&
        known(q.domain) &&
        ["A", "AAAA"].includes(q.type) &&
        q.reply.type === "IP" &&
        ["CACHE", "CACHE_STALE", "FORWARDED"].includes(q.status) &&
        timed(q) &&
        q.reply.time <= 0.1 &&
        !failed(q)
    );
    const pairs = [];
    for (const items of group(positive, keyFor)) {
      if (cadence(items)) {
        continue;
      }

      for (let i = 1; i < items.length; i++) {
        const gap = items[i].time - items[i - 1].time;
        if (gap >= 0.5 && gap <= 3) {
          pairs.push(items[i]);
        }
      }
    }

    return group(pairs, q => q.client.ip)
      .map(items => ({
        ip: items[0].client.ip,
        count: items.length,
        names: new Set(items.map(q => q.domain.toLowerCase())).size,
      }))
      .filter(r => r.count >= 5 && r.names >= 3)
      .toSorted((a, b) => b.count - a.count);
  }

  function timeline(rows, from, until) {
    const entries = rows.filter(q => remote(q) && issue(q, until));
    if (entries.length === 0) {
      return [];
    }

    const width = Math.max(1, Math.ceil((until - from) / 12));
    return group(entries, q => Math.floor((q.time - from) / width)).map(items => {
      const start = from + width * Math.floor((items[0].time - from) / width);
      return {
        start,
        end: Math.min(start + width, until),
        count: items.length,
        missing: items.filter(q => unanswered(q)).length,
        slow: items.filter(q => slow(q)).length,
        failed: items.filter(q => failed(q)).length,
        negative: items.filter(q => q.reply.type === "NXDOMAIN").length,
      };
    });
  }

  function routeFor(q, rules) {
    const name = q.domain.toLowerCase();
    return rules
      .map(rule => rule.split(","))
      .find(
        ([active, , target, zone]) =>
          active === "true" &&
          zone &&
          (name === zone.toLowerCase() || name.endsWith("." + zone.toLowerCase())) &&
          (target === q.upstream || target + "#53" === q.upstream)
      );
  }

  // Persist only numeric summaries. Counters are process totals. Query Log
  // measurements describe just the requested window.
  function counters(snapshot) {
    const sum = (rows, key) => rows.reduce((n, row) => n + row[key], 0);
    const servers = snapshot.upstreams;
    const pools = snapshot.encryption.filter(p => p.active && ["DoT", "DoH"].includes(p.transport));
    return {
      replies: sum(servers, "replies"),
      ms: sum(servers, "total_ms"),
      slow: sum(servers, "slow"),
      bogus: sum(servers, "bogus"),
      errors: sum(servers, "servfail") + sum(servers, "refused") + sum(servers, "other_error"),
      forwards: snapshot.resolver.forwarded,
      missing: snapshot.resolver.unanswered,
      exchanges: sum(pools, "queries_total"),
      reused: sum(pools, "queries_reused"),
      refreshes: sum(servers, "refresh_replies"),
      slowRefreshes: sum(servers, "refresh_slow"),
    };
  }

  function difference(before, now) {
    if (now.started >= before.until && now.started > before.started) {
      return now.totals;
    }

    if (Math.abs(before.started - now.started) > 2) {
      return;
    }

    const delta = {};
    for (const [key, value] of Object.entries(now.totals)) {
      delta[key] = value - before.totals[key];
      if (!Number.isFinite(delta[key]) || delta[key] < 0) {
        return;
      }
    }

    return delta;
  }

  return {
    limit,
    number,
    clock,
    span,
    known,
    visible,
    remote,
    timed,
    completed,
    unanswered,
    routine,
    slow,
    failed,
    keyQuery,
    validationReason,
    relatedFailures,
    read,
    dependencies,
    cadence,
    serviceMisses,
    possibleRetries,
    incidents,
    timeline,
    routeFor,
    counters,
    difference,
  };
})();
