module.exports = function (api) {
  api.cache(true);
  return {
    overrides: [
      {
        test: /[\\/]expo-camera[\\/](src|build)[\\/]web[\\/]useWebQRScanner\.[jt]s$/,
        plugins: [require.resolve('./scripts/babel-local-camera.cjs')],
      },
    ],
    presets: [['babel-preset-expo', { jsxImportSource: 'nativewind' }], 'nativewind/babel'],
  };
};
