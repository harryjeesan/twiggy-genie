'use client';

import Image from 'next/image';
import { useEffect, useState } from 'react';

/** Free-licence photos from Unsplash (credits in public/backgrounds/CREDITS.md). Decorative only. */
const SLIDES = [
  '/backgrounds/thali.jpg',
  '/backgrounds/banana-leaf.jpg',
  '/backgrounds/parotta.jpg',
  '/backgrounds/rice-curries.jpg',
  '/backgrounds/curry-spread.jpg',
] as const;

const SLIDE_MS = 8000;

/**
 * Full-screen food photos behind every page, crossfading with a slow zoom. Dimmed by a dark
 * overlay so the glass panels on top stay readable. Pauses while the tab is hidden, and holds
 * still on the first photo for people who prefer reduced motion.
 */
export function BackgroundSlideshow() {
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setActive((i) => (i + 1) % SLIDES.length);
    }, SLIDE_MS);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div
      aria-hidden
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-background"
    >
      {SLIDES.map((slide, i) => {
        // Only the previous (fading out), current and next photo are on the page, so it
        // doesn't fetch all five at once.
        const n = SLIDES.length;
        const isActive = i === active;
        const keep = isActive || i === (active + 1) % n || i === (active + n - 1) % n;
        if (!keep) return null;
        return (
          <Image
            key={slide}
            src={slide}
            alt=""
            fill
            sizes="100vw"
            priority={i === 0}
            quality={70}
            className={`object-cover transition-opacity duration-[1500ms] ease-in-out motion-safe:animate-kenburns ${
              isActive ? 'opacity-100' : 'opacity-0'
            }`}
          />
        );
      })}
      {/* Dim and vignette the photo so text and panels on top stay readable. */}
      <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/45 to-black/75" />
      <div className="absolute inset-0 [background:radial-gradient(ellipse_at_center,transparent_40%,rgb(0_0_0/0.55)_100%)]" />
    </div>
  );
}
