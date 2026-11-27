import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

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

function buildHelicalSpringGeometry(
  yBottom: number,
  yTop: number,
  coilRadius: number,
  wireRadius: number,
  turns = 7.5,
): THREE.TubeGeometry {
  const points: THREE.Vector3[] = [];
  const totalSteps = 200;
  for (let i = 0; i <= totalSteps; i++) {
    const t = i / totalSteps;
    const angle = t * turns * Math.PI * 2;
    const y = yBottom + t * (yTop - yBottom);
    points.push(
      new THREE.Vector3(Math.cos(angle) * coilRadius, y, Math.sin(angle) * coilRadius),
    );
  }
  const curve = new THREE.CatmullRomCurve3(points);
  return new THREE.TubeGeometry(curve, 220, wireRadius, 14, false);
}

/**
 * Create a half-sectioned hollow sleeve (back hemisphere z <= 0 preserved,
 * front hemisphere z > 0 cut open toward camera) plus flat cut-plane wall strips at z = 0.
 */
function buildCutawaySleeve(
  rOuterTop: number,
  rOuterBottom: number,
  rInner: number,
  height: number,
  yCenter: number,
  bodyMat: THREE.Material,
  boreMat: THREE.Material,
  cutFaceMat: THREE.Material,
): THREE.Group {
  const group = new THREE.Group();
  // thetaStart = PI/2 (+X, z=0) through PI (-Z, back) to 3*PI/2 (-X, z=0)
  const thetaStart = Math.PI * 0.5;
  const thetaLength = Math.PI;

  const outer = new THREE.Mesh(
    new THREE.CylinderGeometry(
      rOuterTop,
      rOuterBottom,
      height,
      44,
      1,
      true,
      thetaStart,
      thetaLength,
    ),
    bodyMat,
  );
  outer.position.y = yCenter;
  group.add(outer);

  const inner = new THREE.Mesh(
    new THREE.CylinderGeometry(rInner, rInner, height, 44, 1, true, thetaStart, thetaLength),
    boreMat,
  );
  inner.position.y = yCenter;
  group.add(inner);

  // Machined cross-section cut faces on z = 0 (left and right walls)
  const avgOuter = 0.5 * (rOuterTop + rOuterBottom);
  const wallWidth = Math.max(0.04, avgOuter - rInner);
  const wallCenterR = rInner + wallWidth * 0.5;

  const leftCut = new THREE.Mesh(new THREE.PlaneGeometry(wallWidth, height), cutFaceMat);
  leftCut.position.set(-wallCenterR, yCenter, 0);
  group.add(leftCut);

  const rightCut = new THREE.Mesh(new THREE.PlaneGeometry(wallWidth, height), cutFaceMat);
  rightCut.position.set(wallCenterR, yCenter, 0);
  group.add(rightCut);

  // Top & bottom half-annulus caps so sectioned flanges look solid
  const topRing = new THREE.Mesh(
    new THREE.RingGeometry(rInner, rOuterTop, 40, 1, Math.PI, Math.PI),
    bodyMat,
  );
  topRing.rotation.x = -Math.PI / 2;
  topRing.position.y = yCenter + height * 0.5;
  group.add(topRing);

  const botRing = new THREE.Mesh(
    new THREE.RingGeometry(rInner, rOuterBottom, 40, 1, 0, Math.PI),
    bodyMat,
  );
  botRing.rotation.x = Math.PI / 2;
  botRing.position.y = yCenter - height * 0.5;
  group.add(botRing);

  return group;
}

