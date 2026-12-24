import * as ort from 'onnxruntime-web/webgpu';
import {projectMatches, matchCrop, rotationGeometry, inverseRotation, rotationCandidates} from './core';
import {efficientLoFtrCpuNodes, isEmptyMatchGpuError} from './auto-device';

// All pixels and the model stay in this worker. One inference runs at a time.
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = '/plugins/gcp-picker/build/';
let session, modelBytes, backend = 'wasm';
ort.env.webgpu.powerPreference = 'high-performance';

async function useCpu(reason) {
  if (session) { try { await session.release(); } catch (_) { /* Continue with a fresh CPU session. */ } session = null; }
  backend = 'wasm';
  self.postMessage({type: 'backend', text: `CPU (WebAssembly)${reason ? ` — ${reason}` : ''}`});
  session = await ort.InferenceSession.create(modelBytes, {executionProviders: ['wasm']});
}

async function initialize(model, preference) {
  modelBytes = await model.arrayBuffer();
  if (preference === 'cpu') return useCpu('CPU selected');
  try {
    if (!navigator.gpu) throw new Error('WebGPU unavailable');
    const adapter = await navigator.gpu.requestAdapter({powerPreference: 'high-performance'});
    if (!adapter || adapter.isFallbackAdapter) throw new Error('No hardware WebGPU adapter');
    ort.env.webgpu.adapter = adapter;
    session = await ort.InferenceSession.create(modelBytes, {executionProviders: [{name: 'webgpu', forceCpuNodeNames: efficientLoFtrCpuNodes()}, 'wasm']});
    backend = 'webgpu';
    const vendor = adapter.info && adapter.info.vendor;
    const gpuLabel = `WebGPU${vendor ? ` (${vendor})` : ''}`;
    self.postMessage({type: 'backend', text: `${gpuLabel} with CPU fallback`});
  } catch (error) { await useCpu(`GPU initialization failed: ${error.message}`); }
}

