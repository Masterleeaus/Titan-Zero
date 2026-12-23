export function settingsTabFromSearch(search: string): string {
  return new URLSearchParams(search).get("tab") || "profile";
}

export function settingsTabUrl(href: string, tab: string): string {
  const url = new URL(href);
  url.searchParams.set("tab", tab);
  return url.href;
}

/** A deep link can select only an available tab. Keep the requested value separate
 * so a plugin tab can become active when its registry has finished loading. */
export function availableSettingsTab(requested: string, options: {
  developer: boolean;
  frontDesk: boolean;
  pluginTabs: readonly string[];
}): string {
  if (requested === "developer") return options.developer ? requested : "profile";
  if (requested === "front-desk") return options.frontDesk ? requested : "profile";
  if (["profile", "kyc", "addresses", "team", "smart-tasks", "ai-budget", "account"].includes(requested)) return requested;
  return options.pluginTabs.includes(requested) ? requested : "profile";
}
