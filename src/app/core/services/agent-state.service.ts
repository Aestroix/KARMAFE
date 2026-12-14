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
  ALL_LOGGER_STEPS,
  AnalyticsPayload,
  createEmptyDraftTrade,
  DraftTrade,
  Instrument,
  LOGGER_POST_REENTRY_STEPS,
  LOGGER_PRE_REENTRY_STEPS,
  LOGGER_REENTRY_STEPS,
  LoggerStepConfig,
  Trade,
  TradeDirection,
  TradeFieldName,
  TradeOutcome,
} from '../models/trade.model';
import { VoiceService } from './voice.service';

const MAX_SL_POINTS = 200;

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

const FIELD_ALIASES: Array<{ field: TradeFieldName; pattern: RegExp }> = [
  { field: 'reentry_stoploss', pattern: /\b(re[\s-]?entry\s*(stop\s*loss|sl))\b/i },
  { field: 'reentry_exit', pattern: /\b(re[\s-]?entry\s*exit)\b/i },
  { field: 'reentry_price', pattern: /\b(re[\s-]?entry\s*(price|entry))\b/i },
  { field: 'is_reentry', pattern: /\b(re[\s-]?entry)\b/i },
  { field: 'trade_date', pattern: /\b(date|day)\b/i },
  {
    field: 'instrument',
    pattern: /\b(instrument|index|symbol|germany|america|ger\s*40|us\s*30)\b/i,
  },
  { field: 'direction', pattern: /\b(direction|side|long|short)\b/i },
  { field: 'entry_price', pattern: /\b(entry(\s*price)?)\b/i },
  { field: 'stoploss', pattern: /\b(stop\s*loss|sl)\b/i },
  { field: 'exit_price', pattern: /\b(exit(\s*price)?)\b/i },
  {
    field: 'reached_1_to_2',
    pattern: /\b(1\s*(is\s*to|isto|to|:)\s*2|one\s*(is\s*)?to\s*two|target)\b/i,
  },
  { field: 'effective_points', pattern: /\b(effective\s*(points|price)|points|pts)\b/i },
  { field: 'outcome', pattern: /\b(outcome|result|win|loss|breakeven)\b/i },
];

const SL_HIT_PATTERN =
  /\b(s\.?\s*l\.?|stop\s*loss|stop)\s*(got\s*|was\s*)?(hit|triggered|out|taken|touched|struck)\b|\b(hit|triggered)\s*(my\s*|the\s*)?(s\.?\s*l\.?|stop\s*loss)\b/i;

const MIDFLOW_EDIT_INTENT_PATTERN =
  /\b(change|edit|fix|update|correct|modify|wrong|replace|re[\s-]?enter)\b/i;

