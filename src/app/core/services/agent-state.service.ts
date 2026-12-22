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
  createEmptyTradeFilter,
  DraftTrade,
  FetcherStats,
  Instrument,
  LOGGER_STEPS,
  LoggerStepConfig,
  Trade,
  TradeDirection,
  TradeFieldName,
  TradeFilterState,
  TradeOutcome,
} from '../models/trade.model';
import { VoiceService, VoiceUtterance } from './voice.service';

const MAX_SL_POINTS = 200;
const EXIT_SL_LENIENCY_POINTS = 10;

const FIELD_LABELS: Record<TradeFieldName, string> = {
  trade_date: 'Date',
  instrument: 'Instrument',
  direction: 'Direction',
  entry_price: 'Entry',
  stoploss: 'Stoploss',
  exit_price: 'Exit',
  reached_1_to_2: '1:2 Reached',
  effective_points: 'Points',
  outcome: 'Outcome',
};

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

const SPOKEN_TEENS_AND_TENS: Record<string, string> = {
  ten: '10',
  eleven: '11',
  twelve: '12',
  thirteen: '13',
  fourteen: '14',
  fifteen: '15',
  sixteen: '16',
  seventeen: '17',
  eighteen: '18',
  nineteen: '19',
  twenty: '20',
  thirty: '30',
  forty: '40',
  fifty: '50',
  sixty: '60',
  seventy: '70',
  eighty: '80',
  ninety: '90',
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

const DAY_WORD_REGEX = Object.keys(SPOKEN_DAY_WORDS)
  .sort((a, b) => b.length - a.length)
  .join('|');

const FIELD_ALIASES: Array<{ field: TradeFieldName; pattern: RegExp }> = [
  { field: 'trade_date', pattern: /\b(date|day)\b/i },
  {
    field: 'instrument',
    pattern: /\b(instrument|index|symbol|germany|america|india|ger\s*40|us\s*30|nifty(\s*50)?)\b/i,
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
  { field: 'outcome', pattern: /\b(outcome|result|win|loss)\b/i },
];

const LOG_TRIGGER_PATTERN =
  /\b(log(s|ged|ging)?|lock(s|ed|ing)?|blog|lawg)\b|\bnew\s+(trade|entry)\b/i;

const COMMIT_CONFIRM_PATTERN =
  /\b(post(\s+it|\s+this)?|posted|posting|save(\s+it|\s+this)?|saved|commit|confirm(ed)?|submit|send\s+it|go\s+ahead|sure|yes|yeah|yep|yup|ok(ay)?|alright|all\s+good|looks?\s+good|everything\s+is\s+(correct|good|fine)|perfect|do\s+it|proceed|done)\b/i;

const STRICT_SL_HIT_PATTERN =
  /\b(s\.?\s*l\.?|essel|esel|excel|stop\s*loss|stoploss|stop)\s*(got\s*|was\s*)?(hit|head|it|triggered|out|taken|touched|struck)\b|\b(hit|triggered)\s*(my\s*|the\s*)?(s\.?\s*l\.?|essel|esel|excel|stop\s*loss|stoploss)\b|\b(got\s+)?stopped\s+out\b/i;

const EXIT_FIELD_SL_HIT_PATTERN =
  /\b(hit|stopped(\s+out)?|got\s+stopped|stop\s*loss|stoploss|triggered|touched|essel|esel|excel|s\.?\s*l\.?)\b/i;

const MIDFLOW_EDIT_INTENT_PATTERN =
  /\b(change|edit|fix|update|correct|modify|wrong|replace|re[\s-]?enter)\b/i;

const RESTART_PATTERN = /\b(start\s*over|restart|clear\s*everything|scratch(\s+this)?)\b/i;

const WAIT_INTENT_PATTERN =
  /\b(wait(\s+a\s+(sec|second|moment|bit|min|minute))?|hold\s+on|give\s+me\s+a\s+(sec|second|moment|minute)|one\s+(sec|second|moment)|just\s+a\s+(sec|second|moment)|hang\s+on|pause(\s+a\s+(sec|second|moment))?|let\s+me\s+check)\b/i;

const RESUME_FROM_WAIT_PATTERN =
  /^\s*(ok(ay)?|ready|i'?m\s+ready|continue|go\s+ahead|resume|back|i'?m\s+back|alright)\s*$/i;

const EXIT_TO_IDLE_PATTERN =
  /\b((i\s+)?(don'?t|do\s+not)\s+want\s+to\s+continue|stop\s+(this|logging|fetching|now)|go\s+idle|back\s+to\s+(idle|home)|return\s+to\s+(idle|home)|go\s+home|exit\s+(this|logger|fetcher|analytics|mode|now|app)|close\s+(this|logger|fetcher|analytics|window)|leave\s+it|never\s*mind|nevermind|forget\s+it|drop\s+it|cancel|quit|abort|dismiss)\b|\bgo\s+back\b(?!\s+to\s+(?:the\s+)?(?:date|instrument|direction|entry|stop\s*loss|stoploss|s\.?\s*l\.?|exit|1|one|effective|points|outcome))|^\s*(?:please\s+|just\s+|ok(?:ay)?\s+|no\s+)?exit\s*[.!?]*$/i;

const SLEEP_MIC_PATTERN =
  /\b(go\s+to\s+sleep|mic\s+sleep|sleep\s+mode|put\s+(mic|microphone|orb|karma)\s+to\s+sleep)\b|^\s*(?:please\s+)?sleep\s*[.!?]*$/i;

const FETCH_TRIGGER_PATTERN =
  /\b(fetch|records?|inspector|history|journal|show\s+(my\s+)?trades?|all\s+trades?)\b/i;

/** Captures spoken serial number cleanly in group 1 or group 2 */
const FOCUS_RECORD_PATTERN =
  /\b(?:focus(?:\s+on)?|open|inspect|details?(?:\s+of)?|view|check|select|zoom(?:\s+in)?(?:\s+on)?|show)\s+(?:(?:record|trade|entry)\s+)?(?:(?:number|no\.?|#)\s*)?([a-z0-9\s-]+)|\b(?:record|trade|number|no\.?)\s+(?:number\s+)?([a-z0-9\s-]+)\b/i;

const UNFOCUS_RECORD_PATTERN =
  /\b(unfocus|close\s+(record|trade|detail)|back\s+to\s+(all|list|grid|overview|records)|overview|show\s+all\s+records?)\b|^\s*(?:go\s+)?back\s*[.!?]*$/i;

const NEXT_RECORD_PATTERN = /\b(next(\s+record|\s+trade|\s+one)?|forward)\b/i;
const PREV_RECORD_PATTERN = /\b(previous|prev|prior|before|last\s+one)\b/i;
const NEXT_MONTH_PATTERN = /\b(next\s+month|month\s+forward|following\s+month)\b/i;
const PREV_MONTH_PATTERN = /\b(previous\s+month|last\s+month|prior\s+month|month\s+back)\b/i;
const CLEAR_FILTER_PATTERN =
  /\b(show\s+all|all\s+(trades|records|instruments)|clear\s+filter(s)?|reset(\s+filter(s)?)?|both|everything)\b/i;

const LIMIT_PATTERN =
  /\b(last|latest|recent|top)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|twenty[\s-]five|thirty|forty|fifty)\b/i;

const ONE_TO_TWO_PATTERN = /\b(1\s*(is\s*to|isto|to|:)\s*2|one\s*(is\s*)?to\s*two|runners?)\b/i;

const WAIT_REPLIES = [
  'Sure, waiting.',
  'Sure, take your time.',
  'No rush, standing by.',
  'Take your time, ready when you are.',
  'Got it, I will wait.',
  'All good, holding right here.',
];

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
  readonly activeSector = signal<OrbSectorId>('idle');
  readonly isThinking = signal(false);
  readonly isSubmitting = signal(false);

  readonly draft = signal<DraftTrade>(createEmptyDraftTrade());
  readonly activeField = signal<TradeFieldName | null>(null);
  readonly lastUpdatedFields = signal<TradeFieldName[]>([]);
  readonly isReviewing = signal(false);
  readonly isInterruptCorrection = signal(false);
  readonly isWaiting = signal(false);
  readonly pendingSlCheck = signal<PendingSlCheck | null>(null);
  readonly pendingDateMonthDay = signal<PendingDateMonthDay | null>(null);

  readonly agentPrompt = signal('');
  readonly agentBubble = signal<string | null>(null);
  readonly pendingSearchQuery = signal<string | null>(null);
  readonly blockedSearchUrl = signal<string | null>(null);

  readonly fetchedTrades = signal<Trade[]>([]);
  readonly isLoadingTrades = signal(false);
  readonly fetcherFilter = signal<TradeFilterState>(createEmptyTradeFilter());
  readonly focusedSerial = signal<number | null>(null);

  readonly focusedDate = signal<string | null>(null);
  readonly isFetcherFocused = computed(
    () => this.focusedSerial() !== null || this.focusedDate() !== null,
  );

  readonly activeCalendarYear = signal<number>(new Date().getFullYear());
  readonly activeCalendarMonth = signal<number>(new Date().getMonth() + 1); // 1–12

  readonly activeCalendarLabel = computed(() => {
    const dt = new Date(this.activeCalendarYear(), this.activeCalendarMonth() - 1, 1);
    return dt.toLocaleString('en-US', { month: 'long', year: 'numeric' });
  });

  readonly filteredTrades = computed<Trade[]>(() => {
    const f = this.fetcherFilter();
    const year = this.activeCalendarYear();
    const month = this.activeCalendarMonth();
    const ymPrefix = `${year}-${String(month).padStart(2, '0')}`;

    let list = this.fetchedTrades().filter((t) => t.trade_date.startsWith(ymPrefix));

    if (f.instrument) list = list.filter((t) => t.instrument === f.instrument);
    if (f.direction) list = list.filter((t) => t.direction === f.direction);
    if (f.outcome) list = list.filter((t) => t.outcome === f.outcome);
    if (f.reached_1_to_2 !== null) {
      list = list.filter((t) => t.reached_1_to_2 === f.reached_1_to_2);
    }
    if (f.limit !== null && f.limit > 0) {
      list = list.slice(0, f.limit);
    }

    return list;
  });

  readonly focusedTrade = computed<Trade | null>(() => {
    const serial = this.focusedSerial();
    if (serial === null) return null;
    return this.filteredTrades()[serial - 1] ?? null;
  });

  readonly fetcherStats = computed<FetcherStats>(() => {
    const list = this.filteredTrades();
    const total = list.length;
    let wins = 0;
    let hit1to2 = 0;
    let net = 0;

    for (const t of list) {
      if (t.outcome === 'WIN') wins++;
      if (t.reached_1_to_2) hit1to2++;
      net += t.effective_points;
    }

    return {
      total,
      wins,
      losses: total - wins,
      winRate: total > 0 ? Math.round((wins / total) * 1000) / 10 : 0,
      netPoints: Math.round(net * 100) / 100,
      hit1to2,
    };
  });

  readonly activeFilterTags = computed<string[]>(() => {
    const f = this.fetcherFilter();
    const tags: string[] = [];
    if (f.instrument) tags.push(f.instrument);
    if (f.direction) tags.push(f.direction);
    if (f.outcome) tags.push(f.outcome);
    if (f.reached_1_to_2 === true) tags.push('1:2 HIT');
    if (f.reached_1_to_2 === false) tags.push('NO 1:2');
    if (f.limit) tags.push(`LAST ${f.limit}`);
    return tags;
  });

  readonly analytics = signal<AnalyticsPayload | null>(null);
  readonly taskLog = signal<TaskLogEntry[]>([]);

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
      this.draft().effective_points !== null &&
      this.draft().outcome !== null &&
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
    this.transcriptSub = this.voice.finalTranscript$.subscribe((utterance) => {
      void this.handleSpokenUtterance(utterance);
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
    this.agentPrompt.set('Listening — say "log" or "fetch".');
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
    this.focusedSerial.set(null);
    this.focusedDate.set(null);
    this.isReviewing.set(false);
    this.isInterruptCorrection.set(false);
    this.isWaiting.set(false);
    this.pendingSlCheck.set(null);
    this.pendingDateMonthDay.set(null);
    this.isThinking.set(false);

    if (sector === 'idle') {
      this.fetcherFilter.set(createEmptyTradeFilter());
      this.voice.setInterimFlushMs(950);
      this.agentPrompt.set('');
      this.resetIdleCheckInLadder();
    } else if (sector === 'fetcher') {
      this.clearCheckInTimers();
      this.fetcherFilter.set(createEmptyTradeFilter());
      void this.openFetcherSector();
    } else if (sector === 'analytics') {
      this.clearCheckInTimers();
      this.agentPrompt.set('Analytics Canvas ready. Say "go back" anytime to return.');
    }
  }

  startGuidedLogger(): void {
    this.dismissCheckIn();
    this.clearCheckInTimers();
    this.focusedSerial.set(null);
    this.focusedDate.set(null);
    this.resetLoggerState();
    this.activeSector.set('logger');
    this.pushLog('step', 'Started guided trade logger');
    void this.promptNextMissingField();
  }

  unfocusRecord(): void {
    this.focusedSerial.set(null);
    this.focusedDate.set(null);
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
      this.voice.setInterimFlushMs(950);
      this.voice.stopAll(true);

      const lastFilled =
        this.lastUpdatedFields().find((f) => f !== 'effective_points' && f !== 'outcome') ?? null;
      const target = this.activeField() ?? lastFilled;
      if (target && target !== 'effective_points' && target !== 'outcome') {
        this.activeField.set(target);
      }

      const label = target ? FIELD_LABELS[target] : 'draft';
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
    this.voice.setInterimFlushMs(950);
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

    const d = this.draft();
    const derivedOutcome: TradeOutcome =
      d.outcome ?? (d.effective_points !== null && d.effective_points > 0 ? 'WIN' : 'LOSS');
    const committed = {
      ...d,
      outcome: derivedOutcome,
      saved_at: new Date().toISOString(),
    };

    await this.delay(650);
    this.saveDraftLocally(committed);

    this.isSubmitting.set(false);
    this.pushLog(
      'step',
      `Saved locally: ${committed.instrument} ${committed.direction} (${committed.effective_points} pts, ${committed.outcome})`,
    );
    await this.speakAndLog('Saved locally. Connect Flask to post to Neon.');

    this.resetLoggerState();
    this.activeSector.set('idle');
    this.voice.setInterimFlushMs(950);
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
      !this.voice.isSleeping() &&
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

  async sleepUntilClicked(): Promise<void> {
    this.clearCheckInTimers();
    this.dismissCheckIn();
    this.isThinking.set(false);
    this.isSubmitting.set(false);
    this.agentBubble.set(null);
    this.pendingSearchQuery.set(null);
    this.blockedSearchUrl.set(null);
    this.voice.setInterimFlushMs(950);
    this.agentPrompt.set('Sleeping — click to wake.');

    await this.voice.speak('Going to sleep.');
    this.voice.sleep();
  }

  // ---------------------------------------------------------------------------
  // Voice Routing, Guided Logger & Voice-Only Fetcher State Machine
  // ---------------------------------------------------------------------------

  private async handleSpokenUtterance(utterance: VoiceUtterance): Promise<void> {
    if (this.isThinking() || this.isSubmitting()) return;

    const clean = utterance.primary.trim();
    if (!clean) return;
    const alts = utterance.alternatives.length ? utterance.alternatives : [clean];

    // 0. Explicit voice sleep -> mic & check-ins stay off until explicitly clicked
    if (this.anyAltMatches(alts, SLEEP_MIC_PATTERN)) {
      await this.sleepUntilClicked();
      return;
    }

    const wasCheckInActive = this.checkInVisible();
    this.dismissCheckIn();

    // 1. Pending Google search voice confirmation
    if (this.pendingSearchQuery()) {
      const yn = this.tryAlts(alts, (t) => this.parseBoolean(t));
      if (yn === true || this.anyAltMatches(alts, /\b(search|go ahead|open)\b/i)) {
        this.confirmGoogleSearch();
      } else if (yn === false || this.anyAltMatches(alts, EXIT_TO_IDLE_PATTERN)) {
        this.dismissGoogleSearch();
      }
      return;
    }

    // 2. Natural exit / return-to-idle (plain "go back" while inspecting a record only unfocuses)
    const isUnfocusInFetcher =
      this.activeSector() === 'fetcher' &&
      this.isFetcherFocused() &&
      this.anyAltMatches(alts, UNFOCUS_RECORD_PATTERN);

    if (
      this.activeSector() !== 'idle' &&
      !isUnfocusInFetcher &&
      !this.anyAltMatches(alts, MIDFLOW_EDIT_INTENT_PATTERN) &&
      this.anyAltMatches(alts, EXIT_TO_IDLE_PATTERN)
    ) {
      await this.returnToIdleByVoice();
      return;
    }

    // 3. Idle home screen — listen for trigger keywords
    if (this.activeSector() === 'idle') {
      if (this.anyAltMatches(alts, LOG_TRIGGER_PATTERN)) {
        this.startGuidedLogger();
        return;
      }
      if (
        this.anyAltMatches(alts, FETCH_TRIGGER_PATTERN) ||
        (this.anyAltMatches(alts, /\b(focus|open|show|inspect)\b/i) &&
          this.extractTargetDateFromAlts(alts) !== null)
      ) {
        await this.openFetcherSector(alts);
        return;
      }
      if (this.anyAltMatches(alts, /\b(analytics?|stats?|equity|expectancy)\b/i)) {
        this.setSector('analytics');
        return;
      }
      if (
        wasCheckInActive &&
        this.anyAltMatches(alts, /\b(no|nothing|not\s+now|all\s+good|i'?m\s+good)\b/i)
      ) {
        await this.voice.speak('Got it. I will stay quiet.');
        this.resetIdleCheckInLadder();
        return;
      }
      this.resetIdleCheckInLadder();
      return;
    }

    // 4. Active guided Logger flow
    if (this.activeSector() === 'logger') {
      await this.handleLoggerUtterance(clean, alts);
      return;
    }

    // 5. Active voice-only Fetcher flow
    if (this.activeSector() === 'fetcher') {
      await this.handleFetcherUtterance(alts);
    }
  }

  private async returnToIdleByVoice(): Promise<void> {
    this.isThinking.set(false);
    this.isSubmitting.set(false);
    this.focusedSerial.set(null);
    this.focusedDate.set(null);
    this.fetcherFilter.set(createEmptyTradeFilter());
    this.resetLoggerState();
    this.agentBubble.set(null);
    this.pendingSearchQuery.set(null);
    this.blockedSearchUrl.set(null);
    this.activeSector.set('idle');
    this.voice.setInterimFlushMs(950);
    this.agentPrompt.set('');
    await this.voice.speak('Back to idle.');
    this.resetIdleCheckInLadder();
  }

  // ---------------------------------------------------------------------------
  // Voice-Only Fetcher (Demo Assets + Local Logged Trades, Newest First)
  // ---------------------------------------------------------------------------

  private async loadDemoAndLocalTrades(): Promise<void> {
    this.isLoadingTrades.set(true);
    try {
      const res = await fetch('/assets/demo-trades.json', { cache: 'no-cache' });
      const demoTrades = res.ok ? ((await res.json()) as Trade[]) : [];
      const localTrades = this.readLocalTradesAsRecords();

      const merged = [...localTrades, ...demoTrades].sort((a, b) => {
        const dateCmp = b.trade_date.localeCompare(a.trade_date);
        return dateCmp !== 0 ? dateCmp : b.id - a.id;
      });
      this.fetchedTrades.set(merged);
    } catch {
      this.fetchedTrades.set(this.readLocalTradesAsRecords());
      this.agentPrompt.set('Could not load /assets/demo-trades.json — check public/assets/.');
    } finally {
      this.isLoadingTrades.set(false);
    }
  }

  private readLocalTradesAsRecords(): Trade[] {
    if (typeof localStorage === 'undefined') return [];
    try {
      const raw = JSON.parse(localStorage.getItem(LOCAL_TRADES_STORAGE_KEY) ?? '[]') as Array<
        DraftTrade & { saved_at?: string }
      >;
      return raw
        .filter(
          (d) =>
            d.trade_date &&
            d.instrument &&
            d.direction &&
            d.entry_price !== null &&
            d.stoploss !== null &&
            d.exit_price !== null &&
            d.reached_1_to_2 !== null &&
            d.effective_points !== null &&
            d.outcome !== null,
        )
        .map((d, idx): Trade => {
          const dt = new Date(`${d.trade_date!}T12:00:00`);
          return {
            id: 10000 + idx,
            trade_date: d.trade_date!,
            date_day: dt.getDate(),
            date_month: dt.toLocaleString('en-US', { month: 'long' }),
            day_of_week: dt.toLocaleString('en-US', { weekday: 'long' }),
            instrument: d.instrument!,
            direction: d.direction!,
            entry_price: d.entry_price!,
            stoploss: d.stoploss!,
            exit_price: d.exit_price!,
            reached_1_to_2: d.reached_1_to_2!,
            effective_points: d.effective_points!,
            outcome: d.outcome!,
            created_at: d.saved_at,
          };
        });
    } catch {
      return [];
    }
  }

  private async focusRecordBySerial(serial: number): Promise<void> {
    this.focusedDate.set(null);
    this.focusedSerial.set(serial);
    const trade = this.filteredTrades()[serial - 1];
    if (!trade) return;

    const ptsLabel =
      trade.effective_points > 0 ? `plus ${trade.effective_points}` : `${trade.effective_points}`;
    await this.speakAndLog(
      `Record ${serial}. ${trade.date_month ?? ''} ${trade.date_day ?? ''}, ${trade.instrument} ${trade.direction.toLowerCase()}, ${ptsLabel} points, ${trade.outcome.toLowerCase()}.`,
    );
  }
  private async focusDateByIso(iso: string): Promise<void> {
    const [y, m] = iso.split('-').map(Number);
    if (y && m) {
      this.activeCalendarYear.set(y);
      this.activeCalendarMonth.set(m);
    }

    this.focusedSerial.set(null);
    const dayTrades = this.filteredTrades().filter((t) => t.trade_date === iso);
    const spokenDate = this.formatSpokenDateLabel(iso);

    if (dayTrades.length === 0) {
      this.focusedDate.set(null);
      const unfilteredCount = this.fetchedTrades().filter((t) => t.trade_date === iso).length;
      if (unfilteredCount > 0 && this.activeFilterTags().length > 0) {
        await this.speakAndLog(
          `No ${this.activeFilterTags().join(' ')} trades on ${spokenDate}. Say show all to clear filters.`,
        );
      } else {
        await this.speakAndLog(`No trades on ${spokenDate}.`);
      }
      return;
    }

    this.focusedDate.set(iso);

    if (dayTrades.length === 1) {
      const t = dayTrades[0];
      const pts = t.effective_points > 0 ? `plus ${t.effective_points}` : `${t.effective_points}`;
      await this.speakAndLog(
        `${spokenDate}. 1 trade: ${t.instrument} ${t.direction.toLowerCase()}, ${pts} points, ${t.outcome.toLowerCase()}.`,
      );
      return;
    }

    const net = Math.round(dayTrades.reduce((s, t) => s + t.effective_points, 0) * 100) / 100;
    const netSpoken = net >= 0 ? `plus ${net}` : `${net}`;
    const insts = dayTrades.map((t) => t.instrument).join(', ');
    await this.speakAndLog(
      `${spokenDate}. ${dayTrades.length} trades: ${insts}. Net ${netSpoken} points.`,
    );
  }

  private async stepFocusedDate(delta: 1 | -1): Promise<void> {
    const current = this.focusedDate();
    if (!current) return;

    const dates = [...new Set(this.filteredTrades().map((t) => t.trade_date))].sort();
    const idx = dates.indexOf(current);
    const nextIdx = idx + delta;

    if (idx === -1 || nextIdx < 0 || nextIdx >= dates.length) {
      await this.speakAndLog(
        delta > 0
          ? 'Already on the last trading day of this month.'
          : 'Already on the first trading day of this month.',
      );
      return;
    }

    await this.focusDateByIso(dates[nextIdx]);
  }

  private extractTargetDateFromAlts(alts: string[]): string | null {
    // 1. Full or month+day dates ("15th December", "December 15", "today", "yesterday", "last Friday")
    const parsed = this.parseDateFromAlts(alts);
    if (parsed.status === 'complete') {
      return parsed.iso;
    }
    if (parsed.status === 'needs_year') {
      return this.buildValidIsoDate(this.activeCalendarYear(), parsed.month, parsed.day);
    }

    // 2. Ordinal day within the active month ("focus on 15th", "open the 18th")
    for (const alt of alts) {
      const lower = alt.toLowerCase().trim();
      if (/\b(record|trade|entry|number|no\.?)\b/.test(lower)) continue;

      const ordMatch = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)\b/);
      if (ordMatch) {
        const day = Number.parseInt(ordMatch[1], 10);
        const iso = this.buildValidIsoDate(
          this.activeCalendarYear(),
          this.activeCalendarMonth(),
          day,
        );
        if (iso) return iso;
      }
    }

    return null;
  }

  private formatSpokenDateLabel(iso: string): string {
    const dt = new Date(`${iso}T12:00:00`);
    const month = dt.toLocaleString('en-US', { month: 'long' });
    return `${month} ${dt.getDate()}`;
  }

  private async openFetcherSector(initialAlts?: string[]): Promise<void> {
    this.dismissCheckIn();
    this.clearCheckInTimers();
    this.activeSector.set('fetcher');
    this.activeField.set(null);
    this.isReviewing.set(false);
    this.focusedSerial.set(null);
    this.focusedDate.set(null);
    this.fetcherFilter.set(createEmptyTradeFilter());
    this.voice.setInterimFlushMs(750);
    await this.loadDemoAndLocalTrades();
    this.snapCalendarToLatestTrade();

    if (initialAlts?.length) {
      const parsed = this.extractFetcherFilterPatch(initialAlts);
      if (parsed.hasChanges) {
        this.fetcherFilter.set({ ...createEmptyTradeFilter(), ...parsed.patch });
      }

      const targetDate = this.extractTargetDateFromAlts(initialAlts);
      if (targetDate) {
        await this.focusDateByIso(targetDate);
        return;
      }

      const monthPick = this.extractMonthFromAlts(initialAlts);
      if (monthPick !== null) {
        this.activeCalendarMonth.set(monthPick);
      }
    }

    await this.speakFetcherSummary();
  }

  private snapCalendarToLatestTrade(): void {
    const latest = this.fetchedTrades()[0];
    if (!latest?.trade_date) return;
    const [y, m] = latest.trade_date.split('-').map(Number);
    if (y && m) {
      this.activeCalendarYear.set(y);
      this.activeCalendarMonth.set(m);
    }
  }

  private shiftCalendarMonth(delta: number): void {
    const d = new Date(this.activeCalendarYear(), this.activeCalendarMonth() - 1 + delta, 1);
    this.activeCalendarYear.set(d.getFullYear());
    this.activeCalendarMonth.set(d.getMonth() + 1);
    this.focusedSerial.set(null);
    this.focusedDate.set(null);
  }

  private extractMonthFromAlts(alts: string[]): number | null {
    const monthRe = new RegExp(`\\b(${MONTH_NAMES_REGEX})\\b`, 'i');
    for (const alt of alts) {
      const mm = alt.toLowerCase().match(monthRe);
      if (mm) return MONTH_MAP[mm[1]].num;
    }
    return null;
  }

  private async handleFetcherUtterance(alts: string[]): Promise<void> {
    const list = this.filteredTrades();

    // 1. Unfocus back to calendar overview (from either record focus or day focus)
    if (this.isFetcherFocused() && this.anyAltMatches(alts, UNFOCUS_RECORD_PATTERN)) {
      this.unfocusRecord();
      await this.speakAndLog('Back to calendar.');
      return;
    }

    // 2. Step next / previous month
    if (this.anyAltMatches(alts, NEXT_MONTH_PATTERN)) {
      this.shiftCalendarMonth(1);
      await this.speakFetcherSummary();
      return;
    }
    if (this.anyAltMatches(alts, PREV_MONTH_PATTERN)) {
      this.shiftCalendarMonth(-1);
      await this.speakFetcherSummary();
      return;
    }

    // 3. Step next / previous active trading day while in Day Focus
    if (this.focusedDate() !== null) {
      if (this.anyAltMatches(alts, NEXT_RECORD_PATTERN)) {
        await this.stepFocusedDate(1);
        return;
      }
      if (this.anyAltMatches(alts, PREV_RECORD_PATTERN)) {
        await this.stepFocusedDate(-1);
        return;
      }
    }

    // 4. Step next / previous record while in single-record focus
    if (this.focusedSerial() !== null) {
      if (this.anyAltMatches(alts, NEXT_RECORD_PATTERN)) {
        const next = this.focusedSerial()! + 1;
        if (next > list.length) {
          await this.speakAndLog('Already on the last record of this month.');
          return;
        }
        await this.focusRecordBySerial(next);
        return;
      }
      if (this.anyAltMatches(alts, PREV_RECORD_PATTERN)) {
        const prev = this.focusedSerial()! - 1;
        if (prev < 1) {
          await this.speakAndLog('Already on record 1.');
          return;
        }
        await this.focusRecordBySerial(prev);
        return;
      }
    }

    // 5. Clear / reset filters ("show all", "clear filters", "all instruments")
    if (this.anyAltMatches(alts, CLEAR_FILTER_PATTERN)) {
      this.unfocusRecord();
      this.fetcherFilter.set(createEmptyTradeFilter());
      await this.speakFetcherSummary();
      return;
    }

    // 6. Focus a specific calendar date ("focus on 15th December", "December 18", "focus on 18th")
    const targetDateIso = this.extractTargetDateFromAlts(alts);
    if (targetDateIso) {
      await this.focusDateByIso(targetDateIso);
      return;
    }

    // 7. Focus a specific serial number ("focus on record 4", "record 12")
    const requestedSerial = this.extractFocusedSerialNumber(alts, list.length);
    if (requestedSerial !== null) {
      if (list.length === 0) {
        await this.speakAndLog('No records match this month. Say show all or switch months.');
        return;
      }
      if (requestedSerial < 1 || requestedSerial > list.length) {
        await this.speakAndLog(
          `Only ${list.length} records in ${this.activeCalendarLabel()}. Pick a number from 1 to ${list.length}.`,
        );
        return;
      }
      await this.focusRecordBySerial(requestedSerial);
      return;
    }

    // 8. Switch month and/or apply filters ("November", "only Nifty", "October Germany wins")
    const monthPick = this.extractMonthFromAlts(alts);
    const filterResult = this.extractFetcherFilterPatch(alts);

    if (monthPick !== null || filterResult.hasChanges) {
      this.unfocusRecord();
      if (monthPick !== null) {
        this.activeCalendarMonth.set(monthPick);
      }
      if (filterResult.hasChanges) {
        this.fetcherFilter.update((curr) => ({ ...curr, ...filterResult.patch }));
      }
      await this.speakFetcherSummary();
      return;
    }

    await this.speakAndLog(
      this.isFetcherFocused()
        ? 'Say next, previous, a record number, another date, or back.'
        : 'Say focus on a date or record number, switch months, or filter by Germany, America, or Nifty.',
    );
  }

  private async speakFetcherSummary(): Promise<void> {
    const s = this.fetcherStats();
    const label = this.activeCalendarLabel();
    const tags = this.activeFilterTags();
    const scope = tags.length ? ` ${tags.join(', ')}` : '';

    if (s.total === 0) {
      await this.speakAndLog(`No${scope} trades in ${label}. Say previous month or show all.`);
      return;
    }

    const netSpoken = s.netPoints >= 0 ? `plus ${s.netPoints}` : `${s.netPoints}`;
    await this.speakAndLog(
      `${label}: ${s.total}${scope} trades. ${s.winRate}% win rate, net ${netSpoken} points.`,
    );
  }

  private extractFocusedSerialNumber(alts: string[], totalCount: number): number | null {
    for (const alt of alts) {
      const lower = alt.toLowerCase().trim();

      if (LIMIT_PATTERN.test(lower) || ONE_TO_TWO_PATTERN.test(lower)) {
        continue;
      }

      // Guard: "show US 30" / "show GER 40" / "show Nifty 50" filters instead of focusing #30/#40/#50
      if (this.parseInstrument(lower) !== null && !/\b(focus|record|number|no\.?)\b/.test(lower)) {
        continue;
      }

      if (/\b(focus|open|show|inspect|record|trade)\b/.test(lower)) {
        if (/\b(latest|most\s+recent|first)\b/.test(lower)) return 1;
        if (/\b(oldest|last\s+record)\b/.test(lower) && totalCount > 0) return totalCount;
      }

      const m = lower.match(FOCUS_RECORD_PATTERN);
      if (m) {
        const rawNum = (m[1] ?? m[2] ?? '').trim();
        const parsed = this.parseSpokenPositiveInt(rawNum);
        if (parsed !== null) return parsed;
      }

      if (this.isFetcherFocused()) {
        const bare = this.parseSpokenPositiveInt(lower);
        if (bare !== null) return bare;
      }
    }
    return null;
  }

  private extractFetcherFilterPatch(alts: string[]): {
    hasChanges: boolean;
    patch: Partial<TradeFilterState>;
  } {
    const patch: Partial<TradeFilterState> = {};

    const inst = this.tryAlts(alts, (t) => this.parseInstrument(t));
    if (inst) patch.instrument = inst;

    const dir = this.tryAlts(alts, (t) => this.parseDirection(t));
    if (dir) patch.direction = dir;

    if (this.anyAltMatches(alts, /\b(wins?|winners?|winning|profitable)\b/i)) {
      patch.outcome = 'WIN';
    } else if (this.anyAltMatches(alts, /\b(loss(es)?|losers?|losing|red)\b/i)) {
      patch.outcome = 'LOSS';
    }

    if (
      this.anyAltMatches(
        alts,
        /\b(no|without|missed)\s+(1\s*(is\s*to|isto|to|:)\s*2|one\s*(is\s*)?to\s*two)\b/i,
      )
    ) {
      patch.reached_1_to_2 = false;
    } else if (this.anyAltMatches(alts, ONE_TO_TWO_PATTERN)) {
      patch.reached_1_to_2 = true;
    }

    for (const alt of alts) {
      const lm = alt.toLowerCase().match(LIMIT_PATTERN);
      if (lm) {
        const n = this.parseSpokenPositiveInt(lm[2]);
        if (n !== null && n > 0) {
          patch.limit = n;
          break;
        }
      }
    }

    return { hasChanges: Object.keys(patch).length > 0, patch };
  }

  private parseSpokenPositiveInt(text: string): number | null {
    const clean = text
      .toLowerCase()
      .replace(/\b(number|no\.?|record|trade|please)\b/g, ' ')
      .replace(/[.,!?#]+/g, ' ')
      .trim();
    if (!clean) return null;

    const directDigits = clean.match(/\b(\d{1,4})\b/);
    if (directDigits) {
      const n = Number.parseInt(directDigits[1], 10);
      return n > 0 ? n : null;
    }

    const homophoneMap: Record<string, number> = {
      ...SPOKEN_DAY_WORDS,
      won: 1,
      to: 2,
      too: 2,
      for: 4,
      fore: 4,
      ate: 8,
    };

    if (homophoneMap[clean] !== undefined) {
      return homophoneMap[clean];
    }

    const tensMap: Record<string, number> = {
      twenty: 20,
      thirty: 30,
      forty: 40,
      fifty: 50,
      sixty: 60,
      seventy: 70,
      eighty: 80,
      ninety: 90,
    };
    const onesMap: Record<string, number> = {
      one: 1,
      won: 1,
      two: 2,
      to: 2,
      too: 2,
      three: 3,
      four: 4,
      for: 4,
      five: 5,
      six: 6,
      seven: 7,
      eight: 8,
      ate: 8,
      nine: 9,
    };

    const parts = clean.split(/[\s-]+/).filter(Boolean);
    if (parts.length === 2 && tensMap[parts[0]] && onesMap[parts[1]]) {
      return tensMap[parts[0]] + onesMap[parts[1]];
    }
    if (parts.length === 1 && tensMap[parts[0]]) {
      return tensMap[parts[0]];
    }

    return null;
  }

  // ---------------------------------------------------------------------------
  // Guided Logger Handlers
  // ---------------------------------------------------------------------------

  private async handleLoggerUtterance(transcript: string, alts: string[]): Promise<void> {
    this.pushLog('heard', transcript);

    // Wait / pause intent
    if (
      this.anyAltMatches(alts, WAIT_INTENT_PATTERN) &&
      !this.anyAltMatches(alts, MIDFLOW_EDIT_INTENT_PATTERN) &&
      !this.anyAltMatches(alts, RESTART_PATTERN)
    ) {
      this.isWaiting.set(true);
      await this.speakAndLog(this.pickRandomWaitReply());
      return;
    }

    // Resuming from wait
    if (this.isWaiting()) {
      this.isWaiting.set(false);
      if (this.anyAltMatches(alts, RESUME_FROM_WAIT_PATTERN)) {
        await this.repromptCurrentState();
        return;
      }
    }

    // Undo after Space correction
    if (this.anyAltMatches(alts, /\b(undo|revert)\b/i) && this.previousDraftSnapshot) {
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

    // Explicit restart
    if (this.anyAltMatches(alts, RESTART_PATTERN)) {
      this.startGuidedLogger();
      return;
    }

    // Pending year prompt for a month+day date
    if (this.pendingDateMonthDay()) {
      await this.handlePendingYearResponse(alts);
      return;
    }

    // Pending >200-point SL confirmation prompt
    if (this.pendingSlCheck()) {
      await this.handleSlValidationResponse(alts);
      return;
    }

    // Review phase OR Space surgical-correction mode
    if (this.isReviewing() || this.isInterruptCorrection()) {
      const decision = await this.evaluateReviewOrCorrection(transcript, alts);
      await this.executeReviewDecision(decision);
      return;
    }

    // Mid-flow field edit ("change entry price")
    if (this.anyAltMatches(alts, MIDFLOW_EDIT_INTENT_PATTERN)) {
      const targetField = this.tryAlts(alts, (t) => this.detectNamedField(t));
      if (targetField) {
        await this.handleMidflowFieldChange(targetField, alts);
        return;
      }
    }

    // Standard step-by-step field capture
    const currentField = this.activeField();
    if (!currentField) {
      await this.promptNextMissingField();
      return;
    }

    await this.captureFieldValue(currentField, alts);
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

  private async handlePendingYearResponse(alts: string[]): Promise<void> {
    const pending = this.pendingDateMonthDay();
    if (!pending) return;

    const fullCheck = this.parseDateFromAlts(alts);
    if (fullCheck.status === 'complete') {
      this.pendingDateMonthDay.set(null);
      this.patchSingleField('trade_date', fullCheck.iso);
      await this.resumeLoggerFlow();
      return;
    }

    this.isThinking.set(true);
    await this.delay(240);
    const year = this.tryAlts(alts, (t) => this.parseYearInput(t));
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

  private async handleSlValidationResponse(alts: string[]): Promise<void> {
    const pending = this.pendingSlCheck();
    if (!pending) return;

    const namedField = this.tryAlts(alts, (t) => this.detectNamedField(t));
    if (namedField === 'entry_price' || namedField === 'stoploss') {
      this.pendingSlCheck.set(null);
      await this.handleMidflowFieldChange(namedField, alts);
      return;
    }

    const yn = this.tryAlts(alts, (t) => this.parseBoolean(t));
    if (
      yn === false ||
      this.anyAltMatches(alts, /\b(re[\s-]?enter|wrong|mistake|change\s+both)\b/i)
    ) {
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
      this.syncDerivedMetrics(false);
      this.activeField.set('entry_price');
      this.voice.setInterimFlushMs(1100);
      this.pushLog('step', `Cleared entry & SL (${pending.distance} pts > ${MAX_SL_POINTS})`);
      await this.speakAndLog("Okay, let's re-enter entry and stop loss. Entry price?");
      return;
    }

    if (yn === true || this.anyAltMatches(alts, /\b(sure|confirm|keep\s+it|proceed)\b/i)) {
      this.pendingSlCheck.set(null);
      this.pushLog('step', `Confirmed ${pending.distance} pts stop loss`);
      await this.resumeLoggerFlow();
      return;
    }

    await this.speakAndLog('Say no to re-enter entry and stop loss, or say change entry price.');
  }

  // ---------------------------------------------------------------------------
  // Field Capture, SL-Hit Auto-Fill & Price/Outcome Validations
  // ---------------------------------------------------------------------------

  private async handleMidflowFieldChange(field: TradeFieldName, alts: string[]): Promise<void> {
    if (field === 'effective_points' || field === 'outcome') {
      await this.speakAndLog(
        'Effective points and outcome are calculated automatically from entry, stop loss, exit, and 1 is to 2.',
      );
      return;
    }

    if (field === 'exit_price' && this.isSlHitAlts(alts, true)) {
      await this.applyExitSlHit();
      return;
    }

    if (field === 'trade_date') {
      const dateRes = this.parseDateFromAlts(alts);
      if (dateRes.status === 'complete') {
        this.patchSingleField('trade_date', dateRes.iso);
        await this.speakAndLog(`Date updated to ${dateRes.iso}.`);
        await this.resumeLoggerFlow();
        return;
      }
      if (dateRes.status === 'needs_year') {
        this.activeField.set('trade_date');
        this.voice.setInterimFlushMs(850);
        this.pendingDateMonthDay.set({
          month: dateRes.month,
          day: dateRes.day,
          label: dateRes.label,
        });
        await this.speakAndLog(`${dateRes.label} — which year?`);
        return;
      }
    } else {
      const parsed = await this.parseFieldValue(field, alts);
      if (parsed.valid) {
        const blocked = await this.commitFieldWithValidation(field, parsed.value);
        if (!blocked) {
          await this.speakAndLog(
            `${FIELD_LABELS[field]} updated to ${this.formatValue(parsed.value)}.`,
          );
          await this.resumeLoggerFlow();
        }
        return;
      }
    }

    this.isReviewing.set(false);
    this.activeField.set(field);
    this.tuneFlushForField(field);
    await this.speakAndLog(`New ${FIELD_LABELS[field].toLowerCase()}?`);
  }

  private async captureFieldValue(field: TradeFieldName, alts: string[]): Promise<void> {
    if (field === 'trade_date') {
      this.isThinking.set(true);
      await this.delay(240);
      const dateRes = this.parseDateFromAlts(alts);
      this.isThinking.set(false);

      if (dateRes.status === 'complete') {
        this.patchSingleField('trade_date', dateRes.iso);
        await this.resumeLoggerFlow();
        return;
      }
      if (dateRes.status === 'needs_year') {
        this.voice.setInterimFlushMs(850);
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

    if (field === 'exit_price' && this.isSlHitAlts(alts, false)) {
      await this.applyExitSlHit();
      return;
    }

    const parsed = await this.parseFieldValue(field, alts);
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

  private async applyExitSlHit(): Promise<void> {
    const d = this.draft();
    if (d.entry_price === null || d.stoploss === null) {
      await this.speakAndLog('Entry or stop loss is missing. What was the exit price?');
      return;
    }

    this.draft.update((curr) => ({
      ...curr,
      exit_price: d.stoploss,
      reached_1_to_2: false,
    }));
    this.autoFilledFromSlHit = true;
    this.flashUpdatedFields(['exit_price', 'reached_1_to_2']);
    this.syncDerivedMetrics(true);

    const updated = this.draft();
    this.pushLog(
      'step',
      `SL hit → Exit: ${updated.exit_price}, Points: ${updated.effective_points}, 1:2: No, Outcome: ${updated.outcome}`,
    );

    if (this.missingCount() === 0) {
      this.activeField.set(null);
      this.isReviewing.set(true);
      this.voice.setInterimFlushMs(600);
      await this.speakAndLog(
        `Stop loss hit. Effective points ${updated.effective_points}, ${(updated.outcome ?? 'loss').toLowerCase()}. Anything to change, or should I post it?`,
      );
      return;
    }

    await this.resumeLoggerFlow();
  }

  private async commitFieldWithValidation(
    field: TradeFieldName,
    value: DraftTrade[TradeFieldName],
  ): Promise<boolean> {
    const d = this.draft();

    // 1. Directional SL validation
    if (field === 'stoploss' && typeof value === 'number' && d.entry_price !== null) {
      const err = this.getDirectionalSlError(d.direction, d.entry_price, value);
      if (err) {
        this.activeField.set('stoploss');
        await this.speakAndLog(`${err} Stop loss?`);
        return true;
      }
    }

    // 2. Explicit exit price leniency validation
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
        }));
      }
    }

    if (field === 'reached_1_to_2') {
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
          ...(this.autoFilledFromSlHit ? { exit_price: null, reached_1_to_2: null } : {}),
        }));
        this.autoFilledFromSlHit = false;
        this.syncDerivedMetrics(false);
        this.activeField.set('stoploss');
        this.tuneFlushForField('stoploss');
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
        this.syncDerivedMetrics(false);
        this.activeField.set('exit_price');
        this.tuneFlushForField('exit_price');
        this.pushLog('step', `Cleared invalid exit (${exitErr})`);
        await this.speakAndLog(`${exitErr} New exit price?`);
        return true;
      }
    }

    // Keep exit synced to SL if the trade was marked as SL hit and SL was edited
    if (this.autoFilledFromSlHit && field === 'stoploss' && updated.stoploss !== null) {
      this.draft.update((curr) => ({
        ...curr,
        exit_price: updated.stoploss,
        reached_1_to_2: false,
      }));
    }

    // Always recalculate effective_points & outcome from current inputs
    this.syncDerivedMetrics(true);

    // 5. 200-point SL guardrail
    const afterSync = this.draft();
    if (
      (field === 'stoploss' || field === 'entry_price') &&
      afterSync.entry_price !== null &&
      afterSync.stoploss !== null
    ) {
      const distance = Math.round(Math.abs(afterSync.stoploss - afterSync.entry_price) * 100) / 100;
      if (distance > MAX_SL_POINTS) {
        this.pendingSlCheck.set({
          entry: afterSync.entry_price,
          stoploss: afterSync.stoploss,
          distance,
        });
        this.activeField.set('stoploss');
        this.voice.setInterimFlushMs(500);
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
          if (decision.focus_field === 'outcome' || decision.focus_field === 'effective_points') {
            await this.speakAndLog('Effective points and outcome are calculated automatically.');
            return;
          }
          this.isReviewing.set(false);
          this.activeField.set(decision.focus_field);
          this.tuneFlushForField(decision.focus_field);
          await this.speakAndLog(
            decision.spoken_reply || `New ${FIELD_LABELS[decision.focus_field].toLowerCase()}?`,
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
        if (decision.spoken_reply !== '') {
          await this.speakAndLog(
            decision.spoken_reply ?? 'Say post it to save, or name the field to change.',
          );
        }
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

    this.syncDerivedMetrics(true);
    const d = this.draft();
    this.activeField.set(null);
    this.isReviewing.set(true);
    this.voice.setInterimFlushMs(600);
    await this.speakAndLog(
      `All filled. Effective points ${d.effective_points}, ${(d.outcome ?? '').toLowerCase()}. Anything to change, or should I post it?`,
    );
  }

  private async promptNextMissingField(): Promise<void> {
    const nextField = this.missingFields()[0] ?? null;
    if (!nextField) {
      await this.resumeLoggerFlow();
      return;
    }

    this.activeField.set(nextField);
    this.tuneFlushForField(nextField);
    const step = this.getStepConfig(nextField);
    if (step) {
      await this.speakAndLog(step.prompt);
    }
  }

  private tuneFlushForField(field: TradeFieldName): void {
    const step = this.getStepConfig(field);
    if (!step) {
      this.voice.setInterimFlushMs(950);
      return;
    }
    const flushMs =
      step.parser === 'boolean' || step.parser === 'instrument' || step.parser === 'direction'
        ? 380
        : 1100;
    this.voice.setInterimFlushMs(flushMs);
  }

  private patchSingleField(field: TradeFieldName, value: DraftTrade[TradeFieldName]): void {
    const prev = this.draft()[field];
    this.draft.set({ ...this.draft(), [field]: value });
    this.flashUpdatedFields([field]);

    const label = FIELD_LABELS[field];
    if (prev !== null && prev !== value) {
      this.pushLog('diff', `${label}: ${this.formatValue(prev)} → ${this.formatValue(value)}`);
    } else {
      this.pushLog('step', `${label}: ${this.formatValue(value)}`);
    }
  }

  /**
   * Unified effective points calculation:
   * - R = |entry - stoploss|
   * - x = (exit - entry) for LONG, (entry - exit) for SHORT [signed]
   * - 1:2 achieved:     R + (x / 2)
   * - 1:2 not achieved: x
   */
  private computeEffectivePoints(
    direction: TradeDirection,
    entry: number,
    stoploss: number,
    exit: number,
    reached1to2: boolean,
  ): number {
    const riskR = Math.abs(entry - stoploss);
    const moveX = direction === 'SHORT' ? entry - exit : exit - entry;
    const raw = reached1to2 ? riskR + moveX / 2 : moveX;
    return Math.round(raw * 100) / 100;
  }

  /**
   * Recomputes effective_points and outcome from current draft inputs,
   * or clears them to null if any required input is missing.
   */
  private syncDerivedMetrics(flashDerived = true): void {
    const d = this.draft();
    if (
      d.direction === null ||
      d.entry_price === null ||
      d.stoploss === null ||
      d.exit_price === null ||
      d.reached_1_to_2 === null
    ) {
      if (d.effective_points !== null || d.outcome !== null) {
        this.draft.update((curr) => ({
          ...curr,
          effective_points: null,
          outcome: null,
        }));
      }
      return;
    }

    const pts = this.computeEffectivePoints(
      d.direction,
      d.entry_price,
      d.stoploss,
      d.exit_price,
      d.reached_1_to_2,
    );
    const outcome: TradeOutcome = pts > 0 ? 'WIN' : 'LOSS';

    const changed = d.effective_points !== pts || d.outcome !== outcome;
    this.draft.update((curr) => ({
      ...curr,
      effective_points: pts,
      outcome,
    }));

    if (changed) {
      if (flashDerived) {
        this.flashUpdatedFields([
          ...new Set<TradeFieldName>([...this.lastUpdatedFields(), 'effective_points', 'outcome']),
        ]);
      }
      this.pushLog('step', `Calculated → Points: ${pts}, Outcome: ${outcome}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Parsers (Evaluating All Chrome Speech Alternatives)
  // ---------------------------------------------------------------------------

  private anyAltMatches(alts: string[], pattern: RegExp): boolean {
    return alts.some((t) => pattern.test(t));
  }

  private tryAlts<T>(alts: string[], fn: (text: string) => T | null): T | null {
    for (const alt of alts) {
      const res = fn(alt);
      if (res !== null) return res;
    }
    return null;
  }

  private isSlHitAlts(alts: string[], strictMode: boolean): boolean {
    if (this.anyAltMatches(alts, STRICT_SL_HIT_PATTERN)) {
      return true;
    }
    if (strictMode) return false;

    const hasNumber = this.tryAlts(alts, (t) => this.parseSpokenDigitsLocalFallback(t)) !== null;
    return !hasNumber && this.anyAltMatches(alts, EXIT_FIELD_SL_HIT_PATTERN);
  }

  private async parseFieldValue(
    field: TradeFieldName,
    alts: string[],
  ): Promise<{
    valid: boolean;
    value: DraftTrade[TradeFieldName];
    errorMessage?: string;
  }> {
    const step = this.getStepConfig(field);
    if (!step) return { valid: false, value: null };

    switch (step.parser) {
      case 'instrument': {
        const val = this.tryAlts(alts, (t) => this.parseInstrument(t));
        return { valid: val !== null, value: val };
      }
      case 'direction': {
        const val = this.tryAlts(alts, (t) => this.parseDirection(t));
        return { valid: val !== null, value: val };
      }
      case 'boolean': {
        const val = this.tryAlts(alts, (t) => this.parseBoolean(t));
        return { valid: val !== null, value: val };
      }
      case 'date': {
        this.isThinking.set(true);
        await this.delay(240);
        const res = this.parseDateFromAlts(alts);
        this.isThinking.set(false);
        return res.status === 'complete'
          ? { valid: true, value: res.iso }
          : { valid: false, value: null };
      }
      case 'price': {
        this.isThinking.set(true);
        await this.delay(180);
        const num = this.tryAlts(alts, (t) => this.parseSpokenDigitsLocalFallback(t));
        this.isThinking.set(false);
        if (num === null) return { valid: false, value: null };
        if (num <= 0) {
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

  private async evaluateReviewOrCorrection(
    transcript: string,
    alts: string[],
  ): Promise<LoggerReviewDecision> {
    this.isThinking.set(true);
    await this.delay(280);

    try {
      if (this.anyAltMatches(alts, RESTART_PATTERN)) {
        return { action: 'RESTART', spoken_reply: 'Starting over.' };
      }
      if (
        !this.anyAltMatches(alts, MIDFLOW_EDIT_INTENT_PATTERN) &&
        this.anyAltMatches(alts, EXIT_TO_IDLE_PATTERN)
      ) {
        return { action: 'CANCEL', spoken_reply: 'Back to idle.' };
      }
      if (
        this.isReviewing() &&
        this.anyAltMatches(alts, COMMIT_CONFIRM_PATTERN) &&
        !this.anyAltMatches(alts, MIDFLOW_EDIT_INTENT_PATTERN) &&
        !this.anyAltMatches(alts, /\b(no|nope|not\s+yet|wrong)\b/i)
      ) {
        return { action: 'COMMIT', spoken_reply: 'Saving trade.' };
      }

      const namedField = this.tryAlts(alts, (t) => this.detectNamedField(t));
      if (namedField) {
        if (namedField === 'effective_points' || namedField === 'outcome') {
          return {
            action: 'UNCLEAR',
            spoken_reply:
              'Effective points and outcome are calculated automatically from entry, stop loss, exit, and 1 is to 2.',
          };
        }

        if (namedField === 'exit_price' && this.isSlHitAlts(alts, true)) {
          await this.applyExitSlHit();
          return { action: 'UNCLEAR', spoken_reply: '' };
        }

        if (namedField === 'trade_date') {
          const dateRes = this.parseDateFromAlts(alts);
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
            this.voice.setInterimFlushMs(850);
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

        const parsed = await this.parseFieldValue(namedField, alts);
        if (parsed.valid) {
          return {
            action: 'PATCH_FIELDS',
            patch: { [namedField]: parsed.value },
            spoken_reply: `${FIELD_LABELS[namedField]} updated to ${this.formatValue(parsed.value)}.`,
          };
        }
        return {
          action: 'FOCUS_FIELD',
          focus_field: namedField,
          spoken_reply: `New ${FIELD_LABELS[namedField].toLowerCase()}?`,
        };
      }

      if (this.anyAltMatches(alts, MIDFLOW_EDIT_INTENT_PATTERN)) {
        return {
          action: 'UNCLEAR',
          spoken_reply: 'Sure — which field do you want to change?',
        };
      }

      const currentTarget =
        this.activeField() ??
        this.lastUpdatedFields().find((f) => f !== 'effective_points' && f !== 'outcome') ??
        null;
      if (
        this.isInterruptCorrection() &&
        currentTarget &&
        currentTarget !== 'outcome' &&
        currentTarget !== 'effective_points'
      ) {
        if (currentTarget === 'exit_price' && this.isSlHitAlts(alts, false)) {
          await this.applyExitSlHit();
          return { action: 'UNCLEAR', spoken_reply: '' };
        }

        if (currentTarget === 'trade_date') {
          const dateRes = this.parseDateFromAlts(alts);
          if (dateRes.status === 'complete') {
            return {
              action: 'PATCH_FIELDS',
              patch: { trade_date: dateRes.iso },
              spoken_reply: `Date updated to ${dateRes.iso}.`,
            };
          }
          if (dateRes.status === 'needs_year') {
            this.activeField.set('trade_date');
            this.voice.setInterimFlushMs(850);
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

        const parsed = await this.parseFieldValue(currentTarget, alts);
        if (parsed.valid) {
          return {
            action: 'PATCH_FIELDS',
            patch: { [currentTarget]: parsed.value },
            spoken_reply: `${FIELD_LABELS[currentTarget]} updated to ${this.formatValue(parsed.value)}.`,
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

  private parseDateFromAlts(alts: string[]): DateParseResult {
    let partial: DateParseResult | null = null;
    for (const alt of alts) {
      const res = this.parseDateInput(alt);
      if (res.status === 'complete') return res;
      if (res.status === 'needs_year' && !partial) partial = res;
    }
    return partial ?? { status: 'invalid' };
  }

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

    const weekdayDate = this.parseRelativeWeekday(lower, now);
    if (weekdayDate) {
      return { status: 'complete', iso: weekdayDate };
    }

    const isoMatch = lower.match(/\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/);
    if (isoMatch) {
      const iso = this.buildValidIsoDate(+isoMatch[1], +isoMatch[2], +isoMatch[3]);
      return iso ? { status: 'complete', iso } : { status: 'invalid' };
    }

    const cleaned = lower
      .replace(/,/g, ' ')
      .replace(/\bof\b/g, ' ')
      .replace(/\b(\d{1,2})(st|nd|rd|th)\b/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();

    const dayTokenPattern = `(?:\\d{1,2}|${DAY_WORD_REGEX})`;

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
    const todayIsoDow = (now.getDay() + 6) % 7;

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

  private finalizeMonthDayResult(
    monthInfo: { num: number; name: string } | undefined,
    day: number,
    explicitYear: number | null,
  ): DateParseResult {
    if (!monthInfo || day < 1 || day > 31) {
      return { status: 'invalid' };
    }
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

  private parseYearInput(text: string): number | null {
    const lower = text.toLowerCase().trim();
    if (!lower) return null;

    const nowYear = new Date().getFullYear();

    if (/\b(this\s+year|current\s+year)\b/.test(lower)) return nowYear;
    if (/\b(last\s+year|previous\s+year)\b/.test(lower)) return nowYear - 1;
    if (/\bnext\s+year\b/.test(lower)) return nowYear + 1;

    const fourDigit = lower.match(/\b(19\d{2}|20\d{2})\b/);
    if (fourDigit) return Number.parseInt(fourDigit[1], 10);

    const spokenTwenty = lower.match(
      /\b(?:twenty\s+twenty|two\s+thousand\s+(?:and\s+)?twenty)\s*(zero|one|two|three|four|five|six|seven|eight|nine|\d)?\b/,
    );
    if (spokenTwenty) {
      const last = spokenTwenty[1]
        ? Number.parseInt(WORD_DIGITS[spokenTwenty[1]] ?? spokenTwenty[1], 10)
        : 0;
      return 2020 + last;
    }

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
    if (/\b(nifty(\s*(50|fifty))?|nif\s*ty|india|indian|nse)\b/i.test(text)) {
      return 'NIFTY50';
    }
    return null;
  }

  private parseDirection(text: string): TradeDirection | null {
    if (/\b(long|buy|bull)\b/i.test(text)) return 'LONG';
    if (/\b(short|sell|bear)\b/i.test(text)) return 'SHORT';
    return null;
  }

  private parseBoolean(text: string): boolean | null {
    if (
      /\b(not\s+(achieved|reached)|didn'?t|did\s*not|no|know|nope|nah|naw|na|nuh|false|none|negative)\b/i.test(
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

    if (MIDFLOW_EDIT_INTENT_PATTERN.test(s) || this.detectNamedField(s) !== null) {
      s = s.replace(/^.*?\b(?:to|is|as)\s+/, '');
    }

    const isNegative = /\b(minus|negative)\b/.test(s) || /(^|\s)-\s*\d/.test(s);

    const digitLookup: Record<string, string> = {
      ...WORD_DIGITS,
      ...SPOKEN_TEENS_AND_TENS,
      o: '0',
      won: '1',
      to: '2',
      too: '2',
      for: '4',
      fore: '4',
      ate: '8',
    };

    s = s
      .replace(/[?!,;+]+/g, ' ')
      .replace(
        /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[\s-]+(one|two|three|four|five|six|seven|eight|nine)\b/g,
        (_, tens, ones) => `${SPOKEN_TEENS_AND_TENS[tens][0]}${WORD_DIGITS[ones]}`,
      )
      .replace(
        /\bdouble\s+(zero|oh|o|one|won|two|to|too|three|four|for|fore|five|six|seven|eight|ate|nine|\d)\b/g,
        (_, d) => `${d} ${d}`,
      )
      .replace(
        /\btriple\s+(zero|oh|o|one|won|two|to|too|three|four|for|fore|five|six|seven|eight|ate|nine|\d)\b/g,
        (_, d) => `${d} ${d} ${d}`,
      )
      .replace(/\b(point|dot)\b/g, '.');

    const rawTokens = s
      .split(/[\s-]+/)
      .map((tok) => {
        if (tok === 'point' || tok === 'dot' || tok === '.') return '.';
        const stripped = tok.replace(/\.+$/, '');
        return digitLookup[stripped] ?? stripped;
      })
      .filter((tok) => tok === '.' || /^\d+(?:\.\d+)?$/.test(tok));

    // Keep '.' only when it sits between two numbers ("4 3 2 0 0 . 3 5" -> "43200.35")
    const tokens = rawTokens.filter((tok, idx) => {
      if (tok !== '.') return true;
      const prev = rawTokens[idx - 1];
      const next = rawTokens[idx + 1];
      return Boolean(prev && next && prev !== '.' && next !== '.');
    });

    if (!tokens.length) return null;

    const joined = tokens.join('');
    if (!joined || (joined.match(/\./g) ?? []).length > 1) return null;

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
