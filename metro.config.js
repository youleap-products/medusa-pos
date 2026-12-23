const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');
const { wrapWithReanimatedMetroConfig } = require('react-native-reanimated/metro-config');

const config = getDefaultConfig(__dirname);
if (process.env.POS_VOLATILE_BUILD === '1') config.cacheStores = [];

module.exports = wrapWithReanimatedMetroConfig(withNativeWind(config, { input: './global.css', inlineRem: 16 }));
