'use client';

import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { canRecordAudio, startWavRecording, type WavRecording } from '@/lib/wav-recorder';

/** Recordings stop on their own after this long (keeps clips under the upload limit). */
const MAX_RECORDING_MS = 45_000;

type MicState = 'idle' | 'recording' | 'transcribing';

/**
 * Voice input for the chat box, like browser dictation: tap and speak, and it stops by itself
 * when you pause (or tap again to stop sooner). The clip is turned into text on our server and
 * put in the message box for the user to check and send; nothing is sent on its own. Works in
 * any browser with microphone access (no browser speech service needed).
 */
export function MicButton({
  disabled,
  onTranscript,
  onError,
  className,
}: {
  disabled?: boolean;
  className?: string;
  onTranscript: (text: string) => void;
  /** A message to show, or null to clear it. */
  onError: (message: string | null) => void;
}) {
  const [supported, setSupported] = useState(false);
  const [state, setState] = useState<MicState>('idle');
  const [level, setLevel] = useState(0);
  const recordingRef = useRef<WavRecording | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Bumped to drop a recording or transcription that should no longer fill the box. */
  const generationRef = useRef(0);

  useEffect(() => {
    setSupported(canRecordAudio());
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      recordingRef.current?.cancel();
    };
  }, []);

  // While Genie is answering, the mic is off: stop any recording and drop any pending text.
  useEffect(() => {
    if (!disabled) return;
    generationRef.current++;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    recordingRef.current?.cancel();
    recordingRef.current = null;
    setLevel(0);
    setState('idle');
  }, [disabled]);

  async function start() {
    if (disabled) return;
    onError(null);
    try {
      recordingRef.current = await startWavRecording({
        onLevel: setLevel,
        onAutoStop: () => void stop(),
      });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      onError(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? 'Microphone access was blocked. Allow it for this site (the icon in the address bar), then try again.'
          : name === 'NotFoundError'
            ? 'No microphone found.'
            : 'Could not start the microphone. Please try again.',
      );
      return;
    }
    setState('recording');
    timerRef.current = setTimeout(() => void stop(), MAX_RECORDING_MS);
  }

  async function stop() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const recording = recordingRef.current;
    recordingRef.current = null;
    if (!recording) return;
    const generation = generationRef.current;
    const stale = () => generation !== generationRef.current;
    setLevel(0);
    setState('transcribing');
    try {
      const clip = await recording.stop();
      if (stale()) return;
      if (clip.size < 8_000) {
        onError("Didn't catch that. Tap the mic and speak.");
        return;
      }
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'audio/wav' },
        body: clip,
      });
      const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
      if (stale()) return;
      if (!res.ok) {
        onError(body.error ?? "Couldn't turn that into text. Please try again or type it.");
        return;
      }
      if (!body.text) {
        onError("Didn't catch that. Please try again.");
        return;
      }
      onTranscript(body.text);
    } catch {
      if (!stale()) onError("Couldn't reach the server. Please try again.");
    } finally {
      if (!stale()) setState('idle');
    }
  }

  if (!supported) return null;

  const recording = state === 'recording';
  return (
    <Button
      type="button"
      variant={recording ? 'destructive' : 'secondary'}
      disabled={disabled || state === 'transcribing'}
      onClick={() => void (recording ? stop() : start())}
      aria-label={
        recording
          ? 'Stop recording'
          : state === 'transcribing'
            ? 'Turning speech into text'
            : 'Speak your message'
      }
      aria-pressed={recording}
      title={recording ? 'Listening… pause to finish, or tap to stop' : 'Speak your message'}
      className={cn('px-3 transition-shadow duration-75', className)}
      style={
        recording
          ? { boxShadow: `0 0 0 ${2 + Math.round(level * 10)}px rgb(239 68 68 / 0.3)` }
          : undefined
      }
    >
      {state === 'transcribing' ? (
        <Loader2 className="size-4 animate-spin" />
      ) : recording ? (
        <Square className="size-4" />
      ) : (
        <Mic className="size-4" />
      )}
    </Button>
  );
}
