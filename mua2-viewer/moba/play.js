// Modo Jogar: arena circular de treino com dummy NPC, movimentação/ataque estilo
// League of Legends e mecânicas Q/W/E/R do Homem-Aranha (sem valores de dano).
// Loop de simulação em passo fixo (accumulator), subsistemas desacoplados e
// telegraphs reutilizáveis (sem alocação por frame).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { loadCharacterAssets, loadModel, combineClips } from './shared.js?v=4';

const $ = (id) => document.getElementById(id);

const ARENA_RADIUS = 9;
const SIM_DT = 1 / 60;
const DUMMY_ID = 'latveriansoldier_medium_pro_1';
const SKILL_COLORS = { q: '#62d7ff', w: '#57d38c', e: '#c79cff', r: '#e62429' };

const MOVE_SPEED = 5.5;
const ATTACK_RANGE = 2.3;
const ATTACK_PERIOD = 0.85;
const Q_MIN = 2.5, Q_MAX = 8, Q_CHARGE_TIME = 1.2, Q_CD = 6, Q_LAND_RADIUS = 2.0;
const W_CD = 8, W_KNOCK = 6;
const E_RANGE = 7, E_WIDTH = 1.3, E_PROJ_SPEED = 14, E_ROOT = 2.0, E_CD = 7;
const R_RANGE = 3.2, R_CD = 20, COCOON_TIME = 3.0;
const COOLDOWNS = { q: Q_CD, w: W_CD, e: E_CD, r: R_CD };

let booted = false;
let active = false;
let renderer, scene, camera, clock, cameraRig;
let player, dummy, telegraphs, hud;
let bindings = {}, groups = [], playerId = 'spiderman';
let accumulator = 0;
const projectiles = [];

const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const aimPoint = new THREE.Vector3(0, 0, 0);
const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
// A frente visual do modelo extraído é o +X local, não o +Z.
const faceAngle = (dir) => Math.atan2(-dir.z, dir.x);

function clampToArena(pos) {
  const len = Math.hypot(pos.x, pos.z);
  if (len > ARENA_RADIUS - 0.6) {
    const k = (ARENA_RADIUS - 0.6) / len;
    pos.x *= k; pos.z *= k;
  }
}

function setState(next) {
  if (player.state === next) return;
  player.state = next;
  player.loco = null;
}

// ---------- bindings ----------
function skillBinding(slot, mode) {
  const b = bindings[playerId]?.skills?.[slot];
  if (!b) return null;
  return b.modes ? b.modes[mode || 'combo'] : b;
}
function bindingNames(v) {
  if (!v) return [];
  if (Array.isArray(v.sequence) && v.sequence.length) return v.sequence;
  if (v.clip) return [v.clip];
  if (v.group) {
    const g = groups.find((x) => x.id === v.group);
    return g ? (g.presentation || g.clips || []) : [];
  }
  return [];
}
const bindingSpeed = (v) => v?.speed || 1;

