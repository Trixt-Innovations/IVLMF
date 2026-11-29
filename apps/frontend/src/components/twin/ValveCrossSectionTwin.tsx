import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

export interface ValveTwinTelemetry {
  valveTag?: string;
  setPressure: number | null;
  pop1: number | null;
  pop2: number | null;
  reseatPressure: number | null;
  hgt1: number | null;
  hgt2: number | null;
  inServiceCreepMm?: number | null;
  healthScore: number | null;
  predictedCondition: string | null;
}

interface CalloutItem {
  id: string;
  side: 'left' | 'right';
  title: string;
  primary: string;
  secondary: string;
  accent?: boolean;
  anchor: [number, number, number];
}

interface LineCoords {
  id: string;
  ax: number;
  ay: number;
  ex: number;
  ey: number;
  tx: number;
  ty: number;
  accent?: boolean;
}

function fmtNum(v: number | null | undefined, unit = '', digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const rounded = Number(v.toFixed(digits));
  return unit ? `${rounded} ${unit}` : String(rounded);
}

function fmtSigned(v: number | null | undefined, unit = '', digits = 2): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const rounded = Number(v.toFixed(digits));
  const prefix = rounded > 0 ? '+' : '';
  return unit ? `${prefix}${rounded} ${unit}` : `${prefix}${rounded}`;
}

/**
 * Build a solid thick-walled cutaway tube using an extruded C-shaped 2D annulus sector,
 * so the cutaway walls have true 3D thickness, crisp edges, and accurate end faces.
 */
function buildThickCutawayCylinder(
  rOuter: number,
  rInner: number,
  height: number,
  yBottom: number,
  openHalfAngleRad: number,
  outerMat: THREE.Material,
  cutFaceMat: THREE.Material,
): THREE.Mesh {
  // In 2D shape coordinates (X, Y) before rotating X = +90deg -> (X, -Z, Y_extrude)
  // Front (+Z in 3D) corresponds to -Y in 2D shape before rotation, so let's build in XZ plane
  // and extrude along +Z then rotate X = -Math.PI / 2 so extrusion goes along +Y!
  // With rotation.x = -Math.PI / 2: shape (x, y) maps to 3D (x, z_extrude -> +Y, -y -> +Z).
  // So front (+Z) is shape angle -PI/2. We leave [-PI/2 - openHalfAngle, -PI/2 + openHalfAngle] open!
  const startAngle = -Math.PI / 2 + openHalfAngleRad;
  const endAngle = (3 * Math.PI) / 2 - openHalfAngleRad;

  const shape = new THREE.Shape();
  shape.absarc(0, 0, rOuter, startAngle, endAngle, false);
  shape.lineTo(Math.cos(endAngle) * rInner, Math.sin(endAngle) * rInner);
  shape.absarc(0, 0, rInner, endAngle, startAngle, true);
  shape.closePath();

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: true,
    bevelThickness: 0.012,
    bevelSize: 0.01,
    bevelSegments: 2,
    curveSegments: 48,
  });
  geom.rotateX(-Math.PI / 2);
  geom.translate(0, yBottom, 0);

  // ExtrudeGeometry uses group 0 for top/bottom caps and group 1 for side/cut walls
  return new THREE.Mesh(geom, [cutFaceMat, outerMat]);
}

/**
 * Helical compression spring with flat closed top & bottom end coils matching the reference photo.
 */
function buildGroundHelicalSpringGeometry(
  yBottom: number,
  yTop: number,
  coilRadius: number,
  wireRadius: number,
  activeTurns = 8.5,
): THREE.TubeGeometry {
  const points: THREE.Vector3[] = [];
  const totalSteps = 320;
  const totalTurns = activeTurns + 1.5;

  for (let i = 0; i <= totalSteps; i++) {
    const t = i / totalSteps;
    const angle = t * totalTurns * Math.PI * 2;
    // Flatten pitch near t=0 and t=1 to simulate ground flat end coils
    const smoothT =
      t < 0.07
        ? t * 0.25
        : t > 0.93
          ? 0.9825 + (t - 0.93) * 0.25
          : 0.0175 + ((t - 0.07) / 0.86) * 0.965;
    const y = yBottom + smoothT * (yTop - yBottom);
    points.push(
      new THREE.Vector3(Math.cos(angle) * coilRadius, y, Math.sin(angle) * coilRadius),
    );
  }
  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(curve, 300, wireRadius, 16, false);
}

/**
 * Fine-threaded adjusting screw using a sinusoidal LatheGeometry profile.
 */
