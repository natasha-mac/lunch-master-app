// Starts three local Workers on fresh databases, all with the test group code unless noted:
//  A: development settings, used by most tests
//  B: APP_ENV=production, used for the wrong-code lockout (it locks out this test machine for 15 minutes)
//  C: APP_ENV=production with no code configured
import { startServer } from '../../scripts/test-server.mjs';

export default async function setup() {
  const started = [];
  try {
    started.push(await startServer({ port: 8811 }));
    started.push(await startServer({ port: 8821, vars: { APP_ENV: 'production' } }));
    started.push(await startServer({ port: 8841, vars: { APP_ENV: 'production', ACCESS_CODE_HASH: '' } }));
  } catch (e) { started.forEach((s) => s.stop()); throw e; }
  [process.env.LM_BASE, process.env.LM_PROD_BASE, process.env.LM_NOCODE_BASE] = started.map((s) => s.base);
  return () => started.forEach((s) => s.stop());
}
