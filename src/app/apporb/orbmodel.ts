import * as THREE from 'three';

export type OrbSectorId = 'idle' | 'logger' | 'fetcher' | 'analytics';

export interface SectorConfig {
  id: OrbSectorId;
  label: string;
  normal: THREE.Vector3;
  accentHex: number;
}

export interface SectorNode {
  id: OrbSectorId;
  label: string;
  baseNormal: THREE.Vector3;
  group: THREE.Group;
  capMesh: THREE.Mesh;
  rimMesh: THREE.Mesh;
  currentExtrude: number;
}

export const DEFAULT_ORB_SECTORS: SectorConfig[] = [
  {
    id: 'logger',
    label: 'Log',
    normal: new THREE.Vector3(0, 0, 1).normalize(),
    accentHex: 0x38bdf8,
  },
  {
    id: 'fetcher',
    label: 'Fetch',
    normal: new THREE.Vector3(1, 0.2, 0).normalize(),
    accentHex: 0xa78bfa,
  },
  {
    id: 'analytics',
    label: 'Analytics',
    normal: new THREE.Vector3(-1, 0.2, 0).normalize(),
    accentHex: 0x34d399,
  },
  {
    id: 'idle',
    label: 'Idle / Edit',
    normal: new THREE.Vector3(0, 0.85, -0.52).normalize(),
    accentHex: 0x7c8aa6,
  },
];
