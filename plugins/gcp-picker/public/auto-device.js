// Names from the supported EfficientLoFTR outdoor ONNX graph. These nodes
// handle float16 constants; older Chromium WebGPU adapters may not expose
// shader-f16, so ONNX Runtime must execute them on the CPU.
function efficientLoFtrCpuNodes() {
  const nodes = ['Constant_2215', 'Constant_2267'];
  for (const layer of [0, 2, 4, 6]) for (let branch = 0; branch < 4; branch++) {
    const prefix = `/loftr_coarse/layers.${layer}/rope_pos_enc${branch ? `_${branch}` : ''}`;
    for (const op of ['Slice', 'Slice_1', 'Cast', 'Slice_5', 'Slice_6', 'Cast_1']) nodes.push(`${prefix}/${op}`);
  }
  return nodes;
}

// The native WebGPU backend rejects this specific zero-sized dispatch when
// EfficientLoFTR produces no coarse correspondences for an image pair.
function isEmptyMatchGpuError(error) {
  const message = String(error && (error.message || error));
  return /\/fine_matching\/Softmax(?:_1)?\b/.test(message) && /Invalid dispatch group size\s*\(\s*0\s*,/.test(message);
}

module.exports = {efficientLoFtrCpuNodes, isEmptyMatchGpuError};
