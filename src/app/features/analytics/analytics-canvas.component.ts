import { Component, computed, inject } from '@angular/core';
import { AnalyticsTileId, computeTradeR, Instrument, Trade } from '../../core/models/trade.model';
import { AgentStateService } from '../../core/services/agent-state.service';

export interface SessionDial {
  instrument: Instrument;
  short: 'N50' | 'G40' | 'U30';
  session: 'IST' | 'EU' | 'NY';
  avgPerSession: number; // strictly whole integer
  activeDays: number;
  ringOffset: number; // SVG stroke-dashoffset on C=100.53
}

export interface SpineTick {
  label: string;
  pct: number; // 0 = top (newest), 100 = bottom (oldest)
  major?: boolean;
  edge?: boolean;
}

export interface ChronoSpineModel {
  frameLabel: string;
  ticks: SpineTick[];
  lensTopPct: number;
  lensHeightPct: number;
  isPoint: boolean;
  positive: boolean;
}

const DAYLIGHT_ORDER: Array<{
  instrument: Instrument;
  short: 'N50' | 'G40' | 'U30';
  session: 'IST' | 'EU' | 'NY';
}> = [
  { instrument: 'NIFTY50', short: 'N50', session: 'IST' },
  { instrument: 'GER40', short: 'G40', session: 'EU' },
  { instrument: 'US30', short: 'U30', session: 'NY' },
];
const MONTHS_SHORT = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
];

@Component({
  selector: 'app-analytics-canvas',
  standalone: true,
  templateUrl: './analytics-canvas.component.html',
  styleUrl: './analytics-canvas.component.scss',
})
export class AnalyticsCanvasComponent {
  readonly state = inject(AgentStateService);

  readonly rSeries = computed(() => {
    let cum = 0;
    let peak = 0;
    return this.state.analyticsTrades().map((trade) => {
      const r = computeTradeR(trade);
      cum = this.r2(cum + r);
      peak = Math.max(peak, cum);
      return { trade, r, cumR: cum, peakR: peak };
    });
  });

  readonly metrics = computed(() => {
    const pts = this.rSeries();
    const total = pts.length;
    if (total === 0) {
      return {
        total: 0,
        wins: 0,
        losses: 0,
        winRate: 0,
        netR: 0,
        netPts: 0,
        expectancyR: 0,
        realizedRR: 0,
        rrPct: 0,
        pf: 0,
        pfText: '—',
        pfArcOffset: 157,
        pfWinShare: 50,
        maxDdR: 0,
        avgRiskPts: 0,
        hits1to2: 0,
        hit1to2Pct: 0,
        runnerAvgR: 0,
        nonRunnerAvgR: 0,
        tradingDays: 0,
      };
    }

    let wins = 0;
    let grossWinR = 0;
    let grossLossR = 0;
    let netPts = 0;
    let totalRisk = 0;
    let hits1to2 = 0;
    let runnerSumR = 0;
    let nonRunnerSumR = 0;
    let maxDd = 0;
    const daySet = new Set<string>();

    for (const p of pts) {
      daySet.add(p.trade.trade_date);
      netPts += p.trade.effective_points;
      totalRisk += Math.abs(p.trade.entry_price - p.trade.stoploss);
      if (p.r > 0) {
        wins++;
        grossWinR += p.r;
      } else {
        grossLossR += Math.abs(p.r);
      }
      if (p.trade.reached_1_to_2) {
        hits1to2++;
        runnerSumR += p.r;
      } else {
        nonRunnerSumR += p.r;
      }
      maxDd = Math.max(maxDd, p.peakR - p.cumR);
    }

    const losses = total - wins;
    const netR = this.r2(grossWinR - grossLossR);
    const avgWinR = wins > 0 ? grossWinR / wins : 0;
    const avgLossR = losses > 0 ? grossLossR / losses : 0;
    const realizedRR = avgLossR > 0 ? this.r2(avgWinR / avgLossR) : this.r2(avgWinR);
    const pf = grossLossR > 0 ? this.r2(grossWinR / grossLossR) : grossWinR > 0 ? 9.99 : 0;
    const pfWinShare =
      grossWinR + grossLossR > 0 ? Math.round((grossWinR / (grossWinR + grossLossR)) * 100) : 50;

    return {
      total,
      wins,
      losses,
      winRate: this.r1((wins / total) * 100),
      netR,
      netPts: this.r1(netPts),
      expectancyR: this.r2(netR / total),
      realizedRR,
      rrPct: Math.min(100, Math.round((realizedRR / 5) * 100)),
      pf,
      pfText: grossLossR > 0 ? pf.toFixed(2) : grossWinR > 0 ? '∞' : '0.00',
      pfArcOffset: this.r1(157 - (pfWinShare / 100) * 157),
      pfWinShare,
      maxDdR: this.r2(-maxDd),
      avgRiskPts: this.r1(totalRisk / total),
      hits1to2,
      hit1to2Pct: this.r1((hits1to2 / total) * 100),
      runnerAvgR: hits1to2 > 0 ? this.r2(runnerSumR / hits1to2) : 0,
      nonRunnerAvgR: total - hits1to2 > 0 ? this.r2(nonRunnerSumR / (total - hits1to2)) : 0,
      tradingDays: daySet.size,
    };
  });

