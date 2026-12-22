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

@Injectable({ providedIn: 'root' })
export class VoiceService implements OnDestroy {
  readonly supported = signal(false);
  readonly unlocked = signal(false);
  readonly isListening = signal(false);
  readonly isSpeaking = signal(false);
  readonly isSleeping = signal(false);
  readonly interimTranscript = signal('');
  readonly lastError = signal<string | null>(null);

  /** Emits finalized user utterances (with Chrome alternatives) for AgentStateService */
  readonly finalTranscript$ = new Subject<VoiceUtterance>();

  private recognition: SpeechRecognitionInstance | null = null;
  private preferredVoice: SpeechSynthesisVoice | null = null;
  private keepListening = false;
  private interimFlushMs = 950;
  private sessionEpoch = 0;
  private speakEpoch = 0;
  private pendingInterimAlts: string[] = [];

  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private startVerifyTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private speakWatchdogTimer: ReturnType<typeof setInterval> | null = null;

  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private activeSpeakResolver: (() => void) | null = null;

  constructor(private ngZone: NgZone) {
    this.initRecognition();
    this.initVoices();
  }

  ngOnDestroy(): void {
    this.keepListening = false;
    this.clearAllTimers();
    this.cancelSpeechOnly();
    try {
      this.recognition?.abort();
    } catch {
      // Ignore
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.onvoiceschanged = null;
    }
  }

  /** One-click unlock required by browsers before mic capture & TTS playback */
  unlock(): void {
    this.isSleeping.set(false);
    this.unlocked.set(true);
    this.lastError.set(null);
    this.cancelSpeechOnly();
    this.selectBestVoice();
    this.startListening();
  }

  /** Puts microphone and speech into intentional sleep until explicitly clicked */
  sleep(): void {
    this.isSleeping.set(true);
    this.keepListening = false;
    this.sessionEpoch++;
    this.clearAllTimers();
    this.pendingInterimAlts = [];
    this.interimTranscript.set('');
    this.lastError.set(null);
    this.cancelSpeechOnly();

    try {
      this.recognition?.abort();
    } catch {
      // Ignore
    }
    this.isListening.set(false);
  }

  setInterimFlushMs(ms: number): void {
    this.interimFlushMs = Math.max(350, ms);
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
    this.clearRestartTimer();
    this.clearStartVerifyTimer();
    this.clearSilenceFlushTimer();
    this.pendingInterimAlts = [];
    this.interimTranscript.set('');
    try {
      this.recognition?.stop();
    } catch {
      // Ignore
    }
  }

  /** Silences active TTS immediately without turning off mic auto-listen */
  cancelSpeech(): void {
    this.cancelSpeechOnly();
  }

