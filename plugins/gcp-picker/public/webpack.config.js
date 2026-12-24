const path = require('path');
module.exports = {
  entry: './picker.js',
  output: {path: path.resolve(__dirname, 'build'), filename: 'picker.js'},
  module: {rules: [{test: /\.css$/, use: ['style-loader', 'css-loader']}]}
};