/** Natural phrases that return K.A.R.M.A. to idle from any active workspace */
const EXIT_TO_IDLE_PATTERN =
  /\b((i\s+)?(don'?t|do\s+not)\s+want\s+to\s+continue|stop\s+(this|logging|fetching|now)|go\s+back|go\s+idle|back\s+to\s+(idle|home)|return\s+to\s+(idle|home)|go\s+home|exit(\s+this)?|close\s+(this|logger|fetcher|analytics|window)|leave\s+it|never\s*mind|nevermind|forget\s+it|drop\s+it|cancel|quit|abort|dismiss)\b/i;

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
  scope: 'primary' | 'reentry';
  entry: number;
  stoploss: number;
  distance: number;
}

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
  readonly pendingSlCheck = signal<PendingSlCheck | null>(null);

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

  /**
   * Single deterministic source of truth for the 3D orb's visual activity state.
   * Priority: thinking/submitting > speaking > active listening > calm idle.
   */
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

  /** Dynamic ordered steps: includes the 3 re-entry fields only when is_reentry === true */
  readonly loggerSteps = computed<LoggerStepConfig[]>(() => {
    const includeReentry = this.draft().is_reentry === true;
    return [
      ...LOGGER_PRE_REENTRY_STEPS,
      ...(includeReentry ? LOGGER_REENTRY_STEPS : []),
      ...LOGGER_POST_REENTRY_STEPS,
    ];
  });

  readonly missingFields = computed<TradeFieldName[]>(() => {
    const d = this.draft();
    return this.loggerSteps()
      .map((s) => s.field)
      .filter((field) => d[field] === null || d[field] === '');
  });

  readonly missingCount = computed(() => this.missingFields().length);
  readonly readyToCommit = computed(
    () => this.missingCount() === 0 && this.pendingSlCheck() === null,
  );

  private previousDraftSnapshot: DraftTrade | null = null;
  private effectivePointsFromSlHit = false;
  private lastPromptSpoken = '';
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
    this.pendingSlCheck.set(null);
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
      this.pendingSlCheck.set(null);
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
    this.pendingSlCheck.set(null);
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

    // 2. Natural exit / return-to-idle from ANY active workspace
    if (this.activeSector() !== 'idle' && EXIT_TO_IDLE_PATTERN.test(clean)) {
      await this.returnToIdleByVoice();
      return;
    }

    // 3. Idle home screen — wait for trigger keywords
    if (this.activeSector() === 'idle') {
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

    // Undo support right after a Space correction
    if (/\b(undo|revert)\b/i.test(transcript) && this.previousDraftSnapshot) {
      this.draft.set({ ...this.previousDraftSnapshot });
      this.previousDraftSnapshot = null;
      this.isInterruptCorrection.set(false);
      this.pendingSlCheck.set(null);
      this.pushLog('step', 'Reverted last change');
      await this.speakAndLog('Reverted.');
      await this.resumeLoggerFlow();
      return;
    }

    // Explicit restart mid-form
    if (/\b(start\s*over|restart|scratch\s+this)\b/i.test(transcript)) {
      this.startGuidedLogger();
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
    const currentField = this.activeField();
    if (MIDFLOW_EDIT_INTENT_PATTERN.test(transcript)) {
      const targetField = this.detectNamedField(transcript);
      if (targetField) {
        await this.handleMidflowFieldChange(targetField, transcript);
        return;
      }
    }

    // Standard step-by-step field capture
    if (!currentField) {
      await this.promptNextMissingField();
      return;
    }

    await this.captureFieldValue(currentField, transcript);
  }

  /**
   * Handles responses to "That's a big stop loss, are you sure about that?"
   * - "No" -> clears entry + stoploss and asks to re-enter both
   * - "Change entry price [to X]" -> updates/focuses just entry price and re-validates
   * - "Yes" -> confirms and proceeds
   */
  private async handleSlValidationResponse(transcript: string): Promise<void> {
    const pending = this.pendingSlCheck();
    if (!pending) return;

    const entryKey: TradeFieldName = pending.scope === 'primary' ? 'entry_price' : 'reentry_price';
    const slKey: TradeFieldName = pending.scope === 'primary' ? 'stoploss' : 'reentry_stoploss';

    // Option 1: User specifically asks to fix entry (or SL) directly
    const namedField = this.detectNamedField(transcript);
    if (namedField === entryKey || namedField === slKey) {
      this.pendingSlCheck.set(null);
      await this.handleMidflowFieldChange(namedField, transcript);
      return;
    }

    // Option 2: User says "No" -> wipe both entry and SL and re-prompt from entry
    const yn = this.parseBoolean(transcript);
    if (yn === false || /\b(re[\s-]?enter|wrong|mistake|change\s+both)\b/i.test(transcript)) {
      this.pendingSlCheck.set(null);
      this.draft.update((curr) => {
        const next: DraftTrade = {
          ...curr,
          [entryKey]: null,
          [slKey]: null,
        };
        if (pending.scope === 'primary' && this.effectivePointsFromSlHit) {
          next.exit_price = null;
          next.effective_points = null;
          this.effectivePointsFromSlHit = false;
        }
        return next;
      });
      this.activeField.set(entryKey);
      this.pushLog(
        'step',
        `Cleared ${entryKey} & ${slKey} (${pending.distance} pts > ${MAX_SL_POINTS})`,
      );
      const entryPrompt = this.getStepConfig(entryKey)?.prompt ?? 'Entry price?';
      await this.speakAndLog(`Okay, let's re-enter entry and stop loss. ${entryPrompt}`);
      return;
    }

    // Option 3: User confirms "Yes"
    if (yn === true || /\b(sure|confirm|keep\s+it|proceed)\b/i.test(transcript)) {
      this.pendingSlCheck.set(null);
      this.pushLog('step', `Confirmed ${pending.distance} pts stop loss`);
      await this.resumeLoggerFlow();
      return;
    }

    await this.speakAndLog('Say no to re-enter entry and stop loss, or say change entry price.');
  }

  private async handleMidflowFieldChange(field: TradeFieldName, transcript: string): Promise<void> {
    // Check if the user also supplied the replacement value in the same sentence
    if (field === 'exit_price' && SL_HIT_PATTERN.test(transcript)) {
      await this.applyExitSlHit();
      return;
    }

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

    // User only named the field ("change entry price") -> focus it and ask for new value
    this.isReviewing.set(false);
    this.activeField.set(field);
    const step = this.getStepConfig(field);
    await this.speakAndLog(`New ${step?.label.toLowerCase() ?? field}?`);
  }

  private async captureFieldValue(field: TradeFieldName, transcript: string): Promise<void> {
    // Special rule: "SL hit" on exit_price sets exit_price = stoploss & calculates effective_points
    if (field === 'exit_price' && SL_HIT_PATTERN.test(transcript)) {
      await this.applyExitSlHit();
      return;
    }

    // Convenience: "SL hit" on reentry_exit fills reentry_exit = reentry_stoploss (does NOT alter effective_points)
    if (field === 'reentry_exit' && SL_HIT_PATTERN.test(transcript)) {
      const reSl = this.draft().reentry_stoploss;
      if (reSl === null) {
        await this.speakAndLog('Re-entry stop loss is not set yet. Re-entry exit?');
        return;
      }
      this.patchSingleField('reentry_exit', reSl);
      await this.resumeLoggerFlow();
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

    const blockedByValidation = await this.commitFieldWithValidation(field, parsed.value);
    if (!blockedByValidation) {
      await this.resumeLoggerFlow();
    }
  }

  /**
   * Sets exit_price = stoploss and calculates effective_points ONLY when SL is hit.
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
      effective_points: effectivePts,
    }));
    this.effectivePointsFromSlHit = true;
    this.flashUpdatedFields(['exit_price', 'effective_points']);
    this.pushLog('step', `SL hit → Exit: ${d.stoploss}, Effective points: ${effectivePts}`);

    await this.resumeLoggerFlow();
  }

  /**
   * Patches a single field and runs core validations:
   * - Stop loss cannot equal entry price (0 pts)
   * - Stop loss > 200 points pauses and asks "That's a big stop loss, are you sure about that?"
   * - Returns true if flow should pause for user validation response.
   */
  private getDirectionalSlError(
    direction: TradeDirection | null,
    entry: number,
    sl: number,
    isReentry = false,
  ): string | null {
    const entryLabel = isReentry ? 're-entry price' : 'entry price';
    const slLabel = isReentry ? 'Re-entry stop loss' : 'Stop loss';

    if (sl === entry) {
      return `${slLabel} cannot equal ${entryLabel}.`;
    }
    if (direction === 'LONG' && sl > entry) {
      return `For a long trade, ${slLabel.toLowerCase()} must be below ${entryLabel} ${entry}.`;
    }
    if (direction === 'SHORT' && sl < entry) {
      return `For a short trade, ${slLabel.toLowerCase()} must be above ${entryLabel} ${entry}.`;
    }
    return null;
  }

  /**
   * Patches a single field and runs core validations:
   * - LONG: SL must be strictly below Entry; SHORT: SL must be strictly above Entry
   * - Stop loss > 200 points pauses and asks "That's a big stop loss, are you sure about that?"
   * - Returns true if flow should pause for user validation response.
   */
  private async commitFieldWithValidation(
    field: TradeFieldName,
    value: DraftTrade[TradeFieldName],
  ): Promise<boolean> {
    const d = this.draft();

    // 1. Directional SL validation when entering stop loss directly
    if (field === 'stoploss' && typeof value === 'number' && d.entry_price !== null) {
      const err = this.getDirectionalSlError(d.direction, d.entry_price, value, false);
      if (err) {
        this.activeField.set('stoploss');
        await this.speakAndLog(`${err} Stop loss?`);
        return true;
      }
    }

    if (field === 'reentry_stoploss' && typeof value === 'number' && d.reentry_price !== null) {
      const err = this.getDirectionalSlError(d.direction, d.reentry_price, value, true);
      if (err) {
        this.activeField.set('reentry_stoploss');
        await this.speakAndLog(`${err} Re-entry stop loss?`);
        return true;
      }
    }

    // Clear prior SL-hit auto-calc if exit_price or effective_points is manually replaced
    if (field === 'exit_price') {
      this.effectivePointsFromSlHit = false;
      this.draft.update((curr) => ({ ...curr, effective_points: null }));
    }
    if (field === 'effective_points') {
      this.effectivePointsFromSlHit = false;
    }

    this.patchSingleField(field, value);
    const updated = this.draft();

    // 2. If entry_price or direction was edited later and invalidated an existing SL,
    //    keep the new entry/direction and prompt for a fresh SL instead of deadlocking
    if (
      (field === 'entry_price' || field === 'direction') &&
      updated.entry_price !== null &&
      updated.stoploss !== null
    ) {
      const err = this.getDirectionalSlError(
        updated.direction,
        updated.entry_price,
        updated.stoploss,
        false,
      );
      if (err) {
        this.draft.update((curr) => ({
          ...curr,
          stoploss: null,
          ...(this.effectivePointsFromSlHit ? { exit_price: null, effective_points: null } : {}),
        }));
        this.effectivePointsFromSlHit = false;
        this.activeField.set('stoploss');
        this.pushLog('step', `Cleared invalid SL (${err})`);
        await this.speakAndLog(`${err} New stop loss?`);
        return true;
      }
    }

    if (
      (field === 'reentry_price' || field === 'direction') &&
      updated.reentry_price !== null &&
      updated.reentry_stoploss !== null
    ) {
      const err = this.getDirectionalSlError(
        updated.direction,
        updated.reentry_price,
        updated.reentry_stoploss,
        true,
      );
      if (err) {
        this.draft.update((curr) => ({ ...curr, reentry_stoploss: null }));
        this.activeField.set('reentry_stoploss');
        this.pushLog('step', `Cleared invalid re-entry SL (${err})`);
        await this.speakAndLog(`${err} New re-entry stop loss?`);
        return true;
      }
    }

    // Keep SL-hit effective points in sync if entry, SL, or direction was edited cleanly
    if (
      this.effectivePointsFromSlHit &&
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
      }));
    }

    // 3. 200-point SL guardrail (primary)
    if (
      (field === 'stoploss' || field === 'entry_price') &&
      updated.entry_price !== null &&
      updated.stoploss !== null
    ) {
      const distance = Math.round(Math.abs(updated.stoploss - updated.entry_price) * 100) / 100;
      if (distance > MAX_SL_POINTS) {
        this.pendingSlCheck.set({
          scope: 'primary',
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

    // 4. 200-point SL guardrail (re-entry)
    if (
      (field === 'reentry_stoploss' || field === 'reentry_price') &&
      updated.reentry_price !== null &&
      updated.reentry_stoploss !== null
    ) {
      const distance =
        Math.round(Math.abs(updated.reentry_stoploss - updated.reentry_price) * 100) / 100;
      if (distance > MAX_SL_POINTS) {
        this.pendingSlCheck.set({
          scope: 'reentry',
          entry: updated.reentry_price,
          stoploss: updated.reentry_stoploss,
          distance,
        });
        this.activeField.set('reentry_stoploss');
        this.pushLog(
          'step',
          `Warning: Re-entry SL distance is ${distance} pts (> ${MAX_SL_POINTS})`,
        );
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
    if (this.pendingSlCheck()) return;

    if (this.missingCount() > 0) {
      this.isReviewing.set(false);
      await this.promptNextMissingField();
      return;
    }

    this.activeField.set(null);
    this.isReviewing.set(true);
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
      await this.speakAndLog(step.prompt);
    }
  }

  private patchSingleField(field: TradeFieldName, value: DraftTrade[TradeFieldName]): void {
    const prev = this.draft()[field];
    const nextDraft: DraftTrade = { ...this.draft(), [field]: value };

    if (field === 'is_reentry' && value === false) {
      nextDraft.reentry_price = null;
      nextDraft.reentry_stoploss = null;
      nextDraft.reentry_exit = null;
    }

    this.draft.set(nextDraft);
    this.flashUpdatedFields([field]);

    const label = this.getStepConfig(field)?.label ?? field;
    if (prev !== null && prev !== value) {
      this.pushLog('diff', `${label}: ${this.formatValue(prev)} → ${this.formatValue(value)}`);
    } else {
      this.pushLog('step', `${label}: ${this.formatValue(value)}`);
    }
  }

  /**
   * Direction-aware SL-hit points:
   * - LONG:  SL - Entry (e.g. 20400 - 20450 = -50)
   * - SHORT: Entry - SL (e.g. 43200 - 43250 = -50)
   */
  private computeSlHitEffectivePoints(
    direction: TradeDirection | null,
    entry: number,
    stoploss: number,
  ): number {
    const raw = direction === 'SHORT' ? entry - stoploss : stoploss - entry;
    return Math.round(raw * 100) / 100;
  }

  // ---------------------------------------------------------------------------
  // Local Parsers + Step 6 Gemini Flash-Lite Hook Boundaries
  // ---------------------------------------------------------------------------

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
        // Step 6: replace delay + local fallback with KarmaApiService.normalizeField(...)
        this.isThinking.set(true);
        await this.delay(360);
        const val = this.parseDateLocalFallback(transcript);
        this.isThinking.set(false);
        return { valid: val !== null, value: val };
      }
      case 'price':
      case 'signed_number': {
        // Step 6: replace delay + local fallback with KarmaApiService.normalizeField(...)
        this.isThinking.set(true);
        await this.delay(360);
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
    await this.delay(360);

    try {
      if (/\b(start\s*over|restart|clear\s*everything|scratch)\b/i.test(transcript)) {
        return { action: 'RESTART', spoken_reply: 'Starting over.' };
      }
      if (EXIT_TO_IDLE_PATTERN.test(transcript)) {
        return { action: 'CANCEL', spoken_reply: 'Back to idle.' };
      }
      if (
        this.isReviewing() &&
        /\b(post(\s+it)?|save(\s+it)?|commit|confirm|everything\s+is\s+correct|looks\s+good|yes)\b/i.test(
          transcript,
        ) &&
        !/\b(change|edit|fix|update|wrong|no)\b/i.test(transcript)
      ) {
        return { action: 'COMMIT', spoken_reply: 'Saving trade.' };
      }

      const namedField = this.detectNamedField(transcript);
      if (namedField) {
        if (namedField === 'exit_price' && SL_HIT_PATTERN.test(transcript)) {
          const d = this.draft();
          if (d.entry_price !== null && d.stoploss !== null) {
            const pts = this.computeSlHitEffectivePoints(d.direction, d.entry_price, d.stoploss);
            this.effectivePointsFromSlHit = true;
            return {
              action: 'PATCH_FIELDS',
              patch: { exit_price: d.stoploss, effective_points: pts },
              spoken_reply: `Exit set to stop loss, effective points ${pts}.`,
            };
          }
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

      const currentTarget = this.activeField() ?? this.lastUpdatedFields()[0] ?? null;
      if (this.isInterruptCorrection() && currentTarget) {
        if (currentTarget === 'exit_price' && SL_HIT_PATTERN.test(transcript)) {
          const d = this.draft();
          if (d.entry_price !== null && d.stoploss !== null) {
            const pts = this.computeSlHitEffectivePoints(d.direction, d.entry_price, d.stoploss);
            this.effectivePointsFromSlHit = true;
            return {
              action: 'PATCH_FIELDS',
              patch: { exit_price: d.stoploss, effective_points: pts },
              spoken_reply: `Exit set to stop loss, effective points ${pts}.`,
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
      /\b(not\s+(achieved|reached)|didn'?t|did\s*not|no|nope|nah|false|none|negative)\b/i.test(text)
    ) {
      return false;
    }
    if (/\b(yes|yeah|yep|yup|true|did|reached|achieved|correct)\b/i.test(text)) {
      return true;
    }
    return null;
  }

  private parseSpokenDigitsLocalFallback(text: string): number | null {
    let s = text.toLowerCase();
    const isNegative = /\b(minus|negative)\b/.test(s) || /(^|\s)-\s*\d/.test(s);

    s = s
      .replace(
        /\bdouble\s+(zero|oh|one|two|three|four|five|six|seven|eight|nine|\d)\b/g,
        (_, d) => `${d} ${d}`,
      )
      .replace(
        /\btriple\s+(zero|oh|one|two|three|four|five|six|seven|eight|nine|\d)\b/g,
        (_, d) => `${d} ${d} ${d}`,
      )
      .replace(/\b(point|dot)\b/g, '.')
      .replace(/,/g, '');

    const tokens = s
      .split(/[\s-]+/)
      .map((tok) => WORD_DIGITS[tok] ?? tok)
      .filter((tok) => /^[\d.]+$/.test(tok));

    if (!tokens.length) return null;

    const joined = tokens.join('');
    if ((joined.match(/\./g) ?? []).length > 1) return null;

    const value = Number.parseFloat(joined);
    if (!Number.isFinite(value)) return null;
    return isNegative ? -Math.abs(value) : value;
  }

  private parseDateLocalFallback(text: string): string | null {
    const lower = text.toLowerCase();
    const now = new Date();

    if (/\btoday\b/.test(lower)) {
      return this.toLocalIsoDate(now);
    }
    if (/\byesterday\b/.test(lower)) {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      return this.toLocalIsoDate(y);
    }

    const cleaned = text.replace(/(\d+)(st|nd|rd|th)\b/gi, '$1').trim();
    const parsed = new Date(
      /\b20\d{2}\b/.test(cleaned) ? cleaned : `${cleaned} ${now.getFullYear()}`,
    );
    if (!Number.isNaN(parsed.getTime())) {
      return this.toLocalIsoDate(parsed);
    }
    return null;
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
    return ALL_LOGGER_STEPS.find((s) => s.field === field);
  }

  private async speakAndLog(text: string): Promise<void> {
    this.lastPromptSpoken = text;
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
    this.pendingSlCheck.set(null);
    this.effectivePointsFromSlHit = false;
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
