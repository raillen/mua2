import { loadAnimationSource } from './animations.js';
import { CharacterSetResolver } from './ready-room-data.js';

async function fetchJson(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status} em ${path}`);
  return response.json();
}

async function fetchEffects(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status} em ${path}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const text = gzipped
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
    : new TextDecoder().decode(bytes);
  const data = JSON.parse(text);
  if (!Array.isArray(data.effects)) throw new Error(`Catálogo VFX inválido em ${path}`);
  return data.effects;
}

/** I/O boundary for the Ready Room. The pure resolver never fetches. */
export class ReadyRoomCatalogLoader {
  constructor({ fetchImpl = fetch } = {}) {
    this.fetch = fetchImpl;
    this.basePromise = null;
    this.effectsPromise = null;
    this.resolver = null;
  }

  async _optional(path) {
    try {
      return await fetchJson(path);
    } catch (error) {
      console.warn(`[Ready Room] Catálogo opcional indisponível: ${path}`, error);
      return null;
    }
  }

  async loadBase() {
    if (this.resolver) return this.resolver;
    if (this.basePromise) return this.basePromise;
    this.basePromise = (async () => {
      const [
        modelsCatalog,
        animationIndex,
        animationSources,
        actionMap,
        propsCatalog,
        rpgIndex,
        packages,
        textureMap,
        modelMap,
        soundMap,
      ] = await Promise.all([
        fetchJson('assets/models/models.json'),
        fetchJson('assets/animations/index.json'),
        // MUA2-era optional catalogs that do not exist in the MUA3 dump:
        // skip them entirely instead of fetching 404s on every activation.
        null,
        fetchJson('assets/vfx/action_map.json'),
        this._optional('assets/props/props.json'),
        null,
        null,
        this._optional('assets/vfx/texture_map.json'),
        this._optional('assets/vfx/model_map.json'),
        this._optional('assets/vfx/sound_map.json'),
      ]);
      this.resolver = new CharacterSetResolver({
        models: modelsCatalog.models,
        animationIndex,
        animationSources: animationSources || {},
        actionMap,
        effects: [],
        propsCatalog: propsCatalog || {},
        rpgIndex: rpgIndex || {},
        packages: packages || {},
        textureMap: textureMap || {},
        modelMap: modelMap || {},
        soundMap: soundMap || {},
      });
      return this.resolver;
    })().catch((error) => {
      this.basePromise = null;
      throw error;
    });
    return this.basePromise;
  }

  async loadEffects(resolver = null) {
    if (!resolver) resolver = await this.loadBase();
    if (resolver.effects.size) return resolver;
    if (!this.effectsPromise) {
      this.effectsPromise = fetchEffects('assets/vfx/effects.json.gz')
        .then((effects) => {
          resolver.setEffects(effects);
          return resolver;
        })
        .catch((error) => {
          this.effectsPromise = null;
          throw error;
        });
    }
    return this.effectsPromise;
  }

  loadAnimation(modelId) {
    return loadAnimationSource(modelId);
  }
}
