import {
  afterNextRender,
  Component,
  computed,
  ElementRef,
  inject,
  viewChildren,
} from '@angular/core';
import { TradeFieldName } from '../../core/models/trade.model';
import { AgentStateService } from '../../core/services/agent-state.service';

interface BubbleSpec {
  field: TradeFieldName;
  label: string;
  compactLabel: string;
  isAuto?: boolean;
}

type BubbleTier = 'active' | 'filled' | 'unfilled' | 'review' | 'sl-alert' | 'submitting';
type BubbleWidthClass = 'circle' | 'pill-md' | 'pill-lg';

export interface ConstellationNode {
  field: TradeFieldName;
  label: string;
  displayValue: string;
  isAuto: boolean;
  isFilled: boolean;
  isUpdated: boolean;
  tier: BubbleTier;
  widthClass: BubbleWidthClass;
  tone: 'neutral' | 'win' | 'loss' | 'amber';
  x: number;
  y: number;
  scale: number;
  zIndex: number;
  delayMs: number;
  floatDurationSec: number;
  floatDelaySec: number;
}

const BUBBLE_SPECS: ReadonlyArray<BubbleSpec> = [
  { field: 'trade_date', label: 'Date', compactLabel: 'Date' },
  { field: 'instrument', label: 'Instrument', compactLabel: 'Inst' },
  { field: 'direction', label: 'Direction', compactLabel: 'Side' },
  { field: 'entry_price', label: 'Entry', compactLabel: 'Entry' },
  { field: 'stoploss', label: 'Stoploss', compactLabel: 'SL' },
  { field: 'exit_price', label: 'Exit', compactLabel: 'Exit' },
  { field: 'reached_1_to_2', label: '1:2 Reached', compactLabel: '1:2' },
  { field: 'effective_points', label: 'Points', compactLabel: 'Pts', isAuto: true },
  { field: 'outcome', label: 'Outcome', compactLabel: 'Result', isAuto: true },
];

/** Tight Apple Watch honeycomb slots hugging the active center bubble (~20-28px gaps) */
const CLUSTER_SLOTS: ReadonlyArray<[number, number]> = [
  [-58, -124],
  [58, -124],
  [-136, -52],
  [136, -52],
  [-136, 52],
  [136, 52],
  [-58, 124],
  [58, 124],
];

/** Compact 3x3 floating glass cluster when all fields are filled */
const REVIEW_CLUSTER_POSITIONS: ReadonlyArray<[number, number]> = [
  [-166, -100],
  [0, -100],
  [166, -100],
  [-174, 0],
  [0, 0],
  [174, 0],
  [-166, 100],
  [0, 100],
  [166, 100],
];

@Component({
  selector: 'app-live-trade-feed',
  standalone: true,
  templateUrl: './live-trade-feed.component.html',
  styleUrl: './live-trade-feed.component.scss',
})
export class LiveTradeFeedComponent {
  readonly state = inject(AgentStateService);

  private readonly lensImages = viewChildren<ElementRef<SVGFEImageElement>>('lensMapImg');

  constructor() {
    afterNextRender(() => {
      const dataUrl = this.buildConvexLensNormalMap(128);
      if (!dataUrl) return;
      for (const ref of this.lensImages()) {
        ref.nativeElement.setAttribute('href', dataUrl);
      }
    });
  }

  readonly auraTone = computed<'cyan' | 'amber' | 'win' | 'loss'>(() => {
    if (this.state.pendingSlCheck() || this.state.isInterruptCorrection()) {
      return 'amber';
    }
    const outcome = this.state.draft().outcome;
    if (outcome === 'WIN') return 'win';
    if (outcome === 'LOSS') return 'loss';
    return 'cyan';
  });