function tensor(bitmap, sx, sy, sw, sh, maxSize, degrees = 0) {
  const geometry = rotationGeometry(sw, sh, degrees), long = Math.max(geometry.width, geometry.height);
  // This ONNX graph requires both images in a pair to have the same shape.
  // Letterbox each rotated image into a square instead of stretching it.
  const w = maxSize, h = maxSize, scale = maxSize / long;
  const padX = (w - geometry.width * scale) / 2, padY = (h - geometry.height * scale) / 2;
  const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d', {willReadFrequently: true});
  ctx.translate(padX, padY); ctx.scale(scale, scale);
  ctx.translate(geometry.width / 2, geometry.height / 2);
  ctx.rotate(degrees * Math.PI / 180);
  ctx.drawImage(bitmap, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
  const rgba = ctx.getImageData(0, 0, w, h).data, gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = (0.299 * rgba[4*i] + 0.587 * rgba[4*i+1] + 0.114 * rgba[4*i+2]) / 255;
  return {value: new ort.Tensor('float32', gray, [1, 1, h, w]), geometry, width: w, height: h, scale, padX, padY};
}

async function match(a, b, target, width, height, radius) {
  let result;
  if (backend === 'wasm') self.postMessage({type: 'verification', text: 'Processing this orientation on the CPU; it may take a while.'});
  try { result = await session.run({image0: a, image1: b}); }
  catch (error) {
    if (backend !== 'webgpu') throw error;
    // This specific zero-sized fine-matching dispatch means the GPU produced
    // no coarse correspondences for this pair. Continue with the next angle;
    // other GPU errors still retry on the CPU rather than being hidden.
    if (isEmptyMatchGpuError(error)) return null;
    await useCpu(`GPU inference failed: ${error && (error.message || String(error))}`);
    self.postMessage({type: 'verification', text: 'Processing this orientation on the CPU; it may take a while.'});
    result = await session.run({image0: a, image1: b});
  }
  if (!result.mkpts0_f || !result.mkpts1_f) throw new Error('This model does not have the expected EfficientLoFTR outputs.');
  const p = result.mkpts0_f.data, q = result.mkpts1_f.data, from = [], to = [];
  for (let i = 0; i + 1 < p.length; i += 2) { from.push([p[i], p[i+1]]); to.push([q[i], q[i+1]]); }
  return projectMatches(from, to, target, width, height, radius);
}

self.onmessage = async event => {
  const {model, reference, referenceHeading, thorough, pick, candidates, preference} = event.data;
  let original;
  try {
    self.postMessage({type: 'progress', text: 'Loading the local model (this may take a moment)…'});
    await initialize(model, preference);
    if (!session.inputNames.includes('image0') || !session.inputNames.includes('image1')) throw new Error('Select the compatible EfficientLoFTR outdoor ONNX model.');
    original = await createImageBitmap(reference);
    const referenceCrop = matchCrop(original.width, original.height, pick);
    if (!referenceCrop) throw new Error('The reference pick is outside the image, or the image is smaller than 1024 pixels.');
    const src = tensor(original, 0, 0, original.width, original.height, 640);
    const location = [src.padX + pick.x * src.scale, src.padY + pick.y * src.scale];
    const fineReference = tensor(original, referenceCrop.x, referenceCrop.y, 1024, 1024, 512);
    const fineLocation = [fineReference.padX + referenceCrop.pointX * fineReference.scale, fineReference.padY + referenceCrop.pointY * fineReference.scale];
    let found = 0, skipped = 0, lastSkip = '';
    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i]; let image, reason = '';
      self.postMessage({type: 'candidate-start', name: item.name});
      self.postMessage({type: 'progress', text: `Matching ${i + 1} of ${candidates.length}: ${item.name} (${found} suggestions, ${skipped} skipped)${lastSkip ? ` · Last skip: ${lastSkip}` : ''}`});
      try {
        image = await createImageBitmap(item.file);
        let suggestion = null;
        const angles = rotationCandidates(referenceHeading, item.heading, thorough);
        const startTurn = Number.isInteger(item.startTurn) ? Math.max(0, Math.min(item.startTurn, angles.length)) : 0;
        for (let turn = startTurn; turn < angles.length; turn++) {
          const angle = angles[turn];
          self.postMessage({type: 'orientation', name: item.name, turn, total: angles.length, angle});
          self.postMessage({type: 'progress', text: `Matching ${i + 1} of ${candidates.length}: ${item.name} · orientation ${turn + 1}/${angles.length} (${found} suggestions, ${skipped} skipped)${lastSkip ? ` · Last skip: ${lastSkip}` : ''}`});
          const dst = tensor(image, 0, 0, image.width, image.height, 640, angle);
          const coarse = await match(src.value, dst.value, location, dst.width, dst.height, 120);
          if (!coarse) { reason = 'insufficient overlap or projected point outside image'; continue; }
          const coarsePoint = inverseRotation(dst.geometry, (coarse.x - dst.padX) / dst.scale, (coarse.y - dst.padY) / dst.scale);
          const crop = matchCrop(image.width, image.height, coarsePoint);
          if (!crop) { reason = 'projected point outside image or image too small'; continue; }
          const candidate = tensor(image, crop.x, crop.y, 1024, 1024, 512, angle);
          const fine = await match(fineReference.value, candidate.value, fineLocation, candidate.width, candidate.height, 100);
          if (!fine) { reason = 'not enough local detail for refinement'; continue; }
          const finePoint = inverseRotation(candidate.geometry, (fine.x - candidate.padX) / candidate.scale, (fine.y - candidate.padY) / candidate.scale);
          const x = crop.x + finePoint.x, y = crop.y + finePoint.y;
          if (x < 0 || y < 0 || x >= image.width || y >= image.height) { reason = 'refined point outside image'; continue; }
          suggestion = {x, y, inliers: fine.inliers}; break;
        }
        if (!suggestion) { skipped++; lastSkip = reason; continue; }
        found++; self.postMessage({type: 'suggestion', name: item.name, ...suggestion});
      } catch (error) {
        skipped++; lastSkip = `error: ${error.message}`; self.postMessage({type: 'warning', text: `${item.name}: ${error.message}`});
      } finally { if (image) image.close(); self.postMessage({type: 'candidate-complete', name: item.name}); }
    }
    self.postMessage({type: 'done', found, skipped, lastSkip});
  } catch (error) { self.postMessage({type: 'error', text: error.message}); }
  finally { if (original) original.close(); if (session) await session.release(); }
};