// ---------- mundo ----------
function buildArena() {
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(ARENA_RADIUS, 72),
    new THREE.MeshStandardMaterial({ color: 0x11161f, roughness: 0.95, metalness: 0.05 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const edge = new THREE.Mesh(
    new THREE.RingGeometry(ARENA_RADIUS - 0.12, ARENA_RADIUS, 96),
    new THREE.MeshBasicMaterial({ color: 0x62d7ff, transparent: true, opacity: 0.5, side: THREE.DoubleSide }),
  );
  edge.rotation.x = -Math.PI / 2;
  edge.position.y = 0.02;
  scene.add(edge);

  for (const r of [3, 6]) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(r - 0.03, r, 72),
      new THREE.MeshBasicMaterial({ color: 0x2a3140, transparent: true, opacity: 0.6, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.015;
    scene.add(ring);
  }
}

function prepareModel(model) {
  model.traverse((node) => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) {
      m.envMapIntensity = 0.7;
      if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
      m.side = THREE.DoubleSide;
    }
  });
  const box = new THREE.Box3().setFromObject(model);
  model.position.y -= box.min.y;
}

// ---------- jogador ----------
function createPlayer(model, clips) {
  prepareModel(model);
  const root = new THREE.Group();
  root.add(model);
  root.position.set(0, 0, 5.5);
  scene.add(root);
  const mixer = new THREE.AnimationMixer(model);

  const p = {
    root, model, mixer, clips,
    pos: root.position, facing: Math.PI / 2, state: 'idle', loco: null,
    moveTarget: null, attackTarget: null,
    attackTimer: 0, comboIndex: 0,
    charge: 0, charging: false, castTimer: 0, air: null,
    cooldowns: { q: 0, w: 0, e: 0, r: 0 },
    currentAction: null,
  };

  p.play = (name, { loop = false, speed = 1 } = {}) => {
    const clip = clips[name];
    if (!clip) return null;
    mixer.stopAllAction();
    const action = mixer.clipAction(clip);
    action.reset();
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = !loop;
    action.timeScale = speed;
    action.play();
    p.currentAction = action;
    return action;
  };

  p.playNames = (names, { speed = 1 } = {}) => {
    const combined = combineClips(clips, names);
    if (!combined.tracks.length) return null;
    mixer.stopAllAction();
    const action = mixer.clipAction(combined);
    action.reset();
    action.setLoop(THREE.LoopOnce, 1);
    action.clampWhenFinished = true;
    action.timeScale = speed;
    action.play();
    p.currentAction = action;
    return combined.duration / speed;
  };

  p.startLeap = (target, duration, height, onLand) => {
    p.air = { from: p.pos.clone(), to: target.clone(), t: 0, duration, height, onLand };
    setState('air');
    const dir = tmpV.copy(target).sub(p.pos);
    p.facing = faceAngle(dir);
  };

  p.update = (dt) => {
    for (const k of Object.keys(p.cooldowns)) p.cooldowns[k] = Math.max(0, p.cooldowns[k] - dt);
    mixer.update(dt);

    if (p.air) {
      const a = p.air;
      a.t += dt;
      const k = clamp(a.t / a.duration, 0, 1);
      p.pos.lerpVectors(a.from, a.to, k);
      p.pos.y = Math.sin(k * Math.PI) * a.height;
      if (k >= 1) {
        p.pos.y = 0;
        p.air = null;
        setState('idle');
        if (a.onLand) a.onLand();
      }
      p.root.rotation.y = p.facing;
      return;
    }

    switch (p.state) {
      case 'move': {
        if (p.loco !== 'run') { p.play('run', { loop: true }); p.loco = 'run'; }
        const dir = tmpV.copy(p.moveTarget).sub(p.pos); dir.y = 0;
        const dist = dir.length();
        if (dist < 0.12) {
          p.moveTarget = null;
          setState(p.attackTarget ? 'attack' : 'idle');
          break;
        }
        dir.normalize();
        p.pos.addScaledVector(dir, Math.min(MOVE_SPEED * dt, dist));
        p.facing = faceAngle(dir);
        break;
      }
      case 'attack': {
        if (!dummy) { setState('idle'); break; }
        const dir = tmpV.copy(dummy.pos).sub(p.pos); dir.y = 0;
        const dist = dir.length();
        p.facing = faceAngle(dir);
        if (dist > ATTACK_RANGE) {
          if (p.loco !== 'run') { p.play('run', { loop: true }); p.loco = 'run'; }
          p.pos.addScaledVector(dir.normalize(), MOVE_SPEED * dt);
        } else {
          if (p.loco !== 'idle') { p.play('idle', { loop: true }); p.loco = 'idle'; }
          p.attackTimer -= dt;
          if (p.attackTimer <= 0) {
            p.attackTimer = ATTACK_PERIOD;
            const names = ['attack_light1', 'attack_light2', 'attack_light3'];
            p.play(names[p.comboIndex % 3]);
            p.comboIndex += 1;
            dummy.hit();
          }
        }
        break;
      }
      case 'charge': {
        p.charge = clamp(p.charge + dt / Q_CHARGE_TIME, 0, 1);
        break;
      }
      case 'cast': {
        p.castTimer -= dt;
        if (p.castTimer <= 0) setState('idle');
        break;
      }
      default: {
        if (p.loco !== 'idle') { p.play('idle', { loop: true }); p.loco = 'idle'; }
        break;
      }
    }
    p.root.rotation.y = p.facing;
    clampToArena(p.pos);
  };

  p.play('idle', { loop: true });
  p.loco = 'idle';
  return p;
}

// ---------- dummy ----------
function createDummy(model) {
  prepareModel(model);
  const root = new THREE.Group();
  root.add(model);
  root.position.set(0, 0, -1);
  scene.add(root);
  const materials = [];
  model.traverse((n) => {
    if (n.isMesh) {
      const mats = Array.isArray(n.material) ? n.material : [n.material];
      for (const m of mats) { m.emissive = new THREE.Color(0xffffff); m.emissiveIntensity = 0; materials.push(m); }
    }
  });
  const rootRing = new THREE.Mesh(
    new THREE.RingGeometry(0.7, 0.85, 40),
    new THREE.MeshBasicMaterial({ color: 0xc79cff, transparent: true, opacity: 0.7, side: THREE.DoubleSide }),
  );
  rootRing.rotation.x = -Math.PI / 2;
  rootRing.position.y = 0.03;
  rootRing.visible = false;
  root.add(rootRing);

  const d = {
    root, pos: root.position, model, materials, rootRing,
    hits: 0, flash: 0, rootTimer: 0, air: null, vel: new THREE.Vector3(),
  };
  d.hit = () => { d.hits += 1; d.flash = 1; };
  d.knockback = (dir, strength) => { d.vel.addScaledVector(dir, strength); };
  d.launch = (height) => { d.air = { t: 0, duration: 1.2, height }; };
  d.rootFor = (t) => { d.rootTimer = t; };
  d.update = (dt) => {
    d.flash = Math.max(0, d.flash - dt * 3);
    for (const m of d.materials) m.emissiveIntensity = d.flash * 0.55;
    if (d.air) {
      d.air.t += dt;
      const k = clamp(d.air.t / d.air.duration, 0, 1);
      d.pos.y = Math.sin(k * Math.PI) * d.air.height;
      if (k >= 1) { d.pos.y = 0; d.air = null; }
    } else {
      d.pos.y = 0;
    }
    d.pos.addScaledVector(d.vel, dt);
    d.vel.multiplyScalar(Math.max(0, 1 - dt * 4));
    clampToArena(d.pos);
    d.rootTimer = Math.max(0, d.rootTimer - dt);
    d.rootRing.visible = d.rootTimer > 0;
  };
  return d;
}

// ---------- telegraphs (meshes reutilizáveis) ----------
function createTelegraphs() {
  const flat = (geo, color, opacity) => {
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  };
  const qFill = flat(new THREE.CircleGeometry(1, 48), 0x62d7ff, 0.16);
  const qEdge = flat(new THREE.RingGeometry(0.97, 1, 48), 0x62d7ff, 0.55);
  const qMarker = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), new THREE.MeshBasicMaterial({ color: 0x62d7ff, transparent: true, opacity: 0.9 }));
  qMarker.visible = false;
  scene.add(qMarker);

  const ePivot = new THREE.Group();
  ePivot.visible = false;
  scene.add(ePivot);
  const eRect = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xc79cff, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide }));
  eRect.rotation.x = Math.PI / 2;
  ePivot.add(eRect);

  const aim = flat(new THREE.RingGeometry(0.26, 0.33, 32), 0xffffff, 0.45);
  aim.visible = true;

  return {
    qShow(radius, pos, marker) {
      qFill.visible = qEdge.visible = qMarker.visible = true;
      qFill.scale.setScalar(radius); qEdge.scale.setScalar(radius);
      qFill.position.set(pos.x, 0.02, pos.z); qEdge.position.set(pos.x, 0.025, pos.z);
      qMarker.position.set(marker.x, 0.12, marker.z);
    },
    qHide() { qFill.visible = qEdge.visible = qMarker.visible = false; },
    eShow(pos, dir, range, width) {
      ePivot.visible = true;
      ePivot.position.set(pos.x, 0.02, pos.z);
      ePivot.rotation.y = Math.atan2(dir.x, dir.z);
      eRect.scale.set(width, range, 1);
      eRect.position.z = range / 2;
    },
    eHide() { ePivot.visible = false; },
    aimAt(pt) { aim.position.set(pt.x, 0.02, pt.z); },
  };
}

