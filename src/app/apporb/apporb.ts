import {
  AfterViewInit,
  Component,
  ElementRef,
  EventEmitter,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  QueryList,
  SimpleChanges,
  ViewChild,
  ViewChildren,
} from '@angular/core';
import * as THREE from 'three';
import { buildDynamicSectorLayouts, OrbSectorId, SectorLayout } from './orbmodel';

const PARTICLE_VERTEX_SHADER = `
  attribute float aPhase;
  attribute float aSize;

  uniform float uTime;
  uniform float uRadius;
  uniform float uPixelRatio;
  uniform vec3 uCenters[4];
  uniform float uBiases[4];
  uniform vec3 uColors[4];
  uniform float uExtrudes[4];
  uniform vec3 uHoverDir;
  uniform float uHoverStrength;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec3 n = normalize(position);

    // Gentle 3D liquid warp so the 4 zones intertwine organically
    vec3 swirl = vec3(
      sin(n.y * 3.5 + uTime * 0.42) * cos(n.z * 3.0 - uTime * 0.28),
      sin(n.z * 3.5 - uTime * 0.34) * cos(n.x * 3.0 + uTime * 0.38),
      sin(n.x * 3.5 + uTime * 0.36) * cos(n.y * 3.0 - uTime * 0.31)
    );
    vec3 warpedN = normalize(n + swirl * 0.15);

    // Preserve dynamic non-equal areas via uBiases while mixing via softmax
    float scores[4];
    float maxScore = -10.0;
    for (int i = 0; i < 4; i++) {
      scores[i] = dot(warpedN, uCenters[i]) + uBiases[i];
      if (scores[i] > maxScore) {
        maxScore = scores[i];
      }
    }

    // Smooth gradient transmission across zone borders (zero discrete seams)
    float sharpness = 4.35;
    float weights[4];
    float weightSum = 0.0;
    for (int i = 0; i < 4; i++) {
      weights[i] = exp((scores[i] - maxScore) * sharpness);
      weightSum += weights[i];
    }

    vec3 blendedColor = vec3(0.0);
    float blendedExtrude = 0.0;
    for (int i = 0; i < 4; i++) {
      float w = weights[i] / max(weightSum, 0.0001);
      blendedColor += uColors[i] * w;
      blendedExtrude += uExtrudes[i] * w;
    }

    // Soft organic wave + smooth active-zone swell
    float wave =
      sin(uTime * 1.35 + aPhase + dot(n, vec3(2.1, 1.7, 2.4))) *
      (0.022 + blendedExtrude * 0.02);
    float extrudeDist = blendedExtrude * 0.15;

    // Interactive magnetic hover ripple
    float hoverDot = dot(n, uHoverDir);
    float hoverMask = uHoverStrength * smoothstep(0.82, 0.992, hoverDot);
    vec3 away = n - uHoverDir * hoverDot;
    float awayLen = length(away);
    vec3 tangentDir = awayLen > 0.0001 ? away / awayLen : vec3(0.0);

    float rippleWave =
      sin(uTime * 6.5 - (1.0 - hoverDot) * 40.0) * 0.024 * hoverMask;
    float hoverLift = hoverMask * 0.165 + rippleWave;
    float hoverPart =
      hoverMask * (1.0 - smoothstep(0.95, 1.0, hoverDot) * 0.45) * 0.15;

    vec3 displaced =
      n * (uRadius + wave + extrudeDist + hoverLift) +
      tangentDir * hoverPart;

    vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    // Hollow liquid-glass depth falloff + Fresnel rim highlight (no dark core)
    vec3 viewNormal = normalize(normalMatrix * n);
    float frontFactor = smoothstep(-0.5, 0.85, viewNormal.z);
    float fresnelRim = pow(1.0 - abs(viewNormal.z), 2.15);

    vec3 glassColor = mix(
      vec3(0.06, 0.09, 0.16),
      blendedColor,
      0.72 + blendedExtrude * 0.24
    );
    vec3 finalCol = glassColor + blendedColor * fresnelRim * 0.55;
    finalCol = mix(
      finalCol,
      vec3(0.95, 0.99, 1.0),
      hoverMask * 0.78 + fresnelRim * 0.14
    );

    vColor = finalCol;
    vAlpha =
      0.09 +
      frontFactor * 0.56 +
      fresnelRim * 0.34 +
      blendedExtrude * 0.2 +
      hoverMask * 0.34;

    gl_PointSize =
      aSize *
      (2.75 + fresnelRim * 0.95 + blendedExtrude * 0.9 + hoverMask * 2.1) *
      uPixelRatio *
      (5.0 / max(1.2, -mvPosition.z));
  }
`;

