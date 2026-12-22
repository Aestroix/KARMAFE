import { Component, computed, inject } from '@angular/core';
import { Trade } from '../../core/models/trade.model';
import { AgentStateService } from '../../core/services/agent-state.service';

export interface DisplayRecord {
  serial: number;
  trade: Trade;
  shortDate: string;
  shortInst: 'G40' | 'U30';
  pointsText: string;
  riskR: number;
}

@Component({
  selector: 'app-record-inspector',
  standalone: true,
  templateUrl: './record-inspector.component.html',
  styleUrl: './record-inspector.component.scss',
})
export class RecordInspectorComponent {
  readonly state = inject(AgentStateService);

  readonly records = computed<DisplayRecord[]>(() =>
    this.state.filteredTrades().map((trade, idx) => this.toDisplay(trade, idx + 1)),
  );

  readonly focusedRecord = computed<DisplayRecord | null>(() => {
    const serial = this.state.focusedSerial();
    if (serial === null) return null;
    return this.records()[serial - 1] ?? null;
  });

  readonly netPointsText = computed(() => {
    const pts = this.state.fetcherStats().netPoints;
    return `${pts >= 0 ? '+' : ''}${pts}`;
  });

  private toDisplay(trade: Trade, serial: number): DisplayRecord {
    const mon = (trade.date_month ?? '').slice(0, 3);
    const day = trade.date_day ?? '';
    const riskR = Math.round(Math.abs(trade.entry_price - trade.stoploss) * 100) / 100;

    return {
      serial,
      trade,
      shortDate: mon && day ? `${day} ${mon}` : trade.trade_date,
      shortInst: trade.instrument === 'GER40' ? 'G40' : 'U30',
      pointsText: `${trade.effective_points > 0 ? '+' : ''}${trade.effective_points}`,
      riskR,
    };
  }
}
