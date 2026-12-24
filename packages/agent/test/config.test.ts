import { describe, expect, it, vi } from 'vitest';
import { resolveMcpTarget, resolveRealMcpConnection } from '../src/config';

const profile = { diet: 'veg' as const, allergens: ['peanut'], city: 'Bengaluru', budget: 500 };

describe('MCP target/token resolution', () => {
  it('defaults to the mock', () => {
    expect(resolveMcpTarget({}).isMock).toBe(true);
  });
  it('TWIGGY_API_URL implies /mcp and an apiUrl', () => {
    expect(resolveMcpTarget({ TWIGGY_API_URL: 'http://h:8787/' })).toEqual({
      url: 'http://h:8787/mcp',
      apiUrl: 'http://h:8787',
      isMock: false,
    });
  });
  it('TWIGGY_MCP_URL (and legacy MCP_SERVER_URL) win', () => {
    expect(resolveMcpTarget({ TWIGGY_MCP_URL: 'https://x/mcp' })).toMatchObject({
      url: 'https://x/mcp',
      apiUrl: 'https://x',
    });
    expect(resolveMcpTarget({ MCP_SERVER_URL: 'https://y/mcp' }).url).toBe('https://y/mcp');
  });
  it('uses TWIGGY_MCP_TOKEN when set, without minting', async () => {
    const fetchImpl = vi.fn();
    const c = await resolveRealMcpConnection(
      profile,
      { TWIGGY_API_URL: 'http://h', TWIGGY_MCP_TOKEN: 't' },
      fetchImpl as never,
    );
    expect(c).toMatchObject({ token: 't', tokenSource: 'env' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('mints a dev token via POST /api/eval/token', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ token: 'minted' }), { status: 201 }),
    );
    const c = await resolveRealMcpConnection(
      profile,
      { TWIGGY_API_URL: 'http://h' },
      fetchImpl as never,
    );
    expect(c).toMatchObject({ token: 'minted', tokenSource: 'minted', url: 'http://h/mcp' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://h/api/eval/token');
    expect(JSON.parse(String(init.body))).toEqual({
      diet: 'veg',
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
  });
  it('returns undefined for the mock target', async () => {
    expect(await resolveRealMcpConnection(profile, {})).toBeUndefined();
  });
});
