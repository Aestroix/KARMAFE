export type Instrument = 'GER40' | 'US30';
export type TradeDirection = 'LONG' | 'SHORT';
export type TradeOutcome = 'WIN' | 'LOSS' | 'BE';

export type TradeFieldName =
  | 'trade_date'
  | 'instrument'
  | 'direction'
  | 'entry_price'
  | 'stoploss'
  | 'exit_price'
  | 'is_reentry'
  | 'reentry_price'
  | 'reentry_stoploss'
  | 'reentry_exit'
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
  is_reentry: boolean;
  reentry_price: number | null;
  reentry_stoploss: number | null;
  reentry_exit: number | null;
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
  is_reentry: boolean | null;
  reentry_price: number | null;
  reentry_stoploss: number | null;
  reentry_exit: number | null;
  reached_1_to_2: boolean | null;
  effective_points: number | null;
  outcome: TradeOutcome | null;
}

export type LoggerFieldParser =
  'date' | 'instrument' | 'direction' | 'price' | 'signed_number' | 'boolean' | 'outcome';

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
  reentry_net_points: number;
  non_reentry_net_points: number;
  equity_curve: EquityPoint[];
}

export const LOGGER_PRE_REENTRY_STEPS: LoggerStepConfig[] = [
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
    prompt: 'Germany or America?',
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
    field: 'is_reentry',
    label: 'Re-entry',
    prompt: 'Any re-entry?',
    parser: 'boolean',
    usesFlashNormalizer: false,
  },
];

export const LOGGER_REENTRY_STEPS: LoggerStepConfig[] = [
  {
    field: 'reentry_price',
    label: 'Re-entry Price',
    prompt: 'Re-entry price?',
    parser: 'price',
    usesFlashNormalizer: true,
  },
  {
    field: 'reentry_stoploss',
    label: 'Re-entry SL',
    prompt: 'Re-entry stop loss?',
    parser: 'price',
    usesFlashNormalizer: true,
  },
  {
    field: 'reentry_exit',
    label: 'Re-entry Exit',
    prompt: 'Re-entry exit?',
    parser: 'price',
    usesFlashNormalizer: true,
  },
];

export const LOGGER_POST_REENTRY_STEPS: LoggerStepConfig[] = [
  {
    field: 'reached_1_to_2',
    label: '1:2 Reached',
    prompt: 'Whether 1 is to 2 achieved?',
    parser: 'boolean',
    usesFlashNormalizer: false,
  },
  {
    field: 'effective_points',
    label: 'Points',
    prompt: 'Effective points?',
    parser: 'signed_number',
    usesFlashNormalizer: true,
  },
  {
    field: 'outcome',
    label: 'Outcome',
    prompt: 'Win, loss, or breakeven?',
    parser: 'outcome',
    usesFlashNormalizer: false,
  },
];

export const ALL_LOGGER_STEPS: LoggerStepConfig[] = [
  ...LOGGER_PRE_REENTRY_STEPS,
  ...LOGGER_REENTRY_STEPS,
  ...LOGGER_POST_REENTRY_STEPS,
];

export function createEmptyDraftTrade(): DraftTrade {
  return {
    trade_date: null,
    instrument: null,
    direction: null,
    entry_price: null,
    stoploss: null,
    exit_price: null,
    is_reentry: null,
    reentry_price: null,
    reentry_stoploss: null,
    reentry_exit: null,
    reached_1_to_2: null,
    effective_points: null,
    outcome: null,
  };
}
