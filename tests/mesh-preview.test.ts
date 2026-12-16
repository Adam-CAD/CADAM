import assert from 'node:assert/strict';
import test from 'node:test';
import { Group } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { parseFbxPreview } from '../src/utils/meshUtils';

test('FBX previews wait for remaining textures even if one is missing', async (t) => {
  const model = new Group();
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
  finishTexture();
  assert.equal(await preview, model);
});

test('a stalled texture cannot block an FBX attachment indefinitely', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const model = new Group();
  t.mock.method(FBXLoader.prototype, 'parse', function (this: FBXLoader) {
    this.manager.itemStart('stalled.png');
    return model;
  });
  const preview = parseFbxPreview(new ArrayBuffer(0));
  t.mock.timers.tick(10_000);
  assert.equal(await preview, model);
});

test('FBX parse failures still reject the preview', async () => {
  await assert.rejects(parseFbxPreview(new ArrayBuffer(0)));
});