// ---------- projéteis ----------
function spawnProjectile(dir) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 10), new THREE.MeshBasicMaterial({ color: 0xc79cff }));
  mesh.position.copy(player.pos).setY(1.1);
  scene.add(mesh);
  projectiles.push({ mesh, dir: dir.clone(), traveled: 0 });
}
function updateProjectiles(dt) {
  for (let i = projectiles.length - 1; i >= 0; i -= 1) {
    const pr = projectiles[i];
    const step = E_PROJ_SPEED * dt;
    pr.mesh.position.addScaledVector(pr.dir, step);
    pr.traveled += step;
    const hitDummy = dummy && pr.mesh.position.distanceTo(tmpV.copy(dummy.pos).setY(1.1)) < 0.9;
    if (hitDummy) { dummy.rootFor(E_ROOT); dummy.hit(); }
    if (hitDummy || pr.traveled >= E_RANGE) {
      scene.remove(pr.mesh);
      pr.mesh.geometry.dispose();
      pr.mesh.material.dispose();
      projectiles.splice(i, 1);
    }
  }
}

// ---------- skills ----------
function busy() { return player.state === 'cast' || player.state === 'air' || player.charging; }

function startQ() {
  if (player.cooldowns.q > 0 || busy()) return;
  player.charging = true;
  player.charge = 0;
  setState('charge');
  player.play('jump_smash_hold', { loop: true });
}
function releaseQ() {
  if (!player.charging) return;
  player.charging = false;
  const dist = lerp(Q_MIN, Q_MAX, player.charge);
  const dir = tmpV.copy(aimPoint).sub(player.pos); dir.y = 0;
  if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
  dir.normalize();
  const target = tmpV2.copy(player.pos).addScaledVector(dir, dist); target.y = 0;
  clampToArena(target);
  telegraphs.qHide();
  player.play('power_19');
  player.cooldowns.q = Q_CD;
  player.startLeap(target, 0.5, 1.6, () => {
    if (dummy && dummy.pos.distanceTo(player.pos) < Q_LAND_RADIUS) dummy.launch(0.6);
  });
}
function castW() {
  if (player.cooldowns.w > 0 || busy()) return;
  const names = bindingNames(skillBinding('w'));
  player.cooldowns.w = W_CD;
  if (dummy) {
    const away = tmpV.copy(dummy.pos).sub(player.pos); away.y = 0; away.normalize();
    const behind = tmpV2.copy(dummy.pos).addScaledVector(away, 1.7); behind.y = 0;
    clampToArena(behind);
    player.playNames(names.length ? names : ['jump_start', 'attack_knockback2', 'jump_land']);
    player.startLeap(behind, 0.28, 1.0, () => dummy.knockback(away, W_KNOCK));
  } else {
    const dir = tmpV.copy(aimPoint).sub(player.pos); dir.y = 0; dir.normalize();
    const target = tmpV2.copy(player.pos).addScaledVector(dir, 3); target.y = 0;
    clampToArena(target);
    player.playNames(names.length ? names : ['jump_start', 'jump_land']);
    player.startLeap(target, 0.3, 1.0);
  }
}
function castE() {
  if (player.cooldowns.e > 0 || busy()) return;
  const v = skillBinding('e');
  const names = bindingNames(v);
  const speed = bindingSpeed(v);
  const dir = tmpV.copy(aimPoint).sub(player.pos); dir.y = 0;
  if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
  dir.normalize();
  const dur = player.playNames(names.length ? names : ['fusion_attack_tornado_start', 'fusion_attack_tornado_loop', 'fusion_attack_tornado_end'], { speed }) || 2;
  player.castTimer = dur;
  setState('cast');
  player.facing = faceAngle(dir);
  telegraphs.eShow(player.pos, dir, E_RANGE, E_WIDTH);
  spawnProjectile(dir);
  player.cooldowns.e = E_CD;
}
function castR(cocoon) {
  if (player.cooldowns.r > 0 || busy()) return;
  player.cooldowns.r = R_CD;
  if (cocoon) {
    const v = skillBinding('r', 'cocoon');
    player.play(v?.clip || 'blocking', { loop: true });
    player.castTimer = COCOON_TIME;
    setState('cast');
    player.cocoon = true;
    return;
  }
  const v = skillBinding('r', 'combo');
  const clip = v?.clip || 'fusion_grab_rodeo';
  const doRodeo = () => {
    player.play(clip);
    player.castTimer = (player.clips[clip]?.duration || 7.5);
    setState('cast');
    if (dummy) { dummy.launch(1.4); dummy.hit(); }
  };
  if (dummy && dummy.pos.distanceTo(player.pos) > R_RANGE) {
    const near = tmpV.copy(dummy.pos).addScaledVector(tmpV2.copy(player.pos).sub(dummy.pos).setY(0).normalize(), 1.6);
    near.y = 0; clampToArena(near);
    player.startLeap(near, 0.3, 1.0, doRodeo);
  } else {
    doRodeo();
  }
}

