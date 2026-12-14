import { OrbSectorId } from '../../apporb/orbmodel';
import { AnalyticsPayload, DraftTrade, Trade, TradeFieldName } from './trade.model';

export type UiSurface =
  | 'none'
  | 'log_confirm'
  | 'record_inspector'
  | 'analytics_canvas'
  | 'chat_bubble'
  | 'search_confirm';

export interface UiAction {
  surface: UiSurface;
  reply?: string;
  draft_trade?: Partial<DraftTrade>;
  last_updated_fields?: TradeFieldName[];
  missing_fields?: TradeFieldName[];
  ready_to_commit?: boolean;
  records?: Trade[];
  editable?: boolean;
  analytics?: AnalyticsPayload;
  suggested_query?: string;
}

export interface AgentResponse {
  reply: string;
  active_sector: OrbSectorId;
  ui_action?: UiAction;
}

export interface NormalizedFieldRequest {
  field_name: TradeFieldName;
  field_type: 'number' | 'date';
  transcript: string;
}

export interface NormalizedFieldResponse {
  valid: boolean;
  number_value?: number | null;
  date_value?: string | null;
}

export type LoggerReviewAction =
  'COMMIT' | 'PATCH_FIELDS' | 'FOCUS_FIELD' | 'RESTART' | 'CANCEL' | 'UNCLEAR';

export interface LoggerReviewRequest {
  transcript: string;
  interrupt_mode: boolean;
  current_draft: DraftTrade;
  last_updated_fields: TradeFieldName[];
  last_prompt_spoken: string;
}

export interface LoggerReviewDecision {
  action: LoggerReviewAction;
  patch?: Partial<DraftTrade> | null;
  focus_field?: TradeFieldName | null;
  spoken_reply: string;
}

export type TaskLogKind = 'heard' | 'spoke' | 'step' | 'diff' | 'interrupted';

export interface TaskLogEntry {
  id: number;
  kind: TaskLogKind;
  text: string;
  timestamp: string;
}
