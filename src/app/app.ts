import { Component, effect, ElementRef, HostListener, inject, viewChild } from '@angular/core';
import { AppOrbComponent } from './apporb/apporb';
import { AgentStateService } from './core/services/agent-state.service';
import { VoiceService } from './core/services/voice.service';
import { LiveTradeFeedComponent } from './features/staging/live-trade-feed.component';
import { RecordInspectorComponent } from './features/inspector/record-inspector.component';
import { AnalyticsCanvasComponent } from './features/analytics/analytics-canvas.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    AppOrbComponent,
    LiveTradeFeedComponent,
    RecordInspectorComponent,
    AnalyticsCanvasComponent,
  ],
  templateUrl: './app.html',
  styleUrl: './app.scss',
})
export class App {
  readonly state = inject(AgentStateService);
  readonly voice = inject(VoiceService);

  private readonly ribbonEl = viewChild<ElementRef<HTMLElement>>('ribbonEl');
  private ribbonAutoScroll = true;

  constructor() {
    effect(() => {
      const count = this.state.taskLog().length;
      if (count === 0) {
        this.ribbonAutoScroll = true;
        return;
      }

      const el = this.ribbonEl()?.nativeElement;
      if (!el || !this.ribbonAutoScroll) return;

      queueMicrotask(() => {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      });
    });
  }

  onRibbonScroll(el: HTMLElement): void {
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    this.ribbonAutoScroll = distanceFromBottom < 24;
  }

  @HostListener('window:keydown', ['$event'])
  onSpaceInterrupt(event: KeyboardEvent): void {
    if (event.code !== 'Space' && event.key !== ' ') return;
    if (event.repeat) return;

    const target = event.target as HTMLElement | null;
    if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    target?.blur();
    this.state.interruptWithSpace();
  }

  @HostListener('window:keydown.escape')
  onEscapeClose(): void {
    if (this.state.pendingSearchQuery()) {
      this.state.dismissGoogleSearch();
      return;
    }
    if (this.state.activeSector() === 'fetcher' && this.state.isFetcherFocused()) {
      this.state.unfocusRecord();
      return;
    }
    if (this.state.activeSector() === 'analytics' && this.state.analyticsGraphExpanded()) {
      this.state.setAnalyticsGraphExpanded(false);
      return;
    }
    if (this.state.activeSector() !== 'idle') {
      this.state.stopCurrentAction();
      this.state.setSector('idle');
    }
  }
}