const PARTICLE_FRAGMENT_SHADER = `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float dist = length(gl_PointCoord - vec2(0.5));
    if (dist > 0.5) discard;

    float glow = pow(1.0 - dist * 2.0, 1.85);
    gl_FragColor = vec4(vColor, vAlpha * glow);
  }
`;

@Component({
  selector: 'apporb',
  standalone: true,
  templateUrl: './apporb.html',
  styleUrl: './apporb.scss',
})
export class AppOrbComponent implements OnInit, AfterViewInit, OnChanges, OnDestroy {
  @ViewChild('orbCanvas', { static: true })
  private canvasRef!: ElementRef<HTMLCanvasElement>;

  @ViewChildren('sectorLabel')
  private labelRefs!: QueryList<ElementRef<HTMLButtonElement>>;

  @Input() activeSector: OrbSectorId = 'idle';
  @Input() sectorWeights?: Partial<Record<OrbSectorId, number>>;
  @Output() sectorSelected = new EventEmitter<OrbSectorId>();

  sectorLayouts: SectorLayout[] = [];

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private orbRoot = new THREE.Group();
  private hitSphereMesh!: THREE.Mesh;
  private particleMaterial!: THREE.ShaderMaterial;

  private targetQuaternion = new THREE.Quaternion();
  private swayQuaternion = new THREE.Quaternion();
  private combinedQuaternion = new THREE.Quaternion();
  private inverseOrbQuat = new THREE.Quaternion();
  private projectedVec = new THREE.Vector3();
  private swayEuler = new THREE.Euler();

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private targetHoverDir = new THREE.Vector3(0, 0, 1);
  private smoothHoverDir = new THREE.Vector3(0, 0, 1);
  private targetHoverStrength = 0;
  private currentHoverStrength = 0;

  private clock = new THREE.Clock();
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly sphereRadius = 1.44;
  private readonly baseCameraZ = 4.9;
  private readonly particleCount = 10000;

  get isDocked(): boolean {
    return this.activeSector !== 'idle';
  }

  constructor(private ngZone: NgZone) {}

  ngOnInit(): void {
    this.sectorLayouts = buildDynamicSectorLayouts(this.sectorWeights);
    for (const sec of this.sectorLayouts) {
      sec.currentExtrude = sec.id === this.activeSector ? 1 : 0;
    }
  }

