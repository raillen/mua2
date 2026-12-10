import { findBoneInModel } from './vfx.js';
import { RELATIONSHIP_STATUS } from './ready-room-data.js';

function disposeSceneResources(root) {
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();
  root.traverse((object) => {
    if (object.geometry) geometries.add(object.geometry);
    const objectMaterials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of objectMaterials) {
      if (!material) continue;
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value?.isTexture) textures.add(value);
      }
    }
  });
  for (const texture of textures) texture.dispose();
  for (const material of materials) material.dispose();
  for (const geometry of geometries) geometry.dispose();
}

/** Independent prop instances; nothing is merged into the character geometry. */
export class AttachmentManager {
  constructor({ scene = null, model = null, loader = null, THREE = null } = {}) {
    this.scene = scene;
    this.model = model;
    this.loader = loader;
    this.THREE = THREE;
    this.root = null;
    this.cache = new Map();
    this.instances = new Map();
    if (scene && THREE) {
      this.root = new THREE.Group();
      this.root.name = 'ReadyRoomEquipmentRoot';
      scene.add(this.root);
    }
  }

  setModel(model) {
    this.model = model;
    for (const [id, instance] of this.instances) {
      if (instance.bone) continue;
      instance.status = RELATIONSHIP_STATUS.UNRESOLVED;
      instance.reason = 'attachment_bone_unresolved';
      instance.object.userData.readyRoomAttachment = { id, status: instance.status, reason: instance.reason };
    }
  }

  async load(prop) {
    if (this.instances.has(prop.id)) return this.instances.get(prop.id);
    if (!prop.file || !this.loader || !this.root) {
      const missing = {
        id: prop.id,
        prop,
        object: null,
        status: RELATIONSHIP_STATUS.UNRESOLVED,
        reason: 'prop_file_or_loader_unavailable',
        visible: false,
        bone: null,
      };
      this.instances.set(prop.id, missing);
      return missing;
    }
    if (!this.cache.has(prop.file)) {
      this.cache.set(prop.file, new Promise((resolve, reject) => {
        this.loader.load(prop.file, resolve, undefined, reject);
      }));
    }
    try {
      const gltf = await this.cache.get(prop.file);
      const object = gltf.scene.clone(true);
      object.name = `ReadyRoomProp_${prop.id}`;
      object.userData.readyRoomPropId = prop.id;
      object.visible = false;
      this.root.add(object);
      const instance = {
        id: prop.id,
        prop,
        object,
        status: RELATIONSHIP_STATUS.UNRESOLVED,
        reason: 'attachment_bone_unresolved',
        visible: false,
        userVisible: false,
        bone: null,
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
      };
      object.userData.readyRoomAttachment = { id: prop.id, status: instance.status, reason: instance.reason };
      this.instances.set(prop.id, instance);
      return instance;
    } catch (error) {
      const failed = {
        id: prop.id,
        prop,
        object: null,
        status: RELATIONSHIP_STATUS.UNRESOLVED,
        reason: 'prop_load_failed',
        error,
        visible: false,
        bone: null,
      };
      this.instances.set(prop.id, failed);
      return failed;
    }
  }

  attach(id, boneName, status = RELATIONSHIP_STATUS.MANUAL_OVERRIDE) {
    const instance = this.instances.get(id);
    if (!instance?.object || !this.model) return false;
    const bone = findBoneInModel(this.model, boneName);
    if (!bone) {
      instance.status = RELATIONSHIP_STATUS.UNRESOLVED;
      instance.reason = 'attachment_bone_missing';
      instance.object.userData.readyRoomAttachment = { id, status: instance.status, reason: instance.reason, boneName };
      return false;
    }
    bone.add(instance.object);
    instance.object.visible = true;
    instance.visible = true;
    instance.userVisible = true;
    instance.bone = bone;
    instance.status = status;
    instance.reason = null;
    instance.object.userData.readyRoomAttachment = { id, status, reason: null, boneName };
    return true;
  }

  detach(id) {
    const instance = this.instances.get(id);
    if (!instance?.object || !this.root) return false;
    this.root.add(instance.object);
    instance.object.visible = false;
    instance.visible = false;
    instance.userVisible = false;
    instance.bone = null;
    instance.status = RELATIONSHIP_STATUS.UNRESOLVED;
    instance.reason = 'attachment_bone_unresolved';
    return true;
  }

  setVisible(id, visible) {
    const instance = this.instances.get(id);
    if (!instance?.object) return;
    instance.visible = Boolean(visible);
    instance.userVisible = instance.visible;
    instance.object.visible = instance.visible;
  }

  setTransform(id, transform) {
    const instance = this.instances.get(id);
    if (!instance?.object) return;
    const position = transform.position || instance.transform.position;
    const rotation = transform.rotation || instance.transform.rotation;
    const scale = transform.scale || instance.transform.scale;
    instance.object.position.set(...position);
    instance.object.rotation.set(...rotation);
    instance.object.scale.set(...scale);
    instance.transform = { position: [...position], rotation: [...rotation], scale: [...scale] };
  }

  list() {
    return [...this.instances.values()];
  }

  dispose() {
    for (const instance of this.instances.values()) {
      if (instance.object?.parent) instance.object.parent.remove(instance.object);
    }
    for (const gltf of this.cache.values()) {
      // Failed promises are ignored; successful cached scenes own shared resources.
      gltf.then((asset) => disposeSceneResources(asset.scene)).catch(() => {});
    }
    this.instances.clear();
    this.cache.clear();
    if (this.root?.parent) this.root.parent.remove(this.root);
    this.root = null;
  }
}
