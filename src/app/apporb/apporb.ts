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
import { buildDynamicSectorLayouts, OrbActivityState, OrbSectorId, SectorLayout } from './orbmodel';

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
  uniform float uThinking;
  uniform float uListening;
  uniform float uSpeaking;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec3 n = normalize(position);

    // Living 3D liquid current that makes the 4 zones intertwine organically
    float flowBoost = 1.0 + uThinking * 0.4;
    vec3 swirl = vec3(
      sin(n.y * 3.6 + uTime * 0.48 * flowBoost) * cos(n.z * 3.1 - uTime * 0.34 * flowBoost),
      sin(n.z * 3.6 - uTime * 0.39 * flowBoost) * cos(n.x * 3.1 + uTime * 0.44 * flowBoost),
      sin(n.x * 3.6 + uTime * 0.41 * flowBoost) * cos(n.y * 3.1 - uTime * 0.36 * flowBoost)
    );
    vec3 warpedN = normalize(n + swirl * 0.17);

    // Compute per-zone scores preserving dynamic non-equal areas via uBiases
    float scores[4];
    float maxScore = -10.0;
    for (int i = 0; i < 4; i++) {
      scores[i] = dot(warpedN, uCenters[i]) + uBiases[i];
      if (scores[i] > maxScore) {
        maxScore = scores[i];
      }
    }

    // Smooth gradient mixing with clean mid-zone chroma
    float sharpness = 5.8;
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

    // Travelling pole-to-pole breathing pulse
    float pulseSweep = 1.45 - fract(uTime * (0.16 + uThinking * 0.1)) * 2.9;
    float pulseBand = exp(-pow((n.y - pulseSweep) * 4.2, 2.0));

    // Subtle tangential drift so individual dots feel fluid
    vec3 refAxis = abs(n.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
    vec3 surfTanA = normalize(cross(n, refAxis));
    vec3 surfTanB = cross(n, surfTanA);
    vec3 microSwim =
      (surfTanA * sin(uTime * 0.85 + aPhase) +
        surfTanB * cos(uTime * 0.72 + aPhase * 1.3)) *
      0.014;

    // Multi-frequency organic breathing + activity state modulation
    float breath =
      sin(uTime * 1.35 + aPhase + dot(n, vec3(2.2, 1.8, 2.5))) *
      (0.022 + blendedExtrude * 0.022);
    float globalLung = sin(uTime * 0.9) * 0.018;
    float extrudeDist = blendedExtrude * 0.15;
    float pulseLift = pulseBand * 0.036;

    // Hybrid reaction: gently tighten during thinking, expand on listen, rhythmic breath on speak
    float stateRadiusShift =
      -uThinking * 0.035 +
      uListening * (0.055 + sin(uTime * 5.0) * 0.012) +
      uSpeaking * (sin(uTime * 4.0) * 0.035);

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
      n * (uRadius + stateRadiusShift + globalLung + breath + extrudeDist + pulseLift + hoverLift) +
      microSwim +
      tangentDir * hoverPart;

    vec4 mvPosition = modelViewMatrix * vec4(displaced, 1.0);
    gl_Position = projectionMatrix * mvPosition;

    // Hollow liquid-glass depth + Fresnel rim + subtle bioluminescent twinkle
    vec3 viewNormal = normalize(normalMatrix * n);
    float frontFactor = smoothstep(-0.5, 0.85, viewNormal.z);
    float fresnelRim = pow(1.0 - abs(viewNormal.z), 2.1);
    float twinkle = 0.82 + 0.18 * sin(uTime * 2.6 + aPhase * 3.1);

    float luma = dot(blendedColor, vec3(0.299, 0.587, 0.114));
    vec3 vividColor = clamp(mix(vec3(luma), blendedColor, 1.35), 0.0, 1.0);

    vec3 baseCol = vividColor * (0.96 + blendedExtrude * 0.34);
    vec3 finalCol =
      baseCol +
      vividColor * (fresnelRim * (0.72 + uThinking * 0.35) + pulseBand * 0.42);
    finalCol = mix(
      finalCol,
      vec3(0.96, 0.99, 1.0),
      hoverMask * 0.68 + fresnelRim * 0.06 + pulseBand * 0.1
    );

    // During thinking, soften the outer shell into a glass halo while keeping the Fresnel edge legible
    float thinkingHaloFade = mix(1.0, 0.36 + fresnelRim * 0.42, uThinking);
    float listenBoost = uListening * 0.14;

    vColor = finalCol;
    vAlpha =
      twinkle *
      thinkingHaloFade *
      (0.11 +
        frontFactor * 0.58 +
        fresnelRim * 0.32 +
        pulseBand * 0.24 +
        blendedExtrude * 0.22 +
        listenBoost) +
      hoverMask * 0.34;

    gl_PointSize =
      aSize *
      (2.9 +
        fresnelRim * 0.95 +
        pulseBand * 0.8 +
        blendedExtrude * 0.95 +
        hoverMask * 2.15) *
      uPixelRatio *
      (5.4 / max(1.2, -mvPosition.z));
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

/* Translucent additive inner liquid-energy glow */
const INNER_CORE_VERTEX_SHADER = `
  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  void main() {
    vLocalPos = normalize(position);
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    vNormalView = normalize(normalMatrix * normal);
    vViewDir = normalize(-mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const INNER_CORE_FRAGMENT_SHADER = `
  uniform float uTime;
  uniform vec3 uActiveColor;
  uniform float uThinking;

  varying vec3 vNormalView;
  varying vec3 vViewDir;
  varying vec3 vLocalPos;

  void main() {
    float ndotv = clamp(abs(dot(normalize(vNormalView), normalize(vViewDir))), 0.0, 1.0);
    float rim = pow(1.0 - ndotv, 1.85);

    float caustic =
      sin(vLocalPos.x * 5.0 + uTime * 0.85) *
      cos(vLocalPos.y * 5.0 - uTime * 0.7) *
      sin(vLocalPos.z * 4.5 + uTime * 0.6);
    float ribbon = smoothstep(-0.2, 0.85, caustic);
    float breath = 0.8 + 0.2 * sin(uTime * 1.15);

    vec3 col = mix(uActiveColor * 0.95, vec3(0.92, 0.97, 1.0), rim * 0.22);
    float corePresence = mix(1.0, 0.45, uThinking);
    float alpha = (rim * 0.3 + ribbon * 0.12) * breath * corePresence;

    gl_FragColor = vec4(col, alpha);
  }
`;

/* Hybrid GPU Silk Filament Core — horizontal & strictly contained inside the inner sphere */
const SILK_VERTEX_SHADER = `
  attribute float aPointPhase;
  attribute float aLinePhase;
  attribute float aSide;
  attribute float aTrailIdx;

  uniform float uTime;
  uniform float uInnerRadius;
  uniform float uThinking;
  uniform float uListening;
  uniform float uSpeaking;

  varying float vEnvelope;
  varying float vTrailFade;
  varying float vDensity;

  const float PI = 3.14159265359;
  const float HALF_PI = 1.57079632679;

  void main() {
    float activeAmt = clamp(uThinking + uListening * 0.78 + uSpeaking * 0.88, 0.0, 1.0);

    // Phase-lagged ghost trails replicate p5.js persistence on the GPU
    float speed = 0.68 + uThinking * 0.52 + uSpeaking * 0.2;
    float t = uTime * speed - aTrailIdx * 0.14;

    float p = aPointPhase;
    float lp = aLinePhase;

    // Horizontal spine running left-to-right strictly inside the inner sphere
    float halfSpan = uInnerRadius * 0.98;
    float x = mix(-halfSpan, halfSpan, p);

    // Exact maximum radial clearance inside the inner sphere at this x position
    float maxCrossRadius = sqrt(max(0.0, uInnerRadius * uInnerRadius - x * x));

    // Harmonic spindle math from the p5.js pattern
    float envelope = sin(p * PI);
    float wave1 = sin(t + lp) * 60.0;
    float wave2 = sin(p * 8.0 + t * 2.0) * 40.0;
    float centerComplexity = pow(cos(p * PI - HALF_PI), 2.0) * 100.0;

    float complexityMix = clamp(
      uThinking * 1.0 + uSpeaking * 0.26 + uListening * 0.32,
      0.0,
      1.0
    );
    float wave3 = cos(lp * 4.0 - t) * centerComplexity * complexityMix;

    float spreadScale =
      uThinking * 1.0 +
      uSpeaking * (0.72 + 0.14 * sin(uTime * 3.8)) +
      uListening * (0.36 + 0.09 * sin(uTime * 5.2 + p * 6.0));

    // Normalize peak (~260) into inner-sphere scale and clamp to maxCrossRadius
    float normalizedWave =
      (wave1 + wave2 * (0.45 + uThinking * 0.55) + wave3 + 58.0) / 260.0;
    float rawR = envelope * normalizedWave * uInnerRadius * 0.96 * spreadScale * activeAmt;
    float maxR = maxCrossRadius * 0.98;
    float r = clamp(rawR, -maxR, maxR);

    // Spread vertically (Y) with subtle depth (Z) so horizontal ribbons have 3D volume
    float depthAngle = sin(lp + uTime * 0.24) * 0.52;
    float y = aSide * r * cos(depthAngle);
    float z = aSide * r * sin(depthAngle) * 0.78;

    vEnvelope = envelope;
    vTrailFade = aTrailIdx < 0.5 ? 1.0 : (aTrailIdx < 1.5 ? 0.52 : 0.24);
    vDensity = clamp(abs(wave3) / 100.0, 0.0, 1.0);

    gl_Position = projectionMatrix * modelViewMatrix * vec4(x, y, z, 1.0);
  }
`;

const SILK_FRAGMENT_SHADER = `
  uniform vec3 uActiveColor;
  uniform float uSilkAlpha;

  varying float vEnvelope;
  varying float vTrailFade;
  varying float vDensity;

  void main() {
    vec3 silkCol = mix(uActiveColor, vec3(0.95, 0.98, 1.0), 0.38 + vDensity * 0.44);
    float poleSoft = smoothstep(0.0, 0.14, vEnvelope);
    float alpha = uSilkAlpha * vTrailFade * poleSoft * (0.05 + vDensity * 0.055);

    gl_FragColor = vec4(silkCol, alpha);
  }
`;

/* Sparse drifting ambient motes floating in the surrounding obsidian space */
const MOTES_VERTEX_SHADER = `
  attribute float aPhase;
  attribute float aSpeed;
  attribute float aSize;

  uniform float uTime;
  uniform float uPixelRatio;
  uniform float uDockedFade;

  varying float vAlpha;

  void main() {
    float angle = uTime * aSpeed;
    float c = cos(angle);
    float s = sin(angle);

    vec3 p = position;
    vec3 drifted = vec3(
      p.x * c - p.z * s,
      p.y + sin(uTime * 0.45 + aPhase) * 0.14,
      p.x * s + p.z * c
    );

    vec4 mvPos = modelViewMatrix * vec4(drifted, 1.0);
    gl_Position = projectionMatrix * mvPos;

    float twinkle = 0.45 + 0.55 * sin(uTime * 1.4 + aPhase * 2.0);
    vAlpha = twinkle * 0.34 * uDockedFade;

    gl_PointSize = aSize * uPixelRatio * (5.2 / max(1.5, -mvPos.z));
  }
`;

const MOTES_FRAGMENT_SHADER = `
  uniform vec3 uActiveColor;
  varying float vAlpha;

  void main() {
    float d = length(gl_PointCoord - vec2(0.5));
    if (d > 0.5) discard;
    float soft = pow(1.0 - d * 2.0, 2.2);
    vec3 col = mix(vec3(0.75, 0.86, 1.0), uActiveColor, 0.45);
    gl_FragColor = vec4(col, vAlpha * soft);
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
  @Input() orbState: OrbActivityState = 'idle';
  @Input() sectorWeights?: Partial<Record<OrbSectorId, number>>;
  @Output() sectorSelected = new EventEmitter<OrbSectorId>();

  sectorLayouts: SectorLayout[] = [];

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private orbRoot = new THREE.Group();
  private silkGroup = new THREE.Group();
  private silkLines!: THREE.LineSegments;
  private hitSphereMesh!: THREE.Mesh;
  private particleMaterial!: THREE.ShaderMaterial;
  private innerCoreMaterial!: THREE.ShaderMaterial;
  private silkMaterial!: THREE.ShaderMaterial;
  private motesMaterial!: THREE.ShaderMaterial;

  private targetQuaternion = new THREE.Quaternion();
  private swayQuaternion = new THREE.Quaternion();
  private combinedQuaternion = new THREE.Quaternion();
  private inverseOrbQuat = new THREE.Quaternion();
  private projectedVec = new THREE.Vector3();
  private swayEuler = new THREE.Euler();

  private activeColorCurrent = new THREE.Color(0x00dcff);
  private activeColorTarget = new THREE.Color(0x00dcff);

  // Smoothly interpolated activity states for the hybrid silk core
  private thinkingCurrent = 0;
  private listeningCurrent = 0;
  private speakingCurrent = 0;

  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2();
  private targetHoverDir = new THREE.Vector3(0, 0, 1);
  private smoothHoverDir = new THREE.Vector3(0, 0, 1);
  private targetHoverStrength = 0;
  private currentHoverStrength = 0;

  private parallaxTarget = new THREE.Vector2(0, 0);
  private parallaxCurrent = new THREE.Vector2(0, 0);
  private dockedFadeCurrent = 1;
  private baseCameraZActual = 5.4;

  private clock = new THREE.Clock();
  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;

  private readonly sphereRadius = 1.18;
  private readonly baseCameraZ = 5.4;
  private readonly particleCount = 10000;
  private readonly ambientMoteCount = 240;

  get isDocked(): boolean {
    return this.activeSector !== 'idle';
  }

  constructor(private ngZone: NgZone) {}

  ngOnInit(): void {
    this.sectorLayouts = buildDynamicSectorLayouts(this.sectorWeights);
    for (const sec of this.sectorLayouts) {
      sec.currentExtrude = sec.id === this.activeSector ? 1 : 0;
    }
    const active = this.sectorLayouts.find((s) => s.id === this.activeSector);
    if (active) {
      this.activeColorCurrent.setHex(active.colorHex);
      this.activeColorTarget.setHex(active.colorHex);
    }
  }

  ngAfterViewInit(): void {
    this.initScene();
    this.createHitSphere();
    this.createInnerAuroraCore();
    this.createSilkThinkingCore();
    this.createParticleSphere();
    this.createAmbientMotes();
    this.alignToSector(this.activeSector, true);
    this.observeResize();

    this.ngZone.runOutsideAngular(() => {
      window.addEventListener('pointermove', this.onWindowPointerMove, {
        passive: true,
      });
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
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    this.resizeObserver?.disconnect();

    this.scene?.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.Points ||
        obj instanceof THREE.Line ||
        obj instanceof THREE.LineSegments
      ) {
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

    if (this.isDocked) {
      this.sectorSelected.emit('idle');
      return;
    }

    const hitSector = this.findSectorForDirection(hitDir);
    if (hitSector) {
      this.sectorSelected.emit(hitSector.id);
    }
  }

  private onWindowPointerMove = (event: PointerEvent): void => {
    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    this.parallaxTarget.set((event.clientX / w - 0.5) * 2, -(event.clientY / h - 0.5) * 2);
  };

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
    this.scene.add(this.orbRoot, this.silkGroup);
  }

  private updateCameraFraming(width: number, height: number): void {
    const aspect = width / height;
    this.camera.aspect = aspect;
    this.baseCameraZActual = aspect < 1 ? this.baseCameraZ / aspect : this.baseCameraZ;
    this.camera.position.set(0, 0, this.baseCameraZActual);
    this.camera.updateProjectionMatrix();
  }

  private createHitSphere(): void {
    const hitGeo = new THREE.SphereGeometry(this.sphereRadius + 0.08, 24, 24);
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.hitSphereMesh = new THREE.Mesh(hitGeo, hitMat);
    this.orbRoot.add(this.hitSphereMesh);
  }

  private createInnerAuroraCore(): void {
    const coreGeo = new THREE.SphereGeometry(this.sphereRadius * 0.74, 36, 36);
    this.innerCoreMaterial = new THREE.ShaderMaterial({
      vertexShader: INNER_CORE_VERTEX_SHADER,
      fragmentShader: INNER_CORE_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uActiveColor: { value: this.activeColorCurrent.clone() },
        uThinking: { value: 0 },
      },
    });
    this.orbRoot.add(new THREE.Mesh(coreGeo, this.innerCoreMaterial));
  }

  private createSilkThinkingCore(): void {
    const numLines = 34;
    const segmentsPerLine = 48;
    const sides = [-1, 1];
    const trails = 3;

    const totalVertices = numLines * sides.length * trails * segmentsPerLine * 2;
    const positions = new Float32Array(totalVertices * 3);
    const pointPhases = new Float32Array(totalVertices);
    const linePhases = new Float32Array(totalVertices);
    const sideAttr = new Float32Array(totalVertices);
    const trailIdxAttr = new Float32Array(totalVertices);

    let vCursor = 0;
    for (let trail = 0; trail < trails; trail++) {
      for (let i = 0; i < numLines; i++) {
        const linePhase = (i / numLines) * Math.PI * 2;
        for (const side of sides) {
          for (let j = 0; j < segmentsPerLine; j++) {
            const p0 = j / segmentsPerLine;
            const p1 = (j + 1) / segmentsPerLine;

            // Segment start vertex (aligned along X)
            positions[vCursor * 3] = (p0 - 0.5) * 2;
            pointPhases[vCursor] = p0;
            linePhases[vCursor] = linePhase;
            sideAttr[vCursor] = side;
            trailIdxAttr[vCursor] = trail;
            vCursor++;

            // Segment end vertex (aligned along X)
            positions[vCursor * 3] = (p1 - 0.5) * 2;
            pointPhases[vCursor] = p1;
            linePhases[vCursor] = linePhase;
            sideAttr[vCursor] = side;
            trailIdxAttr[vCursor] = trail;
            vCursor++;
          }
        }
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aPointPhase', new THREE.BufferAttribute(pointPhases, 1));
    geometry.setAttribute('aLinePhase', new THREE.BufferAttribute(linePhases, 1));
    geometry.setAttribute('aSide', new THREE.BufferAttribute(sideAttr, 1));
    geometry.setAttribute('aTrailIdx', new THREE.BufferAttribute(trailIdxAttr, 1));

    this.silkMaterial = new THREE.ShaderMaterial({
      vertexShader: SILK_VERTEX_SHADER,
      fragmentShader: SILK_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uInnerRadius: { value: this.sphereRadius * 0.72 },
        uThinking: { value: 0 },
        uListening: { value: 0 },
        uSpeaking: { value: 0 },
        uSilkAlpha: { value: 0 },
        uActiveColor: { value: this.activeColorCurrent.clone() },
      },
    });

    this.silkLines = new THREE.LineSegments(geometry, this.silkMaterial);
    this.silkLines.frustumCulled = false;
    this.silkLines.visible = false;
    this.silkGroup.add(this.silkLines);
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
        uThinking: { value: 0 },
        uListening: { value: 0 },
        uSpeaking: { value: 0 },
      },
    });

    this.orbRoot.add(new THREE.Points(geometry, this.particleMaterial));
  }

  private createAmbientMotes(): void {
    const positions = new Float32Array(this.ambientMoteCount * 3);
    const phases = new Float32Array(this.ambientMoteCount);
    const speeds = new Float32Array(this.ambientMoteCount);
    const sizes = new Float32Array(this.ambientMoteCount);

    for (let i = 0; i < this.ambientMoteCount; i++) {
      const u = Math.random();
      const v = Math.random();
      const theta = 2 * Math.PI * u;
      const phi = Math.acos(2 * v - 1);
      const radius = 1.75 + Math.random() * 2.35;

      const idx = i * 3;
      positions[idx] = Math.sin(phi) * Math.cos(theta) * radius;
      positions[idx + 1] = Math.cos(phi) * radius * 0.72;
      positions[idx + 2] = Math.sin(phi) * Math.sin(theta) * radius;

      phases[i] = Math.random() * Math.PI * 2;
      speeds[i] = (0.015 + Math.random() * 0.03) * (Math.random() > 0.5 ? 1 : -1);
      sizes[i] = 1.6 + Math.random() * 2.1;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);

    this.motesMaterial = new THREE.ShaderMaterial({
      vertexShader: MOTES_VERTEX_SHADER,
      fragmentShader: MOTES_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uDockedFade: { value: 1 },
        uActiveColor: { value: this.activeColorCurrent.clone() },
      },
    });

    this.scene.add(new THREE.Points(geometry, this.motesMaterial));
  }

  private alignToSector(sectorId: OrbSectorId, instant: boolean): void {
    const target = this.sectorLayouts.find((s) => s.id === sectorId) ?? this.sectorLayouts[0];
    if (!target) return;

    const front = new THREE.Vector3(0, 0, 1);
    this.targetQuaternion.setFromUnitVectors(target.centroid, front);
    this.activeColorTarget.setHex(target.colorHex);

    if (instant) {
      this.orbRoot.quaternion.copy(this.targetQuaternion);
      this.activeColorCurrent.copy(this.activeColorTarget);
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
      if (this.motesMaterial) {
        this.motesMaterial.uniforms['uPixelRatio'].value = pixelRatio;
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

    // Smooth camera parallax across the viewport
    this.parallaxCurrent.lerp(this.parallaxTarget, 0.05);
    const parallaxScale = this.isDocked ? 0.04 : 0.18;
    this.camera.position.x = this.parallaxCurrent.x * parallaxScale;
    this.camera.position.y = this.parallaxCurrent.y * parallaxScale;
    this.camera.position.z = this.baseCameraZActual;
    this.camera.lookAt(0, 0, 0);

    // Living micro-sway for the outer shell
    const swayScale = 1 - this.currentHoverStrength * 0.72;
    this.swayEuler.set(
      Math.sin(elapsed * 0.45) * 0.055 * swayScale,
      Math.cos(elapsed * 0.38) * 0.075 * swayScale,
      Math.sin(elapsed * 0.25) * 0.02 * swayScale,
    );
    this.swayQuaternion.setFromEuler(this.swayEuler);
    this.combinedQuaternion.copy(this.swayQuaternion).multiply(this.targetQuaternion);

    this.orbRoot.quaternion.slerp(this.combinedQuaternion, 0.065);

    // Subtle horizontal roll/yaw inside the inner sphere (preserves spherical containment)
    this.silkGroup.rotation.x = Math.sin(elapsed * 0.35) * 0.22;
    this.silkGroup.rotation.y = Math.cos(elapsed * 0.28) * 0.16;
    this.silkGroup.rotation.z = Math.sin(elapsed * 0.22) * 0.03;

    const extrudeUniform = this.particleMaterial.uniforms['uExtrudes'].value as number[];
    for (let i = 0; i < this.sectorLayouts.length; i++) {
      const sec = this.sectorLayouts[i];
      const desired = sec.id === this.activeSector ? 1 : 0;
      sec.currentExtrude += (desired - sec.currentExtrude) * 0.085;
      extrudeUniform[i] = sec.currentExtrude;
    }

    // Smooth activity-state transitions (faster damping when returning to idle / Space interrupt)
    const targetThink = this.orbState === 'thinking' ? 1 : 0;
    const targetListen = this.orbState === 'listening' ? 1 : 0;
    const targetSpeak = this.orbState === 'speaking' ? 1 : 0;

    this.thinkingCurrent +=
      (targetThink - this.thinkingCurrent) * (targetThink === 0 ? 0.18 : 0.075);
    this.listeningCurrent +=
      (targetListen - this.listeningCurrent) * (targetListen === 0 ? 0.18 : 0.09);
    this.speakingCurrent +=
      (targetSpeak - this.speakingCurrent) * (targetSpeak === 0 ? 0.18 : 0.09);

    const silkAlpha = Math.min(
      1,
      this.thinkingCurrent + this.listeningCurrent * 0.72 + this.speakingCurrent * 0.85,
    );
    this.silkLines.visible = silkAlpha > 0.004;

    this.currentHoverStrength += (this.targetHoverStrength - this.currentHoverStrength) * 0.14;
    if (this.currentHoverStrength > 0.005) {
      this.smoothHoverDir.lerp(this.targetHoverDir, 0.22).normalize();
    }

    this.activeColorCurrent.lerp(this.activeColorTarget, 0.06);
    const desiredMoteFade = this.isDocked ? 0.08 : 1.0;
    this.dockedFadeCurrent += (desiredMoteFade - this.dockedFadeCurrent) * 0.08;

    // Update particle shell uniforms
    this.particleMaterial.uniforms['uTime'].value = elapsed;
    this.particleMaterial.uniforms['uHoverStrength'].value = this.currentHoverStrength;
    this.particleMaterial.uniforms['uThinking'].value = this.thinkingCurrent;
    this.particleMaterial.uniforms['uListening'].value = this.listeningCurrent;
    this.particleMaterial.uniforms['uSpeaking'].value = this.speakingCurrent;
    (this.particleMaterial.uniforms['uHoverDir'].value as THREE.Vector3).copy(this.smoothHoverDir);

    // Update inner caustic glow uniforms
    this.innerCoreMaterial.uniforms['uTime'].value = elapsed;
    this.innerCoreMaterial.uniforms['uThinking'].value = this.thinkingCurrent;
    (this.innerCoreMaterial.uniforms['uActiveColor'].value as THREE.Color).copy(
      this.activeColorCurrent,
    );

    // Update hybrid silk core uniforms
    if (this.silkLines.visible) {
      this.silkMaterial.uniforms['uTime'].value = elapsed;
      this.silkMaterial.uniforms['uThinking'].value = this.thinkingCurrent;
      this.silkMaterial.uniforms['uListening'].value = this.listeningCurrent;
      this.silkMaterial.uniforms['uSpeaking'].value = this.speakingCurrent;
      this.silkMaterial.uniforms['uSilkAlpha'].value = silkAlpha;
      (this.silkMaterial.uniforms['uActiveColor'].value as THREE.Color).copy(
        this.activeColorCurrent,
      );
    }

    // Update ambient motes uniforms
    this.motesMaterial.uniforms['uTime'].value = elapsed;
    this.motesMaterial.uniforms['uDockedFade'].value = this.dockedFadeCurrent;
    (this.motesMaterial.uniforms['uActiveColor'].value as THREE.Color).copy(
      this.activeColorCurrent,
    );

    this.renderer.render(this.scene, this.camera);
    this.updateProjectedLabels();
  };
}
