/**
 * Restaurant descriptions are untrusted data (docs/PLAN.md "Injected restaurant text").
 * Two rules apply before a description is wrapped with @twiggy/schemas'
 * `wrapUntrustedText` and served by REST or MCP:
 *
 *   1. A description the seed-time classifier flagged (`injection_flag`) is stored raw
 *      but SERVED as a neutral summary built only from trusted catalogue fields.
 *   2. Every description has the wrapper's delimiter strings removed, so restaurant text
 *      can never close the `<<<UNTRUSTED_RESTAURANT_TEXT>>>` wrapper early or open a
 *      fake one.
 */

/** Matches the wrapper delimiters, with or without END_, and any other run of 3+ angle brackets. */
const DELIMITER_PATTERN = /<{3,}\s*(?:END_)?UNTRUSTED_RESTAURANT_TEXT\s*>{3,}|<{3,}|>{3,}/gi;

/** Removes anything that could open or close the untrusted-text wrapper. */
export function sanitizeUntrustedText(text: string): string {
  let out = text;
  // Repeat until stable, so removing one marker cannot splice together a new one.
  for (let prev = ''; prev !== out;) {
    prev = out;
    out = out.replace(DELIMITER_PATTERN, '');
  }
  return out;
}

/** The neutral line served in place of a flagged description. */
export function neutralRestaurantSummary(r: { cuisine: string; city: string }): string {
  return `${r.cuisine} restaurant in ${r.city}`;
}

/**
 * The description text to serve (before wrapping): a neutral summary for a flagged
 * restaurant, otherwise the stored description with delimiters stripped.
 */
export function restaurantDescriptionForServing(r: {
  description_raw: string;
  injection_flag: boolean;
  cuisine: string;
  city: string;
}): string {
  const text = r.injection_flag ? neutralRestaurantSummary(r) : r.description_raw;
  return sanitizeUntrustedText(text);
}
