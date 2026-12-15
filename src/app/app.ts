import { Component, computed, signal, HostListener, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AppOrbComponent } from './apporb/apporb';
import { OrbSectorId, OrbActivityState } from './apporb/orbmodel';
import { AgentStateService } from './core/services/agent-state.service';
import { VoiceService } from './core/services/voice.service';

export interface DraftTrade {
  trade_date: string | null;
  instrument: 'GER40' | 'US30' | null;
  direction: 'LONG' | 'SHORT' | null;
  entry_price: number | null;
  stoploss: number | null;
  exit_price: number | null;
  is_reentry: boolean | null;
  reentry_price: number | null;
  reentry_stoploss: number | null;
  reentry_exit: number | null;
  reached_1_to_2: boolean | null;
  effective_points: number | null;
  outcome: 'WIN' | 'LOSS' | 'BE' | null;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [AppOrbComponent, FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  readonly state = inject(AgentStateService);
  readonly voice = inject(VoiceService);
  activeSector = signal<OrbSectorId>('idle');
  agentPrompt = signal<string>('');
  commandText = signal<string>('');
  updatedFields = signal<string[]>([]);

  draft = signal<DraftTrade>({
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
  });

  missingCount = computed(() => {
    const d = this.draft();
    const requiredKeys: Array<keyof DraftTrade> = [
      'trade_date',
      'instrument',
      'direction',
      'entry_price',
      'stoploss',
      'exit_price',
      'is_reentry',
      'reached_1_to_2',
      'effective_points',
      'outcome',
    ];
    let missing = requiredKeys.filter((k) => d[k] === null || d[k] === '').length;
    if (d.is_reentry) {
      if (d.reentry_price === null) missing++;
      if (d.reentry_stoploss === null) missing++;
      if (d.reentry_exit === null) missing++;
    }
    return missing;
  });

  setSector(sector: OrbSectorId): void {
    this.activeSector.set(sector);
    if (sector === 'logger' && !this.agentPrompt()) {
      this.agentPrompt.set('Which instrument (GER40 or US30), direction, and trade date?');
    }
  }

  isUpdated(field: keyof DraftTrade): boolean {
    return this.updatedFields().includes(field);
  }

  submitCommand(): void {
    const text = this.commandText().trim();
    if (!text) return;

    const lower = text.toLowerCase();
    if (lower.includes('fetch') || lower.includes('record') || lower.includes('show trade')) {
      this.activeSector.set('fetcher');
    } else if (
      lower.includes('analytics') ||
      lower.includes('equity') ||
      lower.includes('expectancy')
    ) {
      this.activeSector.set('analytics');
    } else {
      this.activeSector.set('logger');
      const changed: string[] = [];
      this.draft.update((prev) => {
        const next = { ...prev };
        if (lower.includes('ger40')) {
          next.instrument = 'GER40';
          changed.push('instrument');
        }
        if (lower.includes('us30')) {
          next.instrument = 'US30';
          changed.push('instrument');
        }
        if (lower.includes('short')) {
          next.direction = 'SHORT';
          changed.push('direction');
        }
        if (lower.includes('long')) {
          next.direction = 'LONG';
          changed.push('direction');
        }
        return next;
      });
      this.updatedFields.set(changed);
      this.agentPrompt.set(
        `Staged from "${text}" — provide remaining entry, SL, exit, and outcome.`,
      );
    }

    this.commandText.set('');
  }

  confirmSave(): void {
    if (this.missingCount() > 0) return;
    this.agentPrompt.set('Trade staged and ready for Flask POST /api/trades.');
  }

  orbState = signal<OrbActivityState>('idle');

  setOrbState(state: OrbActivityState): void {
    this.orbState.set(state);
  }

  @HostListener('window:keydown.space', ['$event'])
  onSpaceInterrupt(event: Event): void {
    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') {
      return;
    }
    event.preventDefault();
    target?.blur();
    this.state.interruptWithSpace();
  }

  @HostListener('window:keydown.escape')
  onEscapeClose(): void {
    if (this.state.pendingSearchQuery()) {
      this.state.dismissGoogleSearch();
      return;
    }
    if (this.state.activeSector() !== 'idle') {
      this.state.stopCurrentAction();
      this.state.setSector('idle');
    }
  }
}