  readonly nodes = computed<ConstellationNode[]>(() => {
    const draft = this.state.draft();
    const activeField = this.state.activeField();
    const isReviewing = this.state.isReviewing();
    const isSubmitting = this.state.isSubmitting();
    const isCorrecting = this.state.isInterruptCorrection();
    const pendingSl = this.state.pendingSlCheck();
    const pendingDate = this.state.pendingDateMonthDay();

    const inReviewCluster =
      !isSubmitting &&
      !pendingSl &&
      (isReviewing || (this.state.missingCount() === 0 && activeField === null));

    // Measure active center bubble extra horizontal radius so side pills never touch it
    const activeDisplay = activeField
      ? this.formatDisplayValue(activeField, draft[activeField], pendingDate?.label ?? null)
      : '—';
    const activeFilled = activeField
      ? draft[activeField] !== null && draft[activeField] !== ''
      : false;
    const activeWidthClass = this.resolveWidthClass(activeDisplay, activeFilled, true);
    const centerExtraHalfW =
      activeWidthClass === 'pill-lg' ? 30 : activeWidthClass === 'pill-md' ? 16 : 0;

    let slotCursor = 0;

    return BUBBLE_SPECS.map((spec, index): ConstellationNode => {
      const rawVal = draft[spec.field];
      const isFilled = rawVal !== null && rawVal !== '';
      const isUpdated = this.state.isUpdated(spec.field);
      const isActive = spec.field === activeField;

      const displayValue = this.formatDisplayValue(spec.field, rawVal, pendingDate?.label ?? null);
      const widthClass = this.resolveWidthClass(displayValue, isFilled, isActive);
      const tone = this.resolveTone(
        spec.field,
        rawVal,
        pendingSl !== null,
        isCorrecting && isActive,
      );

      const floatDurationSec = 4.6 + (index % 4) * 0.55;
      const floatDelaySec = -(index * 0.65);

      // 1. Dissolve inward toward bottom-right docked orb on save
      if (isSubmitting) {
        return {
          field: spec.field,
          label: spec.label,
          displayValue,
          isAuto: Boolean(spec.isAuto),
          isFilled,
          isUpdated,
          tier: 'submitting',
          widthClass,
          tone,
          x: 240,
          y: 210,
          scale: 0.2,
          zIndex: 5,
          delayMs: index * 24,
          floatDurationSec,
          floatDelaySec,
        };
      }

      // 2. >200-pt SL guardrail: pair Entry & Stoploss side-by-side at center
      if (pendingSl) {
        if (spec.field === 'entry_price' || spec.field === 'stoploss') {
          return {
            field: spec.field,
            label: spec.label,
            displayValue,
            isAuto: false,
            isFilled,
            isUpdated,
            tier: 'sl-alert',
            widthClass: widthClass === 'circle' ? 'pill-md' : widthClass,
            tone: 'amber',
            x: spec.field === 'entry_price' ? -96 : 96,
            y: -4,
            scale: 1,
            zIndex: 26,
            delayMs: 0,
            floatDurationSec,
            floatDelaySec,
          };
        }

        const [sx, sy] = CLUSTER_SLOTS[slotCursor % CLUSTER_SLOTS.length];
        slotCursor++;
        const signX = Math.sign(sx) || 1;
        const ownExtra = this.extraHalfWidth(widthClass);
        const x = Math.abs(sy) < 90 ? sx + signX * (64 + ownExtra) : sx + signX * (22 + ownExtra);
        return {
          field: spec.field,
          label: spec.compactLabel,
          displayValue,
          isAuto: Boolean(spec.isAuto),
          isFilled,
          isUpdated,
          tier: isFilled ? 'filled' : 'unfilled',
          widthClass,
          tone,
          x: Math.round(x),
          y: Math.round(sy * 1.12),
          scale: isFilled ? 0.94 : 0.86,
          zIndex: isFilled ? 10 : 5,
          delayMs: 0,
          floatDurationSec,
          floatDelaySec,
        };
      }

      // 3. All fields filled -> compact 3x3 floating glass cluster
      if (inReviewCluster) {
        const [gx, gy] = REVIEW_CLUSTER_POSITIONS[index];
        return {
          field: spec.field,
          label: spec.label,
          displayValue,
          isAuto: Boolean(spec.isAuto),
          isFilled,
          isUpdated,
          tier: 'review',
          widthClass: widthClass === 'circle' ? 'pill-md' : widthClass,
          tone,
          x: gx,
          y: gy,
          scale: 1,
          zIndex: isUpdated ? 18 : 12,
          delayMs: index * 18,
          floatDurationSec,
          floatDelaySec,
        };
      }

      // 4. Active field dead-center
      if (isActive) {
        return {
          field: spec.field,
          label: spec.label,
          displayValue,
          isAuto: Boolean(spec.isAuto),
          isFilled,
          isUpdated,
          tier: 'active',
          widthClass,
          tone,
          x: 0,
          y: 0,
          scale: 1,
          zIndex: 30,
          delayMs: 0,
          floatDurationSec: 5.2,
          floatDelaySec: 0,
        };
      }

      // 5. Tight Apple Watch satellite cluster around center
      const [sx, sy] = CLUSTER_SLOTS[slotCursor % CLUSTER_SLOTS.length];
      slotCursor++;
      const signX = Math.sign(sx) || 1;
      const ownExtra = this.extraHalfWidth(widthClass);

      // Push gently outward only when center or satellite stretches into a pill
      const isSideWing = Math.abs(sy) < 90;
      const adjustedX = isSideWing
        ? sx + signX * (centerExtraHalfW * 0.85 + ownExtra)
        : sx + signX * (ownExtra > 0 ? ownExtra + 10 : 0);

      const adjustedY = !isSideWing && ownExtra > 0 ? sy + Math.sign(sy) * 6 : sy;

      return {
        field: spec.field,
        label: isFilled ? spec.label : spec.compactLabel,
        displayValue,
        isAuto: Boolean(spec.isAuto),
        isFilled,
        isUpdated,
        tier: isFilled ? 'filled' : 'unfilled',
        widthClass,
        tone,
        x: Math.round(adjustedX),
        y: Math.round(adjustedY),
        scale: isFilled ? 1 : 0.9,
        zIndex: isFilled ? 14 : 6,
        delayMs: 0,
        floatDurationSec,
        floatDelaySec,
      };
    });
  });