  /**
   * Speaks text while pausing SpeechRecognition to prevent speaker echo,
   * then reliably resumes listening even if Chrome drops utterance.onend.
   */
  speak(text: string): Promise<void> {
    const cleanText = text.trim();
    if (!cleanText || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      return Promise.resolve();
    }

    const shouldResumeAfter = (this.keepListening || this.unlocked()) && !this.isSleeping();
    if (shouldResumeAfter) {
      this.keepListening = true;
    }

    this.cancelSpeechOnly();
    this.sessionEpoch++;
    this.clearRestartTimer();
    this.clearStartVerifyTimer();
    this.clearSilenceFlushTimer();
    this.pendingInterimAlts = [];

    try {
      this.recognition?.abort();
    } catch {
      // Ignore
    }
    this.isListening.set(false);
    this.interimTranscript.set('');

    const mySpeakId = ++this.speakEpoch;

    return new Promise<void>((resolve) => {
      this.activeSpeakResolver = resolve;
      const utterance = new SpeechSynthesisUtterance(cleanText);
      this.activeUtterance = utterance;

      if (!this.preferredVoice) {
        this.selectBestVoice();
      }
      if (this.preferredVoice) {
        utterance.voice = this.preferredVoice;
        utterance.lang = this.preferredVoice.lang;
      } else {
        utterance.lang = 'en-GB';
      }
      utterance.rate = 1.04;
      utterance.pitch = 1.0;

      let settled = false;
      let started = false;
      const startedAt = Date.now();
      const maxDurationMs = Math.max(4500, cleanText.length * 140);

      const finish = () => {
        if (settled || mySpeakId !== this.speakEpoch) return;
        settled = true;
        this.clearSpeakWatchdog();

        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }

        this.ngZone.run(() => {
          this.isSpeaking.set(false);
          const done = this.activeSpeakResolver;
          this.activeSpeakResolver = null;
          done?.();

          if (shouldResumeAfter && this.keepListening && !this.isSleeping()) {
            this.scheduleRestart(140);
          }
        });
      };

      utterance.onstart = () => {
        if (mySpeakId !== this.speakEpoch) return;
        started = true;
        this.ngZone.run(() => this.isSpeaking.set(true));
      };
      utterance.onend = finish;
      utterance.onerror = finish;

      this.isSpeaking.set(true);

      // Watchdog: recovers automatically if Chrome's cloud TTS fails to fire onend
      this.clearSpeakWatchdog();
      this.speakWatchdogTimer = setInterval(() => {
        if (settled || mySpeakId !== this.speakEpoch) {
          this.clearSpeakWatchdog();
          return;
        }
        const elapsed = Date.now() - startedAt;
        const synth = window.speechSynthesis;
        const doneSpeaking =
          (started && !synth.speaking && !synth.pending) ||
          (elapsed > 1400 && !synth.speaking && !synth.pending) ||
          elapsed > maxDurationMs;

        if (doneSpeaking) {
          finish();
        }
      }, 220);

      const synth = window.speechSynthesis;
      if (synth.paused) {
        synth.resume();
      }
      synth.speak(utterance);
    });
  }

  /** Hard stop: kills active TTS immediately and optionally resumes mic */
  stopAll(resumeMic = false): void {
    this.sessionEpoch++;
    this.cancelSpeechOnly();
    this.interimTranscript.set('');
    this.pendingInterimAlts = [];
    this.clearRestartTimer();
    this.clearStartVerifyTimer();
    this.clearSilenceFlushTimer();

    if (resumeMic && this.unlocked() && !this.isSleeping()) {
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
    window.speechSynthesis.onvoiceschanged = () => this.selectBestVoice();
  }

  private selectBestVoice(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const voices = window.speechSynthesis.getVoices();
    if (!voices.length) return;

    this.preferredVoice =
      voices.find((v) => v.name === 'Google UK English Male') ??
      voices.find((v) => /uk english male|daniel/i.test(v.name)) ??
      voices.find((v) => v.lang.toLowerCase().startsWith('en-gb')) ??
      voices.find((v) => v.lang.toLowerCase().startsWith('en-us')) ??
      voices[0] ??
      null;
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
        this.clearStartVerifyTimer();
        this.isListening.set(true);
        this.lastError.set(null);
      });
    };

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      const capturedEpoch = this.sessionEpoch;
      this.ngZone.run(() => {
        if (this.isSpeaking() || this.isSleeping() || capturedEpoch !== this.sessionEpoch) {
          return;
        }

        let interimPrimary = '';
        let finalPrimary = '';
        const finalAlts = new Set<string>();
        const interimAlts = new Set<string>();

        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const primary = (result[0]?.transcript ?? '').trim();

          if (result.isFinal) {
            if (primary) finalPrimary += (finalPrimary ? ' ' : '') + primary;
            for (let a = 0; a < result.length; a++) {
              const alt = (result[a]?.transcript ?? '').trim();
              if (alt) finalAlts.add(alt);
            }
          } else {
            if (primary) interimPrimary += (interimPrimary ? ' ' : '') + primary;
            for (let a = 0; a < result.length; a++) {
              const alt = (result[a]?.transcript ?? '').trim();
              if (alt) interimAlts.add(alt);
            }
          }
        }

        const cleanFinal = finalPrimary.trim();
        if (cleanFinal) {
          this.clearSilenceFlushTimer();
          this.pendingInterimAlts = [];
          this.interimTranscript.set('');
          const alts = [cleanFinal, ...[...finalAlts].filter((t) => t !== cleanFinal)];
          console.log('[K.A.R.M.A. Heard]', alts);
          this.finalTranscript$.next({ primary: cleanFinal, alternatives: alts });
          return;
        }

        const cleanInterim = interimPrimary.trim();
        this.interimTranscript.set(cleanInterim);
        if (cleanInterim) {
          this.pendingInterimAlts = [
            cleanInterim,
            ...[...interimAlts].filter((t) => t !== cleanInterim),
          ];
          this.armSilenceFlush(capturedEpoch);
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
        this.clearStartVerifyTimer();
        this.isListening.set(false);

        if (this.keepListening && !this.isSpeaking() && !this.isSleeping()) {
          this.scheduleRestart(140);
        }
      });
    };

    this.recognition = rec;
  }

  private armSilenceFlush(capturedEpoch: number): void {
    this.clearSilenceFlushTimer();
    this.silenceFlushTimer = setTimeout(() => {
      if (
        this.isSpeaking() ||
        this.isSleeping() ||
        !this.isListening() ||
        capturedEpoch !== this.sessionEpoch
      ) {
        return;
      }

      const alts = this.pendingInterimAlts.length
        ? [...this.pendingInterimAlts]
        : [this.interimTranscript().trim()].filter(Boolean);
      const primary = alts[0];
      if (!primary) return;

      this.sessionEpoch++;
      this.pendingInterimAlts = [];
      this.interimTranscript.set('');

      try {
        this.recognition?.abort();
      } catch {
        // Ignore
      }
      this.isListening.set(false);

      console.log('[K.A.R.M.A. Heard (flushed)]', alts);
      this.finalTranscript$.next({ primary, alternatives: alts });

      if (this.keepListening && !this.isSpeaking() && !this.isSleeping()) {
        this.scheduleRestart(180);
      }
    }, this.interimFlushMs);
  }

  private cancelSpeechOnly(): void {
    this.speakEpoch++;
    this.clearSpeakWatchdog();

    if (this.activeUtterance) {
      this.activeUtterance.onstart = null;
      this.activeUtterance.onend = null;
      this.activeUtterance.onerror = null;
      this.activeUtterance = null;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      if (synth.speaking || synth.pending) {
        synth.cancel();
      }
    }

    this.isSpeaking.set(false);
    if (this.activeSpeakResolver) {
      const resolve = this.activeSpeakResolver;
      this.activeSpeakResolver = null;
      resolve();
    }
  }

  private safeStartRecognition(): void {
    if (
      !this.recognition ||
      !this.keepListening ||
      this.isSpeaking() ||
      this.isSleeping() ||
      this.isListening()
    ) {
      return;
    }

    try {
      this.recognition.start();
      // Safety net: if Chrome neither starts nor fires onend within 900ms, retry once
      this.clearStartVerifyTimer();
      this.startVerifyTimer = setTimeout(() => {
        if (this.keepListening && !this.isSpeaking() && !this.isSleeping() && !this.isListening()) {
          this.scheduleRestart(220);
        }
      }, 900);
    } catch {
      // InvalidStateError while previous abort() is still settling -> retry cleanly
      this.scheduleRestart(240);
    }
  }

  private scheduleRestart(delayMs: number): void {
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      this.safeStartRecognition();
    }, delayMs);
  }

  private clearAllTimers(): void {
    this.clearRestartTimer();
    this.clearStartVerifyTimer();
    this.clearSilenceFlushTimer();
    this.clearSpeakWatchdog();
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private clearStartVerifyTimer(): void {
    if (this.startVerifyTimer !== null) {
      clearTimeout(this.startVerifyTimer);
      this.startVerifyTimer = null;
    }
  }

  private clearSilenceFlushTimer(): void {
    if (this.silenceFlushTimer !== null) {
      clearTimeout(this.silenceFlushTimer);
      this.silenceFlushTimer = null;
    }
  }

  private clearSpeakWatchdog(): void {
    if (this.speakWatchdogTimer !== null) {
      clearInterval(this.speakWatchdogTimer);
      this.speakWatchdogTimer = null;
    }
  }
}