function buildThreadedScrewGeometry(
  radius: number,
  length: number,
  threadPitch = 0.045,
  threadDepth = 0.016,
): THREE.LatheGeometry {
  const pts: THREE.Vector2[] = [];
  const steps = Math.max(40, Math.floor((length / threadPitch) * 6));
  pts.push(new THREE.Vector2(0, 0));
  for (let i = 0; i <= steps; i++) {
    const y = (i / steps) * length;
    const wave = Math.sin((y / threadPitch) * Math.PI * 2);
    const r = radius - threadDepth * 0.5 + wave * threadDepth * 0.5;
    pts.push(new THREE.Vector2(r, y));
  }
  pts.push(new THREE.Vector2(0, length));
  return new THREE.LatheGeometry(pts, 32);
}

/**
 * Chamfered hex nut with washer and protruding threaded stud tip.
 */
function buildHexNutWithStud(
  nutRadius: number,
  nutHeight: number,
  studExtraHeight: number,
  matNut: THREE.Material,
  matStud: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const washer = new THREE.Mesh(
    new THREE.CylinderGeometry(nutRadius * 1.12, nutRadius * 1.12, 0.025, 24),
    matNut,
  );
  washer.position.y = 0.0125;
  g.add(washer);

  const nut = new THREE.Mesh(
    new THREE.CylinderGeometry(nutRadius, nutRadius, nutHeight, 6),
    matNut,
  );
  nut.position.y = 0.025 + nutHeight * 0.5;
  g.add(nut);

  if (studExtraHeight > 0) {
    const stud = new THREE.Mesh(
      new THREE.CylinderGeometry(
        nutRadius * 0.55,
        nutRadius * 0.55,
        nutHeight + studExtraHeight,
        18,
      ),
      matStud,
    );
    stud.position.y = 0.025 + (nutHeight + studExtraHeight) * 0.5;
    g.add(stud);
  }
  return g;
}

