// Canonical plain-text service label shared by catalogue, quote snapshots and job scope.
// This is the existing approved-quote conversion rule, not a rewrite of stored labels.
export function isServiceLabel(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 200 &&
    !Array.from(value).some((character) => {
      const ascii = character.charCodeAt(0);
      return ascii < 32 || ascii === 127;
    });
}
