import type { MetadataRoute } from 'next';
import { siteUrl } from '@/lib/site';

/** The public pages. /profile and the API are private, so they're left out. */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  const page = (path: string, priority: number) => ({
    url: new URL(path, base).toString(),
    changeFrequency: 'weekly' as const,
    priority,
  });
  return [page('/', 1), page('/connect', 0.8), page('/signup', 0.5), page('/login', 0.3)];
}
