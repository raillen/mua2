// Ciclos início → loop → fim: agrupamento por nome e merge para exportação.
import assert from 'node:assert/strict';
import {
  parseClipCycleRole,
  buildAnimationCycles,
  resolveCycleId,
  mergeCycleClips,
  correctMirrorScale,
} from '../src/animation-cycles.js';

let assertions = 0;
const eq = (actual, expected, message) => { assertions += 1; assert.equal(actual, expected, message); };
const deep = (actual, expected, message) => { assertions += 1; assert.deepEqual(actual, expected, message); };
const ok = (value, message) => { assertions += 1; assert.ok(value, message); };

// --- parseClipCycleRole ---
deep(parseClipCycleRole('power_1_start'), { base: 'power_1', role: 'start', variant: null, standalone: false });
deep(parseClipCycleRole('power_1_loop'), { base: 'power_1', role: 'loop', variant: null, standalone: false });
deep(parseClipCycleRole('power_3_loop_special'), { base: 'power_3', role: 'loop', variant: 'special', standalone: false });
deep(parseClipCycleRole('power_1_loop_fly'), { base: 'power_1', role: 'loop', variant: 'fly', standalone: false });
deep(parseClipCycleRole('jump_land'), { base: 'jump', role: 'land', variant: null, standalone: false });
eq(parseClipCycleRole('bored_loop_1').standalone, true, 'take numerado de loop é avulso');
eq(parseClipCycleRole('jump_land_sprint').role, 'base', 'jump_land_sprint não é fase land');
eq(parseClipCycleRole('idle').role, 'base');

// --- buildAnimationCycles: tríplice explícita ---
{
  const index = buildAnimationCycles(['power_1_start', 'power_1_loop', 'power_1_end', 'idle']);
  eq(index.cycles.length, 1);
  deep(index.cycles[0], {
    id: 'power_1', start: 'power_1_start', loop: 'power_1_loop', end: 'power_1_end',
    loopVariants: [], parts: ['power_1_start', 'power_1_loop', 'power_1_end'],
  });
  eq(resolveCycleId(index, 'power_1_loop'), 'power_1');
  eq(resolveCycleId(index, 'power_1'), 'power_1');
  eq(resolveCycleId(index, 'idle'), null);
  ok(index.consumed.has('power_1_end') && !index.consumed.has('idle'));
}

// --- base como início quando não há _start explícito (power_3 / power_5) ---
{
  const index = buildAnimationCycles(['power_3', 'power_3_loop', 'power_3_end', 'power_3_loop_special']);
  eq(index.cycles.length, 1);
  eq(index.cycles[0].start, 'power_3');
  eq(index.cycles[0].loop, 'power_3_loop');
  deep(index.cycles[0].loopVariants, ['power_3_loop_special'], 'loop especial é variante do ciclo');
  ok(!index.consumed.has('power_3_loop_special'), 'variante de loop continua clip avulso na lista');
}

// --- base + fim, sem loop (power_5) ---
{
  const index = buildAnimationCycles(['power_5', 'power_5_end']);
  eq(index.cycles.length, 1);
  deep(index.cycles[0].parts, ['power_5', 'power_5_end']);
  eq(index.cycles[0].loop, null);
}

// --- salto: jump_land é o fim (não existe jump_end no roster) ---
{
  const index = buildAnimationCycles(['jump_start', 'jump_loop', 'jump_land', 'jump_land_sprint', 'jumpdouble_start']);
  eq(index.cycles.length, 1, 'jumpdouble_start sozinho não forma ciclo');
  eq(index.cycles[0].id, 'jump');
  eq(index.cycles[0].end, 'jump_land');
  ok(!index.consumed.has('jump_land_sprint'), 'variante sprint continua avulsa');
}

// --- base + _start coexistem: base é variante avulsa, não o início (power_2) ---
{
  const index = buildAnimationCycles(['power_2', 'power_2_start', 'power_2_loop', 'power_2_end']);
  eq(index.cycles.length, 1);
  eq(index.cycles[0].start, 'power_2_start');
  ok(!index.consumed.has('power_2'), 'clip base completo continua avulso');
}

// --- fase única não forma ciclo (power_8_start) ---
{
  const index = buildAnimationCycles(['power_8', 'power_8_start']);
  eq(index.cycles.length, 0);
}

// --- loop fly ao lado do loop simples (Iron Man) ---
{
  const index = buildAnimationCycles(['power_1', 'power_1_start', 'power_1_loop', 'power_1_loop_fly', 'power_1_end']);
  eq(index.cycles[0].loop, 'power_1_loop');
  deep(index.cycles[0].loopVariants, ['power_1_loop_fly']);
}