  ngAfterViewInit(): void {
    this.initScene();
    this.createHitSphere();
    this.createParticleSphere();
    this.alignToSector(this.activeSector, true);
    this.observeResize();

    this.ngZone.runOutsideAngular(() => {
      this.animate();
    });
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['sectorWeights'] && !changes['sectorWeights'].firstChange) {
      this.reallocateDynamicAreas(this.sectorWeights);
    }
    if (changes['activeSector'] && this.sectorLayouts.length > 0) {
      this.alignToSector(this.activeSector, false);
    }
  }

  ngOnDestroy(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
    }
    this.resizeObserver?.disconnect();

    this.scene?.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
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

  reallocateDynamicAreas(customWeights?: Partial<Record<OrbSectorId, number>>): void {
    this.sectorLayouts = buildDynamicSectorLayouts(customWeights);
    if (this.particleMaterial) {
      this.particleMaterial.uniforms['uCenters'].value = this.sectorLayouts.map((s) =>
        s.center.clone(),
      );
      this.particleMaterial.uniforms['uBiases'].value = this.sectorLayouts.map((s) => s.bias);
    }
    this.alignToSector(this.activeSector, false);
  }

  selectSectorFromLabel(sectorId: OrbSectorId): void {
    this.sectorSelected.emit(sectorId);
  }

  onPointerMove(event: PointerEvent): void {
    if (!this.camera || !this.hitSphereMesh) return;
    const hitDir = this.raycastLocalDirection(event.clientX, event.clientY);
    if (hitDir) {
      this.targetHoverDir.copy(hitDir);
      this.targetHoverStrength = 1;
    } else {
      this.targetHoverStrength = 0;
    }
  }

  onPointerLeave(): void {
    this.targetHoverStrength = 0;
  }

  onCanvasClick(event: MouseEvent): void {
    if (!this.camera || !this.hitSphereMesh) return;
    const hitDir = this.raycastLocalDirection(event.clientX, event.clientY);
    if (!hitDir) return;

    // Clicking the docked mini-orb smoothly expands it back to center (idle)
    if (this.isDocked) {
      this.sectorSelected.emit('idle');
      return;
    }

    const hitSector = this.findSectorForDirection(hitDir);
    if (hitSector) {
      this.sectorSelected.emit(hitSector.id);
    }
  }

  private raycastLocalDirection(clientX: number, clientY: number): THREE.Vector3 | null {
    const canvas = this.canvasRef.nativeElement;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;

    this.pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.hitSphereMesh, false);
    if (!hits.length) return null;

    this.inverseOrbQuat.copy(this.orbRoot.quaternion).invert();
    return hits[0].point.clone().applyQuaternion(this.inverseOrbQuat).normalize();
  }

  private findSectorForDirection(localNormal: THREE.Vector3): SectorLayout | null {
    let best: SectorLayout | null = null;
    let bestScore = -10;
    for (const sec of this.sectorLayouts) {
      const score = localNormal.dot(sec.center) + sec.bias;
      if (score > bestScore) {
        bestScore = score;
        best = sec;
      }
    }
    return best;
  }

  private initScene(): void {
    const canvas = this.canvasRef.nativeElement;
    const width = canvas.clientWidth || window.innerWidth;
    const height = canvas.clientHeight || window.innerHeight;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
    this.updateCameraFraming(width, height);
    this.scene.add(this.orbRoot);
  }

  private updateCameraFraming(width: number, height: number): void {
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.camera.position.set(0, 0, aspect < 1 ? this.baseCameraZ / aspect : this.baseCameraZ);
    this.camera.updateProjectionMatrix();
  }

  private createHitSphere(): void {
    // Invisible sphere solely for lightweight hover/click raycasting (no dark center core)
    const hitGeo = new THREE.SphereGeometry(this.sphereRadius + 0.08, 24, 24);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.hitSphereMesh = new THREE.Mesh(hitGeo, hitMat);
    this.orbRoot.add(this.hitSphereMesh);
  }

  private createParticleSphere(): void {
    const positions = new Float32Array(this.particleCount * 3);
    const phases = new Float32Array(this.particleCount);
    const sizes = new Float32Array(this.particleCount);

    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const jitter = 0.02;

    for (let i = 0; i < this.particleCount; i++) {
      const y = 1 - ((i + 0.5) / this.particleCount) * 2;
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = goldenAngle * i;

      const x = Math.cos(theta) * r + (Math.random() - 0.5) * jitter;
      const yJ = y + (Math.random() - 0.5) * jitter;
      const z = Math.sin(theta) * r + (Math.random() - 0.5) * jitter;
      const invLen = 1 / Math.hypot(x, yJ, z);

      const idx = i * 3;
      positions[idx] = x * invLen;
      positions[idx + 1] = yJ * invLen;
      positions[idx + 2] = z * invLen;

      phases[i] = Math.random() * Math.PI * 2;
      sizes[i] = 0.78 + Math.random() * 0.58;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

    this.particleMaterial = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uRadius: { value: this.sphereRadius },
        uPixelRatio: { value: pixelRatio },
        uCenters: { value: this.sectorLayouts.map((s) => s.center.clone()) },
        uBiases: { value: this.sectorLayouts.map((s) => s.bias) },
        uColors: {
          value: this.sectorLayouts.map((s) => new THREE.Color(s.colorHex)),
        },
        uExtrudes: {
          value: this.sectorLayouts.map((s) => s.currentExtrude),
        },
        uHoverDir: { value: this.smoothHoverDir.clone() },
        uHoverStrength: { value: 0 },
      },
    });

    this.orbRoot.add(new THREE.Points(geometry, this.particleMaterial));
  }

  private alignToSector(sectorId: OrbSectorId, instant: boolean): void {
    const target = this.sectorLayouts.find((s) => s.id === sectorId) ?? this.sectorLayouts[0];
    if (!target) return;

    const front = new THREE.Vector3(0, 0, 1);
    this.targetQuaternion.setFromUnitVectors(target.centroid, front);

    if (instant) {
      this.orbRoot.quaternion.copy(this.targetQuaternion);
    }
  }

  private observeResize(): void {
    const canvas = this.canvasRef.nativeElement;
    if (typeof ResizeObserver === 'undefined') return;

    this.resizeObserver = new ResizeObserver(() => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height || !this.renderer || !this.camera) return;

      const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
      this.renderer.setPixelRatio(pixelRatio);
      this.renderer.setSize(width, height, false);
      this.updateCameraFraming(width, height);

      if (this.particleMaterial) {
        this.particleMaterial.uniforms['uPixelRatio'].value = pixelRatio;
      }
    });

    this.resizeObserver.observe(canvas);
  }

  private updateProjectedLabels(): void {
    if (this.isDocked) return;

    const canvas = this.canvasRef.nativeElement;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height || !this.labelRefs) return;

    const labelArray = this.labelRefs.toArray();
    for (let i = 0; i < this.sectorLayouts.length; i++) {
      const sec = this.sectorLayouts[i];
      const el = labelArray[i]?.nativeElement;
      if (!el) continue;

      const labelRadius = this.sphereRadius + 0.08 + sec.currentExtrude * 0.15;
      this.projectedVec
        .copy(sec.centroid)
        .multiplyScalar(labelRadius)
        .applyQuaternion(this.orbRoot.quaternion);

      const depthZ = this.projectedVec.z;
      const visibility = THREE.MathUtils.clamp((depthZ + 0.18) / 0.85, 0, 1);

      this.projectedVec.project(this.camera);
      const screenX = (this.projectedVec.x * 0.5 + 0.5) * width;
      const screenY = (-this.projectedVec.y * 0.5 + 0.5) * height;
      const scale = 0.84 + visibility * 0.2 + sec.currentExtrude * 0.06;

      el.style.transform = `translate3d(${screenX.toFixed(1)}px, ${screenY.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      el.style.opacity = (visibility * (sec.id === this.activeSector ? 1 : 0.72)).toFixed(3);
      el.style.pointerEvents = visibility > 0.35 ? 'auto' : 'none';
    }
  }

  private animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const elapsed = this.clock.getElapsedTime();

    const swayScale = 1 - this.currentHoverStrength * 0.75;
    this.swayEuler.set(
      Math.sin(elapsed * 0.45) * 0.05 * swayScale,
      Math.cos(elapsed * 0.38) * 0.07 * swayScale,
      0,
    );
    this.swayQuaternion.setFromEuler(this.swayEuler);
    this.combinedQuaternion.copy(this.swayQuaternion).multiply(this.targetQuaternion);

    this.orbRoot.quaternion.slerp(this.combinedQuaternion, 0.065);

    const extrudeUniform = this.particleMaterial.uniforms['uExtrudes'].value as number[];
    for (let i = 0; i < this.sectorLayouts.length; i++) {
      const sec = this.sectorLayouts[i];
      const desired = sec.id === this.activeSector ? 1 : 0;
      sec.currentExtrude += (desired - sec.currentExtrude) * 0.085;
      extrudeUniform[i] = sec.currentExtrude;
    }

    this.currentHoverStrength += (this.targetHoverStrength - this.currentHoverStrength) * 0.14;
    if (this.currentHoverStrength > 0.005) {
      this.smoothHoverDir.lerp(this.targetHoverDir, 0.22).normalize();
    }

    this.particleMaterial.uniforms['uTime'].value = elapsed;
    this.particleMaterial.uniforms['uHoverStrength'].value = this.currentHoverStrength;
    (this.particleMaterial.uniforms['uHoverDir'].value as THREE.Vector3).copy(this.smoothHoverDir);

    this.renderer.render(this.scene, this.camera);
    this.updateProjectedLabels();
  };
}
