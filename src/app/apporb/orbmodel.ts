import * as THREE from 'three';

export type OrbSectorId = 'idle' | 'logger' | 'fetcher' | 'analytics';
export type OrbActivityState = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface SectorMeta {
  id: OrbSectorId;
  label: string;
  colorHex: number;
  cssAccent: string;
}

export interface SectorLayout {
  id: OrbSectorId;
  label: string;
  colorHex: number;
  cssAccent: string;
  center: THREE.Vector3;
  centroid: THREE.Vector3;
  bias: number;
  targetShare: number;
  sharePercent: number;
  currentExtrude: number;
}

export const SECTOR_METADATA: SectorMeta[] = [
  { id: 'logger', label: 'LOG', colorHex: 0x00dcff, cssAccent: '#00dcff' },
  { id: 'fetcher', label: 'FETCH', colorHex: 0xb85cff, cssAccent: '#b85cff' },
  { id: 'analytics', label: 'STATS', colorHex: 0x00f59b, cssAccent: '#00f59b' },
  { id: 'idle', label: 'IDLE', colorHex: 0xffa834, cssAccent: '#ffa834' },
];

const MIN_SECTOR_SHARE = 0.17;
const MAX_SECTOR_SHARE = 0.35;

/**
 * Generates 4 non-equal shares summing to 1.0, strictly clamped to [MIN, MAX]
 * so no functionality ever shrinks to an unreadable area.
 */
export function generateDynamicShares(
  customWeights?: Partial<Record<OrbSectorId, number>>,
): number[] {
  const count = SECTOR_METADATA.length;
  const raw = SECTOR_METADATA.map((m) => {
    const provided = customWeights?.[m.id];
    if (typeof provided === 'number' && provided > 0) {
      return provided;
    }
    return 0.25 + Math.random() * 0.95;
  });

  const pool = 1 - count * MIN_SECTOR_SHARE;
  const maxExtra = MAX_SECTOR_SHARE - MIN_SECTOR_SHARE;
  const extras = new Array<number>(count).fill(0);
  const locked = new Array<boolean>(count).fill(false);

  let remainingPool = pool;
  for (let pass = 0; pass < count; pass++) {
    let activeWeightSum = 0;
    for (let i = 0; i < count; i++) {
      if (!locked[i]) activeWeightSum += raw[i];
    }
    if (activeWeightSum <= 0 || remainingPool <= 1e-6) break;

    let anyCapped = false;
    for (let i = 0; i < count; i++) {
      if (locked[i]) continue;
      const candidate = (raw[i] / activeWeightSum) * remainingPool;
      if (candidate > maxExtra) {
        extras[i] = maxExtra;
        locked[i] = true;
        remainingPool -= maxExtra;
        anyCapped = true;
      } else {
        extras[i] = candidate;
      }
    }
    if (!anyCapped) break;
  }

  return extras.map((e) => MIN_SECTOR_SHARE + e);
}

/**
 * Builds 4 well-spaced organic territories covering 100% of the unit sphere,
 * calibrated via a Fibonacci sample lattice so actual surface areas match targetShares.
 */
export function buildDynamicSectorLayouts(
  customWeights?: Partial<Record<OrbSectorId, number>>,
): SectorLayout[] {
  const targetShares = generateDynamicShares(customWeights);

  // Regular tetrahedron vertices maximize minimum separation between all 4 zones
  const baseTetra = [
    new THREE.Vector3(1, 1, 1).normalize(),
    new THREE.Vector3(-1, -1, 1).normalize(),
    new THREE.Vector3(-1, 1, -1).normalize(),
    new THREE.Vector3(1, -1, -1).normalize(),
  ];

  // Apply a random orientation + slight organic jitter on each load
  const randomSpin = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
      Math.random() * Math.PI * 2,
    ),
  );

  const centers = baseTetra.map((v) =>
    v
      .clone()
      .applyQuaternion(randomSpin)
      .add(
        new THREE.Vector3(
          (Math.random() - 0.5) * 0.22,
          (Math.random() - 0.5) * 0.22,
          (Math.random() - 0.5) * 0.22,
        ),
      )
      .normalize(),
  );

  // Uniform 2,000-point Fibonacci sphere for fast area calibration
  const sampleCount = 2000;
  const samples: THREE.Vector3[] = [];
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < sampleCount; i++) {
    const y = 1 - (i / (sampleCount - 1)) * 2;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = goldenAngle * i;
    samples.push(new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r));
  }

  const biases = [0, 0, 0, 0];
  const counts = [0, 0, 0, 0];

  for (let iter = 0; iter < 36; iter++) {
    counts.fill(0);
    for (let i = 0; i < sampleCount; i++) {
      const p = samples[i];
      let bestIdx = 0;
      let bestScore = -10;
      for (let k = 0; k < 4; k++) {
        const s = p.dot(centers[k]) + biases[k];
        if (s > bestScore) {
          bestScore = s;
          bestIdx = k;
        }
      }
      counts[bestIdx]++;
    }

    for (let k = 0; k < 4; k++) {
      const actual = counts[k] / sampleCount;
      biases[k] += (targetShares[k] - actual) * 0.55;
    }

    const meanBias = (biases[0] + biases[1] + biases[2] + biases[3]) / 4;
    for (let k = 0; k < 4; k++) {
      biases[k] -= meanBias;
    }
  }

  // Final pass to compute exact realized area % and true visual centroids
  counts.fill(0);
  const centroidSums = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3(),
  ];

  for (let i = 0; i < sampleCount; i++) {
    const p = samples[i];
    let bestIdx = 0;
    let bestScore = -10;
    for (let k = 0; k < 4; k++) {
      const s = p.dot(centers[k]) + biases[k];
      if (s > bestScore) {
        bestScore = s;
        bestIdx = k;
      }
    }
    counts[bestIdx]++;
    centroidSums[bestIdx].add(p);
  }

  // Round percentages so they always display cleanly and sum to 100
  const rawPercents = counts.map((c) => (c / sampleCount) * 100);
  const rounded = rawPercents.map((p) => Math.round(p));
  const diff = 100 - rounded.reduce((a, b) => a + b, 0);
  if (diff !== 0) {
    const maxIdx = rounded.indexOf(Math.max(...rounded));
    rounded[maxIdx] += diff;
  }

  return SECTOR_METADATA.map((meta, idx) => ({
    id: meta.id,
    label: meta.label,
    colorHex: meta.colorHex,
    cssAccent: meta.cssAccent,
    center: centers[idx],
    centroid:
      centroidSums[idx].lengthSq() > 0
        ? centroidSums[idx].clone().normalize()
        : centers[idx].clone(),
    bias: biases[idx],
    targetShare: targetShares[idx],
    sharePercent: rounded[idx],
    currentExtrude: 0,
  }));
}
