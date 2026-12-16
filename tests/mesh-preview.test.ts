import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Mesh, MeshPhongMaterial, Texture } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { parseFbxPreview } from '../src/utils/meshUtils';

test('FBX previews wait for remaining textures even if one is missing', async (t) => {
  const model = new Group();
  const color = new Texture();
  const material = new MeshPhongMaterial({
    map: color,
    alphaMap: new Texture(),
    transparent: true,
  });
  model.add(new Mesh(undefined, [material]));
  let finishTexture: () => void = () => assert.fail('Texture never started');
  t.mock.method(FBXLoader.prototype, 'parse', function (this: FBXLoader) {
    this.manager.itemStart('missing.png');
    this.manager.itemStart('embedded.png');
    this.manager.itemError('missing.png');
    this.manager.itemEnd('missing.png');
    finishTexture = () => this.manager.itemEnd('embedded.png');
    return model;
  });

  const preview = parseFbxPreview(new ArrayBuffer(0));
  assert.equal(await Promise.race([preview, 'waiting']), 'waiting');
  color.image = { width: 1, height: 1 };
  finishTexture();
  const result = await preview;
  assert.equal(result.model, model);
  assert.equal(material.alphaMap, null);
  assert.equal(material.map, color);
  assert.equal(result.cacheable, false);
});

test('a stalled texture cannot block an FBX attachment indefinitely', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const model = new Group();
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  let finishImage: () => void = () => assert.fail('Image never started');
  t.mock.method(FBXLoader.prototype, 'parse', function (this: FBXLoader) {
    this.manager.itemStart('stalled.png');
    this.manager.itemStart('blob:embedded');
    finishImage = () => this.manager.itemEnd('blob:embedded');
    return model;
  });
  const preview = parseFbxPreview(new ArrayBuffer(0));
  t.mock.timers.tick(10_000);
  const result = await preview;
  assert.equal(result.model, model);
  assert.equal(result.cacheable, false);
  assert.equal(revoke.mock.callCount(), 0);
  finishImage();
  assert.deepEqual(
    revoke.mock.calls.map((call) => call.arguments),
    [['blob:embedded']],
  );
});

test('a complete FBX preview can be saved', async (t) => {
  const model = new Group();
  const material = new MeshPhongMaterial({ map: new Texture() });
  model.add(new Mesh(undefined, material));
  t.mock.method(FBXLoader.prototype, 'parse', function (this: FBXLoader) {
    this.manager.itemStart('color.png');
    queueMicrotask(() => {
      assert.ok(material.map);
      material.map.image = { width: 1, height: 1 };
      this.manager.itemEnd('color.png');
    });
    return model;
  });
  const result = await parseFbxPreview(new ArrayBuffer(0));
  assert.equal(result.cacheable, true);
  assert.ok(material.map);
});

test('FBX parse failures still reject the preview', async () => {
  await assert.rejects(parseFbxPreview(new ArrayBuffer(0)));
});