  private extraHalfWidth(widthClass: BubbleWidthClass): number {
    if (widthClass === 'pill-lg') return 32;
    if (widthClass === 'pill-md') return 16;
    return 0;
  }

  private formatDisplayValue(
    field: TradeFieldName,
    raw: unknown,
    pendingDateLabel: string | null,
  ): string {
    if (field === 'trade_date' && (raw === null || raw === '') && pendingDateLabel) {
      return `${pendingDateLabel} ?`;
    }
    if (raw === null || raw === undefined || raw === '') {
      return '—';
    }
    if (typeof raw === 'boolean') {
      return raw ? 'Yes' : 'No';
    }
    if (field === 'effective_points' && typeof raw === 'number') {
      return `${raw > 0 ? '+' : ''}${raw}`;
    }
    return String(raw);
  }

  private resolveWidthClass(
    displayValue: string,
    isFilled: boolean,
    isActive: boolean,
  ): BubbleWidthClass {
    if (!isFilled && displayValue === '—') {
      return 'circle';
    }
    const len = displayValue.length;
    if (len >= 7) return 'pill-lg';
    if (len >= 5 || (isActive && len >= 5)) return 'pill-md';
    return 'circle';
  }

  private resolveTone(
    field: TradeFieldName,
    raw: unknown,
    hasPendingSl: boolean,
    isAmberCorrection: boolean,
  ): 'neutral' | 'win' | 'loss' | 'amber' {
    if (isAmberCorrection) return 'amber';
    if (hasPendingSl && (field === 'entry_price' || field === 'stoploss')) {
      return 'amber';
    }
    if (field === 'effective_points' && typeof raw === 'number') {
      return raw > 0 ? 'win' : 'loss';
    }
    if (field === 'outcome') {
      if (raw === 'WIN') return 'win';
      if (raw === 'LOSS') return 'loss';
    }
    return 'neutral';
  }

  /**
   * Generates a 128x128 optical convex lens normal map:
   * - Center stays clear with gentle magnification
   * - Outer 42% curved meniscus bends background contours strongly around the glass rim
   */
  private buildConvexLensNormalMap(size: number): string {
    if (typeof document === 'undefined') return '';
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    const img = ctx.createImageData(size, size);
    const data = img.data;
    const half = (size - 1) / 2;

    for (let y = 0; y < size; y++) {
      const ny = (y - half) / half;
      for (let x = 0; x < size; x++) {
        const nx = (x - half) / half;
        const r = Math.hypot(nx, ny);
        const idx = (y * size + x) * 4;

        if (r >= 1 || r < 1e-4) {
          data[idx] = 128;
          data[idx + 1] = 128;
          data[idx + 2] = 128;
          data[idx + 3] = 255;
          continue;
        }

        // Smooth refractive lens curve: gentle center magnification + strong curved rim bend
        const rimFactor = r > 0.56 ? Math.pow((r - 0.56) / 0.44, 1.55) : 0;
        const magnitude = 0.14 * r + 0.86 * rimFactor;
        const ux = nx / r;
        const uy = ny / r;

        data[idx] = Math.max(0, Math.min(255, Math.round(128 - ux * magnitude * 124)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(128 - uy * magnitude * 124)));
        data[idx + 2] = 128;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);
    return canvas.toDataURL('image/png');
  }
}
