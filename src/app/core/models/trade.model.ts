export type Instrument = 'GER40' | 'US30' | 'NIFTY50';
export type TradeDirection = 'LONG' | 'SHORT';
export type TradeOutcome = 'WIN' | 'LOSS';

export type TradeFieldName =
  | 'trade_date'
  | 'instrument'
  | 'direction'
  | 'entry_price'
  | 'stoploss'
  | 'exit_price'
  | 'reached_1_to_2'
  | 'effective_points'
  | 'outcome';

export interface Trade {
  id: number;
  trade_date: string;
  date_day?: number;
  date_month?: string;
  day_of_week?: string;
  instrument: Instrument;
  direction: TradeDirection;
  entry_price: number;
  stoploss: number;
  exit_price: number;
  reached_1_to_2: boolean;
  effective_points: number;
  outcome: TradeOutcome;
  created_at?: string;
}

export interface DraftTrade {
  trade_date: string | null;
  instrument: Instrument | null;
  direction: TradeDirection | null;
  entry_price: number | null;
  stoploss: number | null;
  exit_price: number | null;
  reached_1_to_2: boolean | null;
  effective_points: number | null;
  outcome: TradeOutcome | null;
}

export type LoggerFieldParser = 'date' | 'instrument' | 'direction' | 'price' | 'boolean';

export interface LoggerStepConfig {
  field: TradeFieldName;
  label: string;
  prompt: string;
  parser: LoggerFieldParser;
  usesFlashNormalizer: boolean;
}

export interface EquityPoint {
  trade_date: string;
  cumulative_points: number;
  instrument?: Instrument;
}

export interface AnalyticsPayload {
  total_trades: number;
  win_rate: number;
  expectancy: number;
  profit_factor: number | null;
  net_points: number;
  equity_curve: EquityPoint[];
}

/** 7 spoken steps — effective_points and outcome (WIN / LOSS) are auto-calculated */
export const LOGGER_STEPS: LoggerStepConfig[] = [
  {
    field: 'trade_date',
    label: 'Date',
    prompt: 'Date?',
    parser: 'date',
    usesFlashNormalizer: true,
  },
  {
    field: 'instrument',
    label: 'Instrument',
    prompt: 'Germany, America, or Nifty?',
    parser: 'instrument',
    usesFlashNormalizer: false,
  },
  {
    field: 'direction',
    label: 'Direction',
    prompt: 'Long or short?',
    parser: 'direction',
    usesFlashNormalizer: false,
  },
  {
    field: 'entry_price',
    label: 'Entry',
    prompt: 'Entry price?',
    parser: 'price',
    usesFlashNormalizer: true,
  },
  {
    field: 'stoploss',
    label: 'Stoploss',
    prompt: 'Stop loss?',
    parser: 'price',
    usesFlashNormalizer: true,
  },
  {
    field: 'exit_price',
    label: 'Exit',
    prompt: 'Exit price?',
    parser: 'price',
    usesFlashNormalizer: true,
  },
  {
    field: 'reached_1_to_2',
    label: '1:2 Reached',
    prompt: 'Whether 1 is to 2 achieved?',
    parser: 'boolean',
    usesFlashNormalizer: false,
  },
];

export const ALL_LOGGER_STEPS = LOGGER_STEPS;

export function createEmptyDraftTrade(): DraftTrade {
  return {
    trade_date: null,
    instrument: null,
    direction: null,
    entry_price: null,
    stoploss: null,
    exit_price: null,
    reached_1_to_2: null,
    effective_points: null,
    outcome: null,
  };
}

export type FetcherDensity = 'comfort' | 'matrix' | 'beads';

export interface TradeFilterState {
  instrument: Instrument | null;
  direction: TradeDirection | null;
  outcome: TradeOutcome | null;
  reached_1_to_2: boolean | null;
  limit: number | null;
}

export interface FetcherStats {
  total: number;
  wins: number;
  losses: number;
  winRate: number;
  netPoints: number;
  hit1to2: number;
}

export function createEmptyTradeFilter(): TradeFilterState {
  return {
    instrument: null,
    direction: null,
    outcome: null,
    reached_1_to_2: null,
    limit: null,
  };
}

export interface AnalyticsRange {
  startDate: string | null; // YYYY-MM-DD, null = All Time
  endDate: string | null;
  label: string;
}

export interface AnalyticsFilterState {
  instrument: Instrument | null;
  direction: TradeDirection | null;
  reached_1_to_2: boolean | null;
}

export type AnalyticsTileId = 'net' | 'rr' | 'winrate' | 'pf' | 'runners' | 'activity' | 'dials';

export type AnalyticsMetricQuery =
  'net' | 'rr' | 'winrate' | 'pf' | 'runners' | 'avg_risk' | 'activity' | 'session_tempo';

export function createEmptyAnalyticsFilter(): AnalyticsFilterState {
  return {
    instrument: null,
    direction: null,
    reached_1_to_2: null,
  };
}

/** Signed R-multiple for any trade: effective_points / |entry - stoploss| */
export function computeTradeR(trade: Trade): number {
  const risk = Math.abs(trade.entry_price - trade.stoploss);
  if (risk <= 0) return 0;
  return Math.round((trade.effective_points / risk) * 100) / 100;
}
