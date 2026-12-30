/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2017 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global apiFailure:false, utils:false */

"use strict";

function eventsource() {
  const $alertInfo = $("#alertInfo");
  const $alertSuccess = $("#alertSuccess");
  const outputElement = document.getElementById("output");
  const gravityBtn = document.getElementById("gravityBtn");
  const csrfToken = document.querySelector('meta[name="csrf-token"]').getAttribute("content");
  const url = `${document.body.dataset.apiurl}/action/gravity?color=true`;

  outputElement.replaceChildren();

  if (!outputElement.classList.contains("d-none")) {
    outputElement.classList.add("d-none");
  }

  $alertSuccess.addClass("d-none");
  $alertInfo.removeClass("d-none");

  fetch(url, {
    method: "POST",
    headers: { "X-CSRF-TOKEN": csrfToken },
  })
    .then(response => {
      if (response.ok) {
        return response;
      }

      // An error arrives before any output, so the page reports it itself
      apiFailure(response);
      throw new Error(response.status === 409 ? "Gravity is already running" : response.statusText);
    })
    // Retrieve the response as ReadableStream
    .then(response =>
      handleResponseStream({
        response,
        outputElement,
        alertInfo: $alertInfo,
        gravityBtn,
        alertSuccess: $alertSuccess,
      })
    )
    .catch(error => {
      $alertInfo.addClass("d-none");
      utils.showAlert("error", "", "Gravity could not be started", error.message);
      gravityBtn.removeAttribute("disabled");
    });
}

function handleResponseStream({ response, outputElement, alertInfo, gravityBtn, alertSuccess }) {
  outputElement.classList.remove("d-none");

  const reader = response.body.getReader();

  return readGravityOutput(reader, outputElement)
    .then(() => {
      // Only the final status counts. FTL can report a failure after HTTP 200.
      if (outputElement.textContent.trimEnd().endsWith("[✓] Done.")) {
        alertSuccess.removeClass("d-none");
      }
    })
    .catch(error => {
      utils.showAlert("error", "", "Gravity output interrupted", error.message);
    })
    .finally(() => {
      alertInfo.addClass("d-none");
      gravityBtn.removeAttribute("disabled");
    });
}

async function readGravityOutput(reader, outputElement) {
  const decoder = new TextDecoder();
  let pending = "";
  while (true) {
    // Each read depends on the previous chunk and the end-of-stream flag.
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    const text = decoder.decode(value, { stream: !done });
    if (text) {
      // A chunk can split a UTF-8 character, an ANSI sequence or a progress line.
      const lines = (pending + text).split("\n");
      pending = lines.at(-1);
      parseLines(outputElement, lines);
    }

    if (done) {
      return;
    }
  }
}

function parseLines(outputElement, lines) {
  // Replace only the unfinished line, keeping completed lines and selections intact.
  outputElement.lastElementChild?.remove();
  for (const [index, text] of lines.entries()) {
    // Gravity uses a carriage return and erase code to overwrite progress.
    const visible = (text.split("\r").findLast(Boolean) ?? "").replace("\u{1B}[K", "");
    let line = utils.escapeHtml(visible);

    // Track the number of opening spans
    let spanCount = 0;

    // Mapping of ANSI escape codes to their corresponding CSS class names.
    const ansiMappings = {
      "\u{1B}[1m": "fw-bold", //COL_BOLD
      "\u{1B}[90m": "log-gray", //COL_GRAY
      "\u{1B}[91m": "log-red", //COL_RED
      "\u{1B}[32m": "log-green", //COL_GREEN
      "\u{1B}[33m": "log-yellow", //COL_YELLOW
      "\u{1B}[94m": "log-blue", //COL_BLUE
      "\u{1B}[95m": "log-purple", //COL_PURPLE
      "\u{1B}[96m": "log-cyan", //COL_CYAN
    };

    // Create a regex that matches all ANSI codes (including reset)
    /* eslint-disable-next-line regexp/no-control-character, no-control-regex */
    const ansiRegex = /\u{1B}\[(?:1|90|91|32|33|94|95|96|0)m/gu;

    // Process the line sequentially, replacing ANSI codes with their corresponding HTML spans
    // we use a counter to keep track of how many spans are open and close the correct number of spans when we encounter a reset code
    /* eslint-disable-next-line unicorn/prefer-string-replace-all */
    line = line.replace(ansiRegex, match => {
      if (match === "\u{1B}[0m") {
        // Reset/close all open spans
        const closingTags = "</span>".repeat(spanCount);
        spanCount = 0;
        return closingTags;
      }

      if (Object.hasOwn(ansiMappings, match)) {
        // Opening span
        spanCount++;
        return `<span class="${ansiMappings[match]}">`;
      }

      return match; // Return unchanged if not recognized
    });

    const row = document.createElement("span");
    row.innerHTML = line;
    outputElement.append(row);
    if (index < lines.length - 1) {
      outputElement.append("\n");
    }
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const gravityBtn = document.getElementById("gravityBtn");

  gravityBtn.addEventListener("click", () => {
    gravityBtn.disabled = true;
    eventsource();
  });

  // Handle hiding of alerts
  const dataHideElements = document.querySelectorAll("[data-hide]");
  for (const element of dataHideElements) {
    element.addEventListener("click", () => {
      const hideClass = element.dataset.hide;
      const closestElement = element.closest(`.${hideClass}`);
      if (closestElement) {
        $(closestElement).addClass("d-none");
      }
    });
  }
});
