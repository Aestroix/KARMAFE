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

  private recognitionCtor: SpeechRecognitionCtor | null = null;
  private recognition: SpeechRecognitionInstance | null = null;
  private preferredVoice: SpeechSynthesisVoice | null = null;

  private keepListening = false;
  private isStarting = false;
  private consecutiveStartErrors = 0;
  private interimFlushMs = 950;
  private sessionEpoch = 0;
  private speakEpoch = 0;
  private pendingInterimAlts: string[] = [];

  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private startVerifyTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private speakDelayTimer: ReturnType<typeof setTimeout> | null = null;
  private speakWatchdogTimer: ReturnType<typeof setInterval> | null = null;

  private activeUtterance: SpeechSynthesisUtterance | null = null;
  private activeSpeakResolver: (() => void) | null = null;

  constructor(private ngZone: NgZone) {
    this.initRecognitionSupport();
    this.initVoices();
  }

  ngOnDestroy(): void {
    this.keepListening = false;
    this.clearAllTimers();
    this.cancelSpeechOnly();
    this.disposeRecognition();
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
    this.isStarting = false;
    this.sessionEpoch++;
    this.clearAllTimers();
    this.pendingInterimAlts = [];
    this.interimTranscript.set('');
    this.lastError.set(null);
    this.cancelSpeechOnly();
    this.abortRecognitionQuietly();
    this.isListening.set(false);
  }

  setInterimFlushMs(ms: number): void {
    this.interimFlushMs = Math.max(350, ms);
  }

  startListening(): void {
    if (!this.recognitionCtor) {
      this.lastError.set('Speech recognition is not supported in this browser.');
      return;
    }

    this.isSleeping.set(false);
    this.keepListening = true;
    this.clearRestartTimer();

    if (this.isListening() || this.isSpeaking() || this.isStarting) {
      return;
    }

    this.safeStartRecognition();
  }

  pauseListening(): void {
    this.keepListening = false;
    this.isStarting = false;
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
   * Strict half-duplex speech: unconditionally kills the mic before TTS starts,
   * blocks any late mic activation while speaking, and resumes listening after
   * a 320ms speaker-echo cooldown once playback finishes.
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

    const didCancelPrior = this.cancelSpeechOnly();

    // Lock speaking state BEFORE aborting the mic so any queued onstart/onend sees isSpeaking = true
    this.isSpeaking.set(true);
    this.sessionEpoch++;
    this.clearRestartTimer();
    this.clearStartVerifyTimer();
    this.clearSilenceFlushTimer();
    this.pendingInterimAlts = [];
    this.isStarting = false;
    this.isListening.set(false);
    this.interimTranscript.set('');
    this.abortRecognitionQuietly();

    if (!this.preferredVoice) {
      this.selectBestVoice();
    }

    const mySpeakId = ++this.speakEpoch;

    return new Promise<void>((resolve) => {
      this.activeSpeakResolver = resolve;
      this.playUtterance(
        cleanText,
        this.preferredVoice,
        mySpeakId,
        shouldResumeAfter,
        didCancelPrior ? 40 : 0,
      );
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
    this.isStarting = false;

    if (resumeMic && this.unlocked() && !this.isSleeping()) {
      this.keepListening = true;
      this.scheduleRestart(180);
    } else {
      this.keepListening = false;
      this.abortRecognitionQuietly();
      this.isListening.set(false);
    }
  }

  // ---------------------------------------------------------------------------
  // TTS Playback (Single Locked Voice + Debounced onend Watchdog)
  // ---------------------------------------------------------------------------

  private playUtterance(
    cleanText: string,
    voice: SpeechSynthesisVoice | null,
    mySpeakId: number,
    shouldResumeAfter: boolean,
    deferMs: number,
  ): void {
    const launch = () => {
      if (mySpeakId !== this.speakEpoch) return;

      const synth = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(cleanText);
      this.activeUtterance = utterance;

      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = 'en-GB';
      }
      utterance.rate = 1.04;
      utterance.pitch = 1.0;

      let settled = false;
      let started = false;
      let silentTicksAfterStart = 0;
      const launchedAt = Date.now();
      let startedAt = 0;
      const maxSpokenMs = Math.max(6000, cleanText.length * 180);
      const maxPreStartMs = 5500;

      const finish = (forceCancelSynth = false) => {
        if (settled || mySpeakId !== this.speakEpoch) return;
        settled = true;
        this.clearSpeakWatchdog();

        if (this.activeUtterance === utterance) {
          this.activeUtterance = null;
        }
        if (forceCancelSynth) {
          synth.cancel();
        }

        this.ngZone.run(() => {
          this.isSpeaking.set(false);
          const done = this.activeSpeakResolver;
          this.activeSpeakResolver = null;
          done?.();

          if (shouldResumeAfter && this.keepListening && !this.isSleeping()) {
            // 320ms cooldown prevents trailing speaker audio from bleeding into the mic
            this.scheduleRestart(320);
          }
        });
      };

      utterance.onstart = () => {
        if (mySpeakId !== this.speakEpoch) return;
        started = true;
        startedAt = Date.now();
        silentTicksAfterStart = 0;
        this.ngZone.run(() => {
          this.isSpeaking.set(true);
          if (this.isListening() || this.isStarting) {
            this.isStarting = false;
            this.isListening.set(false);
            this.abortRecognitionQuietly();
          }
        });
      };
      utterance.onend = () => finish(false);
      utterance.onerror = () => finish(false);

      // Watchdog: requires 4 consecutive silent ticks (1.0s) after onstart so brief
      // comma pauses in cloud TTS never prematurely flip the mic on mid-sentence.
      this.clearSpeakWatchdog();
      this.speakWatchdogTimer = setInterval(() => {
        if (settled || mySpeakId !== this.speakEpoch) {
          this.clearSpeakWatchdog();
          return;
        }

        const now = Date.now();
        if (started) {
          if (!synth.speaking && !synth.pending) {
            silentTicksAfterStart++;
            if (silentTicksAfterStart >= 4) {
              finish(false);
            }
          } else {
            silentTicksAfterStart = 0;
          }

          if (now - startedAt > maxSpokenMs) {
            finish(true);
          }
        } else if (now - launchedAt > maxPreStartMs && !synth.speaking && !synth.pending) {
          // Only bail out if Chrome never started speaking at all
          finish(true);
        }
      }, 250);

      if (synth.paused) {
        synth.resume();
      }
      synth.speak(utterance);
    };

    this.clearSpeakDelayTimer();
    if (deferMs > 0) {
      this.speakDelayTimer = setTimeout(launch, deferMs);
    } else {
      launch();
    }
  }

  private cancelSpeechOnly(): boolean {
    this.speakEpoch++;
    this.clearSpeakTimers();

    const hadActiveUtterance = this.activeUtterance !== null;
    if (this.activeUtterance) {
      this.activeUtterance.onstart = null;
      this.activeUtterance.onend = null;
      this.activeUtterance.onerror = null;
      this.activeUtterance = null;
    }

    let didCancel = false;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const synth = window.speechSynthesis;
      if (hadActiveUtterance || synth.speaking || synth.pending) {
        synth.cancel();
        didCancel = true;
      }
    }

    this.isSpeaking.set(false);
    if (this.activeSpeakResolver) {
      const resolve = this.activeSpeakResolver;
      this.activeSpeakResolver = null;
      resolve();
    }
    return didCancel;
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

    const english = voices.filter((v) => /^en([-_]|$)/i.test(v.lang));
    this.preferredVoice =
      english.find((v) => v.name === 'Google UK English Male') ??
      english.find((v) => /premium|enhanced|natural|neural/i.test(v.name)) ??
      english.find((v) => v.name === 'Daniel') ??
      english[0] ??
      voices[0] ??
      null;
  }

  // ---------------------------------------------------------------------------
  // Self-Healing SpeechRecognition Lifecycle (Half-Duplex Guarded)
  // ---------------------------------------------------------------------------

  private initRecognitionSupport(): void {
    if (typeof window === 'undefined') return;
    const win = window as WindowWithSpeech;
    const Ctor = win.SpeechRecognition ?? win.webkitSpeechRecognition;

    if (!Ctor) {
      this.supported.set(false);
      return;
    }

    this.supported.set(true);
    this.recognitionCtor = Ctor;
    this.recognition = this.createRecognitionInstance(Ctor);
  }

  private createRecognitionInstance(Ctor: SpeechRecognitionCtor): SpeechRecognitionInstance {
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 5;
    rec.lang = 'en-US';

    rec.onstart = () => {
      if (rec !== this.recognition) return;
      this.ngZone.run(() => {
        this.clearStartVerifyTimer();
        this.isStarting = false;

        // Hard gate: never allow mic to stay active if TTS started in the meantime
        if (this.isSpeaking() || this.isSleeping() || !this.keepListening) {
          this.isListening.set(false);
          this.abortRecognitionQuietly();
          return;
        }

        this.consecutiveStartErrors = 0;
        this.isListening.set(true);
        this.lastError.set(null);
      });
    };

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      if (rec !== this.recognition) return;
      const capturedEpoch = this.sessionEpoch;
      this.ngZone.run(() => {
        const synthBusy =
          typeof window !== 'undefined' &&
          'speechSynthesis' in window &&
          window.speechSynthesis.speaking;

        if (
          this.isSpeaking() ||
          synthBusy ||
          this.isSleeping() ||
          capturedEpoch !== this.sessionEpoch
        ) {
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
      if (rec !== this.recognition) return;
      this.ngZone.run(() => {
        if (event.error === 'no-speech' || event.error === 'aborted') {
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          this.keepListening = false;
          this.isStarting = false;
          this.lastError.set('Microphone access denied. Allow mic permissions to use K.A.R.M.A.');
          return;
        }
        this.lastError.set(`Voice error: ${event.error}`);
      });
    };

    rec.onend = () => {
      if (rec !== this.recognition) return;
      this.ngZone.run(() => {
        this.clearSilenceFlushTimer();
        this.clearStartVerifyTimer();
        this.isStarting = false;
        this.isListening.set(false);

        if (this.keepListening && !this.isSpeaking() && !this.isSleeping()) {
          this.scheduleRestart(180);
        }
      });
    };

    return rec;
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
      this.abortRecognitionQuietly();
      this.isStarting = false;
      this.isListening.set(false);

      console.log('[K.A.R.M.A. Heard (flushed)]', alts);
      this.finalTranscript$.next({ primary, alternatives: alts });

      // 420ms grace window lets async command handlers enter speak() before mic re-arms
      if (this.keepListening && !this.isSpeaking() && !this.isSleeping()) {
        this.scheduleRestart(420);
      }
    }, this.interimFlushMs);
  }

  private safeStartRecognition(): void {
    const synthBusy =
      typeof window !== 'undefined' &&
      'speechSynthesis' in window &&
      window.speechSynthesis.speaking;

    if (
      !this.recognitionCtor ||
      !this.keepListening ||
      this.isSpeaking() ||
      synthBusy ||
      this.isSleeping() ||
      this.isListening() ||
      this.isStarting
    ) {
      return;
    }

    if (!this.recognition) {
      this.recognition = this.createRecognitionInstance(this.recognitionCtor);
    }

    this.isStarting = true;
    try {
      this.recognition.start();

      // If Chrome hangs silently on start() without firing onstart within 800ms,
      // dispose the wedged recognizer and spin up a fresh instance.
      this.clearStartVerifyTimer();
      this.startVerifyTimer = setTimeout(() => {
        if (this.keepListening && !this.isSpeaking() && !this.isSleeping() && !this.isListening()) {
          this.rebuildRecognitionAndRestart();
        }
      }, 800);
    } catch {
      this.isStarting = false;
      this.consecutiveStartErrors++;
      if (this.consecutiveStartErrors >= 2) {
        this.rebuildRecognitionAndRestart();
      } else {
        this.scheduleRestart(180);
      }
    }
  }

  private rebuildRecognitionAndRestart(): void {
    this.clearStartVerifyTimer();
    this.isStarting = false;
    this.isListening.set(false);
    this.consecutiveStartErrors = 0;
    this.disposeRecognition();

    if (this.recognitionCtor) {
      this.recognition = this.createRecognitionInstance(this.recognitionCtor);
    }
    if (this.keepListening && !this.isSpeaking() && !this.isSleeping()) {
      this.scheduleRestart(160);
    }
  }

  private abortRecognitionQuietly(): void {
    try {
      this.recognition?.abort();
    } catch {
      // Ignore
    }
  }

  private disposeRecognition(): void {
    const old = this.recognition;
    this.recognition = null;
    if (!old) return;
    old.onstart = null;
    old.onend = null;
    old.onerror = null;
    old.onresult = null;
    try {
      old.abort();
    } catch {
      // Ignore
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
    this.clearSpeakTimers();
  }

  private clearSpeakTimers(): void {
    this.clearSpeakDelayTimer();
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

  private clearSpeakDelayTimer(): void {
    if (this.speakDelayTimer !== null) {
      clearTimeout(this.speakDelayTimer);
      this.speakDelayTimer = null;
    }
  }

  private clearSpeakWatchdog(): void {
    if (this.speakWatchdogTimer !== null) {
      clearInterval(this.speakWatchdogTimer);
      this.speakWatchdogTimer = null;
    }
  }
}