  /** Daylight Arc Top: strictly whole-integer avg trades per active session per instrument */
  readonly sessionDials = computed<SessionDial[]>(() => {
    const windowTrades = this.state.analyticsWindowTrades();
    const C = 100.53; // 2 * PI * 16
    return DAYLIGHT_ORDER.map(({ instrument, short, session }) => {
      const sub = windowTrades.filter((t) => t.instrument === instrument);
      const activeDays = new Set(sub.map((t) => t.trade_date)).size;
      const avgPerSession = activeDays > 0 ? Math.round(sub.length / activeDays) : 0;
      const fillRatio = Math.min(1, avgPerSession / 3);
      return {
        instrument,
        short,
        session,
        avgPerSession,
        activeDays,
        ringOffset: this.r1(C * (1 - fillRatio)),
      };
    });
  });

  /** Miniature sparkline (Tile 1) + Expanded focus curve */
  readonly sparkline = computed(() => {
    const pts = this.rSeries();
    if (pts.length === 0) {
      return {
        line: '',
        area: '',
        bigLine: '',
        bigArea: '',
        bigDd: '',
        zeroY: 110,
        endX: 0,
        endY: 110,
      };
    }
    const curve = [{ cumR: 0, peakR: 0 }, ...pts.map((p) => ({ cumR: p.cumR, peakR: p.peakR }))];
    const minV = Math.min(0, ...curve.map((c) => c.cumR));
    const maxV = Math.max(0.5, ...curve.map((c) => c.peakR));
    const span = Math.max(0.5, maxV - minV);

    // Compact Tile 1 sparkline (320 x 56)
    const sx = (i: number) => this.r1(4 + (i / Math.max(1, curve.length - 1)) * 312);
    const sy = (v: number) => this.r1(6 + ((maxV - v) / span) * 44);
    const sPts = curve.map((c, i) => `${sx(i)},${sy(c.cumR)}`);
    const line = `M${sPts.join(' L')}`;
    const area = `${line} L${sx(curve.length - 1)},56 L${sx(0)},56 Z`;

    // Expanded curve (760 x 210)
    const bx = (i: number) => this.r1(12 + (i / Math.max(1, curve.length - 1)) * 736);
    const by = (v: number) => this.r1(16 + ((maxV - v) / span) * 178);
    const bCoords = curve.map((c, i) => ({ x: bx(i), y: by(c.cumR), py: by(c.peakR) }));
    const bigLine = bCoords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x},${c.y}`).join(' ');
    const last = bCoords[bCoords.length - 1];
    const zeroY = by(0);
    const bigArea = `${bigLine} L${last.x},${zeroY} L${bCoords[0].x},${zeroY} Z`;
    const ddTop = bCoords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x},${c.py}`).join(' ');
    const ddBot = [...bCoords]
      .reverse()
      .map((c) => `L${c.x},${c.y}`)
      .join(' ');

