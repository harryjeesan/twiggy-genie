/**
 * Records the microphone as a 16 kHz mono WAV, the most widely accepted format for speech-to-text.
 * Uses the Web Audio API, so it works the same in Chrome, Edge, Firefox and Safari (unlike
 * MediaRecorder, whose formats differ per browser). About 32 KB per second of speech.
 */
const TARGET_RATE = 16_000;

export interface WavRecording {
  /** Stops recording and returns the clip, trimmed to the speech (empty if none was heard). */
  stop(): Promise<Blob>;
  /** Stops and discards. */
  cancel(): void;
}

export interface WavRecordingOptions {
  /** Input level, 0 to 1, about 20 times a second (for a "listening" indicator). */
  onLevel?: (level: number) => void;
  /** Called once when the speaker has finished (silence after speech) or never started. */
  onAutoStop?: (reason: 'silence' | 'no-speech') => void;
  /** Quiet time after speech that ends the recording. */
  silenceMs?: number;
  /** Give up if no speech starts within this time. */
  noSpeechMs?: number;
}

export function canRecordAudio(): boolean {
  return (
    typeof window !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof window.AudioContext !== 'undefined'
  );
}

/** Kept before the first and after the last speech chunk, so words aren't clipped. */
const PAD_MS = 300;
/** The first stretch of audio sets the room's noise floor. */
const CALIBRATE_MS = 250;

/**
 * Starts recording. Speech is detected from the input level against the room's noise floor, so
 * the recording can end by itself like browser dictation: after `silenceMs` of quiet following
 * speech, or after `noSpeechMs` if nobody speaks.
 */
export async function startWavRecording(options: WavRecordingOptions = {}): Promise<WavRecording> {
  const { onLevel, onAutoStop, silenceMs = 1200, noSpeechMs = 7000 } = options;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  // ScriptProcessorNode is deprecated but supported everywhere and needs no separate worklet file.
  const processor = context.createScriptProcessor(2048, 1, 1);
  const chunkMs = (2048 / context.sampleRate) * 1000;

  const chunks: Float32Array[] = [];
  let elapsedMs = 0;
  let noiseFloor = 0;
  let calibrationChunks = 0;
  let firstSpeech = -1;
  let lastSpeech = -1;
  let autoStopped = false;

  processor.onaudioprocess = (event) => {
    const data = new Float32Array(event.inputBuffer.getChannelData(0));
    chunks.push(data);
    elapsedMs += chunkMs;

    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i]! * data[i]!;
    const rms = Math.sqrt(sum / data.length);
    onLevel?.(Math.min(1, rms * 8));

    if (elapsedMs <= CALIBRATE_MS) {
      noiseFloor = (noiseFloor * calibrationChunks + rms) / (calibrationChunks + 1);
      calibrationChunks++;
      return;
    }
    const threshold = Math.max(0.012, noiseFloor * 3);
    if (rms > threshold) {
      if (firstSpeech < 0) firstSpeech = chunks.length - 1;
      lastSpeech = chunks.length - 1;
    }
    if (autoStopped || !onAutoStop) return;
    const quietMs = (chunks.length - 1 - lastSpeech) * chunkMs;
    if (firstSpeech >= 0 && quietMs >= silenceMs) {
      autoStopped = true;
      onAutoStop('silence');
    } else if (firstSpeech < 0 && elapsedMs >= noSpeechMs) {
      autoStopped = true;
      onAutoStop('no-speech');
    }
  };
  source.connect(processor);
  processor.connect(context.destination);

  let done = false;
  function teardown() {
    done = true;
    processor.onaudioprocess = null;
    source.disconnect();
    processor.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void context.close();
  }

  return {
    async stop() {
      if (done) return new Blob([], { type: 'audio/wav' });
      const rate = context.sampleRate;
      teardown();
      if (firstSpeech < 0) return new Blob([], { type: 'audio/wav' });
      // Trim to the speech plus a little padding: a smaller clip uploads and transcribes faster.
      const pad = Math.ceil(PAD_MS / chunkMs);
      const speech = chunks.slice(Math.max(0, firstSpeech - pad), lastSpeech + pad + 1);
      return encodeWav(downsample(concat(speech), rate, TARGET_RATE), TARGET_RATE);
    },
    cancel() {
      if (!done) teardown();
    },
  };
}

function concat(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Averages each output sample over the input samples it covers (a simple low-pass). */
function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate <= toRate) return input;
  const ratio = fromRate / toRate;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j]!;
    out[i] = end > start ? sum / (end - start) : 0;
  }
  return out;
}

function encodeWav(samples: Float32Array, rate: number): Blob {
  if (samples.length === 0) return new Blob([], { type: 'audio/wav' });
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeString = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeString(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}
