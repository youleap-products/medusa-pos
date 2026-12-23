// Expo Camera starts its QR worker even on the login screen. Keep its pinned
// decoder and license in the bundle so startup also works on a local-only LAN.
const { readFileSync } = require('node:fs');
const source = 'https://cdn.jsdelivr.net/npm/jsqr@1.2.0/dist/jsQR.min.js';

module.exports = function localCamera() {
  return {
    name: 'local-expo-camera-qr',
    visitor: {
      StringLiteral(path) {
        if (path.node.value !== source) return;
        const license = readFileSync(require.resolve('jsqr/LICENSE'), 'utf8');
        const decoder = readFileSync(require.resolve('jsqr'), 'utf8');
        const script = '/* jsQR 1.2.0\n' + license + '\n*/\n' + decoder;
        path.node.value = 'data:application/javascript;base64,' + Buffer.from(script).toString('base64');
      },
    },
  };
};
