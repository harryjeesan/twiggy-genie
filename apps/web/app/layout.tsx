import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { BackgroundSlideshow } from '@/components/layout/background-slideshow';
import { SiteHeader } from '@/components/layout/site-header';
import { isIndexable, SITE_DESCRIPTION, SITE_NAME, siteUrl } from '@/lib/site';
import './globals.css';

export const metadata: Metadata = {
  metadataBase: siteUrl(),
  title: { default: `${SITE_NAME}: order food by chatting`, template: `%s · ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  applicationName: SITE_NAME,
  keywords: ['food delivery', 'order food', 'AI assistant', 'MCP', 'veg', 'jain', 'allergens'],
  alternates: { canonical: '/' },
  openGraph: {
    type: 'website',
    siteName: SITE_NAME,
    title: `${SITE_NAME}: order food by chatting`,
    description: SITE_DESCRIPTION,
    url: '/',
    locale: 'en_IN',
  },
  twitter: { card: 'summary_large_image' },
  robots: isIndexable() ? { index: true, follow: true } : { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: '#0b0c0f',
  colorScheme: 'dark',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="flex h-dvh flex-col">
        <BackgroundSlideshow />
        <div className="relative z-10 flex min-h-0 flex-1 flex-col">
          <SiteHeader />
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      </body>
    </html>
  );
}
