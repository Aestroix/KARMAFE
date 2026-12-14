import { Injectable, NgZone, OnDestroy, signal } from '@angular/core';
import { Subject } from 'rxjs';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

interface WindowWithSpeech extends Window {
  SpeechRecognition?: SpeechRecognitionCtor;
  webkitSpeechRecognition?: SpeechRecognitionCtor;
}

/** Novelty / robotic macOS voices that sound spooky if selected by default */
const SPOOKY_VOICE_PATTERN =
  /albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|eddy|flo|fred|good news|grandma|grandpa|hysterical|jester|junior|kathy|organ|ralph|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox/i;

/** Preferred natural voices across macOS Safari, Chrome, and Edge */
const PREFERRED_VOICE_NAMES = [
  'Samantha',
  'Google US English',
  'Google UK English Female',
  'Google UK English Male',
  'Ava',
  'Allison',
  'Serena',
  'Karen',
  'Daniel',
  'Moira',
  'Tessa',
  'Zoe',
  'Nicky',
  'Aaron',
  'Microsoft Aria',
  'Microsoft Jenny',
  'Microsoft Guy',
];

@Injectable({ providedIn: 'root' })
export class VoiceService implements OnDestroy {
  readonly supported = signal(false);
  readonly unlocked = signal(false);
  readonly isListening = signal(false);
  readonly isSpeaking = signal(false);
  readonly interimTranscript = signal('');
  readonly lastError = signal<string | null>(null);
  readonly activeVoiceName = signal<string>('Default');

  /** Emits finalized user utterances ready for AgentStateService routing */
  readonly finalTranscript$ = new Subject<string>();

  private recognition: SpeechRecognitionInstance | null = null;
  private selectedVoice: SpeechSynthesisVoice | null = null;
  private keepListening = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private activeSpeakResolver: (() => void) | null = null;

  private interimFlushMs = 950;
  private silenceFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private forcedFlushText: string | null = null;

  /** Tunes how quickly settled interim speech is finalized (shorter for yes/no & single numbers) */
  setInterimFlushMs(ms: number): void {
    this.interimFlushMs = Math.max(400, ms);
  }

  constructor(private ngZone: NgZone) {
    this.initRecognition();
    this.initVoices();
  }