// ---------- HUD ----------
function createHud() {
  const wrap = $('play-hud-skills');
  wrap.innerHTML = '';
  const slots = {};
  for (const k of ['q', 'w', 'e', 'r']) {
    const el = document.createElement('div');
    el.className = 'play-skill';
    el.style.setProperty('--skill-color', SKILL_COLORS[k]);
    el.innerHTML = `<span class="play-skill-cd"></span><span class="play-skill-key">${k.toUpperCase()}</span>${k === 'r' ? '<span class="play-skill-mode">combo</span>' : ''}`;
    wrap.appendChild(el);
    slots[k] = { el, cd: el.querySelector('.play-skill-cd'), mode: el.querySelector('.play-skill-mode') };
  }
  return {
    slots,
    update() {
      for (const k of ['q', 'w', 'e', 'r']) {
        const s = slots[k];
        const remain = player.cooldowns[k];
        s.cd.style.height = `${(remain / COOLDOWNS[k]) * 100}%`;
        s.el.classList.toggle('cooling', remain > 0);
        s.el.classList.toggle('active-cast', (k === 'q' && player.charging) || (k === 'e' && player.state === 'cast'));
        if (s.mode) s.mode.textContent = player.cocoon ? 'casulo' : 'combo';
      }
      const status = dummy ? `Dummy: ${dummy.hits} hits${dummy.rootTimer > 0 ? ' · preso' : ''}${dummy.air ? ' · no ar' : ''}` : 'Dummy: —';
      $('play-dummy-status').textContent = status;
      $('play-debug').textContent = `estado: ${player.state}${player.charging ? ` · carga ${(player.charge * 100) | 0}%` : ''}`;
    },
  };
}