    return {
      line,
      area,
      bigLine,
      bigArea,
      bigDd: `${ddTop} ${ddBot} Z`,
      zeroY,
      endX: last.x,
      endY: last.y,
    };
  });

  /** Dynamic Adaptive Chrono-Spine (Newest at Top, Quarter-Floor Zoom) */
  readonly chronoSpine = computed<ChronoSpineModel>(() => {
    const bounds = this.state.masterDateBounds();
    const r = this.state.analyticsRange();
    const startIso = r.startDate ?? bounds.minDate;
    const endIso = r.endDate ?? bounds.maxDate;

    const sDate = new Date(`${startIso}T00:00:00`);
    const eDate = new Date(`${endIso}T23:59:59`);
    const sY = sDate.getFullYear();
    const eY = eDate.getFullYear();
    const sQ = Math.floor(sDate.getMonth() / 3);
    const eQ = Math.floor(eDate.getMonth() / 3);
    const positive = this.metrics().netR >= 0;

    let frameStart: Date;
    let frameEnd: Date;
    let frameLabel = '';
    const ticks: SpineTick[] = [];

    const posNewestTop = (d: Date, fStart: Date, fEnd: Date) => {
      const total = Math.max(1, fEnd.getTime() - fStart.getTime());
      return Math.max(0, Math.min(100, ((fEnd.getTime() - d.getTime()) / total) * 100));
    };

    const yearSpan = eY - sY + 1;

    if (sY === eY && sQ === eQ) {
      // Tier 1: Quarter floor (minimum zoom even for 1 day / 1 week / 1 month)
      const qStartM = sQ * 3;
      frameStart = new Date(sY, qStartM, 1, 0, 0, 0);
      frameEnd = new Date(sY, qStartM + 3, 0, 23, 59, 59);
      frameLabel = `Q${sQ + 1} '${String(sY).slice(2)}`;

      for (let m = qStartM + 2; m >= qStartM; m--) {
        const mid = new Date(sY, m, 15, 12, 0, 0);
        ticks.push({
          label: MONTHS_SHORT[m],
          pct: this.r1(posNewestTop(mid, frameStart, frameEnd)),
        });
      }
      // Pin focused start/end dates cleanly inside the 80px rail
      const topPct = this.r1(posNewestTop(eDate, frameStart, frameEnd));
      const botPct = this.r1(posNewestTop(sDate, frameStart, frameEnd));
      if (startIso === endIso) {
        ticks.push({ label: this.fmtDayShort(eDate), pct: topPct, edge: true });
      } else {
        ticks.push({ label: this.fmtDayShort(eDate), pct: topPct, edge: true });
        if (Math.abs(botPct - topPct) > 9) {
          ticks.push({ label: this.fmtDayShort(sDate), pct: botPct, edge: true });
        }
      }
    } else if (sY === eY) {
      // Tier 2: Full calendar year (DEC -> JAN)
      frameStart = new Date(sY, 0, 1, 0, 0, 0);
      frameEnd = new Date(sY, 11, 31, 23, 59, 59);
      frameLabel = `${sY}`;
      for (let m = 11; m >= 0; m--) {
        const mid = new Date(sY, m, 15, 12, 0, 0);
        ticks.push({
          label: MONTHS_SHORT[m],
          pct: this.r1(posNewestTop(mid, frameStart, frameEnd)),
          major: m % 3 === 0,
        });
      }
    } else if (yearSpan <= 4) {
      // Tier 3: Multi-year (<= 4 years) -> Quarters (Q4..Q1) under compact years
      frameStart = new Date(sY, 0, 1, 0, 0, 0);
      frameEnd = new Date(eY, 11, 31, 23, 59, 59);
      frameLabel = `${String(sY).slice(2)}–${String(eY).slice(2)}`;
      for (let y = eY; y >= sY; y--) {
        for (let q = 3; q >= 0; q--) {
          const mid = new Date(y, q * 3 + 1, 15, 12, 0, 0);
          const lbl = q === 3 ? `'${String(y).slice(2)}` : `Q${q + 1}`;
          ticks.push({
            label: lbl,
            pct: this.r1(posNewestTop(mid, frameStart, frameEnd)),
            major: q === 3,
          });
        }
      }
    } else if (yearSpan <= 7) {
      // Tier 4a: 5–7 years -> Half-Years (H2 / H1)
      frameStart = new Date(sY, 0, 1, 0, 0, 0);
      frameEnd = new Date(eY, 11, 31, 23, 59, 59);
      frameLabel = `${sY}–${eY}`;
      for (let y = eY; y >= sY; y--) {
        ticks.push({
          label: `'${String(y).slice(2)}`,
          pct: this.r1(posNewestTop(new Date(y, 9, 1), frameStart, frameEnd)),
          major: true,
        });
        ticks.push({
          label: 'H1',
          pct: this.r1(posNewestTop(new Date(y, 3, 1), frameStart, frameEnd)),
        });
      }
    } else {
      // Tier 4b: 8+ years -> Years only
      frameStart = new Date(sY, 0, 1, 0, 0, 0);
      frameEnd = new Date(eY, 11, 31, 23, 59, 59);
      frameLabel = `${sY}–${eY}`;
      for (let y = eY; y >= sY; y--) {
        ticks.push({
          label: `'${String(y).slice(2)}`,
          pct: this.r1(posNewestTop(new Date(y, 6, 1), frameStart, frameEnd)),
          major: true,
        });
      }
    }

    const lensTopPct = this.r1(posNewestTop(eDate, frameStart, frameEnd));
    const lensBotPct = this.r1(posNewestTop(sDate, frameStart, frameEnd));
    const rawH = Math.max(0, lensBotPct - lensTopPct);

    return {
      frameLabel,
      ticks,
      lensTopPct,
      lensHeightPct: this.r1(rawH),
      isPoint: rawH < 3.5,
      positive,
    };
  });

  /** Dynamic two-color Liquid Glass backgrounds for ratio tiles */
  tileGradient(tile: AnalyticsTileId): string {
    const m = this.metrics();
    if (tile === 'winrate') {
      const split = Math.max(12, Math.min(88, Math.round(m.winRate)));
      return `linear-gradient(125deg, rgba(24,242,158,0.19) 0%, rgba(24,242,158,0.08) ${split}%, rgba(255,86,114,0.17) 100%)`;
    }
    if (tile === 'runners') {
      const split = Math.max(12, Math.min(88, Math.round(m.hit1to2Pct)));
      return `linear-gradient(125deg, rgba(56,214,255,0.22) 0%, rgba(56,214,255,0.08) ${split}%, rgba(16,22,36,0.42) 100%)`;
    }
    if (tile === 'pf') {
      const split = Math.max(15, Math.min(85, m.pfWinShare));
      return `linear-gradient(125deg, rgba(24,242,158,0.17) 0%, rgba(24,242,158,0.06) ${split}%, rgba(255,86,114,0.16) 100%)`;
    }
    if (tile === 'rr') {
      const split = Math.max(18, Math.min(85, m.rrPct));
      return `linear-gradient(125deg, rgba(167,139,250,0.2) 0%, rgba(94,245,184,0.16) ${split}%, rgba(12,16,28,0.38) 100%)`;
    }
    return '';
  }

  isLit(tile: AnalyticsTileId): boolean {
    return this.state.analyticsSpotlight() === tile;
  }

  isDim(tile: AnalyticsTileId): boolean {
    const s = this.state.analyticsSpotlight();
    return s !== null && s !== tile;
  }

  fmtR(v: number): string {
    return `${v > 0 ? '+' : ''}${v.toFixed(2)}R`;
  }

  private fmtDayShort(d: Date): string {
    return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
  }

  private r1(n: number): number {
    return Math.round(n * 10) / 10;
  }

  private r2(n: number): number {
    return Math.round(n * 100) / 100;
  }
}
