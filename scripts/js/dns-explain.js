/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2026 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global dnsTraffic:false */
"use strict";

globalThis.explainDnsQuery = (function () {
  const { number, known, timed, completed, unanswered, failed, slow, dependencies, keyQuery } =
    dnsTraffic;
  function route(q, blocked) {
    if (keyQuery(q)) {
      return "Pi-hole sent this lookup itself to check DNSSEC.";
    }

    if (q.status === "CACHE_STALE") {
      return "Answered from an expired cache entry while Pi-hole refreshed it.";
    }

    if (q.status === "CACHE") {
      return "Answered from the cache.";
    }

    if (q.status.startsWith("EXTERNAL_BLOCKED")) {
      return "Your upstream server blocked this name.";
    }

    if (blocked) {
      return "Blocked by one of your lists or rules.";
    }

    if (q.status === "FORWARDED") {
      const endpoint = q.upstream?.replace(/(?<authority>:\/\/[^/?#]+)[/?].*$/u, "$<authority>");
      return endpoint
        ? `Pi-hole forwarded this lookup to ${endpoint}.`
        : "Pi-hole forwarded the lookup.";
    }

    if (q.status === "IN_PROGRESS") {
      return "The same lookup was already in progress.";
    }

    if (q.status.startsWith("RETRIED")) {
      return "Pi-hole retried this lookup.";
    }

    if (q.status === "SPECIAL_DOMAIN") {
      return "Pi-hole answered this special name itself.";
    }

    if (q.status === "DBBUSY") {
      return "Blocked because the list database was busy.";
    }

    return "Unknown how this request was handled.";
  }

  function replyTime(seconds) {
    const micro = seconds < 0.0001;
    const duration = (seconds * (micro ? 1e6 : 1000)).toLocaleString(undefined, {
      maximumFractionDigits: 2,
    });
    return `${duration} ${micro ? "µs" : "ms"}`;
  }

  function result(q, blocked) {
    const notes = [];
    if (q.dnssec === "TRUNCATED") {
      notes.push("The reply was too large, so the device asked again over TCP.");
    } else if (!completed(q)) {
      notes.push("No reply was recorded.");
    } else if (timed(q)) {
      notes.push(`Reply took ${replyTime(q.reply.time)}.`);
    }

    switch (q.dnssec) {
      case "ABANDONED": {
        notes.push("DNSSEC checking stopped before a verdict. See the FTL log.");
        break;
      }

      case "BOGUS": {
        notes.push("DNSSEC validation failed.");

        if (q.ede?.code >= 0) {
          notes.push(dnsTraffic.validationReason(q.ede.code));
        }

        break;
      }

      case "SECURE": {
        notes.push("DNSSEC validation succeeded.");

        break;
      }

      case "INSECURE": {
        notes.push("This name is not signed with DNSSEC.");

        break;
      }
      // No default
    }

    if (!blocked && q.reply.type === "NXDOMAIN") {
      notes.push(
        q.type === "PTR"
          ? "This address has no hostname."
          : dnsTraffic.routine(q)
            ? "This name does not exist. Devices check this by themselves, so this is normal."
            : "This name does not exist. Check the spelling."
      );
    } else if (!blocked && q.reply.type === "NODATA") {
      notes.push("No record of this type exists.");
    } else if (q.reply.type === "REFUSED") {
      notes.push("The server refused this request.");
    } else if (q.reply.type === "SERVFAIL" && q.dnssec !== "BOGUS") {
      notes.push("The server could not answer.");
    }

    return notes.join(" ");
  }

  // This dialog also works with archived queries outside FTL's live log.
  // Keep the sample local to the individual Query Log entry.
  const limit = 1000;
  async function read(filters) {
    const params = new URLSearchParams({ ...filters, length: limit });
    const page = await $.getJSON(document.body.dataset.apiurl + "/queries?" + params);
    const rows = page.queries.toSorted((a, b) => a.time - b.time);
    return { rows, total: page.recordsFiltered, partial: page.recordsFiltered > rows.length };
  }

  async function history(q, disk) {
    const data = await read({
      domain: q.domain,
      from: Math.max(0, q.time - 3600),
      until: q.time + 0.001,
      ...disk,
    });
    const same = data.rows.filter(
      row => row.type === q.type && row.time <= q.time && row.id !== q.id
    );
    if (same.length === 0) {
      return "No other lookups of this name in the last hour.";
    }

    const repeats = dnsTraffic.visible(q.client.ip)
      ? same.filter(row => row.client.ip === q.client.ip)
      : [];
    const forwarded = repeats.filter(item => item.status === "FORWARDED");
    const gap = dnsTraffic.cadence(forwarded);
    const count = test => number(same.filter(item => test(item)).length);
    const notes = [
      `Last hour: ${number(same.length)} ${same.length === 1 ? "lookup" : "lookups"}, ${count(slow)} slow, ${count(failed)} failed, ${count(row => unanswered(row))} unanswered.`,
    ];
    if (data.partial) {
      notes.push(`Based on the newest ${number(data.rows.length)} entries.`);
    }

    if (repeats.length > 1) {
      notes.push(
        `${number(repeats.length)} came from this client.` +
          (gap ? ` It repeats about every ${dnsTraffic.span(gap)}.` : "")
      );
    }

    return notes.join(" ");
  }

  async function security(q, disk) {
    const nearby = await read({ client_ip: "::", from: q.time, until: q.time + 1.001, ...disk });
    const { keys } = dependencies([q], nearby.rows);
    if (keys.length === 0) {
      return nearby.partial
        ? "No related DNSSEC lookups in the newest 1,000 entries."
        : "No related DNSSEC lookups found.";
    }

    const failures = dnsTraffic.relatedFailures(keys);
    const missing = keys.filter(row => unanswered(row)).length;
    const checks =
      keys.length === 1 ? "one DNSSEC lookup" : number(keys.length) + " DNSSEC lookups";
    return (
      `Pi-hole made ${checks} for this name.` +
      (missing ? ` ${number(missing)} got no reply.` : "") +
      (failures.length > 0 ? " Failed: " + failures.join(", ") + "." : "")
    );
  }

  return function (q, blocked, disk) {
    const dialog = document.createElement("dialog");
    dialog.className = "bg-body text-body rounded border p-4 shadow";
    dialog.style.width = "min(34rem, 94vw)";
    dialog.style.overflowWrap = "anywhere";
    dialog.setAttribute("aria-label", "Query explanation");
    function add(tag, text, style = "") {
      const node = document.createElement(tag);
      node.textContent = text;
      node.className = style;
      dialog.append(node);
      return node;
    }

    add("h2", "Why this result?", "h5");
    add(
      "p",
      q.type + " · " + q.domain + " · " + new Date(q.time * 1000).toLocaleString(),
      "small text-body-secondary"
    );
    add("p", route(q, blocked));
    add("p", result(q, blocked));
    if (known(q.domain)) {
      const source = disk ? { disk: true } : {};
      const show = async lookup => {
        const text = add("p", "Checking the Query Log...", "small text-body-secondary");
        text.setAttribute("role", "status");
        try {
          text.textContent = await lookup(q, source);
        } catch {
          text.textContent = "Could not load related entries.";
        }
      };

      // Queries run only after the user asks for an explanation.
      show(history);
      if (!keyQuery(q) && (q.status === "FORWARDED" || q.dnssec === "BOGUS")) {
        show(security);
      }
    } else {
      add("p", "No related entries for this name.");
    }

    const close = add("button", "Close", "btn btn-secondary btn-sm");
    close.type = "button";
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  };
})();
