import { computed, Injectable, OnDestroy, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import { OrbActivityState, OrbSectorId } from '../../apporb/orbmodel';
import {
  AgentResponse,
  LoggerReviewDecision,
  TaskLogEntry,
  TaskLogKind,
} from '../models/agent.model';
import {
  AnalyticsPayload,
  createEmptyDraftTrade,
  DraftTrade,
  Instrument,
  LOGGER_STEPS,
  LoggerStepConfig,
  Trade,
  TradeDirection,
  TradeFieldName,
  TradeOutcome,
} from '../models/trade.model';
import { VoiceService } from './voice.service';

const MAX_SL_POINTS = 200;
const EXIT_SL_LENIENCY_POINTS = 10;

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

const WEEKDAY_NAMES_REGEX = Object.keys(WEEKDAY_MAP)
  .sort((a, b) => b.length - a.length)
  .join('|');

const WORD_DIGITS: Record<string, string> = {
  zero: '0',
  oh: '0',
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
};

const SPOKEN_DAY_WORDS: Record<string, number> = {
  first: 1,
  one: 1,
  second: 2,
  two: 2,
  third: 3,
  three: 3,
  fourth: 4,
  four: 4,
  fifth: 5,
  five: 5,
  sixth: 6,
  six: 6,
  seventh: 7,
  seven: 7,
  eighth: 8,
  eight: 8,
  ninth: 9,
  nine: 9,
  tenth: 10,
  ten: 10,
  eleventh: 11,
  eleven: 11,
  twelfth: 12,
  twelve: 12,
  thirteenth: 13,
  thirteen: 13,
  fourteenth: 14,
  fourteen: 14,
  fifteenth: 15,
  fifteen: 15,
  sixteenth: 16,
  sixteen: 16,
  seventeenth: 17,
  seventeen: 17,
  eighteenth: 18,
  eighteen: 18,
  nineteenth: 19,
  nineteen: 19,
  twentieth: 20,
  twenty: 20,
  'twenty first': 21,
  'twenty-first': 21,
  'twenty one': 21,
  'twenty second': 22,
  'twenty-second': 22,
  'twenty two': 22,
  'twenty third': 23,
  'twenty-third': 23,
  'twenty three': 23,
  'twenty fourth': 24,
  'twenty-fourth': 24,
  'twenty four': 24,
  'twenty fifth': 25,
  'twenty-fifth': 25,
  'twenty five': 25,
  'twenty sixth': 26,
  'twenty-sixth': 26,
  'twenty six': 26,
  'twenty seventh': 27,
  'twenty-seventh': 27,
  'twenty seven': 27,
  'twenty eighth': 28,
  'twenty-eighth': 28,
  'twenty eight': 28,
  'twenty ninth': 29,
  'twenty-ninth': 29,
  'twenty nine': 29,
  thirtieth: 30,
  thirty: 30,
  'thirty first': 31,
  'thirty-first': 31,
  'thirty one': 31,
};
const DAY_WORD_REGEX = Object.keys(SPOKEN_DAY_WORDS)
  .sort((a, b) => b.length - a.length)
  .join('|');
const MONTH_MAP: Record<string, { num: number; name: string }> = {
  jan: { num: 1, name: 'January' },
  january: { num: 1, name: 'January' },
  feb: { num: 2, name: 'February' },
  february: { num: 2, name: 'February' },
  mar: { num: 3, name: 'March' },
  march: { num: 3, name: 'March' },
  apr: { num: 4, name: 'April' },
  april: { num: 4, name: 'April' },
  may: { num: 5, name: 'May' },
  jun: { num: 6, name: 'June' },
  june: { num: 6, name: 'June' },
  jul: { num: 7, name: 'July' },
  july: { num: 7, name: 'July' },
  aug: { num: 8, name: 'August' },
  august: { num: 8, name: 'August' },
  sep: { num: 9, name: 'September' },
  sept: { num: 9, name: 'September' },
  september: { num: 9, name: 'September' },
  oct: { num: 10, name: 'October' },
  october: { num: 10, name: 'October' },
  nov: { num: 11, name: 'November' },
  november: { num: 11, name: 'November' },
  dec: { num: 12, name: 'December' },
  december: { num: 12, name: 'December' },
};

const MONTH_NAMES_REGEX = Object.keys(MONTH_MAP)
  .sort((a, b) => b.length - a.length)
  .join('|');

const FIELD_ALIASES: Array<{ field: TradeFieldName; pattern: RegExp }> = [
  { field: 'trade_date', pattern: /\b(date|day)\b/i },
  {
    field: 'instrument',
    pattern: /\b(instrument|index|symbol|germany|america|ger\s*40|us\s*30)\b/i,
  },
  { field: 'direction', pattern: /\b(direction|side|long|short)\b/i },
  { field: 'entry_price', pattern: /\b(entry(\s*price)?)\b/i },
  { field: 'stoploss', pattern: /\b(stop\s*loss|stoploss|s\.?\s*l\.?)\b/i },
  { field: 'exit_price', pattern: /\b(exit(\s*price)?)\b/i },
  {
    field: 'reached_1_to_2',
    pattern: /\b(1\s*(is\s*to|isto|to|:)\s*2|one\s*(is\s*)?to\s*two|target)\b/i,
  },
  { field: 'effective_points', pattern: /\b(effective\s*(points|price)|points|pts)\b/i },
  { field: 'outcome', pattern: /\b(outcome|result|win|loss|breakeven)\b/i },
];

/** Explicit SL-hit phrases (safe anywhere, including review/interrupts) */
const STRICT_SL_HIT_PATTERN =
  /\b(s\.?\s*l\.?|essel|esel|excel|stop\s*loss|stoploss|stop)\s*(got\s*|was\s*)?(hit|head|it|triggered|out|taken|touched|struck)\b|\b(hit|triggered)\s*(my\s*|the\s*)?(s\.?\s*l\.?|essel|esel|excel|stop\s*loss|stoploss)\b|\b(got\s+)?stopped\s+out\b/i;

/** Context-aware SL-hit keywords specifically when activeField === 'exit_price' */
const EXIT_FIELD_SL_HIT_PATTERN =
  /\b(hit|stopped(\s+out)?|got\s+stopped|stop\s*loss|stoploss|triggered|touched|essel|esel|excel|s\.?\s*l\.?)\b/i;

const MIDFLOW_EDIT_INTENT_PATTERN =
  /\b(change|edit|fix|update|correct|modify|wrong|replace|re[\s-]?enter)\b/i;

const RESTART_PATTERN = /\b(start\s*over|restart|clear\s*everything|scratch(\s+this)?)\b/i;

/** Idle trigger: catches "log" plus common Web Speech mishearings ("lock", "locked", "blog") */
const LOG_TRIGGER_PATTERN =
  /\b(log(s|ged|ging)?|lock(s|ed|ing)?|blog|lawg)\b|\bnew\s+(trade|entry)\b/i;

/** Review commit phrases: catches "posted" (misheard "post it"), "go ahead", "sure", etc. */
const COMMIT_CONFIRM_PATTERN =
  /\b(post(\s+it|\s+this)?|posted|posting|save(\s+it|\s+this)?|saved|commit|confirm(ed)?|submit|send\s+it|go\s+ahead|sure|yes|yeah|yep|yup|ok(ay)?|alright|all\s+good|looks?\s+good|everything\s+is\s+(correct|good|fine)|perfect|do\s+it|proceed|done)\b/i;

/** Wait / pause intent during field capture or review */
const WAIT_INTENT_PATTERN =
  /\b(wait(\s+a\s+(sec|second|moment|bit|min|minute))?|hold\s+on|give\s+me\s+a\s+(sec|second|moment|minute)|one\s+(sec|second|moment)|just\s+a\s+(sec|second|moment)|hang\s+on|pause(\s+a\s+(sec|second|moment))?|let\s+me\s+check)\b/i;

const RESUME_FROM_WAIT_PATTERN =
  /^\s*(ok(ay)?|ready|i'?m\s+ready|continue|go\s+ahead|resume|back|i'?m\s+back|alright)\s*$/i;

/**
 * Natural phrases that return K.A.R.M.A. to idle from any active workspace.
 * Guarded so "change exit price" or "go back to entry" NEVER trigger a false exit.
 */
const EXIT_TO_IDLE_PATTERN =
  /\b((i\s+)?(don'?t|do\s+not)\s+want\s+to\s+continue|stop\s+(this|logging|fetching|now)|go\s+idle|back\s+to\s+(idle|home)|return\s+to\s+(idle|home)|go\s+home|exit\s+(this|logger|fetcher|analytics|mode|now|app)|close\s+(this|logger|fetcher|analytics|window)|leave\s+it|never\s*mind|nevermind|forget\s+it|drop\s+it|cancel|quit|abort|dismiss)\b|^\s*(exit|go\s+back)\s*$/i;

const WAIT_REPLIES = [
  'Sure, waiting.',
  'Sure, take your time.',
  'No rush, standing by.',
  'Take your time, ready when you are.',
  'Got it, I will wait.',
  'All good, holding right here.',
];

/** Exponential backoff windows (ms): 4-7m -> 14-18m -> 30-40m -> Dormant */
const CHECK_IN_BACKOFF_RANGES_MS: ReadonlyArray<[number, number]> = [
  [4 * 60_000, 7 * 60_000],
  [14 * 60_000, 18 * 60_000],
  [30 * 60_000, 40 * 60_000],
];
const TAB_RETURN_AWAY_THRESHOLD_MS = 20 * 60_000;
const TAB_RETURN_DELAY_MS = 2_000;
const CHECK_IN_HOLD_MS = 9_000;

const CHECK_IN_LINES = [
  'Anything I can help you with?',
  'Need me to log or pull up anything?',
  'I am here whenever you are ready.',
];

const LOCAL_TRADES_STORAGE_KEY = 'karma_local_trades';

interface PendingSlCheck {
  entry: number;
  stoploss: number;
  distance: number;
}

interface PendingDateMonthDay {
  month: number;
  day: number;
  label: string;
}

type DateParseResult =
  | { status: 'complete'; iso: string }
  | { status: 'needs_year'; month: number; day: number; label: string }
  | { status: 'invalid' };

@Injectable({ providedIn: 'root' })
export class AgentStateService implements OnDestroy {
  // Core orb & workspace state
  readonly activeSector = signal<OrbSectorId>('idle');
  readonly isThinking = signal(false);
  readonly isSubmitting = signal(false);

  // Logger staging state
  readonly draft = signal<DraftTrade>(createEmptyDraftTrade());
  readonly activeField = signal<TradeFieldName | null>(null);
  readonly lastUpdatedFields = signal<TradeFieldName[]>([]);
  readonly isReviewing = signal(false);
  readonly isInterruptCorrection = signal(false);
  readonly isWaiting = signal(false);
  readonly pendingSlCheck = signal<PendingSlCheck | null>(null);
  readonly pendingDateMonthDay = signal<PendingDateMonthDay | null>(null);

  // Overlays, live prompts & single-task history
  readonly agentPrompt = signal('');
  readonly agentBubble = signal<string | null>(null);
  readonly pendingSearchQuery = signal<string | null>(null);
  readonly blockedSearchUrl = signal<string | null>(null);
  readonly fetchedTrades = signal<Trade[]>([]);
  readonly analytics = signal<AnalyticsPayload | null>(null);
  readonly taskLog = signal<TaskLogEntry[]>([]);

  // True-idle & tab-return check-in state (exponential backoff + soft fade)
  readonly checkInMessage = signal<string | null>(null);
  readonly checkInVisible = signal(false);
  readonly checkInAttempt = signal(0);
  readonly isDormant = signal(false);

  readonly orbState = computed<OrbActivityState>(() => {
    if (this.isThinking() || this.isSubmitting()) {
      return 'thinking';
    }
    if (this.voice.isSpeaking()) {
      return 'speaking';
    }
    if (
      this.voice.isListening() &&
      (this.activeSector() !== 'idle' ||
        this.isInterruptCorrection() ||
        this.checkInVisible() ||
        this.pendingSearchQuery() !== null)
    ) {
      return 'listening';
    }
    return 'idle';
  });

  readonly loggerSteps = computed<LoggerStepConfig[]>(() => LOGGER_STEPS);

  readonly missingFields = computed<TradeFieldName[]>(() => {
    const d = this.draft();
    return this.loggerSteps()
      .map((s) => s.field)
      .filter((field) => d[field] === null || d[field] === '');
  });

  readonly missingCount = computed(() => this.missingFields().length);
  readonly readyToCommit = computed(
    () =>
      this.missingCount() === 0 &&
      this.pendingSlCheck() === null &&
      this.pendingDateMonthDay() === null,
  );

  private previousDraftSnapshot: DraftTrade | null = null;
  private autoFilledFromSlHit = false;
  private lastWaitReplyIdx = -1;
  private logSeq = 0;
  private checkInLineIdx = 0;
  private tabHiddenAt: number | null = null;

  private transcriptSub: Subscription;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  private idleCheckInTimer: ReturnType<typeof setTimeout> | null = null;
  private checkInHoldTimer: ReturnType<typeof setTimeout> | null = null;
  private tabReturnTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private voice: VoiceService) {
    this.transcriptSub = this.voice.finalTranscript$.subscribe((transcript) => {
      void this.handleSpokenTranscript(transcript);
    });

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  ngOnDestroy(): void {
    this.transcriptSub.unsubscribe();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.clearCheckInTimers();
  }

  wakeAndListen(): void {
    this.voice.unlock();
    this.agentPrompt.set('Listening — say "log" to start a trade entry.');
    this.resetIdleCheckInLadder();
  }

  setSector(sector: OrbSectorId): void {
    this.dismissCheckIn();
    this.agentBubble.set(null);
    this.pendingSearchQuery.set(null);
    this.blockedSearchUrl.set(null);

    if (sector === 'logger') {
      this.startGuidedLogger();
      return;
    }

    this.activeSector.set(sector);
    this.activeField.set(null);
    this.isReviewing.set(false);
    this.isInterruptCorrection.set(false);
    this.isWaiting.set(false);
    this.pendingSlCheck.set(null);
    this.pendingDateMonthDay.set(null);
    this.isThinking.set(false);

    if (sector === 'idle') {
      this.agentPrompt.set('');
      this.resetIdleCheckInLadder();
    } else if (sector === 'fetcher') {
      this.clearCheckInTimers();
      this.agentPrompt.set('Record Inspector ready. Say "go back" anytime to return.');
    } else if (sector === 'analytics') {
      this.clearCheckInTimers();
      this.agentPrompt.set('Analytics Canvas ready. Say "go back" anytime to return.');
    }
  }

  startGuidedLogger(): void {
    this.dismissCheckIn();
    this.clearCheckInTimers();
    this.resetLoggerState();
    this.activeSector.set('logger');
    this.pushLog('step', 'Started guided trade logger');
    void this.promptNextMissingField();
  }

  interruptWithSpace(): void {
    this.dismissCheckIn();

    if (this.activeSector() === 'logger') {
      this.previousDraftSnapshot = { ...this.draft() };
      this.isThinking.set(false);
      this.isWaiting.set(false);
      this.pendingSlCheck.set(null);
      this.pendingDateMonthDay.set(null);
      this.isInterruptCorrection.set(true);
      this.voice.stopAll(true);

      const lastFilled = this.lastUpdatedFields()[0] ?? null;
      const target = this.activeField() ?? lastFilled;
      if (target) {
        this.activeField.set(target);
      }

      const label = target ? (this.getStepConfig(target)?.label ?? target) : 'draft';
      this.pushLog('interrupted', `Interrupted — ready to update ${label}`);
      this.agentPrompt.set(
        target
          ? `Interrupted. Speak the new ${label.toLowerCase()}, or name any field to change.`
          : 'Interrupted. Tell me which field to change.',
      );
      return;
    }

    this.stopCurrentAction();
  }

  stopCurrentAction(): void {
    this.dismissCheckIn();
    this.isThinking.set(false);
    this.isSubmitting.set(false);
    this.isInterruptCorrection.set(false);
    this.isWaiting.set(false);
    this.pendingSlCheck.set(null);
    this.pendingDateMonthDay.set(null);
    this.voice.stopAll(this.voice.unlocked());

    if (this.activeSector() === 'logger') {
      this.pushLog('interrupted', 'Stopped');
    } else {
      this.resetIdleCheckInLadder();
    }
  }

  async confirmSave(): Promise<void> {
    if (this.pendingSlCheck()) {
      await this.speakAndLog("That's a big stop loss, are you sure about that?");
      return;
    }
    if (this.pendingDateMonthDay()) {
      const pending = this.pendingDateMonthDay()!;
      await this.speakAndLog(`${pending.label} — which year?`);
      return;
    }
    if (!this.readyToCommit() || this.isSubmitting()) {
      await this.promptNextMissingField();
      return;
    }

    this.isSubmitting.set(true);
    this.pushLog('step', 'Staging trade locally (Flask/Neon not connected yet)...');

    const committed = { ...this.draft(), saved_at: new Date().toISOString() };
    await this.delay(650);
    this.saveDraftLocally(committed);

    this.isSubmitting.set(false);
    this.pushLog(
      'step',
      `Saved locally: ${committed.instrument} ${committed.direction} (${committed.effective_points} pts)`,
    );
    await this.speakAndLog('Saved locally. Connect Flask to post to Neon.');

    this.resetLoggerState();
    this.activeSector.set('idle');
    this.agentPrompt.set('');
    this.resetIdleCheckInLadder();
  }

  confirmGoogleSearch(): void {
    const query = this.pendingSearchQuery();
    if (!query) return;

    const url = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    const popup = window.open(url, '_blank', 'noopener,noreferrer');

    if (!popup) {
      this.blockedSearchUrl.set(url);
      this.agentPrompt.set('Popup blocked — tap Open Search below or allow popups for this site.');
      return;
    }

    this.pendingSearchQuery.set(null);
    this.blockedSearchUrl.set(null);
    this.agentPrompt.set('');
    void this.voice.speak('Opened Google search.');
    this.resetIdleCheckInLadder();
  }

  dismissGoogleSearch(): void {
    this.pendingSearchQuery.set(null);
    this.blockedSearchUrl.set(null);
    this.agentPrompt.set('');
    this.resetIdleCheckInLadder();
  }

  isUpdated(field: TradeFieldName): boolean {
    return this.lastUpdatedFields().includes(field);
  }

  applyUiAction(response: AgentResponse): void {
    this.dismissCheckIn();
    this.activeSector.set(response.active_sector);
    const action = response.ui_action;

    if (action?.draft_trade) {
      this.draft.update((curr) => ({ ...curr, ...action.draft_trade }));
    }
    if (action?.last_updated_fields?.length) {
      this.flashUpdatedFields(action.last_updated_fields);
    }

    switch (action?.surface) {
      case 'record_inspector':
        this.fetchedTrades.set(action.records ?? []);
        break;
      case 'analytics_canvas':
        this.analytics.set(action.analytics ?? null);
        break;
      case 'chat_bubble':
        this.agentBubble.set(action.reply ?? response.reply);
        break;
      case 'search_confirm':
        this.pendingSearchQuery.set(action.suggested_query ?? null);
        this.blockedSearchUrl.set(null);
        break;
      default:
        break;
    }

    if (response.reply) {
      this.agentPrompt.set(response.reply);
      void this.voice.speak(response.reply);
    }
  }

  // ---------------------------------------------------------------------------
  // True-Idle & Tab-Return Check-In Ladder (Exponential Backoff + Soft Fade)
  // ---------------------------------------------------------------------------

  private resetIdleCheckInLadder(): void {
    this.clearCheckInTimers();
    this.dismissCheckIn();
    this.checkInAttempt.set(0);
    this.isDormant.set(false);
    this.scheduleNextIdleCheckIn();
  }

  private scheduleNextIdleCheckIn(): void {
    if (!this.canScheduleIdleCheckIn()) return;

    const attempt = this.checkInAttempt();
    if (attempt >= CHECK_IN_BACKOFF_RANGES_MS.length) {
      this.isDormant.set(true);
      return;
    }

    const [minMs, maxMs] = CHECK_IN_BACKOFF_RANGES_MS[attempt];
    const waitMs = Math.round(minMs + Math.random() * (maxMs - minMs));

    if (this.idleCheckInTimer) clearTimeout(this.idleCheckInTimer);
    this.idleCheckInTimer = setTimeout(() => {
      void this.triggerSpokenCheckIn();
    }, waitMs);
  }

  private async triggerSpokenCheckIn(customLine?: string): Promise<void> {
    if (!this.isTrueIdleNow()) {
      this.scheduleNextIdleCheckIn();
      return;
    }

    const line = customLine ?? CHECK_IN_LINES[this.checkInLineIdx++ % CHECK_IN_LINES.length];

    this.checkInMessage.set(line);
    this.checkInVisible.set(true);
    await this.voice.speak(line);

    if (!this.checkInVisible() || this.activeSector() !== 'idle') return;

    if (this.checkInHoldTimer) clearTimeout(this.checkInHoldTimer);
    this.checkInHoldTimer = setTimeout(() => {
      this.checkInVisible.set(false);
      const nextAttempt = this.checkInAttempt() + 1;
      this.checkInAttempt.set(nextAttempt);

      if (nextAttempt >= CHECK_IN_BACKOFF_RANGES_MS.length) {
        this.isDormant.set(true);
      } else {
        this.scheduleNextIdleCheckIn();
      }
    }, CHECK_IN_HOLD_MS);
  }

  private onVisibilityChange = (): void => {
    if (typeof document === 'undefined') return;

    if (document.visibilityState === 'hidden') {
      this.tabHiddenAt = Date.now();
      this.clearCheckInTimers();
      this.dismissCheckIn();
      return;
    }

    const awayMs = this.tabHiddenAt ? Date.now() - this.tabHiddenAt : 0;
    this.tabHiddenAt = null;

    if (!this.canScheduleIdleCheckIn()) return;

    if (awayMs >= TAB_RETURN_AWAY_THRESHOLD_MS) {
      this.checkInAttempt.set(0);
      this.isDormant.set(false);
      this.tabReturnTimer = setTimeout(() => {
        void this.triggerSpokenCheckIn('Welcome back. Need me to log or pull up anything?');
      }, TAB_RETURN_DELAY_MS);
    } else if (!this.isDormant()) {
      this.scheduleNextIdleCheckIn();
    }
  };

  private canScheduleIdleCheckIn(): boolean {
    return (
      this.voice.unlocked() &&
      this.activeSector() === 'idle' &&
      (typeof document === 'undefined' || document.visibilityState === 'visible')
    );
  }

  private isTrueIdleNow(): boolean {
    return (
      this.canScheduleIdleCheckIn() &&
      !this.isThinking() &&
      !this.isSubmitting() &&
      !this.voice.isSpeaking() &&
      this.pendingSearchQuery() === null
    );
  }

  private dismissCheckIn(): void {
    this.checkInVisible.set(false);
    if (this.checkInHoldTimer) {
      clearTimeout(this.checkInHoldTimer);
      this.checkInHoldTimer = null;
    }
  }

  private clearCheckInTimers(): void {
    if (this.idleCheckInTimer) {
      clearTimeout(this.idleCheckInTimer);
      this.idleCheckInTimer = null;
    }
    if (this.checkInHoldTimer) {
      clearTimeout(this.checkInHoldTimer);
      this.checkInHoldTimer = null;
    }
    if (this.tabReturnTimer) {
      clearTimeout(this.tabReturnTimer);
      this.tabReturnTimer = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Voice Routing & Guided Logger State Machine
  // ---------------------------------------------------------------------------

  private async handleSpokenTranscript(transcript: string): Promise<void> {
    if (this.isThinking() || this.isSubmitting()) return;
    const clean = transcript.trim();
    if (!clean) return;

    const wasCheckInActive = this.checkInVisible();
    this.dismissCheckIn();

    // 1. Pending Google search voice confirmation
    if (this.pendingSearchQuery()) {
      const yn = this.parseBoolean(clean);
      if (yn === true || /\b(search|go ahead|open)\b/i.test(clean)) {
        this.confirmGoogleSearch();
      } else if (yn === false || EXIT_TO_IDLE_PATTERN.test(clean)) {
        this.dismissGoogleSearch();
      }
      return;
    }

    // 2. Natural exit / return-to-idle (never fires if user has edit intent like "change exit price")
    if (
      this.activeSector() !== 'idle' &&
      !MIDFLOW_EDIT_INTENT_PATTERN.test(clean) &&
      EXIT_TO_IDLE_PATTERN.test(clean)
    ) {
      await this.returnToIdleByVoice();
      return;
    }

    // 3. Idle home screen — listen for trigger keywords
    if (this.activeSector() === 'idle') {
      if (LOG_TRIGGER_PATTERN.test(clean)) {
        this.startGuidedLogger();
        return;
      }
      if (/\b(log(\s+trade|\s+entry)?|new\s+(trade|entry))\b/i.test(clean)) {
        this.startGuidedLogger();
        return;
      }
      if (/\b(fetch|records?|inspector)\b/i.test(clean)) {
        this.setSector('fetcher');
        return;
      }
      if (/\b(analytics?|stats?|equity|expectancy)\b/i.test(clean)) {
        this.setSector('analytics');
        return;
      }
      if (wasCheckInActive && /\b(no|nothing|not\s+now|all\s+good|i'?m\s+good)\b/i.test(clean)) {
        await this.voice.speak('Got it. I will stay quiet.');
        this.resetIdleCheckInLadder();
        return;
      }
      this.resetIdleCheckInLadder();
      return;
    }

    // 4. Active guided Logger flow
    if (this.activeSector() === 'logger') {
      await this.handleLoggerUtterance(clean);
    }
  }

  private async returnToIdleByVoice(): Promise<void> {
    this.isThinking.set(false);
    this.isSubmitting.set(false);
    this.resetLoggerState();
    this.agentBubble.set(null);
    this.pendingSearchQuery.set(null);
    this.blockedSearchUrl.set(null);
    this.activeSector.set('idle');
    this.agentPrompt.set('');
    await this.voice.speak('Back to idle.');
    this.resetIdleCheckInLadder();
  }

  private async handleLoggerUtterance(transcript: string): Promise<void> {
    this.pushLog('heard', transcript);

    // Pure wait / pause intent (skip if user said "wait, change entry price" or "wait, start over")
    if (
      WAIT_INTENT_PATTERN.test(transcript) &&
      !MIDFLOW_EDIT_INTENT_PATTERN.test(transcript) &&
      !RESTART_PATTERN.test(transcript)
    ) {
      this.isWaiting.set(true);
      const reply = this.pickRandomWaitReply();
      await this.speakAndLog(reply);
      return;
    }

    // If returning from a wait with a readiness cue ("okay", "ready", "continue"), re-ask current prompt
    if (this.isWaiting()) {
      this.isWaiting.set(false);
      if (RESUME_FROM_WAIT_PATTERN.test(transcript)) {
        await this.repromptCurrentState();
        return;
      }
    }

    // Undo support right after a Space correction
    if (/\b(undo|revert)\b/i.test(transcript) && this.previousDraftSnapshot) {
      this.draft.set({ ...this.previousDraftSnapshot });
      this.previousDraftSnapshot = null;
      this.isInterruptCorrection.set(false);
      this.pendingSlCheck.set(null);
      this.pendingDateMonthDay.set(null);
      this.pushLog('step', 'Reverted last change');
      await this.speakAndLog('Reverted.');
      await this.resumeLoggerFlow();
      return;
    }

    // Explicit restart mid-form
    if (RESTART_PATTERN.test(transcript)) {
      this.startGuidedLogger();
      return;
    }

    // Pending year prompt for a month+day date (e.g., "May 20" -> "2025")
    if (this.pendingDateMonthDay()) {
      await this.handlePendingYearResponse(transcript);
      return;
    }

    // Pending >200-point SL confirmation prompt
    if (this.pendingSlCheck()) {
      await this.handleSlValidationResponse(transcript);
      return;
    }

    // Review phase OR Space surgical-correction mode
    if (this.isReviewing() || this.isInterruptCorrection()) {
      const decision = await this.evaluateReviewOrCorrection(transcript);
      await this.executeReviewDecision(decision);
      return;
    }

    // Allow changing any previously entered field (e.g. "change entry price") amidst other fields
    if (MIDFLOW_EDIT_INTENT_PATTERN.test(transcript)) {
      const targetField = this.detectNamedField(transcript);
      if (targetField) {
        await this.handleMidflowFieldChange(targetField, transcript);
        return;
      }
    }

    // Standard step-by-step field capture
    const currentField = this.activeField();
    if (!currentField) {
      await this.promptNextMissingField();
      return;
    }

    await this.captureFieldValue(currentField, transcript);
  }

  private async repromptCurrentState(): Promise<void> {
    if (this.pendingDateMonthDay()) {
      await this.speakAndLog(`${this.pendingDateMonthDay()!.label} — which year?`);
      return;
    }
    if (this.pendingSlCheck()) {
      await this.speakAndLog("That's a big stop loss, are you sure about that?");
      return;
    }
    if (this.isReviewing()) {
      await this.speakAndLog('Anything to change, or should I post it?');
      return;
    }
    const field = this.activeField();
    const step = field ? this.getStepConfig(field) : undefined;
    if (step) {
      await this.speakAndLog(step.prompt);
    } else {
      await this.promptNextMissingField();
    }
  }

  private pickRandomWaitReply(): string {
    let idx = Math.floor(Math.random() * WAIT_REPLIES.length);
    if (idx === this.lastWaitReplyIdx) {
      idx = (idx + 1) % WAIT_REPLIES.length;
    }
    this.lastWaitReplyIdx = idx;
    return WAIT_REPLIES[idx];
  }

  // ---------------------------------------------------------------------------
  // Pending Year & Big-SL Validation Handlers
  // ---------------------------------------------------------------------------

  private async handlePendingYearResponse(transcript: string): Promise<void> {
    const pending = this.pendingDateMonthDay();
    if (!pending) return;

    // Allow the user to replace the whole date instead (e.g. "actually today")
    const fullCheck = this.parseDateInput(transcript);
    if (fullCheck.status === 'complete') {
      this.pendingDateMonthDay.set(null);
      this.patchSingleField('trade_date', fullCheck.iso);
      await this.resumeLoggerFlow();
      return;
    }

    this.isThinking.set(true);
    await this.delay(260);
    const year = this.parseYearInput(transcript);
    this.isThinking.set(false);

    if (year === null) {
      await this.speakAndLog(`Didn't catch the year for ${pending.label}. Which year?`);
      return;
    }

    const combined = this.buildValidIsoDate(year, pending.month, pending.day);
    if (!combined) {
      this.pendingDateMonthDay.set(null);
      await this.speakAndLog(`${pending.label} ${year} is not a valid calendar date. Date?`);
      return;
    }

    this.pendingDateMonthDay.set(null);
    this.patchSingleField('trade_date', combined);
    await this.resumeLoggerFlow();
  }

  private async handleSlValidationResponse(transcript: string): Promise<void> {
    const pending = this.pendingSlCheck();
    if (!pending) return;

    const namedField = this.detectNamedField(transcript);
    if (namedField === 'entry_price' || namedField === 'stoploss') {
      this.pendingSlCheck.set(null);
      await this.handleMidflowFieldChange(namedField, transcript);
      return;
    }

    const yn = this.parseBoolean(transcript);
    if (yn === false || /\b(re[\s-]?enter|wrong|mistake|change\s+both)\b/i.test(transcript)) {
      this.pendingSlCheck.set(null);
      this.draft.update((curr) => ({
        ...curr,
        entry_price: null,
        stoploss: null,
        ...(this.autoFilledFromSlHit
          ? {
              exit_price: null,
              reached_1_to_2: null,
              effective_points: null,
              outcome: null,
            }
          : {}),
      }));
      this.autoFilledFromSlHit = false;
      this.activeField.set('entry_price');
      this.pushLog('step', `Cleared entry & SL (${pending.distance} pts > ${MAX_SL_POINTS})`);
      await this.speakAndLog("Okay, let's re-enter entry and stop loss. Entry price?");
      return;
    }

    if (yn === true || /\b(sure|confirm|keep\s+it|proceed)\b/i.test(transcript)) {
      this.pendingSlCheck.set(null);
      this.pushLog('step', `Confirmed ${pending.distance} pts stop loss`);
      await this.resumeLoggerFlow();
      return;
    }

    await this.speakAndLog('Say no to re-enter entry and stop loss, or say change entry price.');
  }

  // ---------------------------------------------------------------------------
  // Field Capture, SL-Hit Auto-Fill & Price Validations
  // ---------------------------------------------------------------------------

  private async handleMidflowFieldChange(field: TradeFieldName, transcript: string): Promise<void> {
    if (field === 'exit_price' && this.isSlHitUtterance(transcript, true)) {
      await this.applyExitSlHit();
      return;
    }

    if (field === 'trade_date') {
      const dateRes = this.parseDateInput(transcript);
      if (dateRes.status === 'complete') {
        this.patchSingleField('trade_date', dateRes.iso);
        await this.speakAndLog(`Date updated to ${dateRes.iso}.`);
        await this.resumeLoggerFlow();
        return;
      }
      if (dateRes.status === 'needs_year') {
        this.activeField.set('trade_date');
        this.pendingDateMonthDay.set({
          month: dateRes.month,
          day: dateRes.day,
          label: dateRes.label,
        });
        await this.speakAndLog(`${dateRes.label} — which year?`);
        return;
      }
    } else {
      const parsed = await this.parseFieldValue(field, transcript);
      if (parsed.valid) {
        const blocked = await this.commitFieldWithValidation(field, parsed.value);
        if (!blocked) {
          const step = this.getStepConfig(field);
          await this.speakAndLog(
            `${step?.label ?? field} updated to ${this.formatValue(parsed.value)}.`,
          );
          await this.resumeLoggerFlow();
        }
        return;
      }
    }

    this.isReviewing.set(false);
    this.activeField.set(field);
    const step = this.getStepConfig(field);
    await this.speakAndLog(`New ${step?.label.toLowerCase() ?? field}?`);
  }

  private async captureFieldValue(field: TradeFieldName, transcript: string): Promise<void> {
    // 1. Date field: support partial month+day -> ask for year
    if (field === 'trade_date') {
      this.isThinking.set(true);
      await this.delay(300);
      const dateRes = this.parseDateInput(transcript);
      this.isThinking.set(false);

      if (dateRes.status === 'complete') {
        this.patchSingleField('trade_date', dateRes.iso);
        await this.resumeLoggerFlow();
        return;
      }
      if (dateRes.status === 'needs_year') {
        this.pendingDateMonthDay.set({
          month: dateRes.month,
          day: dateRes.day,
          label: dateRes.label,
        });
        await this.speakAndLog(`${dateRes.label} — which year?`);
        return;
      }
      await this.speakAndLog("Didn't catch that date. Date?");
      return;
    }

    // 2. Exit price: context-aware SL-hit detection ("hit", "SL hit", "essel hit", "stopped out")
    if (field === 'exit_price' && this.isSlHitUtterance(transcript, false)) {
      await this.applyExitSlHit();
      return;
    }

    const parsed = await this.parseFieldValue(field, transcript);
    if (!parsed.valid) {
      const step = this.getStepConfig(field);
      await this.speakAndLog(
        parsed.errorMessage ?? `Didn't catch that. ${step?.prompt ?? 'Try again?'}`,
      );
      return;
    }

    const blocked = await this.commitFieldWithValidation(field, parsed.value);
    if (!blocked) {
      await this.resumeLoggerFlow();
    }
  }

  /**
   * When SL is hit:
   * - exit_price = stoploss
   * - effective_points = SL - entry (LONG) or entry - SL (SHORT)
   * - reached_1_to_2 = false
   * - outcome = 'LOSS'
   */
  private async applyExitSlHit(): Promise<void> {
    const d = this.draft();
    if (d.entry_price === null || d.stoploss === null) {
      await this.speakAndLog('Entry or stop loss is missing. What was the exit price?');
      return;
    }

    const effectivePts = this.computeSlHitEffectivePoints(d.direction, d.entry_price, d.stoploss);

    this.draft.update((curr) => ({
      ...curr,
      exit_price: d.stoploss,
      reached_1_to_2: false,
      effective_points: effectivePts,
      outcome: 'LOSS',
    }));
    this.autoFilledFromSlHit = true;
    this.flashUpdatedFields(['exit_price', 'reached_1_to_2', 'effective_points', 'outcome']);
    this.pushLog(
      'step',
      `SL hit → Exit: ${d.stoploss}, Points: ${effectivePts}, 1:2: No, Outcome: LOSS`,
    );

    if (this.missingCount() === 0) {
      this.activeField.set(null);
      this.isReviewing.set(true);
      await this.speakAndLog(
        `Stop loss hit. Effective points ${effectivePts}, loss, 1 is to 2 not achieved. Anything to change, or should I post it?`,
      );
      return;
    }

    await this.resumeLoggerFlow();
  }

  private getDirectionalSlError(
    direction: TradeDirection | null,
    entry: number,
    sl: number,
  ): string | null {
    if (sl === entry) {
      return 'Stop loss cannot equal entry price.';
    }
    if (direction === 'LONG' && sl > entry) {
      return `For a long trade, stop loss must be below entry price ${entry}.`;
    }
    if (direction === 'SHORT' && sl < entry) {
      return `For a short trade, stop loss must be above entry price ${entry}.`;
    }
    return null;
  }

  /**
   * Explicit numeric exit price leniency:
   * - Allows any profit, breakeven, early manual exit, or up to 10 pts slippage past SL
   * - LONG:  rejects exit < sl - 10 (more than 10 pts down from SL)
   * - SHORT: rejects exit > sl + 10 (more than 10 pts up from SL)
   */
  private getExplicitExitError(
    direction: TradeDirection | null,
    sl: number | null,
    exit: number,
  ): string | null {
    if (sl === null) return null;

    if (direction === 'LONG' && exit < sl - EXIT_SL_LENIENCY_POINTS) {
      return `For a long trade, exit price cannot be more than ${EXIT_SL_LENIENCY_POINTS} points below stop loss ${sl}.`;
    }

    if (direction === 'SHORT' && exit > sl + EXIT_SL_LENIENCY_POINTS) {
      return `For a short trade, exit price cannot be more than ${EXIT_SL_LENIENCY_POINTS} points above stop loss ${sl}.`;
    }

    return null;
  }

  private async commitFieldWithValidation(
    field: TradeFieldName,
    value: DraftTrade[TradeFieldName],
  ): Promise<boolean> {
    const d = this.draft();

    // 1. Directional SL validation when entering stop loss
    if (field === 'stoploss' && typeof value === 'number' && d.entry_price !== null) {
      const err = this.getDirectionalSlError(d.direction, d.entry_price, value);
      if (err) {
        this.activeField.set('stoploss');
        await this.speakAndLog(`${err} Stop loss?`);
        return true;
      }
    }

    // 2. Explicit Exit Price validation (SL leniency only; never auto-calculates effective_points)
    if (field === 'exit_price' && typeof value === 'number') {
      const err = this.getExplicitExitError(d.direction, d.stoploss, value);
      if (err) {
        this.activeField.set('exit_price');
        await this.speakAndLog(`${err} Exit price?`);
        return true;
      }

      if (this.autoFilledFromSlHit) {
        this.autoFilledFromSlHit = false;
        this.draft.update((curr) => ({
          ...curr,
          reached_1_to_2: null,
          effective_points: null,
          outcome: null,
        }));
      }
    }

    if (field === 'effective_points' || field === 'outcome' || field === 'reached_1_to_2') {
      this.autoFilledFromSlHit = false;
    }

    this.patchSingleField(field, value);
    const updated = this.draft();

    // 3. If entry or direction changed and invalidated an existing SL, clear SL cleanly
    if (
      (field === 'entry_price' || field === 'direction') &&
      updated.entry_price !== null &&
      updated.stoploss !== null
    ) {
      const slErr = this.getDirectionalSlError(
        updated.direction,
        updated.entry_price,
        updated.stoploss,
      );
      if (slErr) {
        this.draft.update((curr) => ({
          ...curr,
          stoploss: null,
          ...(this.autoFilledFromSlHit
            ? {
                exit_price: null,
                reached_1_to_2: null,
                effective_points: null,
                outcome: null,
              }
            : {}),
        }));
        this.autoFilledFromSlHit = false;
        this.activeField.set('stoploss');
        this.pushLog('step', `Cleared invalid SL (${slErr})`);
        await this.speakAndLog(`${slErr} New stop loss?`);
        return true;
      }
    }

    // 4. If SL or direction changed and invalidated a manual exit_price, clear exit cleanly
    if (
      !this.autoFilledFromSlHit &&
      (field === 'stoploss' || field === 'direction') &&
      updated.exit_price !== null
    ) {
      const exitErr = this.getExplicitExitError(
        updated.direction,
        updated.stoploss,
        updated.exit_price,
      );
      if (exitErr) {
        this.draft.update((curr) => ({ ...curr, exit_price: null }));
        this.activeField.set('exit_price');
        this.pushLog('step', `Cleared invalid exit (${exitErr})`);
        await this.speakAndLog(`${exitErr} New exit price?`);
        return true;
      }
    }

    // Keep SL-hit auto-calculation in sync if entry, SL, or direction was edited cleanly
    if (
      this.autoFilledFromSlHit &&
      (field === 'entry_price' || field === 'stoploss' || field === 'direction') &&
      updated.entry_price !== null &&
      updated.stoploss !== null
    ) {
      const recalc = this.computeSlHitEffectivePoints(
        updated.direction,
        updated.entry_price,
        updated.stoploss,
      );
      this.draft.update((curr) => ({
        ...curr,
        exit_price: updated.stoploss,
        effective_points: recalc,
        reached_1_to_2: false,
        outcome: 'LOSS',
      }));
    }

    // 5. 200-point SL guardrail
    if (
      (field === 'stoploss' || field === 'entry_price') &&
      updated.entry_price !== null &&
      updated.stoploss !== null
    ) {
      const distance = Math.round(Math.abs(updated.stoploss - updated.entry_price) * 100) / 100;
      if (distance > MAX_SL_POINTS) {
        this.pendingSlCheck.set({
          entry: updated.entry_price,
          stoploss: updated.stoploss,
          distance,
        });
        this.activeField.set('stoploss');
        this.pushLog('step', `Warning: SL distance is ${distance} pts (> ${MAX_SL_POINTS})`);
        await this.speakAndLog("That's a big stop loss, are you sure about that?");
        return true;
      }
    }

    return false;
  }

  private async executeReviewDecision(decision: LoggerReviewDecision): Promise<void> {
    this.isInterruptCorrection.set(false);

    switch (decision.action) {
      case 'COMMIT':
        await this.confirmSave();
        return;

      case 'RESTART':
        this.startGuidedLogger();
        return;

      case 'CANCEL':
        await this.returnToIdleByVoice();
        return;

      case 'FOCUS_FIELD':
        if (decision.focus_field) {
          this.isReviewing.set(false);
          this.activeField.set(decision.focus_field);
          const step = this.getStepConfig(decision.focus_field);
          await this.speakAndLog(
            decision.spoken_reply || `New ${step?.label.toLowerCase() ?? decision.focus_field}?`,
          );
          return;
        }
        break;

      case 'PATCH_FIELDS':
        if (decision.patch) {
          const entries = Object.entries(decision.patch) as Array<
            [TradeFieldName, DraftTrade[TradeFieldName]]
          >;
          for (const [field, value] of entries) {
            if (value !== undefined) {
              const blocked = await this.commitFieldWithValidation(field, value);
              if (blocked) return;
            }
          }
          await this.speakAndLog(decision.spoken_reply || 'Updated.');
          await this.resumeLoggerFlow();
          return;
        }
        break;

      case 'UNCLEAR':
      default:
        await this.speakAndLog(
          decision.spoken_reply || 'Say post it to save, or name the field to change.',
        );
        return;
    }
  }

  private async resumeLoggerFlow(): Promise<void> {
    if (this.pendingSlCheck() || this.pendingDateMonthDay()) return;

    if (this.missingCount() > 0) {
      this.isReviewing.set(false);
      await this.promptNextMissingField();
      return;
    }

    this.activeField.set(null);
    this.isReviewing.set(true);
    this.voice.setInterimFlushMs(950);
    await this.speakAndLog('All filled. Anything to change, or should I post it?');
  }

  private async promptNextMissingField(): Promise<void> {
    const nextField = this.missingFields()[0] ?? null;
    if (!nextField) {
      await this.resumeLoggerFlow();
      return;
    }

    this.activeField.set(nextField);
    const step = this.getStepConfig(nextField);
    if (step) {
      const flushMs =
        step.parser === 'boolean' ||
        step.parser === 'instrument' ||
        step.parser === 'direction' ||
        step.parser === 'outcome'
          ? 550
          : step.parser === 'signed_number'
            ? 800
            : 1150;
      this.voice.setInterimFlushMs(flushMs);
      await this.speakAndLog(step.prompt);
    }
  }

  private patchSingleField(field: TradeFieldName, value: DraftTrade[TradeFieldName]): void {
    const prev = this.draft()[field];
    this.draft.set({ ...this.draft(), [field]: value });
    this.flashUpdatedFields([field]);

    const label = this.getStepConfig(field)?.label ?? field;
    if (prev !== null && prev !== value) {
      this.pushLog('diff', `${label}: ${this.formatValue(prev)} → ${this.formatValue(value)}`);
    } else {
      this.pushLog('step', `${label}: ${this.formatValue(value)}`);
    }
  }

  private computeSlHitEffectivePoints(
    direction: TradeDirection | null,
    entry: number,
    stoploss: number,
  ): number {
    const raw = direction === 'SHORT' ? entry - stoploss : stoploss - entry;
    return Math.round(raw * 100) / 100;
  }

  // ---------------------------------------------------------------------------
  // Parsers (Local + Step 6 Gemini Flash-Lite Boundaries)
  // ---------------------------------------------------------------------------

  private isSlHitUtterance(transcript: string, strictMode: boolean): boolean {
    if (STRICT_SL_HIT_PATTERN.test(transcript)) {
      return true;
    }
    if (strictMode) {
      return false;
    }
    // On exit_price, any non-numeric utterance with "hit" / "stopped" / phonetic SL -> SL hit
    const hasNumber = this.parseSpokenDigitsLocalFallback(transcript) !== null;
    return !hasNumber && EXIT_FIELD_SL_HIT_PATTERN.test(transcript);
  }

  private async parseFieldValue(
    field: TradeFieldName,
    transcript: string,
  ): Promise<{
    valid: boolean;
    value: DraftTrade[TradeFieldName];
    errorMessage?: string;
  }> {
    const step = this.getStepConfig(field);
    if (!step) return { valid: false, value: null };

    switch (step.parser) {
      case 'instrument': {
        const val = this.parseInstrument(transcript);
        return { valid: val !== null, value: val };
      }
      case 'direction': {
        const val = this.parseDirection(transcript);
        return { valid: val !== null, value: val };
      }
      case 'boolean': {
        const val = this.parseBoolean(transcript);
        return { valid: val !== null, value: val };
      }
      case 'outcome': {
        const val = this.parseOutcome(transcript);
        return { valid: val !== null, value: val };
      }
      case 'date': {
        this.isThinking.set(true);
        await this.delay(300);
        const res = this.parseDateInput(transcript);
        this.isThinking.set(false);
        return res.status === 'complete'
          ? { valid: true, value: res.iso }
          : { valid: false, value: null };
      }
      case 'price':
      case 'signed_number': {
        this.isThinking.set(true);
        await this.delay(300);
        const num = this.parseSpokenDigitsLocalFallback(transcript);
        this.isThinking.set(false);
        if (num === null) return { valid: false, value: null };
        if (step.parser === 'price' && num <= 0) {
          return {
            valid: false,
            value: null,
            errorMessage: `${step.label} must be greater than zero. ${step.prompt}`,
          };
        }
        return { valid: true, value: num };
      }
    }
  }

  private async evaluateReviewOrCorrection(transcript: string): Promise<LoggerReviewDecision> {
    this.isThinking.set(true);
    await this.delay(320);

    try {
      if (RESTART_PATTERN.test(transcript)) {
        return { action: 'RESTART', spoken_reply: 'Starting over.' };
      }
      if (!MIDFLOW_EDIT_INTENT_PATTERN.test(transcript) && EXIT_TO_IDLE_PATTERN.test(transcript)) {
        return { action: 'CANCEL', spoken_reply: 'Back to idle.' };
      }
      if (
        this.isReviewing() &&
        COMMIT_CONFIRM_PATTERN.test(transcript) &&
        !MIDFLOW_EDIT_INTENT_PATTERN.test(transcript) &&
        !/\b(no|nope|not\s+yet|wrong)\b/i.test(transcript)
      ) {
        return { action: 'COMMIT', spoken_reply: 'Saving trade.' };
      }

      const namedField = this.detectNamedField(transcript);
      if (namedField) {
        if (namedField === 'exit_price' && this.isSlHitUtterance(transcript, true)) {
          await this.applyExitSlHit();
          return { action: 'UNCLEAR', spoken_reply: '' };
        }

        if (namedField === 'trade_date') {
          const dateRes = this.parseDateInput(transcript);
          if (dateRes.status === 'complete') {
            return {
              action: 'PATCH_FIELDS',
              patch: { trade_date: dateRes.iso },
              spoken_reply: `Date updated to ${dateRes.iso}.`,
            };
          }
          if (dateRes.status === 'needs_year') {
            this.isReviewing.set(false);
            this.activeField.set('trade_date');
            this.pendingDateMonthDay.set({
              month: dateRes.month,
              day: dateRes.day,
              label: dateRes.label,
            });
            return {
              action: 'UNCLEAR',
              spoken_reply: `${dateRes.label} — which year?`,
            };
          }
          return {
            action: 'FOCUS_FIELD',
            focus_field: 'trade_date',
            spoken_reply: 'New date?',
          };
        }

        const parsed = await this.parseFieldValue(namedField, transcript);
        const step = this.getStepConfig(namedField);
        if (parsed.valid) {
          return {
            action: 'PATCH_FIELDS',
            patch: { [namedField]: parsed.value },
            spoken_reply: `${step?.label ?? namedField} updated to ${this.formatValue(parsed.value)}.`,
          };
        }
        return {
          action: 'FOCUS_FIELD',
          focus_field: namedField,
          spoken_reply: `New ${step?.label.toLowerCase() ?? namedField}?`,
        };
      }

      // User expressed edit intent without naming a field yet ("I want to change something")
      if (MIDFLOW_EDIT_INTENT_PATTERN.test(transcript)) {
        return {
          action: 'UNCLEAR',
          spoken_reply: 'Sure — which field do you want to change?',
        };
      }

      // Unnamed fix right after Space -> patch activeField directly
      const currentTarget = this.activeField() ?? this.lastUpdatedFields()[0] ?? null;
      if (this.isInterruptCorrection() && currentTarget) {
        if (currentTarget === 'exit_price' && this.isSlHitUtterance(transcript, false)) {
          await this.applyExitSlHit();
          return { action: 'UNCLEAR', spoken_reply: '' };
        }

        if (currentTarget === 'trade_date') {
          const dateRes = this.parseDateInput(transcript);
          if (dateRes.status === 'complete') {
            return {
              action: 'PATCH_FIELDS',
              patch: { trade_date: dateRes.iso },
              spoken_reply: `Date updated to ${dateRes.iso}.`,
            };
          }
          if (dateRes.status === 'needs_year') {
            this.activeField.set('trade_date');
            this.pendingDateMonthDay.set({
              month: dateRes.month,
              day: dateRes.day,
              label: dateRes.label,
            });
            return {
              action: 'UNCLEAR',
              spoken_reply: `${dateRes.label} — which year?`,
            };
          }
        }

        const parsed = await this.parseFieldValue(currentTarget, transcript);
        if (parsed.valid) {
          const step = this.getStepConfig(currentTarget);
          return {
            action: 'PATCH_FIELDS',
            patch: { [currentTarget]: parsed.value },
            spoken_reply: `${step?.label ?? currentTarget} updated to ${this.formatValue(parsed.value)}.`,
          };
        }
      }

      return {
        action: 'UNCLEAR',
        spoken_reply: 'Say post it to save, or tell me which field to change.',
      };
    } finally {
      this.isThinking.set(false);
    }
  }

  /**
   * Parses spoken dates:
   * - "today", "yesterday", "day before yesterday"
   * - "friday last week", "last week friday", "last friday", "this friday", "friday this week"
   * - "20th may 20 25", "may 20th 2 0 2 5", "20th may this year", "may 20 last year" -> complete
   * - "may 20", "may 20th", "20 may", "20th may" (no year) -> needs_year
   */
  private parseDateInput(text: string): DateParseResult {
    const lower = text.toLowerCase().trim();
    const now = new Date();

    if (/\bday\s+before\s+yesterday\b/.test(lower)) {
      const d = new Date(now);
      d.setDate(d.getDate() - 2);
      return { status: 'complete', iso: this.toLocalIsoDate(d) };
    }
    if (/\btoday\b/.test(lower)) {
      return { status: 'complete', iso: this.toLocalIsoDate(now) };
    }
    if (/\byesterday\b/.test(lower)) {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      return { status: 'complete', iso: this.toLocalIsoDate(y) };
    }

    // Relative weekdays ("friday last week", "last week friday", "last friday", "this friday")
    const weekdayDate = this.parseRelativeWeekday(lower, now);
    if (weekdayDate) {
      return { status: 'complete', iso: weekdayDate };
    }

    // Direct ISO format YYYY-MM-DD
    const isoMatch = lower.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
    if (isoMatch) {
      const iso = this.buildValidIsoDate(+isoMatch[1], +isoMatch[2], +isoMatch[3]);
      return iso ? { status: 'complete', iso } : { status: 'invalid' };
    }

    // Strip punctuation/ordinals ("20th" -> "20") without touching trailing year words
    const cleaned = lower
      .replace(/,/g, ' ')
      .replace(/\bof\b/g, ' ')
      .replace(/\b(\d{1,2})(st|nd|rd|th)\b/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    const dayTokenPattern = `(?:\\d{1,2}|${DAY_WORD_REGEX})`;

    // Pattern 1: Month Day [trailing year phrase]
    const monthDayRe = new RegExp(`\\b(${MONTH_NAMES_REGEX})\\s+(${dayTokenPattern})\\b`, 'i');
    const md = cleaned.match(monthDayRe);
    if (md && md.index !== undefined) {
      const monthInfo = MONTH_MAP[md[1].toLowerCase()];
      const day = this.parseDayToken(md[2]);
      const before = cleaned.slice(0, md.index).trim();
      const after = cleaned.slice(md.index + md[0].length).trim();
      const explicitYear = this.parseYearInput(after) ?? this.parseYearInput(before);
      return this.finalizeMonthDayResult(monthInfo, day, explicitYear);
    }

    // Pattern 2: Day Month [trailing year phrase]
    const dayMonthRe = new RegExp(`\\b(${dayTokenPattern})\\s+(${MONTH_NAMES_REGEX})\\b`, 'i');
    const dm = cleaned.match(dayMonthRe);
    if (dm && dm.index !== undefined) {
      const day = this.parseDayToken(dm[1]);
      const monthInfo = MONTH_MAP[dm[2].toLowerCase()];
      const before = cleaned.slice(0, dm.index).trim();
      const after = cleaned.slice(dm.index + dm[0].length).trim();
      const explicitYear = this.parseYearInput(after) ?? this.parseYearInput(before);
      return this.finalizeMonthDayResult(monthInfo, day, explicitYear);
    }

    return { status: 'invalid' };
  }

  private parseRelativeWeekday(lower: string, now: Date): string | null {
    const todayIsoDow = (now.getDay() + 6) % 7; // Mon=0 ... Sun=6

    // 1. "<weekday> last week" or "last week('s) <weekday>" -> previous Mon-Sun week
    const lastWeekAfter = lower.match(
      new RegExp(`\\b(${WEEKDAY_NAMES_REGEX})\\s+(?:of\\s+)?last\\s+week\\b`, 'i'),
    );
    const lastWeekBefore = lower.match(
      new RegExp(`\\blast\\s+week(?:'?s)?\\s+(${WEEKDAY_NAMES_REGEX})\\b`, 'i'),
    );
    const lastWeekDay = lastWeekAfter?.[1] ?? lastWeekBefore?.[1];
    if (lastWeekDay) {
      const targetIsoDow = (WEEKDAY_MAP[lastWeekDay.toLowerCase()] + 6) % 7;
      const d = new Date(now);
      d.setDate(d.getDate() - todayIsoDow - 7 + targetIsoDow);
      return this.toLocalIsoDate(d);
    }

    // 2. "<weekday> this week", "this week <weekday>", or "this <weekday>" -> current Mon-Sun week
    const thisWeekAfter = lower.match(
      new RegExp(`\\b(${WEEKDAY_NAMES_REGEX})\\s+(?:of\\s+)?this\\s+week\\b`, 'i'),
    );
    const thisWeekBefore = lower.match(
      new RegExp(`\\bthis\\s+(?:week(?:'?s)?\\s+)?(${WEEKDAY_NAMES_REGEX})\\b`, 'i'),
    );
    const thisWeekDay = thisWeekAfter?.[1] ?? thisWeekBefore?.[1];
    if (thisWeekDay) {
      const targetIsoDow = (WEEKDAY_MAP[thisWeekDay.toLowerCase()] + 6) % 7;
      const d = new Date(now);
      d.setDate(d.getDate() - todayIsoDow + targetIsoDow);
      return this.toLocalIsoDate(d);
    }

    // 3. "last <weekday>" -> most recent past occurrence strictly before today
    const lastDay = lower.match(new RegExp(`\\blast\\s+(${WEEKDAY_NAMES_REGEX})\\b`, 'i'));
    if (lastDay) {
      const targetJsDow = WEEKDAY_MAP[lastDay[1].toLowerCase()];
      const diff = (now.getDay() - targetJsDow + 7) % 7 || 7;
      const d = new Date(now);
      d.setDate(d.getDate() - diff);
      return this.toLocalIsoDate(d);
    }

    return null;
  }

  private parseDayToken(token: string): number {
    const clean = token.toLowerCase().trim();
    if (/^\d{1,2}$/.test(clean)) {
      return Number.parseInt(clean, 10);
    }
    return SPOKEN_DAY_WORDS[clean] ?? -1;
  }

  private parseYearInput(text: string): number | null {
    const lower = text.toLowerCase().trim();
    if (!lower) return null;

    const nowYear = new Date().getFullYear();

    if (/\b(this\s+year|current\s+year)\b/.test(lower)) return nowYear;
    if (/\b(last\s+year|previous\s+year)\b/.test(lower)) return nowYear - 1;
    if (/\bnext\s+year\b/.test(lower)) return nowYear + 1;

    // Direct 4-digit year ("2025", "2026")
    const fourDigit = lower.match(/\b(19\d{2}|20\d{2})\b/);
    if (fourDigit) return Number.parseInt(fourDigit[1], 10);

    // Spoken "twenty twenty five" or "two thousand (and) twenty five"
    const spokenTwenty = lower.match(
      /\b(?:twenty\s+twenty|two\s+thousand\s+(?:and\s+)?twenty)\s*(zero|one|two|three|four|five|six|seven|eight|nine|\d)?\b/,
    );
    if (spokenTwenty) {
      const last = spokenTwenty[1]
        ? Number.parseInt(WORD_DIGITS[spokenTwenty[1]] ?? spokenTwenty[1], 10)
        : 0;
      return 2020 + last;
    }

    // Handle mixed speech like "20 25", "2 0 2 5", "twenty 25", or "20 twenty five"
    const normalizedForDigits = lower
      .replace(
        /\btwenty[\s-]+(one|two|three|four|five|six|seven|eight|nine)\b/g,
        (_, d) => `2${WORD_DIGITS[d]}`,
      )
      .replace(/\btwenty\b/g, '20');

    const numeric = this.parseSpokenDigitsLocalFallback(normalizedForDigits);
    if (numeric !== null && Number.isInteger(numeric)) {
      if (numeric >= 1990 && numeric <= 2100) return numeric;
      if (numeric >= 0 && numeric <= 99) return 2000 + numeric;
    }

    return null;
  }

  private finalizeMonthDayResult(
    monthInfo: { num: number; name: string } | undefined,
    day: number,
    explicitYear: number | null,
  ): DateParseResult {
    if (!monthInfo || day < 1 || day > 31) {
      return { status: 'invalid' };
    }
    // Sanity check day against max possible days for that month (using leap year 2024)
    if (!this.buildValidIsoDate(2024, monthInfo.num, day)) {
      return { status: 'invalid' };
    }
    if (explicitYear !== null) {
      const iso = this.buildValidIsoDate(explicitYear, monthInfo.num, day);
      return iso ? { status: 'complete', iso } : { status: 'invalid' };
    }
    return {
      status: 'needs_year',
      month: monthInfo.num,
      day,
      label: `${monthInfo.name} ${day}`,
    };
  }

  private buildValidIsoDate(year: number, month: number, day: number): string | null {
    const d = new Date(year, month - 1, day);
    if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
      return null;
    }
    return this.toLocalIsoDate(d);
  }

  private parseInstrument(text: string): Instrument | null {
    if (/\b(germany|german|ger\s*40|gear\s*40|jar\s*40|dax)\b/i.test(text)) {
      return 'GER40';
    }
    if (
      /\b(america|american|u\.?\s*s\.?\s*30|u\.?\s*s\.?\s*a?\.?|united\s*states|dow)\b/i.test(text)
    ) {
      return 'US30';
    }
    return null;
  }

  private parseDirection(text: string): TradeDirection | null {
    if (/\b(long|buy|bull)\b/i.test(text)) return 'LONG';
    if (/\b(short|sell|bear)\b/i.test(text)) return 'SHORT';
    return null;
  }

  private parseOutcome(text: string): TradeOutcome | null {
    if (/\b(win|won|profit)\b/i.test(text)) return 'WIN';
    if (/\b(loss|lost|lose)\b/i.test(text)) return 'LOSS';
    if (/\b(break\s*even|be|flat)\b/i.test(text)) return 'BE';
    return null;
  }

  private parseBoolean(text: string): boolean | null {
    if (
      /\b(not\s+(achieved|reached)|didn'?t|did\s*not|no|know|nope|nah|na|nuh|false|none|negative)\b/i.test(
        text,
      )
    ) {
      return false;
    }
    if (/\b(yes|yeah|yep|yup|ya|true|did|reached|achieved|correct)\b/i.test(text)) {
      return true;
    }
    return null;
  }

  private parseSpokenDigitsLocalFallback(text: string): number | null {
    let s = text.toLowerCase().trim();

    // Strip leading edit phrases ("change exit price to 43080" -> "43080")
    // so the preposition "to" is never mistaken for the digit 2
    if (MIDFLOW_EDIT_INTENT_PATTERN.test(s) || this.detectNamedField(s) !== null) {
      s = s.replace(/^.*?\b(?:to|is|as)\s+/, '');
    }

    const isNegative = /\b(minus|negative)\b/.test(s) || /(^|\s)-\s*\d/.test(s);

    const digitLookup: Record<string, string> = {
      ...WORD_DIGITS,
      o: '0',
      won: '1',
      to: '2',
      too: '2',
      for: '4',
      fore: '4',
      ate: '8',
    };

    s = s
      .replace(
        /\bdouble\s+(zero|oh|o|one|won|two|to|too|three|four|for|fore|five|six|seven|eight|ate|nine|\d)\b/g,
        (_, d) => `${d} ${d}`,
      )
      .replace(
        /\btriple\s+(zero|oh|o|one|won|two|to|too|three|four|for|fore|five|six|seven|eight|ate|nine|\d)\b/g,
        (_, d) => `${d} ${d} ${d}`,
      )
      .replace(/\b(point|dot)\b/g, '.')
      .replace(/,/g, '');

    const tokens = s
      .split(/[\s-]+/)
      .map((tok) => digitLookup[tok] ?? tok)
      .filter((tok) => /^[\d.]+$/.test(tok));

    if (!tokens.length) return null;

    const joined = tokens.join('');
    if ((joined.match(/\./g) ?? []).length > 1) return null;

    const value = Number.parseFloat(joined);
    if (!Number.isFinite(value)) return null;
    return isNegative ? -Math.abs(value) : value;
  }

  private detectNamedField(text: string): TradeFieldName | null {
    for (const item of FIELD_ALIASES) {
      if (item.pattern.test(text)) {
        return item.field;
      }
    }
    return null;
  }

  private getStepConfig(field: TradeFieldName): LoggerStepConfig | undefined {
    return LOGGER_STEPS.find((s) => s.field === field);
  }

  private async speakAndLog(text: string): Promise<void> {
    if (!text) return;
    this.agentPrompt.set(text);
    if (this.activeSector() === 'logger') {
      this.pushLog('spoke', text);
    }
    await this.voice.speak(text);
  }

  private pushLog(kind: TaskLogKind, text: string): void {
    const timestamp = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    this.taskLog.update((items) => [...items, { id: ++this.logSeq, kind, text, timestamp }]);
  }

  private flashUpdatedFields(fields: TradeFieldName[]): void {
    this.lastUpdatedFields.set(fields);
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => this.lastUpdatedFields.set([]), 2400);
  }

  private resetLoggerState(): void {
    this.draft.set(createEmptyDraftTrade());
    this.activeField.set(null);
    this.lastUpdatedFields.set([]);
    this.isReviewing.set(false);
    this.isInterruptCorrection.set(false);
    this.isWaiting.set(false);
    this.pendingSlCheck.set(null);
    this.pendingDateMonthDay.set(null);
    this.autoFilledFromSlHit = false;
    this.previousDraftSnapshot = null;
    this.taskLog.set([]);
  }

  private saveDraftLocally(entry: DraftTrade & { saved_at: string }): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const existing = JSON.parse(localStorage.getItem(LOCAL_TRADES_STORAGE_KEY) ?? '[]') as Array<
        DraftTrade & { saved_at: string }
      >;
      existing.push(entry);
      localStorage.setItem(LOCAL_TRADES_STORAGE_KEY, JSON.stringify(existing));
    } catch {
      // Ignore storage quota / private-browsing errors
    }
  }

  private formatValue(val: DraftTrade[TradeFieldName]): string {
    if (val === null || val === undefined) return '—';
    if (typeof val === 'boolean') return val ? 'Yes' : 'No';
    return String(val);
  }

  private toLocalIsoDate(d: Date): string {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