// --- takes de loop e clips simples nunca viram ciclo ---
{
  const index = buildAnimationCycles(['bored_loop_1', 'idle', 'run', 'attack_light1', 'grapple_loop']);
  eq(index.cycles.length, 0, 'loop sozinho/takes não formam ciclo');
}

// --- mergeCycleClips ---
{
  const raw = {
    power_1_start: { name: 'power_1_start', duration: 0.5, tracks: [
      { bone: 'Bip01', rotTimes: [0, 0.5], quaternions: [0, 0, 0, 1, 0, 0, 1, 0], posTimes: [0], positions: [0, 0, 0] },
    ] },
    power_1_loop: { name: 'power_1_loop', duration: 0.25, tracks: [
      { bone: 'Bip01', rotTimes: [0, 0.25], quaternions: [0, 0, 1, 0, 0, 0, 1, 0] },
    ] },
    power_1_end: { name: 'power_1_end', duration: 0.5, tracks: [
      { bone: 'Bip01', rotTimes: [0, 0.5], quaternions: [0, 0, 1, 0, 0, 0, 0, 1] },
      { bone: 'Bip01 Head', sclTimes: [0, 0.5], scales: [1, 1, 1, 2, 2, 2] },
    ] },
  };
  const index = buildAnimationCycles(Object.keys(raw));
  const merged = mergeCycleClips(raw, index.cycles[0]);
  ok(merged, 'merge deve produzir clip');
  eq(merged.name, 'power_1');
  eq(merged.duration, 1.25, 'duração = soma das fases');
  const torso = merged.tracks.find((track) => track.bone === 'Bip01');
  // Fronteiras deduplicadas: 0 (início), 0.5 (loop prevalece), 0.75 (fim prevalece), 1.25 (fim).
  deep(torso.rotTimes, [0, 0.5, 0.75, 1.25]);
  deep(torso.posTimes, [0], 'canal só presente no início mantém apenas seus keys');
  const head = merged.tracks.find((track) => track.bone === 'Bip01 Head');
  deep(head.sclTimes, [0.75, 1.25], 'osso só presente no fim entra deslocado');
  eq(mergeCycleClips(raw, { id: 'x', parts: ['power_1_start', 'missing'] }), null, 'fase ausente invalida o merge');
}

// --- sanidade com dados reais do Spider-Man ---
{
  const { readFileSync } = await import('node:fs');
  const data = JSON.parse(readFileSync(new URL('../assets/animations/spiderman.json', import.meta.url), 'utf8'));
  const names = data.clips.map((clip) => clip.name);
  const index = buildAnimationCycles(names);
  const byId = Object.fromEntries(index.cycles.map((cycle) => [cycle.id, cycle]));
  ok(byId.power_1 && byId.power_1.start === 'power_1_start' && byId.power_1.end === 'power_1_end', 'power_1 completo');
  eq(byId.power_3.start, 'power_3', 'power_3 usa o clip base como início');
  eq(byId.jump.end, 'jump_land', 'salto termina em jump_land');
  eq(byId.power_8, undefined, 'power_8 (só início) não vira ciclo');
  console.log(`Spider-Man: ${index.cycles.length} ciclos, ${index.consumed.size} fases consumidas de ${names.length} clips`);
}

// --- correctMirrorScale: bind espelhado do Havok vs bind (1,1,1) do GLB ---
{
  // Estática espelhada idêntica ao bind corrigido -> descartar (null).
  eq(correctMirrorScale([-1, 1, 1], [1, 1, 1]), null, 'track estática espelhada do bind deve ser descartada');
  // Dinâmica espelhada: inverte o componente espelhado em todos os keys.
  deep(correctMirrorScale([-1, 1, 1, -2, 1, 1], [1, 1, 1]), [1, 1, 1, 2, 1, 1], 'dinâmica espelhada deve inverter o sinal');
  // Sem espelho: valores intactos.
  deep(correctMirrorScale([1, 2, 1, 1, 0.5, 1], [1, 1, 1]), [1, 2, 1, 1, 0.5, 1], 'sem espelho, valores passam intactos');
  // Bind GLB também espelhado: track já está no espaço certo.
  deep(correctMirrorScale([-1, 1, 1], [-1, 1, 1]), [-1, 1, 1], 'bind espelhado dos dois lados não mexe');
  // Stretch legítimo (Mr. Fantastic) não é espelho: sinal positivo, intacto.
  deep(correctMirrorScale([7.7, 1, 1], [1, 1, 1]), [7.7, 1, 1], 'escala positiva grande não é espelho');
  // Comprimento inválido passa direto (quem chama valida o tamanho).
  deep(correctMirrorScale([1, 2], [1, 1, 1]), [1, 2], 'valores não múltiplos de 3 passam intactos');
}

console.log(`Animation cycle suite passed (${assertions} assertions)`);
