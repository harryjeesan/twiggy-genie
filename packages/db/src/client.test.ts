import { describe, expect, it } from 'vitest';
import { normalizeSslMode } from './client.js';

describe('normalizeSslMode', () => {
  it.each([
    ['postgres://u:p@h/db?sslmode=require', 'postgres://u:p@h/db?sslmode=verify-full'],
    [
      'postgres://u:p@h/db?sslmode=require&channel_binding=require',
      'postgres://u:p@h/db?sslmode=verify-full&channel_binding=require',
    ],
    ['postgres://u:p@h/db?x=1&sslmode=prefer', 'postgres://u:p@h/db?x=1&sslmode=verify-full'],
  ])('spells %s as verify-full', (input, expected) => {
    expect(normalizeSslMode(input)).toBe(expected);
  });

  it.each([
    'postgres://u:p@h/db',
    'postgres://u:p@h/db?sslmode=disable',
    'postgres://u:p@h/db?sslmode=verify-full',
    'postgres://u:p@h/db?sslmode=require&uselibpqcompat=true',
  ])('leaves %s alone', (input) => {
    expect(normalizeSslMode(input)).toBe(input);
  });
});