// ---------- input ----------
function groundPoint(ev) {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(((ev.clientX - rect.left) / rect.width) * 2 - 1, -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const pt = new THREE.Vector3();
  raycaster.ray.intersectPlane(groundPlane, pt);
  return pt;
}
function onPointerMove(ev) {
  if (!active) return;
  aimPoint.copy(groundPoint(ev));
}
function onContextMenu(ev) {
  if (!active) return;
  ev.preventDefault();
  const pt = groundPoint(ev);
  raycaster.setFromCamera(ndc, camera);
  const hits = dummy ? raycaster.intersectObject(dummy.root, true) : [];
  if (hits.length) {
    player.attackTarget = dummy;
    player.moveTarget = null;
    setState('attack');
  } else {
    player.attackTarget = null;
    player.moveTarget = pt.clone();
    setState('move');
  }
}
function onKeyDown(ev) {
  if (!active) return;
  const k = ev.key.toLowerCase();
  if (k === 'q') { if (!ev.repeat) startQ(); }
  else if (k === 'w') castW();
  else if (k === 'e') castE();
  else if (k === 'r') castR(ev.shiftKey);
  else if (k === 's') { player.moveTarget = null; player.attackTarget = null; player.cocoon = false; setState('idle'); }
}
function onKeyUp(ev) {
  if (!active) return;
  if (ev.key.toLowerCase() === 'q') releaseQ();
}
function onWheel(ev) {
  if (!active) return;
  ev.preventDefault();
  cameraRig.distance = clamp(cameraRig.distance + ev.deltaY * 0.01, 8, 30);
}

// ---------- loop ----------
function update(dt) {
  player.update(dt);
  dummy.update(dt);
  updateProjectiles(dt);
  if (player.cocoon && player.state !== 'cast') {
    player.cocoon = false;
    if (dummy) dummy.knockback(tmpV.copy(dummy.pos).sub(player.pos).setY(0).normalize(), 5);
  }
}
function frame() {
  const dt = Math.min(clock.getDelta(), 0.1);
  accumulator += dt;
  let steps = 0;
  while (accumulator >= SIM_DT && steps < 5) { update(SIM_DT); accumulator -= SIM_DT; steps += 1; }
  if (steps === 5) accumulator = 0;

  cameraRig.target.lerp(player.pos, 0.12);
  camera.position.copy(cameraRig.target).addScaledVector(cameraRig.dir, cameraRig.distance);
  camera.lookAt(cameraRig.target.x, cameraRig.target.y + 1, cameraRig.target.z);

  if (player.charging) {
    const radius = lerp(Q_MIN, Q_MAX, player.charge);
    const dir = tmpV.copy(aimPoint).sub(player.pos); dir.y = 0;
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();
    const marker = tmpV2.copy(player.pos).addScaledVector(dir, radius);
    telegraphs.qShow(radius, player.pos, marker);
  }
  if (player.state !== 'cast') telegraphs.eHide();
  telegraphs.aimAt(aimPoint);

  hud.update();
  renderer.render(scene, camera);
}

function resize() {
  const el = $('play-viewport');
  const w = el.clientWidth, h = el.clientHeight;
  if (!w || !h) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}

// ---------- boot / enter / exit ----------
async function fetchDummyEntry() {
  const res = await fetch('../assets/models/models.json', { cache: 'no-cache' });
  const data = await res.json();
  return (data.models || []).find((m) => m.id === DUMMY_ID) || null;
}

async function boot(entry, dummyEntry) {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('play-viewport').appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0e15);
  scene.fog = new THREE.Fog(0x0a0e15, 26, 60);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.5;

  scene.add(new THREE.HemisphereLight(0xc8d6ff, 0x1b1e25, 0.9));
  const key = new THREE.DirectionalLight(0xffffff, 2.6);
  key.position.set(6, 12, 6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  key.shadow.camera.left = -12; key.shadow.camera.right = 12;
  key.shadow.camera.top = 12; key.shadow.camera.bottom = -12;
  scene.add(key);

  buildArena();
  camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  cameraRig = { distance: 17, dir: new THREE.Vector3(0, 1, 0.78).normalize(), target: new THREE.Vector3(0, 0, 4) };
  clock = new THREE.Clock();
  telegraphs = createTelegraphs();

  const dummyModel = dummyEntry ? await loadModel(dummyEntry) : null;
  const assets = await loadCharacterAssets(entry);
  player = createPlayer(assets.model, assets.clips);
  dummy = dummyModel ? createDummy(dummyModel) : null;
  hud = createHud();

  const dom = renderer.domElement;
  dom.addEventListener('pointermove', onPointerMove);
  dom.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  dom.addEventListener('wheel', onWheel, { passive: false });
  new ResizeObserver(resize).observe($('play-viewport'));
  booted = true;
}

export async function enterPlay({ entry, bindings: b, groups: g }) {
  bindings = b || {};
  groups = g || [];
  playerId = entry?.id || 'spiderman';
  $('play-stage').hidden = false;
  active = true;
  if (!booted) {
    $('play-loading').classList.remove('hidden');
    $('play-loading-text').textContent = 'Montando arena…';
    const dummyEntry = await fetchDummyEntry();
    await boot(entry, dummyEntry);
    $('play-loading').classList.add('hidden');
  }
  resize();
  clock.getDelta();
  accumulator = 0;
  renderer.setAnimationLoop(frame);
}

export function exitPlay() {
  active = false;
  $('play-stage').hidden = true;
  if (renderer) renderer.setAnimationLoop(null);
}
