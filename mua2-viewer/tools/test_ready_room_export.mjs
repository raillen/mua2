import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildCharacterPackage,
  createZip,
  crc32,
  extractGlbTextures,
  injectAnimationsIntoGlb,
  parseGlb,
} from '../src/download.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
let assertions = 0;
function check(condition, message) {
  assertions += 1;
  assert.ok(condition, message);
}

check(crc32(new TextEncoder().encode('123456789')) === 0xcbf43926, 'CRC-32 must match the standard test vector');

const modelPath = join(root, 'assets/models/spiderman.glb');
const modelBytes = new Uint8Array(readFileSync(modelPath));
const original = parseGlb(modelBytes);
const spiderman = JSON.parse(readFileSync(join(root, 'assets/animations/spiderman.json'), 'utf8'));
const animationData = { ...spiderman, clips: spiderman.clips.slice(0, 2) };
const injected = injectAnimationsIntoGlb(modelBytes, animationData);
const exported = parseGlb(injected.buffer);

check(exported.bytes.byteLength === injected.buffer.byteLength, 'GLB header length must match exported bytes');
check(exported.json.animations.length === 2, 'Two requested clips must be embedded');
check(injected.report.droppedTracks.length === 0, 'Spider-Man base rig must bind every requested track');
check(exported.json.nodes.length === original.json.nodes.length, 'Node hierarchy must be preserved');
check(JSON.stringify(exported.json.skins) === JSON.stringify(original.json.skins), 'Skins and inverse bind matrices must be preserved');
check(JSON.stringify(exported.json.meshes) === JSON.stringify(original.json.meshes), 'Meshes must be preserved');
check(JSON.stringify(exported.json.materials) === JSON.stringify(original.json.materials), 'Materials must be preserved');
check(JSON.stringify(exported.json.images) === JSON.stringify(original.json.images), 'Embedded images must be preserved');
const originalPrefix = original.bin.slice(0, original.json.buffers[0].byteLength);
const exportedPrefix = exported.bin.slice(0, originalPrefix.byteLength);
check(Buffer.from(originalPrefix).equals(Buffer.from(exportedPrefix)), 'Original BIN prefix must remain byte-identical');

for (const clip of animationData.clips) {
  const animation = exported.json.animations.find((candidate) => candidate.name === clip.name);
  check(Boolean(animation), `Exported GLB must contain ${clip.name}`);
  let maxTime = 0;
  for (const sampler of animation.samplers) {
    const accessor = exported.json.accessors[sampler.input];
    check(accessor.componentType === 5126 && accessor.type === 'SCALAR', 'Animation input must be FLOAT SCALAR');
    check(Array.isArray(accessor.min) && Array.isArray(accessor.max), 'Animation input must publish min/max');
    maxTime = Math.max(maxTime, accessor.max[0]);
  }
  check(Math.abs(maxTime - clip.duration) < 1e-6, `${clip.name} must preserve its authored duration`);
}

const alt3Path = join(root, 'assets/models/spiderman_alt_3.glb');
const alt3Bytes = new Uint8Array(readFileSync(alt3Path));
const alt3 = JSON.parse(readFileSync(join(root, 'assets/animations/spiderman_alt_3.json'), 'utf8'));
const staticClips = alt3.clips.filter((clip) => ['jump_loop', 'knockaway_back'].includes(clip.name));
const staticInjection = injectAnimationsIntoGlb(alt3Bytes, { ...alt3, clips: staticClips });
const staticExport = parseGlb(staticInjection.buffer);
check(staticExport.json.animations.length === 2, 'Static Waldos clips must embed into their compatible model');
for (const clip of staticClips) {
  const animation = staticExport.json.animations.find((candidate) => candidate.name === clip.name);
  const maxTime = Math.max(...animation.samplers.map((sampler) => staticExport.json.accessors[sampler.input].max[0]));
  check(Math.abs(maxTime - clip.duration) < 1e-6, `${clip.name} must preserve duration with duplicated constant keys`);
}

const textures = extractGlbTextures(modelBytes);
check(textures.length === 4, 'Spider-Man must expose four embedded texture sidecars');
check(textures.every((texture) => texture.data[0] === 0x89 && texture.data[1] === 0x50), 'Extracted textures must remain PNGs');

const zip = await createZip([
  { name: 'character/README.txt', data: 'Ready Room' },
  { name: 'character/character.glb', data: injected.buffer },
  { name: 'character/manifest.json', data: JSON.stringify({ schema: 'mua2-character-package-v1' }) },
]);
check(zip.type === 'application/zip', 'ZIP MIME type must be application/zip');
const zipBytes = new Uint8Array(await zip.arrayBuffer());
check(new DataView(zipBytes.buffer).getUint32(0, true) === 0x04034b50, 'ZIP must begin with a local file header');
check(new DataView(zipBytes.buffer).getUint32(zipBytes.byteLength - 22, true) === 0x06054b50, 'ZIP must end with EOCD');
writeFileSync(join(mkdtempSync(join(tmpdir(), 'mua2-ready-room-')), 'ready-room-export-test.zip'), zipBytes);

await assert.rejects(() => createZip([{ name: '../escape.txt', data: 'x' }]), /Caminho de pacote inválido/);
await assert.rejects(() => createZip([{ name: 'same.txt', data: 'a' }, { name: 'same.txt', data: 'b' }]), /duplicada/);
assertions += 2;

const fetchImpl = async (url) => new Response(readFileSync(join(root, url)), { status: 200 });
const packageZip = await buildCharacterPackage({
  id: 'spiderman',
  name: 'Spider-Man',
  schema: 'mua2-character-set-v1',
  variants: [],
  provenance: {},
}, {
  mode: 'model',
  modelFile: 'assets/models/spiderman.glb',
  validation: { gameReady: false, canExportPartial: true, blockers: [], warnings: [], counts: {} },
  fetchImpl,
});
const packageBytes = new Uint8Array(await packageZip.arrayBuffer());
check(packageBytes.byteLength > modelBytes.byteLength, 'Model package must contain the GLB plus metadata');
writeFileSync('/tmp/opencode/ready-room-model-package-test.zip', packageBytes);

console.log(`Ready Room export suite passed (${assertions} assertions)`);