export function ValveCrossSectionTwin({ telemetry }: { telemetry: ValveTwinTelemetry }) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [lines, setLines] = useState<LineCoords[]>([]);

  // Derived diagnostic metrics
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
      anchor: [-0.22, 2.38, 0],
    },
    {
      id: 'spring-coil',
      side: 'left',
      title: 'Spring Set & Creep',
      primary: `Creep ${fmtSigned(telemetry.inServiceCreepMm ?? null, 'mm')}`,
      secondary: `Repeatability ${fmtNum(repeatPct, '%')}`,
      accent: true,
      anchor: [-0.45, 1.28, 0],
    },
    {
      id: 'disc-seat',
      side: 'right',
      title: 'Pop Pressures',
      primary: `1st ${fmtNum(p1, 'bar')} · 2nd ${fmtNum(p2, 'bar')}`,
      secondary: `Drift ${fmtSigned(driftPct, '%')}`,
      anchor: [0.42, -0.48, 0],
    },
    {
      id: 'outlet-chamber',
      side: 'right',
      title: 'Reseat & Blowdown',
      primary: `Reseat ${fmtNum(rs, 'bar')}`,
      secondary: `Blowdown ${fmtNum(blowdownPct, '%')}`,
      anchor: [1.45, -0.25, 0],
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
      anchor: [0.44, -1.65, 0],
    },
  ];

  // Store latest callout anchors in a ref so the Three.js render loop always projects fresh targets
  const calloutsRef = useRef<CalloutItem[]>(callouts);
  calloutsRef.current = callouts;

  useEffect(() => {
    const canvasHost = canvasWrapRef.current;
    const stageHost = stageRef.current;
    if (!canvasHost || !stageHost) return;

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(
      34,
      Math.max(1, canvasHost.clientWidth) / Math.max(1, canvasHost.clientHeight),
      0.1,
      50,
    );
    camera.position.set(0.35, 0.35, 8.6);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(canvasHost.clientWidth, canvasHost.clientHeight);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    canvasHost.innerHTML = '';
    canvasHost.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 6.2;
    controls.maxDistance = 11.5;
    controls.minPolarAngle = Math.PI * 0.28;
    controls.maxPolarAngle = Math.PI * 0.72;
    controls.minAzimuthAngle = -Math.PI * 0.28;
    controls.maxAzimuthAngle = Math.PI * 0.28;
    controls.target.set(0.08, 0.25, 0);
    controls.update();

    // Clean engineering studio lighting
    const ambient = new THREE.AmbientLight(0xffffff, 1.35);
    scene.add(ambient);

    const keyLight = new THREE.DirectionalLight(0xffffff, 2.1);
    keyLight.position.set(4.5, 6.5, 6.0);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x94a3b8, 1.2);
    rimLight.position.set(-5.0, 2.0, 3.5);
    scene.add(rimLight);

    // Materials
    const castBodyMat = new THREE.MeshStandardMaterial({
      color: 0x52525b,
      metalness: 0.68,
      roughness: 0.34,
      side: THREE.DoubleSide,
    });
    const innerBoreMat = new THREE.MeshStandardMaterial({
      color: 0x27272a,
      metalness: 0.45,
      roughness: 0.55,
      side: THREE.DoubleSide,
    });
    const cutFaceMat = new THREE.MeshStandardMaterial({
      color: 0x991b1b,
      metalness: 0.25,
      roughness: 0.5,
      side: THREE.DoubleSide,
    });
    const steelInternalsMat = new THREE.MeshStandardMaterial({
      color: 0xd4d4d8,
      metalness: 0.82,
      roughness: 0.22,
    });
    const springMat = new THREE.MeshStandardMaterial({
      color: 0xdc3545,
      metalness: 0.55,
      roughness: 0.28,
    });

    const condUpper = (telemetry.predictedCondition ?? 'OK').toUpperCase();
    const seatColor =
      condUpper === 'FAILED'
        ? 0xdc3545
        : condUpper === 'SERVICE_OR_DRIFT'
          ? 0xd97706
          : 0x10b981;
    const discSeatMat = new THREE.MeshStandardMaterial({
      color: seatColor,
      metalness: 0.62,
      roughness: 0.25,
    });

    const valveRoot = new THREE.Group();
    scene.add(valveRoot);

    // 1. Bottom Inlet Flange & Inlet Nozzle Throat (sectioned)
    valveRoot.add(
      buildCutawaySleeve(1.22, 1.22, 0.42, 0.24, -2.28, castBodyMat, innerBoreMat, cutFaceMat),
    );
    valveRoot.add(
      buildCutawaySleeve(0.68, 0.74, 0.42, 1.56, -1.38, castBodyMat, innerBoreMat, cutFaceMat),
    );

    // 2. Valve Body Bowl (sectioned)
    valveRoot.add(
      buildCutawaySleeve(1.16, 0.96, 0.88, 1.22, -0.22, castBodyMat, innerBoreMat, cutFaceMat),
    );

    // 3. Side Discharge Outlet Port & Flange (+X, half-sectioned)
    const outletGroup = new THREE.Group();
    const outPipe = buildCutawaySleeve(
      0.56,
      0.56,
      0.38,
      1.05,
      0,
      castBodyMat,
      innerBoreMat,
      cutFaceMat,
    );
    outPipe.rotation.z = -Math.PI / 2;
    outPipe.position.set(1.38, -0.25, 0);
    outletGroup.add(outPipe);

    const outFlange = buildCutawaySleeve(
      0.92,
      0.92,
      0.38,
      0.18,
      0,
      castBodyMat,
      innerBoreMat,
      cutFaceMat,
    );
    outFlange.rotation.z = -Math.PI / 2;
    outFlange.position.set(1.94, -0.25, 0);
    outletGroup.add(outFlange);
    valveRoot.add(outletGroup);

    // 4. Bolted Bonnet Flange & Spring Bonnet (sectioned)
    valveRoot.add(
      buildCutawaySleeve(1.25, 1.25, 0.66, 0.22, 0.42, castBodyMat, innerBoreMat, cutFaceMat),
    );
    valveRoot.add(
      buildCutawaySleeve(0.84, 0.88, 0.66, 1.72, 1.38, castBodyMat, innerBoreMat, cutFaceMat),
    );

    // 5. Top Bonnet Cap / Adjusting Screw Housing (sectioned)
    valveRoot.add(
      buildCutawaySleeve(0.48, 0.64, 0.22, 0.62, 2.52, castBodyMat, innerBoreMat, cutFaceMat),
    );

    // --- Full 360° Internal Moving Assembly (visible inside cutaway) ---
    const screwCompression =
      heightDelta !== null ? Math.max(-0.14, Math.min(0.14, -heightDelta * 0.08)) : 0;
    const upperWasherY = 1.98 - screwCompression;
    const lowerWasherY = 0.56;

    // Precision Nozzle Seat Ring
    const seatRing = new THREE.Mesh(
      new THREE.CylinderGeometry(0.54, 0.56, 0.1, 44),
      steelInternalsMat,
    );
    seatRing.position.y = -0.56;
    valveRoot.add(seatRing);

    // Valve Disc & Disc Holder (condition-highlighted)
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(0.52, 0.54, 0.14, 44),
      discSeatMat,
    );
    disc.position.y = -0.44;
    valveRoot.add(disc);

    const discHolder = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.56, 0.34, 40),
      steelInternalsMat,
    );
    discHolder.position.y = -0.22;
    valveRoot.add(discHolder);

    // Central Spindle / Stem
    const spindle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.085, 0.085, 3.35, 28),
      steelInternalsMat,
    );
    spindle.position.y = 1.25;
    valveRoot.add(spindle);

    // Lower & Upper Spring Washers
    const lowerWasher = new THREE.Mesh(
      new THREE.CylinderGeometry(0.54, 0.54, 0.1, 36),
      steelInternalsMat,
    );
    lowerWasher.position.y = lowerWasherY;
    valveRoot.add(lowerWasher);

    const upperWasher = new THREE.Mesh(
      new THREE.CylinderGeometry(0.54, 0.54, 0.1, 36),
      steelInternalsMat,
    );
    upperWasher.position.y = upperWasherY;
    valveRoot.add(upperWasher);

    // Helical Compression Spring
    const springMesh = new THREE.Mesh(
      buildHelicalSpringGeometry(lowerWasherY + 0.06, upperWasherY - 0.06, 0.43, 0.068, 7.5),
      springMat,
    );
    valveRoot.add(springMesh);

    // Threaded Adjusting Screw & Hex Locknut
    const adjScrew = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.19, 0.78, 32),
      steelInternalsMat,
    );
    adjScrew.position.y = upperWasherY + 0.44;
    valveRoot.add(adjScrew);

    const lockNut = new THREE.Mesh(
      new THREE.CylinderGeometry(0.32, 0.32, 0.14, 6),
      discSeatMat,
    );
    lockNut.position.y = 2.42;
    valveRoot.add(lockNut);

    // Project 3D anchor positions into stage SVG coordinates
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

    // Set a crisp static ¾ cutaway engineering angle; user drags to orbit
    valveRoot.rotation.y = -0.16;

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
  }, [heightDelta, telemetry.predictedCondition]);

  const leftCallouts = callouts.filter((c) => c.side === 'left');
  const rightCallouts = callouts.filter((c) => c.side === 'right');

  return (
    <section className="rounded-2xl border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/80 backdrop-blur-sm p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold">Digital Twin · Cross-Section</h3>
        <span className="text-[11px] text-zinc-500">Drag to inspect</span>
      </div>

      <div
        ref={stageRef}
        className="relative grid grid-cols-1 md:grid-cols-[1fr_minmax(250px,320px)_1fr] items-center gap-5 min-h-[25rem]"
      >
        {/* SVG Leader Line Overlay (Desktop / Landscape Tablet) */}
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

        {/* Left Column: Spring & Height Adjustment Pointers */}
        <div className="flex flex-col justify-center gap-6 order-2 md:order-1 relative z-10">
          {leftCallouts.map((c) => (
            <div
              key={c.id}
              ref={(el) => {
                cardRefs.current[c.id] = el;
              }}
              className="rounded-xl border border-red-200/80 dark:border-red-900/50 bg-red-50/40 dark:bg-red-950/20 px-3.5 py-3 space-y-1"
            >
              <div className="text-[11px] font-medium text-[#DC3545]">{c.title}</div>
              <div className="text-sm font-semibold">{c.primary}</div>
              <div className="text-xs text-zinc-500">{c.secondary}</div>
            </div>
          ))}
        </div>

        {/* Center 3D Cross-Section Relief Valve Canvas */}
        <div
          ref={canvasWrapRef}
          aria-label="3D cross-section digital twin of pressure relief valve"
          role="img"
          className="h-88 md:h-96 w-full order-1 md:order-2 cursor-grab active:cursor-grabbing relative z-10"
        />

        {/* Right Column: Pop, Reseat, Set Pressure & Health Pointers */}
        <div className="flex flex-col justify-center gap-4 order-3 relative z-10">
          {rightCallouts.map((c) => (
            <div
              key={c.id}
              ref={(el) => {
                cardRefs.current[c.id] = el;
              }}
              className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/50 px-3.5 py-3 space-y-1"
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
