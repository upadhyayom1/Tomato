import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ChevronDown, ChevronUp, Pause, Play, RotateCcw } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';

// Pre-allocated scratch math helpers (zero per-frame GC allocation)
const _vPos = new THREE.Vector3();
const _vTan = new THREE.Vector3();
const _vCamTarget = new THREE.Vector3();
const _vGoalCam = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _color = new THREE.Color();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createRoadTexture(isDark: boolean, maxAniso: number): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Base city block surface
  ctx.fillStyle = isDark ? '#202124' : '#EFECE6';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle park patch
  ctx.fillStyle = isDark ? '#213026' : '#DCE9D5';
  ctx.fillRect(36, 36, 120, 96);
  ctx.fillRect(348, 356, 126, 118);

  // Subtle water corner
  ctx.fillStyle = isDark ? '#1D2D3D' : '#CBE2F2';
  ctx.beginPath();
  ctx.moveTo(392, 0);
  ctx.quadraticCurveTo(420, 90, 512, 118);
  ctx.lineTo(512, 0);
  ctx.closePath();
  ctx.fill();

  // Secondary street grid
  ctx.strokeStyle = isDark ? '#2F3033' : '#DCD8CF';
  ctx.lineWidth = 10;
  for (let i = 0; i <= 512; i += 128) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }

  // Primary avenues
  ctx.fillStyle = isDark ? '#34363A' : '#FFFFFF';
  ctx.fillRect(236, 0, 40, 512);
  ctx.fillRect(0, 236, 512, 40);

  // Center dashed lane markings
  ctx.strokeStyle = isDark ? '#52555B' : '#D4D0C8';
  ctx.lineWidth = 2;
  ctx.setLineDash([12, 12]);
  ctx.beginPath();
  ctx.moveTo(256, 0);
  ctx.lineTo(256, 512);
  ctx.moveTo(0, 256);
  ctx.lineTo(512, 256);
  ctx.stroke();
  ctx.setLineDash([]);

  // Fine asphalt grain
  for (let i = 0; i < 650; i++) {
    const gx = (i * 97) % 512;
    const gy = (i * 193) % 512;
    ctx.fillStyle = isDark ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.025)';
    ctx.fillRect(gx, gy, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.anisotropy = Math.min(8, maxAniso);
  return tex;
}

function createContactShadow(radius: number): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
  grad.addColorStop(0, 'rgba(0,0,0,0.42)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 0.55,
  });
  const mesh = new THREE.Mesh(new THREE.CircleGeometry(radius, 24), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 0.02;
  return mesh;
}

/**
 * Composite 10-part procedural delivery scooter pivoted at bottom-center.
 */
function buildScooterModel(): THREE.Group {
  const group = new THREE.Group();

  const redPaint = new THREE.MeshPhysicalMaterial({
    color: 0xe53935,
    roughness: 0.24,
    metalness: 0.15,
    clearcoat: 0.85,
  });
  const creamBody = new THREE.MeshStandardMaterial({
    color: 0xf4f1ea,
    roughness: 0.35,
    metalness: 0.1,
  });
  const rubber = new THREE.MeshStandardMaterial({
    color: 0x1e2022,
    roughness: 0.9,
    metalness: 0.05,
  });
  const chrome = new THREE.MeshStandardMaterial({
    color: 0xd8dce0,
    roughness: 0.2,
    metalness: 0.9,
  });
  const headlampMat = new THREE.MeshStandardMaterial({
    color: 0xfff5d6,
    emissive: 0xffd580,
    emissiveIntensity: 0.9,
    roughness: 0.2,
  });

  // 1 & 2. Front & rear tires
  const wheelGeo = new THREE.CylinderGeometry(0.24, 0.24, 0.14, 18);
  wheelGeo.rotateZ(Math.PI / 2);
  const frontWheel = new THREE.Mesh(wheelGeo, rubber);
  frontWheel.position.set(0, 0.24, 0.62);
  frontWheel.castShadow = true;
  const rearWheel = new THREE.Mesh(wheelGeo, rubber);
  rearWheel.position.set(0, 0.24, -0.58);
  rearWheel.castShadow = true;
  group.add(frontWheel, rearWheel);

  // 3 & 4. Alloy wheel rims
  const rimGeo = new THREE.CylinderGeometry(0.13, 0.13, 0.16, 12);
  rimGeo.rotateZ(Math.PI / 2);
  const frontRim = new THREE.Mesh(rimGeo, chrome);
  frontRim.position.copy(frontWheel.position);
  const rearRim = new THREE.Mesh(rimGeo, chrome);
  rearRim.position.copy(rearWheel.position);
  group.add(frontRim, rearRim);

  // 5. Stepped chassis floorboard
  const deck = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.12, 1.05), rubber);
  deck.position.set(0, 0.34, 0.02);
  deck.castShadow = true;
  group.add(deck);

  // 6. Sculpted front apron fairing
  const fairing = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.66, 0.26), creamBody);
  fairing.position.set(0, 0.68, 0.48);
  fairing.rotation.x = -0.18;
  fairing.castShadow = true;
  group.add(fairing);

  // 7. Handlebar & mirrors
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.72, 10), chrome);
  bar.rotation.z = Math.PI / 2;
  bar.position.set(0, 1.02, 0.38);
  group.add(bar);

  // 8. Headlamp bezel
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 12), headlampMat);
  lamp.position.set(0, 0.88, 0.6);
  group.add(lamp);

  // 9. Padded rider seat
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.14, 0.56), rubber);
  seat.position.set(0, 0.66, -0.18);
  seat.castShadow = true;
  group.add(seat);

  // 10. Rear insulated Tomato red delivery box + reflective trim
  const box = new THREE.Mesh(new THREE.BoxGeometry(0.58, 0.54, 0.56), redPaint);
  box.position.set(0, 0.96, -0.58);
  box.castShadow = true;
  group.add(box);

  const trim = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.07, 0.58), creamBody);
  trim.position.set(0, 0.98, -0.58);
  group.add(trim);

  // Contact shadow grounding
  group.add(createContactShadow(1.05));
  return group;
}

