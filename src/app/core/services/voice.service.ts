import { Injectable, NgZone, OnDestroy, signal } from '@angular/core';
import { Subject } from 'rxjs';

export interface VoiceUtterance {
  primary: string;
  alternatives: string[];
}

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
  maxAlternatives: number;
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

const SPOOKY_VOICE_PATTERN =
  /albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|eddy|flo|fred|good news|grandma|grandpa|hysterical|jester|junior|kathy|organ|ralph|reed|rocko|sandy|shelley|superstar|trinoids|whisper|wobble|zarvox/i;

const PREFERRED_VOICE_NAMES = [
  'Google UK English Male',
  'Google US English',
  'Google UK English Female',
  'Daniel',
  'Samantha',
  'Ava',
  'Serena',
  'Karen',
  'Moira',
  'Tessa',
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
  readonly isSleeping = signal(false);

  /** Emits finalized user utterances (with top alternatives) for AgentStateService */
  readonly finalTranscript$ = new Subject<VoiceUtterance>();

  private recognition: SpeechRecognitionInstance | null = null;
  private selectedVoice: SpeechSynthesisVoice | null = null;
  private keepListening = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private activeSpeakResolver: (() => void) | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;

  private interimFlushMs = 950;
  private pendingInterimAlts: string[] = [];
  private sessionEpoch = 0;
  private activeResultEpoch = 0;

  constructor(private ngZone: NgZone) {
    this.initRecognition();
    this.initVoices();
  }

  ngOnDestroy(): void {
    this.keepListening = false;
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();
    this.pendingInterimAlts = [];
    this.stopAll();
    this.recognition?.abort();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = null;
    }
  }

  setInterimFlushMs(ms: number): void {
    this.interimFlushMs = Math.max(300, ms);
  }

  /** Puts microphone and speech into intentional sleep until explicitly clicked */
  sleep(): void {
    this.isSleeping.set(true);
    this.keepListening = false;
    this.sessionEpoch++;
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();
    this.pendingInterimAlts = [];
    this.interimTranscript.set('');
    this.lastError.set(null);
    this.cancelSpeechOnly();

    try {
      this.recognition?.abort();
    } catch {
      // Ignore if already stopped
    }
    this.isListening.set(false);
  }

  unlock(): void {
    this.isSleeping.set(false);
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

    this.isSleeping.set(false);
    this.keepListening = true;
    this.clearRestartTimer();

    if (this.isListening() || this.isSpeaking()) {
      return;
    }

    this.safeStartRecognition();
  }

  pauseListening(): void {
    this.keepListening = false;
    this.sessionEpoch++;
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();
    this.pendingInterimAlts = [];
    this.interimTranscript.set('');
    try {
      this.recognition?.abort();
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

    const shouldResumeAfter = (this.keepListening || this.unlocked()) && !this.isSleeping();
    if (shouldResumeAfter) {
      this.keepListening = true;
    }
    this.sessionEpoch++;
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();
    this.pendingInterimAlts = [];
    try {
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
        utterance.lang = 'en-GB';
      }

      utterance.rate = 0.98;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      const finish = () => {
        if (this.activeUtterance !== utterance) return;
        this.activeUtterance = null;
        this.ngZone.run(() => {
          this.isSpeaking.set(false);
          const done = this.activeSpeakResolver;
          this.activeSpeakResolver = null;
          done?.();

          if (shouldResumeAfter && this.keepListening && !this.isSleeping()) {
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
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      window.speechSynthesis.speak(utterance);
    });
  }

  stopAll(resumeMic = false): void {
    this.cancelSpeechOnly();
    this.sessionEpoch++;
    this.interimTranscript.set('');
    this.pendingInterimAlts = [];
    this.clearRestartTimer();
    this.clearSilenceFlushTimer();

    try {
      this.recognition?.abort();
    } catch {
      // Ignore
    }
    this.isListening.set(false);

    if (resumeMic && this.unlocked()) {
      this.keepListening = true;
      this.scheduleRestart(100);
    } else {
      this.keepListening = false;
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

    const primary = cleanEnglish.find((v) => v.name === 'Google UK English Male');
    if (primary) {
      this.applyVoice(primary);
      return;
    }

    const fallbackCloudOrEnhanced =
      cleanEnglish.find((v) => /premium|enhanced|natural|neural/i.test(v.name)) ??
      cleanEnglish.find((v) => v.name === 'Google US English') ??
      cleanEnglish.find((v) => v.name === 'Google UK English Female');
    if (fallbackCloudOrEnhanced) {
      this.applyVoice(fallbackCloudOrEnhanced);
      return;
    }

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
    rec.maxAlternatives = 5;
    rec.lang = 'en-US';

    rec.onstart = () => {
      this.ngZone.run(() => {
        this.activeResultEpoch = this.sessionEpoch;
        this.isListening.set(true);
        this.lastError.set(null);
      });
    };

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      this.ngZone.run(() => {
        if (this.isSpeaking() || this.activeResultEpoch !== this.sessionEpoch) {
          return;
        }

        const finalPrimaryParts: string[] = [];
        const finalAlts = new Set<string>();
        const interimPrimaryParts: string[] = [];
        const interimAlts = new Set<string>();

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const primaryText = (result[0]?.transcript ?? '').trim();
          if (!primaryText) continue;

          if (result.isFinal) {
            finalPrimaryParts.push(primaryText);
            for (let a = 0; a < result.length; a++) {
              const alt = (result[a]?.transcript ?? '').trim();
              if (alt) finalAlts.add(alt);
            }
          } else {
            interimPrimaryParts.push(primaryText);
            for (let a = 0; a < result.length; a++) {
              const alt = (result[a]?.transcript ?? '').trim();
              if (alt) interimAlts.add(alt);
            }
          }
        }

        const cleanFinal = finalPrimaryParts.join(' ').trim();
        if (cleanFinal) {
          this.clearSilenceFlushTimer();
          this.pendingInterimAlts = [];
          this.interimTranscript.set('');

          const alternatives = this.dedupeAlternatives(cleanFinal, finalAlts);
          console.info('[K.A.R.M.A. Heard final]', alternatives);
          this.finalTranscript$.next({ primary: cleanFinal, alternatives });
          return;
        }

        const cleanInterim = interimPrimaryParts.join(' ').trim();
        this.interimTranscript.set(cleanInterim);

        if (cleanInterim) {
          this.pendingInterimAlts = this.dedupeAlternatives(cleanInterim, interimAlts);
          this.armSilenceFlush();
        }
      });
    };

    rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
      this.ngZone.run(() => {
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

        if (this.keepListening && !this.isSpeaking()) {
          this.scheduleRestart(80);
        }
      });
    };

    this.recognition = rec;
  }

  /**
   * Emits settled interim speech directly after brief silence and immediately aborts
   * the stale Chrome buffer (avoids stop()'s 1-2s cloud close lag that caused "4" -> "44").
   */
  private armSilenceFlush(): void {
    this.clearSilenceFlushTimer();
    const expectedEpoch = this.sessionEpoch;

    this.silenceFlushTimer = setTimeout(() => {
      if (this.isSpeaking() || !this.isListening() || expectedEpoch !== this.sessionEpoch) {
        return;
      }

      const alts = [...this.pendingInterimAlts];
      if (!alts.length) return;

      // Invalidate this recognition session so Chrome cannot emit a duplicate
      this.sessionEpoch++;
      this.pendingInterimAlts = [];
      this.interimTranscript.set('');

      try {
        this.recognition?.abort();
      } catch {
        // Ignore
      }
      this.isListening.set(false);

      console.info('[K.A.R.M.A. Heard flush]', alts);
      this.finalTranscript$.next({ primary: alts[0], alternatives: alts });
    }, this.interimFlushMs);
  }

  private safeStartRecognition(): void {
    if (!this.recognition || this.isSpeaking() || !this.keepListening) return;
    try {
      this.sessionEpoch++;
      this.recognition.start();
    } catch {
      // Browser may still be tearing down an abort(); retry shortly
      this.scheduleRestart(140);
    }
  }

  private dedupeAlternatives(primary: string, pool: Set<string>): string[] {
    const out: string[] = [primary];
    const seen = new Set<string>([primary.toLowerCase()]);
    for (const item of pool) {
      const key = item.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  }

  private cancelSpeechOnly(): void {
    if (this.activeUtterance) {
      this.activeUtterance.onstart = null;
      this.activeUtterance.onend = null;
      this.activeUtterance.onerror = null;
      this.activeUtterance = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      if (window.speechSynthesis.speaking) {
        window.speechSynthesis.pause();
      }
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
      this.safeStartRecognition();
    }, delayMs);
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private clearSilenceFlushTimer(): void {
    if (this.silenceFlushTimer !== null) {
      clearTimeout(this.silenceFlushTimer);
      this.silenceFlushTimer = null;
    }
  }

  /** Silences active TTS immediately without disabling mic auto-listen */
  cancelSpeech(): void {
    this.cancelSpeechOnly();
  }
}
