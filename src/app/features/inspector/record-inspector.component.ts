import { Component, computed, inject } from '@angular/core';
import { Instrument, Trade } from '../../core/models/trade.model';
import { AgentStateService } from '../../core/services/agent-state.service';

export interface DisplayRecord {
  serial: number;
  trade: Trade;
  shortInst: 'G40' | 'U30' | 'N50';
  pointsText: string;
  riskR: number;
}

export interface CalendarDayCell {
  key: string;
  dayNum: number | null;
  records: DisplayRecord[];
  dayNet: number;
  dayNetText: string;
  tone: 'empty' | 'idle' | 'win' | 'loss';
}

export interface CalendarWeekRow {
  label: string;
  days: CalendarDayCell[];
  tradeCount: number;
  weekNet: number;
  weekNetText: string;
  tone: 'idle' | 'win' | 'loss';
}

export interface FocusedDayView {
  iso: string;
  heading: string;
  weekday: string;
  records: DisplayRecord[];
  netPointsText: string;
  tone: 'win' | 'loss';
}

const SHORT_INST_MAP: Record<Instrument, 'G40' | 'U30' | 'N50'> = {
  GER40: 'G40',
  US30: 'U30',
  NIFTY50: 'N50',
};

@Component({
  selector: 'app-record-inspector',
  standalone: true,
  templateUrl: './record-inspector.component.html',
  styleUrl: './record-inspector.component.scss',
})
export class RecordInspectorComponent {
  readonly state = inject(AgentStateService);
  readonly weekdays = ['MON', 'TUE', 'WED', 'THU', 'FRI'];

  readonly records = computed<DisplayRecord[]>(() =>
    this.state.filteredTrades().map((trade, idx) => this.toDisplay(trade, idx + 1)),
  );

  readonly focusedRecord = computed<DisplayRecord | null>(() => {
    const serial = this.state.focusedSerial();
    if (serial === null) return null;
    return this.records()[serial - 1] ?? null;
  });

  readonly focusedDay = computed<FocusedDayView | null>(() => {
    const iso = this.state.focusedDate();
    if (!iso) return null;

    const dayRecords = this.records().filter((r) => r.trade.trade_date === iso);
    if (dayRecords.length === 0) return null;

    const dt = new Date(`${iso}T12:00:00`);
    const net =
      Math.round(dayRecords.reduce((sum, r) => sum + r.trade.effective_points, 0) * 100) / 100;

    return {
      iso,
      heading: dt.toLocaleString('en-US', { day: 'numeric', month: 'long', year: 'numeric' }),
      weekday: dt.toLocaleString('en-US', { weekday: 'long' }),
      records: dayRecords,
      netPointsText: this.formatSigned(net),
      tone: net >= 0 ? 'win' : 'loss',
    };
  });

  readonly hasFocus = computed(() => this.focusedRecord() !== null || this.focusedDay() !== null);

  readonly netPointsText = computed(() => this.formatSigned(this.state.fetcherStats().netPoints));

  readonly calendarWeeks = computed<CalendarWeekRow[]>(() => {
    const year = this.state.activeCalendarYear();
    const month = this.state.activeCalendarMonth();
    const byDate = new Map<string, DisplayRecord[]>();

    for (const rec of this.records()) {
      const list = byDate.get(rec.trade.trade_date) ?? [];
      list.push(rec);
      byDate.set(rec.trade.trade_date, list);
    }

    const daysInMonth = new Date(year, month, 0).getDate();
    const weeks: CalendarWeekRow[] = [];
    let currentDays: CalendarDayCell[] = Array.from({ length: 5 }, (_, i) =>
      this.emptyDay(`pad-start-${i}`),
    );
    let hasDayInRow = false;

    for (let day = 1; day <= daysInMonth; day++) {
      const dow = new Date(year, month - 1, day).getDay(); // 0=Sun, 1=Mon .. 5=Fri, 6=Sat
      if (dow === 0 || dow === 6) continue;

      const col = dow - 1;
      if (col === 0 && hasDayInRow) {
        weeks.push(this.finalizeWeek(weeks.length + 1, currentDays));
        currentDays = Array.from({ length: 5 }, (_, i) => this.emptyDay(`pad-${day}-${i}`));
        hasDayInRow = false;
      }

      const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dayRecords = byDate.get(iso) ?? [];
      const dayNet =
        Math.round(dayRecords.reduce((sum, r) => sum + r.trade.effective_points, 0) * 100) / 100;

      currentDays[col] = {
        key: iso,
        dayNum: day,
        records: dayRecords,
        dayNet,
        dayNetText: dayRecords.length ? this.formatSigned(dayNet) : '',
        tone: dayRecords.length === 0 ? 'idle' : dayNet >= 0 ? 'win' : 'loss',
      };
      hasDayInRow = true;
    }

    if (hasDayInRow) {
      weeks.push(this.finalizeWeek(weeks.length + 1, currentDays));
    }

    return weeks;
  });

  private finalizeWeek(index: number, days: CalendarDayCell[]): CalendarWeekRow {
    let tradeCount = 0;
    let weekNet = 0;
    for (const d of days) {
      tradeCount += d.records.length;
      weekNet += d.dayNet;
    }
    weekNet = Math.round(weekNet * 100) / 100;

    return {
      label: `W${index}`,
      days,
      tradeCount,
      weekNet,
      weekNetText: tradeCount > 0 ? this.formatSigned(weekNet) : '—',
      tone: tradeCount === 0 ? 'idle' : weekNet >= 0 ? 'win' : 'loss',
    };
  }

  private emptyDay(key: string): CalendarDayCell {
    return { key, dayNum: null, records: [], dayNet: 0, dayNetText: '', tone: 'empty' };
  }

  private toDisplay(trade: Trade, serial: number): DisplayRecord {
    const riskR = Math.round(Math.abs(trade.entry_price - trade.stoploss) * 100) / 100;
    return {
      serial,
      trade,
      shortInst: SHORT_INST_MAP[trade.instrument],
      pointsText: this.formatSigned(trade.effective_points),
      riskR,
    };
  }

  private formatSigned(val: number): string {
    return `${val > 0 ? '+' : ''}${val}`;
  }
}