/**
 * Composite 8-part Restaurant Storefront pivoted at bottom-center.
 */
function buildRestaurantModel(): THREE.Group {
  const group = new THREE.Group();
  const plinthMat = new THREE.MeshStandardMaterial({ color: 0xd6d3cd, roughness: 0.9 });
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xf7f4ee, roughness: 0.82 });
  const awningMat = new THREE.MeshStandardMaterial({ color: 0xe53935, roughness: 0.45 });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0x9ec5e6,
    roughness: 0.12,
    metalness: 0.15,
    clearcoat: 0.9,
  });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x5c4636, roughness: 0.78 });

  const plinth = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.18, 2.2), plinthMat);
  plinth.position.y = 0.09;
  plinth.receiveShadow = true;

  const body = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.55, 1.8), wallMat);
  body.position.y = 0.95;
  body.castShadow = true;
  body.receiveShadow = true;

  const parapet = new THREE.Mesh(new THREE.BoxGeometry(2.34, 0.18, 1.94), plinthMat);
  parapet.position.y = 1.81;
  parapet.castShadow = true;

  const awning = new THREE.Mesh(new THREE.BoxGeometry(2.35, 0.22, 0.65), awningMat);
  awning.position.set(0, 1.26, 1.05);
  awning.rotation.x = 0.35;
  awning.castShadow = true;

  for (let i = -1; i <= 1; i += 1) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.23, 0.67), stripeMat);
    stripe.position.set(i * 0.62, 1.26, 1.05);
    stripe.rotation.x = 0.35;
    group.add(stripe);
  }

  const windowGlass = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.65, 0.06), glassMat);
  windowGlass.position.set(-0.42, 0.75, 0.91);

  const door = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.92, 0.08), woodMat);
  door.position.set(0.56, 0.64, 0.91);

  const vent = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.22, 0.38, 12),
    new THREE.MeshStandardMaterial({ color: 0x6c727a, roughness: 0.35, metalness: 0.75 })
  );
  vent.position.set(-0.55, 2.08, -0.35);

  group.add(plinth, body, parapet, awning, windowGlass, door, vent, createContactShadow(1.75));
  return group;
}

/**
 * Composite 7-part Customer Home Destination pivoted at bottom-center.
 */
