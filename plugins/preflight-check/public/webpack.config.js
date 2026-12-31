const path = require('path');
const fallback = path.resolve(__dirname, '../../gcp-picker/public/node_modules');
module.exports = {
  mode: 'production',
  entry: './preflight.js',
  output: {path: path.resolve(__dirname, 'build'), filename: 'preflight.js'},
  resolve: {modules: [path.resolve(__dirname, 'node_modules'), fallback, 'node_modules']},
  resolveLoader: {modules: [path.resolve(__dirname, 'node_modules'), fallback, 'node_modules']},
  module: {rules: [
    {test: /\.css$/, use: ['style-loader', 'css-loader']},
    {test: /\.(png|svg)$/, type: 'asset/inline'}
  ]}
};
