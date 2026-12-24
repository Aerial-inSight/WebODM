const path = require('path');
const fs = require('fs');
const output = {path: path.resolve(__dirname, 'build'), filename: '[name].js', publicPath: '/plugins/gcp-picker/build/'};
module.exports = [{
  entry: {picker: './picker.js'},
  output,
  module: {rules: [{test: /\.css$/, use: ['style-loader', 'css-loader']}]}
}, {
  target: 'webworker',
  entry: {'auto-worker': './auto-worker.js'},
  output,
  plugins: [{apply(compiler) {
    compiler.hooks.afterEmit.tap('CopyOnnxWasm', () => {
      for (const name of ['ort-wasm-simd-threaded.wasm', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.jsep.wasm', 'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.asyncify.wasm', 'ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.jspi.wasm', 'ort-wasm-simd-threaded.jspi.mjs']) {
        fs.copyFileSync(path.join(__dirname, 'node_modules/onnxruntime-web/dist', name), path.join(compiler.options.output.path, name));
      }
    });
  }}]
}];