function buildHomeModel(): THREE.Group {
  const group = new THREE.Group();
  const baseMat = new THREE.MeshStandardMaterial({ color: 0x262626, roughness: 0.7 });
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xece9e2, roughness: 0.85 });
  const roofMat = new THREE.MeshStandardMaterial({ color: 0x3b3e42, roughness: 0.55, metalness: 0.25 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0xe53935, roughness: 0.35, metalness: 0.2 });

  const base = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.16, 2.1), baseMat);
  base.position.y = 0.08;
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.7, 1.25, 1.7), wallMat);
  body.position.y = 0.78;
  body.castShadow = true;
  const roof = new THREE.Mesh(new THREE.ConeGeometry(1.48, 0.85, 4), roofMat);
  roof.position.y = 1.82;
  roof.rotation.y = Math.PI / 4;
  roof.castShadow = true;
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.68, 0.08), baseMat);
  door.position.set(0, 0.5, 0.86);

  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.25, 0.045, 10, 40), accentMat);
  ring.rotation.x = Math.PI / 2;
  ring.position.y = 0.06;

  group.add(base, body, roof, door, ring, createContactShadow(1.45));
  return group;
}

export function DeliveryScene3D({
  orderLabel = 'TM1024',
  restaurantLabel = 'Nizam Dum House',
  destinationLabel = 'Ulsoor',
  className = 'w-full h-full min-h-[380px]',
}: {
  orderLabel?: string;
  restaurantLabel?: string;
  destinationLabel?: string;
  className?: string;
}) {
  const theme = useAppStore((s) => s.theme);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [playing, setPlaying] = useState(true);
  const [progress, setProgress] = useState(0.35);
  const [cameraPreset, setCameraPreset] = useState<'overview' | 'follow' | 'top'>('overview');

  const playingRef = useRef(playing);
  const progressRef = useRef(progress);
  const presetRef = useRef(cameraPreset);
  const themeRef = useRef(theme);
  const requestRenderRef = useRef<(() => void) | null>(null);
  const transitionGoalRef = useRef<{ pos: THREE.Vector3; target: THREE.Vector3 } | null>(null);

  playingRef.current = playing;
  presetRef.current = cameraPreset;
  themeRef.current = theme;

  useEffect(() => {
    progressRef.current = progress;
    requestRenderRef.current?.();
  }, [progress]);

  useEffect(() => {
    const preset = cameraPreset;
    if (preset === 'overview') {
      transitionGoalRef.current = {
        pos: new THREE.Vector3(11, 9.5, 12.5),
        target: new THREE.Vector3(0, 0.5, 0),
      };
    } else if (preset === 'top') {
      transitionGoalRef.current = {
        pos: new THREE.Vector3(0.1, 18.5, 4.5),
        target: new THREE.Vector3(0, 0, 0),
      };
    }
    requestRenderRef.current?.();
  }, [cameraPreset]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const isDark = themeRef.current === 'dark';

    const scene = new THREE.Scene();
    const skyColor = isDark ? 0x1a1b1e : 0xf2efe9;
    scene.background = new THREE.Color(skyColor);
    scene.fog = new THREE.Fog(skyColor, 22, 48);

    const camera = new THREE.PerspectiveCamera(
      42,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.1,
      100
    );
    camera.position.set(11, 9.5, 12.5);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // Studio environment reflection (works on every device)
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    // Balanced warm key + cool HemisphereLight fill
    const hemiLight = new THREE.HemisphereLight(isDark ? 0x9ab4d6 : 0xcce0f5, isDark ? 0x3b352f : 0x8b8274, 0.9);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1db, 1.55);
    keyLight.position.set(10, 16, 8);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -14;
    keyLight.shadow.camera.right = 14;
    keyLight.shadow.camera.top = 14;
    keyLight.shadow.camera.bottom = -14;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xd7e7ff, 0.45);
    rimLight.position.set(-10, 8, -10);
    scene.add(rimLight);

    // Procedural ground map plane extending to horizon fog
    const roadTex = createRoadTexture(isDark, renderer.capabilities.getMaxAnisotropy());
    const groundMat = new THREE.MeshStandardMaterial({
      map: roadTex,
      roughness: 0.92,
      metalness: 0.02,
      color: 0xffffff,
    });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(54, 54), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    // Subtle extruded city blocks around the corridor
    const blockCoords: [number, number, number, number, number][] = [
      [-6.5, -5.2, 2.8, 1.6, 2.2],
      [-2.2, -5.8, 2.2, 2.4, 2.0],
      [2.8, -5.5, 2.6, 1.9, 2.1],
      [6.8, -4.8, 2.4, 1.3, 2.3],
      [-6.4, 5.1, 2.6, 1.4, 2.2],
      [-1.5, 5.6, 2.9, 1.2, 1.9],
      [3.4, 5.2, 2.4, 2.2, 2.2],
      [7.2, 4.9, 2.2, 1.5, 2.0],
    ];
    const blockGeo = new THREE.BoxGeometry(1, 1, 1);
    const blockMat = new THREE.MeshStandardMaterial({
      color: isDark ? 0x2c2e33 : 0xe4e0d8,
      roughness: 0.85,
      metalness: 0.05,
    });
    for (const [bx, bz, bw, bh, bd] of blockCoords) {
      const m = new THREE.Mesh(blockGeo, blockMat);
      m.position.set(bx, bh / 2, bz);
      m.scale.set(bw, bh, bd);
      m.castShadow = true;
      m.receiveShadow = true;
      scene.add(m);
    }

    // Instanced trees (trunks + layered canopies)
    const treePositions: [number, number][] = [
      [-8.5, -1.8], [-7.9, 2.0], [-4.2, -2.8], [-3.8, 2.9],
      [0.6, -3.2], [0.9, 3.0], [4.5, -2.7], [4.8, 2.8],
      [8.2, -1.9], [8.5, 1.8], [-9.2, -6.5], [9.1, -6.2],
      [-9.0, 6.8], [9.0, 6.4], [-5.2, 0.2], [5.1, -0.4],
      [-2.1, -8.2], [2.4, -8.1], [-2.5, 8.0], [2.2, 8.1],
      [6.1, -7.8], [-6.2, -7.9],
    ];
    const trunkGeo = new THREE.CylinderGeometry(0.08, 0.12, 0.55, 8);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b5344, roughness: 0.92 });
    const crownGeo = new THREE.IcosahedronGeometry(0.46, 0);
    const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.82 });

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, treePositions.length);
    trunks.castShadow = true;
    crowns.castShadow = true;

    treePositions.forEach(([tx, tz], i) => {
      const s = 0.85 + ((i * 37) % 10) * 0.03;
      _mat.makeTranslation(tx, 0.275 * s, tz);
      _mat.scale(_vPos.set(s, s, s));
      trunks.setMatrixAt(i, _mat);

      _mat.makeTranslation(tx, 0.78 * s, tz);
      _mat.scale(_vPos.set(s, s * 1.15, s));
      crowns.setMatrixAt(i, _mat);

      _color.setHSL(0.32 + (i % 3) * 0.015, 0.28, isDark ? 0.32 : 0.48);
      crowns.setColorAt(i, _color);
    });
    trunks.computeBoundingSphere();
    crowns.computeBoundingSphere();
    scene.add(trunks, crowns);

    // Curved delivery corridor path
    const routeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-6.2, 0.08, 1.4),
      new THREE.Vector3(-3.0, 0.08, 0.2),
      new THREE.Vector3(0.0, 0.08, 0.0),
      new THREE.Vector3(3.1, 0.08, -0.5),
      new THREE.Vector3(6.1, 0.08, -1.6),
    ]);

    const tubeGeo = new THREE.TubeGeometry(routeCurve, 56, 0.11, 8, false);
    const tubeMat = new THREE.MeshStandardMaterial({
      color: isDark ? 0xff6259 : 0xe53935,
      emissive: isDark ? 0x611915 : 0x3b0d0c,
      emissiveIntensity: 0.45,
      roughness: 0.35,
    });
    scene.add(new THREE.Mesh(tubeGeo, tubeMat));

    // Composite hero models
    const restaurant = buildRestaurantModel();
    restaurant.position.set(-6.8, 0, 1.8);
    restaurant.rotation.y = 0.6;
    scene.add(restaurant);

    const home = buildHomeModel();
    home.position.set(6.7, 0, -2.0);
    home.rotation.y = -0.5;
    scene.add(home);

    const scooter = buildScooterModel();
    scene.add(scooter);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI / 2.15;
    controls.minDistance = 5;
    controls.maxDistance = 28;
    controls.target.set(0, 0.5, 0);

    controls.addEventListener('start', () => {
      transitionGoalRef.current = null;
    });

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    let disposed = false;
    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let lastTime = performance.now();

    function updateScooterTransform(t: number) {
      routeCurve.getPointAt(t, _vPos);
      routeCurve.getTangentAt(t, _vTan);
      scooter.position.set(_vPos.x, 0, _vPos.z);
      scooter.rotation.y = Math.atan2(_vTan.x, _vTan.z);
    }

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      if (!sync) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function stepFrame() {
      if (disposed) return;
      renderDirty = false;
      const now = performance.now();
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      if (playingRef.current) {
        let nextT = progressRef.current + dt * 0.085;
        if (nextT > 1) nextT = 0;
        progressRef.current = nextT;
      }

      updateScooterTransform(progressRef.current);

      if (presetRef.current === 'follow') {
        _vGoalCam.set(scooter.position.x + 3.2, 4.4, scooter.position.z + 5.6);
        _vCamTarget.set(scooter.position.x, 0.7, scooter.position.z);
        const k = 1 - Math.exp(-3.5 * dt);
        camera.position.lerp(_vGoalCam, k);
        controls.target.lerp(_vCamTarget, k);
      } else if (transitionGoalRef.current) {
        const k = 1 - Math.exp(-6 * dt);
        camera.position.lerp(transitionGoalRef.current.pos, k);
        controls.target.lerp(transitionGoalRef.current.target, k);
        if (camera.position.distanceTo(transitionGoalRef.current.pos) < 0.08) {
          transitionGoalRef.current = null;
        }
      }

      controls.update();
      renderer.render(scene, camera);

      const done = () => {
        renderBusy = false;
        if (disposed) return;
        if (renderDirty || playingRef.current || transitionGoalRef.current) {
          scheduleNext();
        }
      };

      if (isSoftwareGl) afterDraw(done);
      else done();
    }

    function scheduleNext() {
      if (disposed || renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = requestAnimationFrame(stepFrame);
    }

    requestRenderRef.current = scheduleNext;
    controls.addEventListener('change', () => {
      if (!playingRef.current) scheduleNext();
    });

    updateScooterTransform(progressRef.current);
    scheduleNext();

    const ro = new ResizeObserver(() => {
      if (!container || disposed) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      scheduleNext();
    });
    ro.observe(container);

    return () => {
      disposed = true;
      ro.disconnect();
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      controls.dispose();
      roadTex.dispose();
      envTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [theme]);

  return (
    <div
      data-testid="three-route-scene"
      className={`relative overflow-hidden bg-[#F2EFE9] dark:bg-[#1A1B1E] ${className}`}
    >
      {/* Isolated WebGL mount outside React HUD overlays */}
      <div ref={mountRef} className="w-full h-full" />

      {/* Minimal top-left context caption */}
      <div className="absolute left-3 top-3 z-10 px-3 py-1.5 rounded-[10px] bg-white/92 dark:bg-[#212121]/92 border border-[#EAEAEA] dark:border-[#353535] text-xs">
        <span className="font-display font-semibold text-[#171717] dark:text-[#F5F5F5]">
          3D Route Preview
        </span>
        <span className="mx-1.5 text-[#A3A3A3]">·</span>
        <span className="text-[#737373] dark:text-[#A3A3A3]">
          {orderLabel} ({restaurantLabel} to {destinationLabel})
        </span>
      </div>

      {/* Collapsible compact bottom control dock (solid/rgba surface, zero backdrop-blur over WebGL) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[94%]">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          aria-expanded={!dockCollapsed}
          aria-label={dockCollapsed ? 'Show 3D controls' : 'Hide 3D controls'}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-t-lg border border-b-0 border-[#EAEAEA] dark:border-[#353535] bg-white/95 dark:bg-[#212121]/95 text-[11px] font-medium text-[#525252] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] cursor-pointer"
        >
          {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {dockCollapsed ? 'Controls' : 'Hide'}
        </button>

        {!dockCollapsed && (
          <div className="flex flex-wrap items-center justify-center gap-2 px-3 py-2 rounded-[12px] border border-[#EAEAEA] dark:border-[#353535] bg-white/95 dark:bg-[#212121]/95 shadow-sm">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              aria-label={playing ? 'Pause rider simulation' : 'Play rider simulation'}
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#E53935] dark:bg-[#FF6259] text-white hover:bg-[#D32F2F] cursor-pointer shrink-0"
            >
              {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>

            <label className="flex items-center gap-2 text-xs text-[#737373] dark:text-[#A3A3A3]">
              <span className="sr-only">Route progress</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={progress}
                onChange={(e) => {
                  setPlaying(false);
                  setProgress(Number(e.target.value));
                }}
                className="w-24 sm:w-32 accent-[#E53935]"
              />
            </label>

            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#F4F4F5] dark:bg-[#2A2A2A]">
              {(['overview', 'follow', 'top'] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setCameraPreset(preset)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md capitalize cursor-pointer whitespace-nowrap ${
                    cameraPreset === preset
                      ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                      : 'text-[#737373] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5]'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setCameraPreset('overview');
                setProgress(0);
              }}
              aria-label="Reset 3D route"
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg border border-[#EAEAEA] dark:border-[#353535] text-[#525252] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] cursor-pointer shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
