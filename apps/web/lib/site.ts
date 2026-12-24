/**
 * The site's public URL and whether search engines may index it. Only the production
 * deployment is indexable: preview and local copies tell crawlers to stay away, so a
 * preview link never competes with the real site in search results.
 */
export const SITE_NAME = 'Twiggy Genie';
export const SITE_DESCRIPTION =
  'Order food by chatting. Twiggy Genie finds dishes that fit your diet, allergens and budget, ' +
  'shows every step it takes, and only places an order after you say yes. Also works in any AI ' +
  'assistant that supports MCP.';

export function siteUrl(): URL {
  const explicit = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return new URL(explicit);
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (production) return new URL(`https://${production}`);
  return new URL(`http://localhost:${process.env.PORT ?? 3000}`);
}

export function isIndexable(): boolean {
  return process.env.VERCEL_ENV === 'production';
}
