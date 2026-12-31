/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2017 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

/* global utils:false, apiFailure:false*/

"use strict";
globalThis.toasts ??= {};

$(() => {
  // Handle hiding of alerts
  $("[data-hide]").on("click", function () {
    $(this)
      .closest("." + $(this).attr("data-hide"))
      .hide();
  });

  // Handle saving of settings
  $(".save-button").on("click", () => {
    saveSettings();
  });

  // Settings were saved right before this page was reloaded
  if (sessionStorage.getItem("settings-saved") !== null) {
    sessionStorage.removeItem("settings-saved");
    showSavedToast();
  }
});

function showSavedToast(oldToast = null) {
  utils.showAlert(
    "success",
    "fa-solid fa-fw fa-floppy-disk",
    "Successfully saved and applied settings",
    "",
    oldToast
  );
}

// Globally available function to set config values
// eslint-disable-next-line no-unused-vars
function setConfigValues(topic, key, value) {
  // If the value is an object, we need to recurse
  if (!("description" in value)) {
    for (const [subkey, subvalue] of Object.entries(value)) {
      // If the key is empty, we are at the top level
      const newKey = key === "" ? subkey : key + "." + subkey;
      setConfigValues(topic, newKey, subvalue);
    }

    return;
  }

  // else: we have a setting we can set
  const escapedKey = key.replaceAll(".", "\\.");
  const envTitle = $(`[data-configkeys~='${key}']`);

  if (
    envTitle.parents().parents().hasClass("settings-level-expert") &&
    envTitle.find(".expert-warning").length === 0
  ) {
    envTitle.append(
      '<span class="expert-warning">&nbsp;&nbsp;<i class="fas fa-wrench" title="Expert level setting"></i></span>'
    );
  }

  if (value.flags.restart_dnsmasq && envTitle.find(".restart-warning").length === 0) {
    envTitle.append(
      '<span class="restart-warning">&nbsp;&nbsp;<i class="fas fa-redo text-orange" title="Setting requires FTL restart on change"></i></span>'
    );
  }

  if (value.flags.env_var) {
    // If this setting has been set by environment variable, display a padlock in the section title
    if (envTitle.find(".env-warning").length === 0) {
      envTitle.append(
        '<span class="env-warning">&nbsp;&nbsp;<i class="fas fa-lock text-orange env-warning" title="Settings overwritten by an environment variable are read-only"></i></span>'
      );
    }

    $(`#${escapedKey}`).prop("disabled", "disabled");
  }

  switch (value.type) {
    case "enum (unsigned integer)": // fallthrough
    case "enum (string)": {
      // Remove all options from select
      $("#" + escapedKey + " option").remove();
      // Add allowed select items (if available)
      for (const allowedValue of value.allowed) {
        $("#" + escapedKey + "-" + allowedValue.item).prop("disabled", value.flags.env_var);
        const newopt = $("<option></option>")
          .attr("value", allowedValue.item)
          .text(allowedValue.description);
        $("#" + escapedKey).append(newopt);
      }

      // Select the current value
      $("#" + escapedKey)
        .val(value.value)
        .trigger("click");

      // Also select matching radio button (if any)
      $("#" + escapedKey + "-" + value.value).prop("checked", true);

      break;
    }

    case "boolean": {
      // Select checkboxes (if available)
      $("#" + escapedKey).prop("checked", value.value);

      break;
    }

    case "string array": {
      // Set input field values from array (if available)
      $("#" + escapedKey).val(value.value.join("\n"));
      break;
    }

    default: {
      // Set input field values (if available)
      // Set text if this is a <span> or <code> element
      if ($("#" + escapedKey).is("span") || $("#" + escapedKey).is("code")) {
        $("#" + escapedKey).text(value.value);
      } else {
        // Set value if this is an <input> element
        $("#" + escapedKey).val(value.value);
      }
    }
  }
}

// The configuration the page was filled from. Its ETag is only valid for this URL.
const configUrl = document.body.dataset.apiurl + "/config";
let configView = { url: configUrl, tag: null, config: {} };
globalThis.loadSettings = (section = "") => {
  const url = configUrl + section + "?detailed=true";
  return $.ajax({ url }).done((data, _, xhr) => {
    configView = { url, tag: xhr.getResponseHeader("ETag"), config: data.config };
  });
};

// Whether all settings being saved still have the value the page has loaded.
// Write-only values are masked and cannot be compared.
function unchanged(settings, original, current) {
  return Object.entries(settings).every(([key, value]) => {
    const before = original?.[key];
    const after = current?.[key];
    if ($.isPlainObject(value)) {
      return unchanged(value, before, after);
    }

    return (
      before?.flags?.write_only === false &&
      after?.flags?.write_only === false &&
      JSON.stringify(before.value) === JSON.stringify(after.value)
    );
  });
}

// The loaded configuration with only the saved settings replaced
function withSaved(settings, original, current) {
  const result = { ...original };
  for (const [key, value] of Object.entries(settings)) {
    result[key] = $.isPlainObject(value)
      ? withSaved(value, original?.[key], current?.[key])
      : current?.[key];
  }

  return result;
}

