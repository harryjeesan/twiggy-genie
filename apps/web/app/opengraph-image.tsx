import { ImageResponse } from 'next/og';
import { SITE_NAME } from '@/lib/site';

export const alt = `${SITE_NAME}: order food by chatting`;
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/** The picture shown when a link to the site is shared in a chat or on social media. */
export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        padding: 80,
        background: '#0b0c0f',
        color: '#f5f5f5',
        fontFamily: 'sans-serif',
      }}
    >
      <div style={{ display: 'flex', fontSize: 84, fontWeight: 700 }}>
        Twiggy <span style={{ color: '#ff7a45', marginLeft: 20 }}>Genie</span>
      </div>
      <div style={{ marginTop: 28, fontSize: 40, color: '#b8bcc8', maxWidth: 950 }}>
        Order food by chatting. Safe for your diet, allergens and budget, and nothing is ordered
        until you say yes.
      </div>
    </div>,
    size,
  );
}
