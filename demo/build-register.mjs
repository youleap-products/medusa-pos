// Bundle the existing Expo register only. No app login, tenant URLs, credentials or real providers.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../',import.meta.url));
await build({
  absWorkingDir:root, bundle:true, platform:'browser', minify:true,
  alias:{'@':root,'react-native':'react-native-web'},
  resolveExtensions:['.web.tsx','.web.ts','.web.js','.tsx','.ts','.js','.json'],
  define:{__DEV__:'true','process.env.NODE_ENV':'"production"',
    'process.env.EXPO_PUBLIC_HYP_MEDUSA_DEMO':'"true"','process.env.EXPO_PUBLIC_HYP_PILOT':'"true"'},
  stdin:{loader:'tsx',resolveDir:root,contents:`
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {SafeAreaProvider} from 'react-native-safe-area-context';
    import {PilotRegister} from './components/pilot/PilotRegister';
    const app = createRoot(document.getElementById('root'));
    app.render(<SafeAreaProvider><PilotRegister onExit={()=>app.render(
      <button onClick={()=>location.reload()}>חזרה לקופת התרגול</button>)}/></SafeAreaProvider>);
  `},
  outfile:process.argv[2] || 'store/.medusa/register.js',
});
