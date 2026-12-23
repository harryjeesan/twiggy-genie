'use client';

import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** The parts of the Web Speech API we use (not yet in TypeScript's DOM types). */
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: SpeechResultEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
interface SpeechResultEvent {
  resultIndex: number;
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

const ERROR_TEXT: Record<string, string> = {
  'not-allowed': 'Microphone access was blocked. Allow it in the browser to talk to Genie.',
  'service-not-allowed': 'Microphone access was blocked. Allow it in the browser to talk to Genie.',
  'no-speech': "Didn't catch that. Tap the mic and try again.",
  'audio-capture': 'No microphone found.',
  network: 'Speech recognition needs an internet connection.',
};

/**
 * Speech-to-text for the chat box, using the browser's own speech recognition (Chrome, Edge,
 * Safari). The words go into the message box for the user to check and send; nothing is sent
 * automatically. Hidden in browsers without speech recognition.
 */
export function MicButton({
  disabled,
  onTranscript,
  onError,
}: {
  disabled?: boolean;
  /** The text so far (interim while speaking, then final). */
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
}) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => {
    setSupported(!!speechRecognitionCtor());
    return () => recognitionRef.current?.abort();
  }, []);

  function start() {
    const Ctor = speechRecognitionCtor();
    if (!Ctor) return;
    const recognition = new Ctor();
    // Indian English also catches romanised Hinglish words like "khana" reasonably well.
    recognition.lang = 'en-IN';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (event) => {
      let text = '';
      for (let i = 0; i < event.results.length; i++) text += event.results[i]![0].transcript;
      onTranscript(text.trim());
    };
    recognition.onerror = (event) => {
      if (event.error !== 'aborted') {
        onError(ERROR_TEXT[event.error] ?? 'Voice input stopped. Please try again.');
      }
    };
    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }

  if (!supported) return null;

  return (
    <Button
      type="button"
      variant={listening ? 'destructive' : 'secondary'}
      disabled={disabled && !listening}
      onClick={() => (listening ? recognitionRef.current?.stop() : start())}
      aria-label={listening ? 'Stop voice input' : 'Speak your message'}
      aria-pressed={listening}
      title={listening ? 'Stop' : 'Speak your message'}
      className={cn('px-3', listening && 'animate-pulse')}
    >
      {listening ? <MicOff className="size-4" /> : <Mic className="size-4" />}
    </Button>
  );
}