  ngOnDestroy(): void {
    this.keepListening = false;
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();
    this.forcedFlushText = null;
    this.stopAll();
    this.recognition?.abort();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = null;
    }
  }

  unlock(): void {
    this.unlocked.set(true);
    this.lastError.set(null);

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      this.selectBestVoice();
    }

    this.startListening();
  }

  startListening(): void {
    if (!this.recognition) {
      this.lastError.set('Speech recognition is not supported in this browser.');
      return;
    }

    this.keepListening = true;
    this.clearRestartTimer();

    if (this.isListening() || this.isSpeaking()) {
      return;
    }

    try {
      this.recognition.start();
    } catch {
      // Browser throws InvalidStateError if already starting; safe to ignore
    }
  }

  pauseListening(): void {
    this.keepListening = false;
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();
    this.forcedFlushText = null;
    this.interimTranscript.set('');
    try {
      this.recognition?.stop();
    } catch {
      // Ignore if already stopped
    }
  }

  speak(text: string): Promise<void> {
    if (!text.trim() || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return Promise.resolve();
    }

    if (!this.selectedVoice) {
      this.selectBestVoice();
    }

    this.cancelSpeechOnly();

    const shouldResumeAfter = this.keepListening || this.unlocked();
    this.clearRestartTimer();
    try {
      this.clearRestartTimer();
      this.clearSilenceFlushTimer();
      this.forcedFlushText = null;
      this.recognition?.abort();
    } catch {
      // Ignore
    }
    this.isListening.set(false);
    this.interimTranscript.set('');

    return new Promise<void>((resolve) => {
      this.activeSpeakResolver = resolve;
      const utterance = new SpeechSynthesisUtterance(text);

      if (this.selectedVoice) {
        utterance.voice = this.selectedVoice;
        utterance.lang = this.selectedVoice.lang;
      } else {
        utterance.lang = 'en-US';
      }

      utterance.rate = 0.98;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      const finish = () => {
        this.ngZone.run(() => {
          this.isSpeaking.set(false);
          const done = this.activeSpeakResolver;
          this.activeSpeakResolver = null;
          done?.();

          if (shouldResumeAfter && this.keepListening) {
            this.scheduleRestart(80);
          }
        });
      };

      utterance.onstart = () => {
        this.ngZone.run(() => this.isSpeaking.set(true));
      };
      utterance.onend = finish;
      utterance.onerror = finish;

      this.isSpeaking.set(true);
      window.speechSynthesis.speak(utterance);
    });
  }

  stopAll(resumeMic = false): void {
    this.cancelSpeechOnly();
    this.interimTranscript.set('');
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();
    this.forcedFlushText = null;

    if (resumeMic && this.unlocked()) {
      this.keepListening = true;
      this.scheduleRestart(140);
    } else {
      this.keepListening = false;
      try {
        this.recognition?.abort();
      } catch {
        // Ignore
      }
      this.isListening.set(false);
    }
  }

  private initVoices(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    this.selectBestVoice();
    window.speechSynthesis.onvoiceschanged = () => {
      this.ngZone.run(() => this.selectBestVoice());
    };
  }

  private selectBestVoice(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return;

    const cleanEnglish = voices.filter(
      (v) => /^en([-_]|$)/i.test(v.lang) && !SPOOKY_VOICE_PATTERN.test(v.name),
    );
    if (!cleanEnglish.length) return;

    // 1. Locked-in primary voice
    const primary = cleanEnglish.find((v) => v.name === 'Google UK English Male');
    if (primary) {
      this.applyVoice(primary);
      return;
    }

    // 2. High-quality fallback (Safari / iOS Enhanced & Premium or other Google cloud voices)
    const fallbackCloudOrEnhanced =
      cleanEnglish.find((v) => /premium|enhanced|natural|neural/i.test(v.name)) ??
      cleanEnglish.find((v) => v.name === 'Google US English') ??
      cleanEnglish.find((v) => v.name === 'Google UK English Female');
    if (fallbackCloudOrEnhanced) {
      this.applyVoice(fallbackCloudOrEnhanced);
      return;
    }

    // 3. Offline macOS fallback (Daniel matches the UK male tone closest)
    const offlineFallback =
      cleanEnglish.find((v) => v.name === 'Daniel') ??
      cleanEnglish.find((v) =>
        PREFERRED_VOICE_NAMES.some((p) => v.name.toLowerCase().includes(p.toLowerCase())),
      ) ??
      cleanEnglish[0];

    this.applyVoice(offlineFallback);
  }

  private applyVoice(voice: SpeechSynthesisVoice): void {
    this.selectedVoice = voice;
    this.activeVoiceName.set(voice.name);
    console.info('[K.A.R.M.A. Voice]', voice.name, voice.lang);
  }

  private initRecognition(): void {
    if (typeof window === 'undefined') return;
    const win = window as WindowWithSpeech;
    const Ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;

    if (!Ctor) {
      this.supported.set(false);
      return;
    }

    this.supported.set(true);
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = 'en-US';

    rec.onstart = () => {
      this.ngZone.run(() => {
        this.isListening.set(true);
        this.lastError.set(null);
      });
    };

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      this.ngZone.run(() => {
        if (this.isSpeaking()) return;

        let interim = '';
        let finalChunk = '';

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = result[0]?.transcript ?? '';
          if (result.isFinal) {
            finalChunk += text + ' ';
          } else {
            interim += text;
          }
        }

        const cleanFinal = finalChunk.trim();
        const cleanInterim = interim.trim();

        if (cleanFinal) {
          this.clearSilenceFlushTimer();
          this.forcedFlushText = null;
          this.interimTranscript.set('');
          this.finalTranscript$.next(cleanFinal);
          return;
        }

        this.interimTranscript.set(cleanInterim);
        if (cleanInterim) {
          this.armSilenceFlush(cleanInterim);
        }
      });
    };

    rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
      this.ngZone.run(() => {
        if (event.error === 'phrases-not-supported') {
          (rec as unknown as { phrases?: unknown[] }).phrases = [];
          return;
        }
        if (event.error === 'no-speech' || event.error === 'aborted') {
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          this.keepListening = false;
          this.lastError.set('Microphone access denied. Allow mic permissions to use K.A.R.M.A.');
          return;
        }
        this.lastError.set(`Voice error: ${event.error}`);
      });
    };

    rec.onend = () => {
      this.ngZone.run(() => {
        this.clearSilenceFlushTimer();
        this.isListening.set(false);

        // If stop() was triggered by our silence flush and Chrome dropped the short interim,
        // emit the settled interim once directly.
        const pending = this.forcedFlushText;
        this.forcedFlushText = null;
        if (pending && !this.isSpeaking()) {
          this.interimTranscript.set('');
          this.finalTranscript$.next(pending);
        }

        if (this.keepListening && !this.isSpeaking()) {
          this.scheduleRestart(pending ? 60 : 150);
        }
      });
    };

    this.recognition = rec;
  }

  private cancelSpeechOnly(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    this.isSpeaking.set(false);
    if (this.activeSpeakResolver) {
      const resolve = this.activeSpeakResolver;
      this.activeSpeakResolver = null;
      resolve();
    }
  }

  private scheduleRestart(delayMs: number): void {
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      if (!this.keepListening || this.isSpeaking() || this.isListening()) return;
      try {
        this.recognition?.start();
      } catch {
        // Safe to ignore transient restart races
      }
    }, delayMs);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private armSilenceFlush(snapshot: string): void {
    this.clearSilenceFlushTimer();
    this.silenceFlushTimer = setTimeout(() => {
      if (this.isSpeaking() || !this.isListening()) return;
      const latest = this.interimTranscript().trim() || snapshot;
      if (!latest) return;

      this.forcedFlushText = latest;
      try {
        // stop() (unlike abort()) asks Chrome to flush and finalize the current utterance
        this.recognition?.stop();
      } catch {
        // Safe to ignore transient state errors
      }
    }, this.interimFlushMs);
  }

  private clearSilenceFlushTimer(): void {
    if (this.silenceFlushTimer !== null) {
      clearTimeout(this.silenceFlushTimer);
      this.silenceFlushTimer = null;
    }
  }
}
