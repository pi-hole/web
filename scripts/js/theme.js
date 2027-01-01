/* Pi-hole: A black hole for Internet advertisements
 *  (c) 2017 Pi-hole, LLC (https://pi-hole.net)
 *  Network-wide ad blocking via your own hardware.
 *
 *  This file is copyright under the latest version of the EUPL.
 *  Please see LICENSE file for your rights under this license. */

"use strict";

// Force AdminLTE to use light/dark theme based on the current selected Pi-hole theme
const pageTheme = document.documentElement.dataset.bsTheme;
localStorage.setItem("lte-theme", pageTheme);

// The header is always dark, so its menu needs the resolved theme (it is missing on the login page)
const userMenu = document.querySelector(".app-header .user-menu .dropdown-menu");
if (pageTheme === "auto" && userMenu) {
  const systemDark = matchMedia("(prefers-color-scheme: dark)");
  const setMenuTheme = () => {
    userMenu.dataset.bsTheme = systemDark.matches ? "dark" : "light";
  };

  setMenuTheme();
  systemDark.addEventListener("change", setMenuTheme);
}
