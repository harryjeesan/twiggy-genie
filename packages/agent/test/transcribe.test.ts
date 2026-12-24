import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  normalizeAudioType,
  transcribeAudio,
  TranscriptionUnavailableError,
} from '../src/transcribe';
import { resetModelCache } from '../src/model';

describe('normalizeAudioType', () => {
  it.each([
    ['audio/wav', 'audio/wav'],
    ['audio/webm;codecs=opus', 'audio/webm'],
    ['Audio/OGG; codecs=opus', 'audio/ogg'],
  ])('accepts %j', (input, expected) => expect(normalizeAudioType(input)).toBe(expected));

  it.each([null, '', 'text/plain', 'application/octet-stream', 'audio/x-evil', 'video/webm'])(
    'rejects %j',
    (input) => expect(normalizeAudioType(input)).toBeUndefined(),
  );
});

describe('transcribeAudio', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetModelCache();
  });

  it('is unavailable without a model that takes audio', async () => {
    vi.stubEnv('GENIE_MODEL', 'stub');
    resetModelCache();
    await expect(transcribeAudio(new Uint8Array([1, 2, 3]), 'audio/wav')).rejects.toBeInstanceOf(
      TranscriptionUnavailableError,
    );
  });
});