globalThis.patchSettings = settings => {
  const { url, tag, config } = configView;
  // Some proxies remove the ETag, the settings are then saved unconditionally
  const submit = etag =>
    $.ajax({
      url: etag ? url : configUrl,
      method: "PATCH",
      headers: etag ? { "If-Match": etag } : {},
      dataType: "json",
      processData: false,
      data: JSON.stringify({ config: settings }),
      contentType: "application/json; charset=utf-8",
    });
  const saved = (data, etag) => {
    configView = { url, tag: etag, config: withSaved(settings, config, data.config) };
    return data;
  };

  return submit(tag).then(
    (data, _, xhr) => saved(data, xhr.getResponseHeader("ETag")),
    (error, status) => {
      const failed = $.Deferred().reject(error, status);
      if (error.status !== 412) {
        return failed;
      }

      // Something else in this view has changed. Keep the old tag after the
      // retry, the other fields on the page still show the old values.
      return $.ajax({ url }).then((data, _, xhr) =>
        unchanged(settings, config, data.config)
          ? submit(xhr.getResponseHeader("ETag")).then(answer => saved(answer, tag))
          : failed
      );
    }
  );
};

// Use the new tag after the page changed settings through another endpoint.
// Keep the old one if anything else has changed as well.
globalThis.settingsChanged = settings => {
  const { url, config } = configView;
  return $.ajax({ url }).done((data, _, xhr) => {
    const expected = withSaved(settings, config, data.config);
    if (JSON.stringify(expected) === JSON.stringify(data.config)) {
      configView = { url, tag: xhr.getResponseHeader("ETag"), config: expected };
    }
  });
};

globalThis.settingsError = response =>
  response.status === 412
    ? "Settings were changed elsewhere. Reload the page and try again."
    : response.responseText;

// Compare the values as the form represents them, including merged DNS providers.
let initialSettings = null;
globalThis.settingsLoaded = () => {
  initialSettings = readSettings();
};

function readSettings() {
  const values = new Map();
  $(":input[data-key]").each(function () {
    const key = $(this).data("key");
    let value = $(this).val();

    // If this is a checkbox, use the checked state
    if ($(this).is(":checkbox")) {
      value = $(this).is(":checked");
    }

    // If this is a radio button, skip all but the checked one
    if ($(this).is(":radio") && !$(this).is(":checked")) {
      return;
    }

    // If this is a string array, split the value into an array
    if ($(this).is("textarea")) {
      value = $(this).val();
      value = value === "" ? [] : value.split("\n");

      // On DNS settings page, upstream table selections are merged at save
      // time so the textarea can remain manual-only in the UI.
      if (key === "dns.upstreams" && typeof globalThis.getMergedDNSupstreams === "function") {
        value = globalThis.getMergedDNSupstreams(value);
      }
    }

    // If this is an integer number, parse it accordingly
    if ($(this).data("type") === "integer") {
      value = value === "" ? NaN : Math.trunc(value);
    }

    // If this is a floating point value, parse it accordingly
    if ($(this).data("type") === "float") {
      value = value === "" ? NaN : Number(value);
    }

    values.set(key, value);
  });

  return values;
}

function saveSettings() {
  if (initialSettings === null) {
    utils.showAlert(
      "warning",
      "",
      "Settings have not loaded",
      "Wait for the settings to load or reload the page."
    );
    return;
  }

  // Confirm open rows of the static DHCP table, only confirmed rows are part of the settings.
  // Rows with invalid values stay open and show an error.
  for (const button of document.querySelectorAll("#StaticDHCPTable .save-static-row")) {
    button.click();
    if (button.isConnected) {
      return;
    }
  }

  // Sending untouched fields would overwrite changes made in another tab.
  const settings = Object.create(null);
  for (const [key, value] of readSettings()) {
    if (JSON.stringify(value) === JSON.stringify(initialSettings.get(key))) {
      continue;
    }

    // Build deep object
    // Transform "foo.bar.baz" into {foo: {bar: {baz: value}}}
    const parts = key.split(".");
    let target = settings;
    for (const part of parts.slice(0, -1)) {
      target[part] ??= Object.create(null);
      target = target[part];
    }

    target[parts.at(-1)] = value;
  }

  if (Object.keys(settings).length === 0) {
    utils.showAlert("info", "", "No changes to save", "");
    return;
  }

  utils.disableAll();
  globalThis.toasts.settings = utils.showAlert(
    "info",
    "",
    "Saving and applying settings...",
    null,
    null
  );

  // Apply changes
  globalThis
    .patchSettings(settings)
    .done(data => {
      utils.enableAll();
      // No need to wait if FTL does not restart, show the toast after the reload
      if (data.restart === false) {
        sessionStorage.setItem("settings-saved", "true");
        location.reload();
        return;
      }

      showSavedToast(globalThis.toasts.settings);
      // Show loading overlay
      utils.loadingOverlay(true);
    })
    .fail((data, exception) => {
      utils.enableAll();
      utils.showAlert(
        "error",
        "",
        "Error while applying settings",
        globalThis.settingsError(data),
        globalThis.toasts.settings
      );
      console.log(exception); // eslint-disable-line no-console
      apiFailure(data);
    });
}