export function ValveCrossSectionTwin({ telemetry }: { telemetry: ValveTwinTelemetry }) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [lines, setLines] = useState<LineCoords[]>([]);

  const setP = telemetry.setPressure;
  const p1 = telemetry.pop1;
  const p2 = telemetry.pop2;
  const rs = telemetry.reseatPressure;
  const h1 = telemetry.hgt1;
  const h2 = telemetry.hgt2;

  const driftPct = setP && setP > 0 && p1 !== null ? ((p1 - setP) / setP) * 100 : null;
  const repeatPct =
    setP && setP > 0 && p1 !== null && p2 !== null ? (Math.abs(p2 - p1) / setP) * 100 : null;
  const blowdownPct = setP && setP > 0 && rs !== null ? ((setP - rs) / setP) * 100 : null;
  const heightDelta = h1 !== null && h2 !== null ? h2 - h1 : null;
  const liftPct = h1 !== null && h1 > 0 && h2 !== null ? ((h2 - h1) / h1) * 100 : null;

  const callouts: CalloutItem[] = [
    {
      id: 'adj-screw',
      side: 'left',
      title: 'Height Adjustment',
      primary: `H1 ${fmtNum(h1, 'mm')} → H2 ${fmtNum(h2, 'mm')}`,
      secondary: `Δ ${fmtSigned(heightDelta, 'mm')} (${fmtSigned(liftPct, '%', 1)})`,
      accent: true,
      anchor: [0.0, 1.82, 0.08],
    },
    {
      id: 'spring-coil',
      side: 'left',
      title: 'Spring Set & Creep',
      primary: `Creep ${fmtSigned(telemetry.inServiceCreepMm ?? null, 'mm')}`,
      secondary: `Repeatability ${fmtNum(repeatPct, '%')}`,
      accent: true,
      anchor: [-0.3, 1.08, 0.14],
    },
    {
      id: 'outlet-chamber',
      side: 'left',
      title: 'Reseat & Blowdown',
      primary: `Reseat ${fmtNum(rs, 'bar')}`,
      secondary: `Blowdown ${fmtNum(blowdownPct, '%')}`,
      anchor: [-1.25, -0.88, 0.05],
    },
    {
      id: 'disc-seat',
      side: 'right',
      title: 'Pop Pressures',
      primary: `1st ${fmtNum(p1, 'bar')} · 2nd ${fmtNum(p2, 'bar')}`,
      secondary: `Drift ${fmtSigned(driftPct, '%')}`,
      anchor: [0.28, -0.78, 0.12],
    },
    {
      id: 'inlet-throat',
      side: 'right',
      title: 'Set Pressure & Health',
      primary: `Set ${fmtNum(setP, 'bar')}`,
      secondary:
        telemetry.healthScore !== null
          ? `Health ${(telemetry.healthScore * 100).toFixed(1)}% · ${(
              telemetry.predictedCondition ?? 'OK'
            ).replaceAll('_', ' ')}`
          : 'Awaiting test',
      anchor: [0.28, -1.52, 0.12],
    },
  ];

  const calloutsRef = useRef<CalloutItem[]>(callouts);
  calloutsRef.current = callouts;

  useEffect(() => {
    const canvasHost = canvasWrapRef.current;
    const stageHost = stageRef.current;
    if (!canvasHost || !stageHost) return;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(
      30,
      Math.max(1, canvasHost.clientWidth) / Math.max(1, canvasHost.clientHeight),
      0.1,
      50,
    );
    camera.position.set(0.32, 0.65, 11.4);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(canvasHost.clientWidth, canvasHost.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    canvasHost.innerHTML = '';
    canvasHost.appendChild(renderer.domElement);

    // Procedural Studio Environment Map for authentic metallic PBR reflections
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTex = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 7.5;
    controls.maxDistance = 14.5;
    controls.minPolarAngle = Math.PI * 0.25;
    controls.maxPolarAngle = Math.PI * 0.72;
    controls.minAzimuthAngle = -Math.PI * 0.35;
    controls.maxAzimuthAngle = Math.PI * 0.35;
    controls.target.set(0.0, 0.55, 0);
    controls.update();

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.4);
    keyLight.position.set(5, 8, 7);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xf1f5f9, 0.9);
    fillLight.position.set(-6, 2, 5);
    scene.add(fillLight);

    // --- Realistic Brushed Silver, Cast Steel, and Chrome Materials ---
    const castSilverBodyMat = new THREE.MeshStandardMaterial({
      color: 0xb8bec6,
      metalness: 0.78,
      roughness: 0.34,
      side: THREE.DoubleSide,
    });

    const machinedCutSectionMat = new THREE.MeshStandardMaterial({
      color: 0x8e959e,
      metalness: 0.85,
      roughness: 0.22,
      side: THREE.DoubleSide,
    });

    const darkCavityMat = new THREE.MeshStandardMaterial({
      color: 0x383c42,
      metalness: 0.65,
      roughness: 0.52,
      side: THREE.DoubleSide,
    });

    const polishedChromeMat = new THREE.MeshStandardMaterial({
      color: 0xf4f6f8,
      metalness: 0.96,
      roughness: 0.1,
    });

    const stainlessMachinedMat = new THREE.MeshStandardMaterial({
      color: 0xdce0e5,
      metalness: 0.9,
      roughness: 0.18,
      side: THREE.DoubleSide,
    });

    const darkNozzleThroatMat = new THREE.MeshStandardMaterial({
      color: 0x4b5057,
      metalness: 0.75,
      roughness: 0.38,
      side: THREE.DoubleSide,
    });

    const valveRoot = new THREE.Group();
    scene.add(valveRoot);

    // =========================================================================
    // 1. TOP CAP & PACKED LIFTING LEVER ASSEMBLY (y = 2.04 to 3.55)
    // =========================================================================
    const capBaseY = 2.06;
    const capCyl = new THREE.Mesh(
      new THREE.CylinderGeometry(0.41, 0.43, 1.18, 48),
      castSilverBodyMat,
    );
    capCyl.position.y = capBaseY + 0.59;
    valveRoot.add(capCyl);

    // Rounded domed top of cap
    const capDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.41, 48, 24, 0, Math.PI * 2, 0, Math.PI * 0.5),
      castSilverBodyMat,
    );
    capDome.position.y = capBaseY + 1.18;
    valveRoot.add(capDome);

    // Small base collar ring + two lock bolts at base of cap (as seen in photo)
    const capBaseCollar = new THREE.Mesh(
      new THREE.CylinderGeometry(0.46, 0.46, 0.1, 40),
      castSilverBodyMat,
    );
    capBaseCollar.position.y = capBaseY + 0.05;
    valveRoot.add(capBaseCollar);

    for (const angle of [-0.55, 0.55]) {
      const lockBolt = new THREE.Mesh(
        new THREE.CylinderGeometry(0.048, 0.048, 0.12, 6),
        stainlessMachinedMat,
      );
      lockBolt.rotation.z = Math.PI / 2;
      lockBolt.rotation.y = angle;
      lockBolt.position.set(Math.sin(angle) * 0.46, capBaseY + 0.06, Math.cos(angle) * 0.46);
      valveRoot.add(lockBolt);
    }

    // Left-side triangular gag / seal-wire lug ear on cap (visible on upper-left of cap in photo)
    const lugShape = new THREE.Shape();
    lugShape.moveTo(0, 0);
    lugShape.lineTo(-0.28, 0.06);
    lugShape.absarc(-0.3, 0.1, 0.06, -Math.PI / 2, Math.PI / 2, true);
    lugShape.lineTo(0, 0.34);
    lugShape.closePath();
    const lugGeom = new THREE.ExtrudeGeometry(lugShape, {
      depth: 0.1,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.015,
    });
    lugGeom.translate(0, 0, -0.05);
    const leftLug = new THREE.Mesh(lugGeom, castSilverBodyMat);
    leftLug.position.set(-0.38, 2.78, 0);
    valveRoot.add(leftLug);

    // Upper horizontal "WCB" dog bar projecting right from cap
    const topDogShape = new THREE.Shape();
    topDogShape.moveTo(0, 0);
    topDogShape.lineTo(0.84, 0);
    topDogShape.lineTo(0.84, 0.17);
    topDogShape.lineTo(0, 0.19);
    topDogShape.closePath();
    const topDogGeom = new THREE.ExtrudeGeometry(topDogShape, {
      depth: 0.18,
      bevelEnabled: true,
      bevelThickness: 0.018,
      bevelSize: 0.015,
    });
    topDogGeom.translate(0, 0, -0.09);
    const topDogMesh = new THREE.Mesh(topDogGeom, castSilverBodyMat);
    topDogMesh.position.set(0.32, 2.71, 0);
    valveRoot.add(topDogMesh);

    // Lower pivot clevis bracket projecting right from cap
    const clevisShape = new THREE.Shape();
    clevisShape.moveTo(0, 0);
    clevisShape.lineTo(0.46, 0.04);
    clevisShape.absarc(0.46, 0.14, 0.1, -Math.PI / 2, Math.PI / 2, false);
    clevisShape.lineTo(0, 0.28);
    clevisShape.closePath();
    const clevisGeom = new THREE.ExtrudeGeometry(clevisShape, {
      depth: 0.22,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.015,
    });
    clevisGeom.translate(0, 0, -0.11);
    const clevisMesh = new THREE.Mesh(clevisGeom, castSilverBodyMat);
    clevisMesh.position.set(0.34, 2.38, 0);
    valveRoot.add(clevisMesh);

    // Pivot pin rivet at (0.80, 2.52)
    const pivotPin = new THREE.Mesh(
      new THREE.CylinderGeometry(0.065, 0.065, 0.28, 24),
      stainlessMachinedMat,
    );
    pivotPin.rotation.x = Math.PI / 2;
    pivotPin.position.set(0.8, 2.52, 0);
    valveRoot.add(pivotPin);

    // Curved Dog-Leg Lifting Lever Handle hanging down on the right (exact contour from photo)
    const leverShape = new THREE.Shape();
    leverShape.moveTo(0.76, 2.58);
    leverShape.lineTo(1.06, 2.55);
    leverShape.quadraticCurveTo(1.18, 2.53, 1.15, 2.36);
    leverShape.lineTo(0.75, 0.94);
    leverShape.absarc(0.66, 0.92, 0.09, -0.2, Math.PI + 0.2, true);
    leverShape.lineTo(0.97, 2.34);
    leverShape.quadraticCurveTo(0.99, 2.43, 0.88, 2.44);
    leverShape.lineTo(0.76, 2.44);
    leverShape.closePath();

    // Pull-cord hole at bottom tip of lever
    const eyeHole = new THREE.Path();
    eyeHole.absarc(0.66, 0.92, 0.042, 0, Math.PI * 2, false);
    leverShape.holes.push(eyeHole);

    const leverGeom = new THREE.ExtrudeGeometry(leverShape, {
      depth: 0.13,
      bevelEnabled: true,
      bevelThickness: 0.018,
      bevelSize: 0.015,
      curveSegments: 24,
    });
    leverGeom.translate(0, 0, -0.065);
    const leverMesh = new THREE.Mesh(leverGeom, castSilverBodyMat);
    valveRoot.add(leverMesh);

    // =========================================================================
    // 2. TALL WINDOWED SPRING BONNET & FLANGES (y = 0.20 to 2.06)
    // =========================================================================
    // Top Bonnet Flange Plate (y = 1.94 to 2.06) with front cutaway window
    valveRoot.add(
      buildThickCutawayCylinder(
        0.78,
        0.22,
        0.12,
        1.94,
        0.48,
        castSilverBodyMat,
        machinedCutSectionMat,
      ),
    );

    // Main Vertical Spring Bonnet Barrel (y = 0.30 to 1.94) with rectangular front cutaway window
    valveRoot.add(
      buildThickCutawayCylinder(
        0.58,
        0.44,
        1.64,
        0.3,
        0.64,
        castSilverBodyMat,
        machinedCutSectionMat,
      ),
    );

    // Dark inner back wall lining inside the spring bonnet for high contrast behind the chrome spring
    const bonnetBackLiner = new THREE.Mesh(
      new THREE.CylinderGeometry(0.435, 0.435, 1.64, 36, 1, true, Math.PI * 0.65, Math.PI * 0.7),
      darkCavityMat,
    );
    bonnetBackLiner.position.y = 1.12;
    valveRoot.add(bonnetBackLiner);

    // Small circular cast boss on the left side of the spring bonnet (y = 1.00, x = -0.58)
    const sideBoss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.15, 0.14, 24),
      castSilverBodyMat,
    );
    sideBoss.rotation.z = Math.PI / 2;
    sideBoss.position.set(-0.58, 1.0, -0.08);
    valveRoot.add(sideBoss);

    // Bottom Bonnet Flange (y = 0.16 to 0.30) + Matching Upper Body Flange (y = 0.02 to 0.16)
    valveRoot.add(
      buildThickCutawayCylinder(
        0.96,
        0.44,
        0.14,
        0.16,
        0.62,
        castSilverBodyMat,
        machinedCutSectionMat,
      ),
    );
    valveRoot.add(
      buildThickCutawayCylinder(
        0.94,
        0.54,
        0.14,
        0.02,
        0.62,
        castSilverBodyMat,
        machinedCutSectionMat,
      ),
    );

    // Bonnet-to-Body Stud Bolts + Hex Nuts on Left & Right Flange Ears
    for (const [bx, bz] of [
      [-0.77, 0.18],
      [-0.77, -0.35],
      [0.77, 0.18],
      [0.77, -0.35],
    ]) {
      const bolt = buildHexNutWithStud(
        0.11,
        0.11,
        0.07,
        stainlessMachinedMat,
        darkNozzleThroatMat,
      );
      bolt.position.set(bx, 0.3, bz);
      valveRoot.add(bolt);
    }

    // =========================================================================
    // 3. INTERNAL SPRING, WASHERS, THREADED SCREW & SPINDLE
    // =========================================================================
    const screwCompression =
      heightDelta !== null ? Math.max(-0.14, Math.min(0.14, -heightDelta * 0.08)) : 0;
    const upperWasherY = 1.58 - screwCompression;
    const lowerWasherY = 0.56;

    // Fine-Threaded Adjusting Screw descending through top bonnet into upper spring washer
    const threadedScrew = new THREE.Mesh(
      buildThreadedScrewGeometry(0.095, 0.52, 0.036, 0.014),
      stainlessMachinedMat,
    );
    threadedScrew.position.y = upperWasherY + 0.04;
    valveRoot.add(threadedScrew);

    // Upper Spring Washer (thick disc + tapered lower spring guide cone)
    const upperWasherPts = [
      new THREE.Vector2(0.09, 0.12),
      new THREE.Vector2(0.39, 0.12),
      new THREE.Vector2(0.39, 0.0),
      new THREE.Vector2(0.24, 0.0),
      new THREE.Vector2(0.19, -0.09),
      new THREE.Vector2(0.09, -0.09),
    ];
    const upperWasherMesh = new THREE.Mesh(
      new THREE.LatheGeometry(upperWasherPts, 40),
      polishedChromeMat,
    );
    upperWasherMesh.position.y = upperWasherY;
    valveRoot.add(upperWasherMesh);

    // Lower Spring Washer (thick disc + tapered upper spring guide cone)
    const lowerWasherPts = [
      new THREE.Vector2(0.09, 0.09),
      new THREE.Vector2(0.19, 0.09),
      new THREE.Vector2(0.24, 0.0),
      new THREE.Vector2(0.39, 0.0),
      new THREE.Vector2(0.39, -0.12),
      new THREE.Vector2(0.09, -0.12),
    ];
    const lowerWasherMesh = new THREE.Mesh(
      new THREE.LatheGeometry(lowerWasherPts, 40),
      polishedChromeMat,
    );
    lowerWasherMesh.position.y = lowerWasherY;
    valveRoot.add(lowerWasherMesh);

    // Gleaming 8.5-Coil Ground-End Helical Compression Spring
    const springMesh = new THREE.Mesh(
      buildGroundHelicalSpringGeometry(lowerWasherY, upperWasherY, 0.31, 0.046, 8.5),
      polishedChromeMat,
    );
    valveRoot.add(springMesh);

    // Central Polished Chrome Spindle / Stem
    const spindleMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.088, 0.088, 2.25, 32),
      polishedChromeMat,
    );
    spindleMesh.position.y = 0.55;
    valveRoot.add(spindleMesh);

    // =========================================================================
    // 4. LOWER VALVE BODY BOWL, LEFT DISCHARGE FLANGE & INTERNALS (y = -1.95 to 0.02)
    // =========================================================================
    // Sculpted Lower Valve Body Cutaway Shell
    valveRoot.add(
      buildThickCutawayCylinder(
        0.82,
        0.6,
        1.78,
        -1.76,
        0.62,
        castSilverBodyMat,
        machinedCutSectionMat,
      ),
    );

    const lowerBodyBackLiner = new THREE.Mesh(
      new THREE.CylinderGeometry(0.59, 0.59, 1.74, 36, 1, true, Math.PI * 0.65, Math.PI * 0.7),
      darkCavityMat,
    );
    lowerBodyBackLiner.position.y = -0.88;
    valveRoot.add(lowerBodyBackLiner);

    // Guide Plate & Center Boss at Bonnet-to-Body Interface (y = -0.02 to +0.10)
    const guidePlateMesh = buildThickCutawayCylinder(
      0.64,
      0.11,
      0.09,
      -0.02,
      0.42,
      polishedChromeMat,
      stainlessMachinedMat,
    );
    valveRoot.add(guidePlateMesh);

    const guideHub = new THREE.Mesh(
      new THREE.CylinderGeometry(0.22, 0.25, 0.16, 32),
      castSilverBodyMat,
    );
    guideHub.position.y = 0.12;
    valveRoot.add(guideHub);

    // Left-Side Heavy Discharge Outlet Neck & Raised-Face Bolted Flange (-X)
    const outletGroup = new THREE.Group();
    outletGroup.position.set(-0.72, -0.86, -0.04);

    // Flared transition neck
    const neckPts = [
      new THREE.Vector2(0.48, 0.0),
      new THREE.Vector2(0.58, 0.0),
      new THREE.Vector2(0.52, 0.25),
      new THREE.Vector2(0.52, 0.54),
      new THREE.Vector2(1.06, 0.56),
      new THREE.Vector2(1.06, 0.74),
      new THREE.Vector2(0.72, 0.74),
      new THREE.Vector2(0.72, 0.78),
      new THREE.Vector2(0.38, 0.78),
    ];
    const outletLathe = new THREE.Mesh(
      new THREE.LatheGeometry(neckPts, 48),
      castSilverBodyMat,
    );
    outletLathe.rotation.z = Math.PI / 2;
    outletGroup.add(outletLathe);

    // Recessed bolt holes around the left outlet flange face
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const hole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.072, 0.072, 0.2, 18),
        darkCavityMat,
      );
      hole.rotation.z = Math.PI / 2;
      hole.position.set(-0.65, Math.cos(a) * 0.86, Math.sin(a) * 0.86);
      outletGroup.add(hole);
    }
    valveRoot.add(outletGroup);

    // Bell-Shaped Stainless Disc Holder & Retention Collar (y = -0.95 to -0.35)
    const discHolderPts = [
      new THREE.Vector2(0.0, -0.22),
      new THREE.Vector2(0.33, -0.22),
      new THREE.Vector2(0.36, -0.14),
      new THREE.Vector2(0.35, -0.02),
      new THREE.Vector2(0.28, 0.06),
      new THREE.Vector2(0.16, 0.1),
      new THREE.Vector2(0.16, 0.24),
      new THREE.Vector2(0.2, 0.24),
      new THREE.Vector2(0.2, 0.3),
      new THREE.Vector2(0.11, 0.3),
      new THREE.Vector2(0.11, 0.45),
      new THREE.Vector2(0.0, 0.45),
    ];
    const discHolderMesh = new THREE.Mesh(
      new THREE.LatheGeometry(discHolderPts, 44),
      stainlessMachinedMat,
    );
    discHolderMesh.position.y = -0.68;
    valveRoot.add(discHolderMesh);

    // 4-Winged Lower Guide Vanes inside Nozzle Throat (y = -1.62 to -0.92, exact detail from photo!)
    const vaneShape = new THREE.Shape();
    vaneShape.moveTo(0.05, 0);
    vaneShape.lineTo(0.23, 0.04);
    vaneShape.lineTo(0.25, 0.56);
    vaneShape.quadraticCurveTo(0.27, 0.68, 0.14, 0.72);
    vaneShape.lineTo(0.05, 0.72);
    vaneShape.closePath();

    const vaneGeom = new THREE.ExtrudeGeometry(vaneShape, {
      depth: 0.048,
      bevelEnabled: true,
      bevelThickness: 0.008,
      bevelSize: 0.008,
    });
    vaneGeom.translate(0, 0, -0.024);

    for (let i = 0; i < 4; i++) {
      const vane = new THREE.Mesh(vaneGeom, polishedChromeMat);
      vane.position.y = -1.64;
      vane.rotation.y = (i * Math.PI) / 2 + Math.PI / 5;
      valveRoot.add(vane);
    }

    // Center dark sectioned hub between the 4 winged guide vanes
    const wingCore = new THREE.Mesh(
      new THREE.CylinderGeometry(0.11, 0.12, 0.72, 24),
      darkNozzleThroatMat,
    );
    wingCore.position.y = -1.28;
    valveRoot.add(wingCore);

    // Sectioned Nozzle Seat Throat + Crenellated Blowdown Adjusting Ring (y = -1.76 to -0.98)
    valveRoot.add(
      buildThickCutawayCylinder(
        0.36,
        0.25,
        0.78,
        -1.76,
        0.58,
        stainlessMachinedMat,
        darkNozzleThroatMat,
      ),
    );

    // Notched Blowdown Ring Collar around the top of the nozzle throat
    const blowdownRing = buildThickCutawayCylinder(
      0.43,
      0.35,
      0.16,
      -1.22,
      0.55,
      polishedChromeMat,
      machinedCutSectionMat,
    );
    valveRoot.add(blowdownRing);

    // Vertical gear notches around the blowdown ring
    for (let i = 0; i < 14; i++) {
      const a = Math.PI * 0.35 + (i / 13) * Math.PI * 1.3;
      const tooth = new THREE.Mesh(
        new THREE.BoxGeometry(0.03, 0.14, 0.03),
        darkCavityMat,
      );
      tooth.position.set(Math.sin(a) * 0.43, -1.14, -Math.cos(a) * 0.43);
      valveRoot.add(tooth);
    }

    // Right-Side Blowdown Ring Lock-Screw Boss, Hex Bolt & Pointed Needle Tip (+X, y = -1.24)
    const lockBoss = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.2, 0.28, 24),
      castSilverBodyMat,
    );
    lockBoss.rotation.z = Math.PI / 2;
    lockBoss.position.set(0.84, -1.24, 0.04);
    valveRoot.add(lockBoss);

    const lockHexHead = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.14, 0.16, 6),
      polishedChromeMat,
    );
    lockHexHead.rotation.z = Math.PI / 2;
    lockHexHead.position.set(1.04, -1.24, 0.04);
    valveRoot.add(lockHexHead);

    // Pointed pin tip extending inward from the right wall toward the blowdown ring
    const lockPinTip = new THREE.Mesh(
      new THREE.ConeGeometry(0.045, 0.26, 18),
      polishedChromeMat,
    );
    lockPinTip.rotation.z = Math.PI / 2;
    lockPinTip.position.set(0.52, -1.24, 0.04);
    valveRoot.add(lockPinTip);

    // Bottom Inlet Flange (y = -2.02 to -1.76) + Ring of 8 Heavy Stainless Hex Nuts
    const bottomFlange = new THREE.Mesh(
      new THREE.CylinderGeometry(1.18, 1.18, 0.24, 48),
      castSilverBodyMat,
    );
    bottomFlange.position.y = -1.88;
    valveRoot.add(bottomFlange);

    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.38;
      const nutAssembly = buildHexNutWithStud(
        0.135,
        0.13,
        0.03,
        polishedChromeMat,
        stainlessMachinedMat,
      );
      nutAssembly.position.set(Math.cos(a) * 0.94, -1.76, Math.sin(a) * 0.94);
      valveRoot.add(nutAssembly);
    }

    // Slight ¾ cutaway viewing angle matching the reference photo perspective
    valveRoot.rotation.y = -0.12;

    const tmpVec = new THREE.Vector3();
    const projectCallouts = () => {
      const stageRect = stageHost.getBoundingClientRect();
      const canvasRect = renderer.domElement.getBoundingClientRect();
      if (stageRect.width < 680 || canvasRect.width === 0) {
        setLines([]);
        return;
      }

      const nextLines: LineCoords[] = [];
      for (const item of calloutsRef.current) {
        const cardEl = cardRefs.current[item.id];
        if (!cardEl) continue;

        tmpVec.set(item.anchor[0], item.anchor[1], item.anchor[2]);
        valveRoot.localToWorld(tmpVec);
        tmpVec.project(camera);

        const ax =
          canvasRect.left - stageRect.left + (tmpVec.x * 0.5 + 0.5) * canvasRect.width;
        const ay =
          canvasRect.top - stageRect.top + (-tmpVec.y * 0.5 + 0.5) * canvasRect.height;

        const cardRect = cardEl.getBoundingClientRect();
        const tx =
          item.side === 'left'
            ? cardRect.right - stageRect.left
            : cardRect.left - stageRect.left;
        const ty = cardRect.top - stageRect.top + cardRect.height * 0.5;
        const ex = item.side === 'left' ? tx + 22 : tx - 22;
        const ey = ty;

        nextLines.push({
          id: item.id,
          ax,
          ay,
          ex,
          ey,
          tx,
          ty,
          accent: item.accent,
        });
      }
      setLines(nextLines);
    };

    let rafId = 0;
    const animate = () => {
      rafId = window.requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
      projectCallouts();
    };

    const ro = new ResizeObserver(() => {
      const w = Math.max(1, canvasHost.clientWidth);
      const h = Math.max(1, canvasHost.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      projectCallouts();
    });
    ro.observe(canvasHost);
    ro.observe(stageHost);

    rafId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.dispose();
      envTex.dispose();
      pmremGenerator.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
      renderer.dispose();
    };
  }, [heightDelta]);

  const leftCallouts = callouts.filter((c) => c.side === 'left');
  const rightCallouts = callouts.filter((c) => c.side === 'right');

  return (
    <section className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4 overflow-hidden">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Digital Twin · Cross-Section</h3>
        <span className="text-[11px] text-zinc-500">Drag to inspect</span>
      </div>

      {/* Faint CAD Grid Stage */}
      <div
        ref={stageRef}
        className="relative rounded-xl border border-zinc-200/70 dark:border-zinc-800/80 p-4 grid grid-cols-1 md:grid-cols-[1fr_minmax(260px,360px)_1fr] items-center gap-5 min-h-[29rem] bg-[linear-gradient(to_right,rgba(113,113,122,0.11)_1px,transparent_1px),linear-gradient(to_bottom,rgba(113,113,122,0.11)_1px,transparent_1px)] bg-[size:24px_24px]"
      >
        {/* SVG Leader Line Overlay */}
        <svg
          aria-hidden="true"
          className="pointer-events-none hidden md:block absolute inset-0 w-full h-full z-20 overflow-visible"
        >
          {lines.map((ln) => {
            const strokeColor = ln.accent ? '#dc3545' : '#71717a';
            return (
              <g key={ln.id}>
                <polyline
                  points={`${ln.tx},${ln.ty} ${ln.ex},${ln.ey} ${ln.ax},${ln.ay}`}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="1.4"
                  strokeDasharray={ln.accent ? undefined : '3 3'}
                  opacity="0.85"
                />
                <circle cx={ln.ax} cy={ln.ay} r="3.5" fill={strokeColor} />
                <circle
                  cx={ln.ax}
                  cy={ln.ay}
                  r="6.5"
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth="1"
                  opacity="0.45"
                />
              </g>
            );
          })}
        </svg>

        {/* Left Column: Spring Height Adjustment, Creep & Discharge */}
        <div className="flex flex-col justify-center gap-4 order-2 md:order-1 relative z-10">
          {leftCallouts.map((c) => (
            <div
              key={c.id}
              ref={(el) => {
                cardRefs.current[c.id] = el;
              }}
              className={`rounded-xl px-3.5 py-3 space-y-1 backdrop-blur-sm ${
                c.accent
                  ? 'border border-red-200/80 dark:border-red-900/50 bg-white/85 dark:bg-zinc-900/85'
                  : 'border border-zinc-200/80 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85'
              }`}
            >
              <div
                className={`text-[11px] font-medium ${
                  c.accent ? 'text-[#DC3545]' : 'text-zinc-500'
                }`}
              >
                {c.title}
              </div>
              <div className="text-sm font-semibold">{c.primary}</div>
              <div className="text-xs text-zinc-500">{c.secondary}</div>
            </div>
          ))}
        </div>

        {/* Center 3D Metallic Cross-Section Relief Valve */}
        <div
          ref={canvasWrapRef}
          aria-label="3D metallic cross-section digital twin of pressure relief valve"
          role="img"
          className="h-96 md:h-[28rem] w-full order-1 md:order-2 cursor-grab active:cursor-grabbing relative z-10"
        />

        {/* Right Column: Pop Pressures, Set Pressure & Health */}
        <div className="flex flex-col justify-center gap-5 order-3 relative z-10">
          {rightCallouts.map((c) => (
            <div
              key={c.id}
              ref={(el) => {
                cardRefs.current[c.id] = el;
              }}
              className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-white/85 dark:bg-zinc-900/85 backdrop-blur-sm px-3.5 py-3 space-y-1"
            >
              <div className="text-[11px] font-medium text-zinc-500">{c.title}</div>
              <div className="text-sm font-semibold">{c.primary}</div>
              <div className="text-xs text-zinc-500">{c.secondary}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
