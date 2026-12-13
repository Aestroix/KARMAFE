import {
  AfterViewInit,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  Output,
  SimpleChanges,
  ViewChild,
} from '@angular/core';
import * as THREE from 'three';
import { DEFAULT_ORB_SECTORS, OrbSectorId, SectorNode } from '../models/orbmodel';

@Component({
  selector: 'app-orb',
  standalone: true,
  templateUrl: './orb.component.html',
  styleUrl: './orb.component.scss',
})
export class OrbComponent implements AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('orbCanvas', { static: true })
  private canvasRef!: ElementRef<HTMLCanvasElement>;

  @Input() activeSector: OrbSectorId = 'idle';
  @Output() sectorSelected = new EventEmitter<OrbSectorId>();

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private orbRoot = new THREE.Group();
  private sectors: SectorNode[] = [];
  private targetQuaternion = new THREE.Quaternion();
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly sphereRadius = 1.45;
  private readonly activeExtrudeOffset = 0.14;

  constructor(private ngZone: NgZone) {}

  ngAfterViewInit(): void {
    this.initScene();
    this.createCoreSphere();
    this.createSurfaceSectors();
    this.alignToSector(this.activeSector, true);
    this.observeResize();

    this.ngZone.runOutsideAngular(() => {
      this.animate();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['activeSector'] && this.sectors.length > 0) {
      this.alignToSector(this.activeSector, false);
    }
  }

  ngOnDestroy(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
    }
    this.resizeObserver?.disconnect();

    this.scene?.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });

    this.renderer?.dispose();
  }

  private initScene(): void {
    const canvas = this.canvasRef.nativeElement;
    const width = canvas.clientWidth || 400;
    const height = canvas.clientHeight || 400;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height, false);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 100);
    this.camera.position.set(0, 0, 5.2);

    const ambient = new THREE.AmbientLight(0xdbeafe, 0.65);
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.8);
    keyLight.position.set(3, 4, 5);
    const rimLight = new THREE.DirectionalLight(0x60a5fa, 1.1);
    rimLight.position.set(-4, -2, -3);

    this.scene.add(ambient, keyLight, rimLight, this.orbRoot);
  }

  private createCoreSphere(): void {
    const coreGeo = new THREE.SphereGeometry(this.sphereRadius, 64, 64);
    const coreMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b0d13,
      roughness: 0.22,
      metalness: 0.15,
      clearcoat: 0.85,
      clearcoatRoughness: 0.18,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    this.orbRoot.add(coreMesh);

    const wireGeo = new THREE.WireframeGeometry(
      new THREE.SphereGeometry(this.sphereRadius + 0.004, 16, 12),
    );
    const wireMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.05,
    });
    this.orbRoot.add(new THREE.LineSegments(wireGeo, wireMat));
  }

  private createSurfaceSectors(): void {
    const upAxis = new THREE.Vector3(0, 1, 0);

    for (const cfg of DEFAULT_ORB_SECTORS) {
      const normal = cfg.normal.clone().normalize();
      const isInitialActive = cfg.id === this.activeSector;

      const sectorGroup = new THREE.Group();
      sectorGroup.position.copy(normal).multiplyScalar(this.sphereRadius);
      sectorGroup.quaternion.setFromUnitVectors(upAxis, normal);

      const capGeo = new THREE.CylinderGeometry(0.42, 0.48, 0.05, 36, 1, false);
      const capMat = new THREE.MeshPhysicalMaterial({
        color: 0x161b26,
        emissive: cfg.accentHex,
        emissiveIntensity: isInitialActive ? 0.38 : 0.04,
        roughness: 0.2,
        metalness: 0.2,
        clearcoat: 1.0,
      });
      const capMesh = new THREE.Mesh(capGeo, capMat);
      capMesh.position.y = 0.02;
      capMesh.userData['sectorId'] = cfg.id;

      const rimGeo = new THREE.TorusGeometry(0.44, 0.016, 12, 40);
      rimGeo.rotateX(Math.PI / 2);
      const rimMat = new THREE.MeshStandardMaterial({
        color: cfg.accentHex,
        emissive: cfg.accentHex,
        emissiveIntensity: isInitialActive ? 1.35 : 0.25,
        roughness: 0.3,
      });
      const rimMesh = new THREE.Mesh(rimGeo, rimMat);
      rimMesh.position.y = 0.045;
      rimMesh.userData['sectorId'] = cfg.id;

      sectorGroup.add(capMesh, rimMesh);
      this.orbRoot.add(sectorGroup);

      this.sectors.push({
        id: cfg.id,
        label: cfg.label,
        baseNormal: normal,
        group: sectorGroup,
        capMesh,
        rimMesh,
        currentExtrude: isInitialActive ? this.activeExtrudeOffset : 0,
      });
    }
  }

  private alignToSector(sectorId: OrbSectorId, instant: boolean): void {
    const targetSector = this.sectors.find((s) => s.id === sectorId) ?? this.sectors[0];
    if (!targetSector) return;

    const front = new THREE.Vector3(0, 0, 1);
    this.targetQuaternion.setFromUnitVectors(targetSector.baseNormal, front);

    if (instant) {
      this.orbRoot.quaternion.copy(this.targetQuaternion);
    }

    for (const sec of this.sectors) {
      const cfg = DEFAULT_ORB_SECTORS.find((c) => c.id === sec.id);
      const accent = cfg?.accentHex ?? 0x7c8aa6;
      const isSelected = sec.id === targetSector.id;

      const capMat = sec.capMesh.material as THREE.MeshPhysicalMaterial;
      const rimMat = sec.rimMesh.material as THREE.MeshStandardMaterial;

      capMat.emissive.setHex(accent);
      capMat.emissiveIntensity = isSelected ? 0.38 : 0.04;
      rimMat.emissiveIntensity = isSelected ? 1.35 : 0.25;
    }
  }

  private observeResize(): void {
    const canvas = this.canvasRef.nativeElement;
    if (typeof ResizeObserver === 'undefined') return;

    this.resizeObserver = new ResizeObserver(() => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height || !this.renderer || !this.camera) return;

      this.camera.aspect = width / height;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(width, height, false);
    });

    this.resizeObserver.observe(canvas);
  }

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);

    this.orbRoot.quaternion.slerp(this.targetQuaternion, 0.08);

    for (const sec of this.sectors) {
      const desiredExtrude = sec.id === this.activeSector ? this.activeExtrudeOffset : 0;
      sec.currentExtrude += (desiredExtrude - sec.currentExtrude) * 0.1;

      const radialDistance = this.sphereRadius + sec.currentExtrude;
      sec.group.position.copy(sec.baseNormal).multiplyScalar(radialDistance);
    }

    this.renderer.render(this.scene, this.camera);
  };
}
