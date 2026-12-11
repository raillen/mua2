// Download rápido de modelo (model-download.js): ZIP com GLB animado,
// texturas extraídas e metadados, com fetch/DOM stubados a partir dos assets reais.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { downloadModelPackage, parseGlb } from '../src/model-download.js';

const VIEWER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// O teste de exportação da Ready Room captura o ZIP pelo mesmo gancho de URL.
let capturedBlob = null;
let capturedName = null;

globalThis.fetch = async (url) => {
  const clean = String(url).split('?')[0].replace(/^\//, '');
  const filePath = path.join(VIEWER_DIR, clean);
  if (!existsSync(filePath)) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0), json: async () => ({}) };
  const bytes = readFileSync(filePath);
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    json: async () => JSON.parse(bytes.toString('utf8')),
  };
};
URL.createObjectURL = (blob) => { capturedBlob = blob; return 'blob:captured'; };
URL.revokeObjectURL = () => {};
globalThis.document = {
  createElement: () => ({
    style: {},
    click() { capturedName = this.download; },
    remove() {},
  }),
  body: { appendChild() {} },
};

let assertions = 0;
const check = (condition, message) => { assertions += 1; assert.ok(condition, message); };

function zipEntries(blob) {
  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    check(eocd >= 0, 'ZIP EOCD must exist');
    const count = view.getUint16(eocd + 10, true);
    let offset = view.getUint32(eocd + 16, true);
    const entries = [];
    for (let n = 0; n < count; n++) {
      check(view.getUint32(offset, true) === 0x02014b50, 'ZIP central header magic');
      const method = view.getUint16(offset + 10, true);
      const compressedSize = view.getUint32(offset + 20, true);
      const nameLen = view.getUint16(offset + 28, true);
      const extraLen = view.getUint16(offset + 30, true);
      const commentLen = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
      check(method === 0, 'ZIP entries must be stored');
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      entries.push({ name, data: bytes.subarray(dataStart, dataStart + compressedSize) });
      offset += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  });
}

const result = await downloadModelPackage(
  { id: 'spiderman', name: 'Spider-Man', file: 'assets/models/spiderman.glb?v=7', source: 'actors/0901' },
  { onStatus: () => {} },
);
check(result.filename === 'spiderman.zip', 'Package filename must derive from the model file');
check(capturedName === 'spiderman.zip', 'Anchor download name must match the package');
check(capturedBlob && capturedBlob.size > 0, 'ZIP blob must be produced');

const entries = await zipEntries(capturedBlob);
const names = entries.map((entry) => entry.name);
check(names.includes('spiderman/spiderman.glb'), 'Package must contain the GLB');
check(names.includes('spiderman/metadata.json'), 'Package must contain metadata.json');
check(names.includes('spiderman/README.txt'), 'Package must contain README.txt');
check(names.includes('spiderman/animations/spiderman.json'), 'Package must contain the decoded animation clips');
check(names.some((name) => name.startsWith('spiderman/textures/')), 'Package must extract embedded textures');

const metadata = JSON.parse(new TextDecoder().decode(entries.find((entry) => entry.name.endsWith('metadata.json')).data));
check(metadata.package.modelIncludesAnimations === true, 'Metadata must report embedded animations');
check(metadata.package.embeddedAnimationCount > 0, 'Spider-Man GLB must embed its clips');

const glbEntry = entries.find((entry) => entry.name === 'spiderman/spiderman.glb');
const parsed = parseGlb(glbEntry.data);
check(Array.isArray(parsed.json.animations) && parsed.json.animations.length > 0, 'Embedded GLB must carry gltf.animations');

console.log(`Model download suite passed (${assertions} assertions)`);