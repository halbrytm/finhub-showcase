// Local fixture diagnostics only. Emits SQLSTATE and SQL parser position, never parameters.
import { registerHooks } from 'node:module';
registerHooks({ load(url, context, nextLoad) {
  const loaded=nextLoad(url,context);
  if(url.endsWith('/scripts/budget-import-2026/index.ts')) return {...loaded,source:String(loaded.source).replace('main().catch((error: unknown) => {', `main().catch((error: unknown) => { console.error('DIAGNOSTIC', (error as {code?: string}).code, (error as {position?: string}).position);`)};
  return loaded;
}});
