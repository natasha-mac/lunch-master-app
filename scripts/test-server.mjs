// Starts the real Worker locally (wrangler dev + local D1) on a fresh, empty database for tests.
// Used by the API tests (vitest globalSetup) and the end-to-end tests (Playwright webServer).
//   node scripts/test-server.mjs --port 8791   (accepts the group code TEST_CODE below)
// The database lives in a new folder under the OS temp directory (a short path: on Windows a
// long project path makes local D1 fail with SQLITE_CANTOPEN) and is deleted on exit.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fingerprint } from './access-code.mjs';

/** The group code every test server accepts. Test-only; never used anywhere real. */
export const TEST_CODE = 'Test#Code-for-Lunch-Master-2026';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function killTree(proc) {
  if (!proc || proc.exitCode !== null) return;
  if (process.platform === 'win32') {
    try { execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
  } else {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { proc.kill('SIGTERM'); }
  }
}

/**
 * @param {{port:number, vars?:Record<string,string>, quiet?:boolean}} opts
 * @returns {Promise<{base:string, stop:()=>void}>}
 */
export async function startServer({ port, vars = {}, quiet = true }) {
  const dir = mkdtempSync(join(tmpdir(), 'lm-'));
  execFileSync(process.execPath, [wrangler, 'd1', 'migrations', 'apply', 'lunch_master', '--local', '--persist-to', dir], {
    cwd: root, stdio: quiet ? 'ignore' : 'inherit', env: { ...process.env, CI: '1' },
  });
  const args = [wrangler, 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', dir, '--inspector-port', String(port + 1000), '--show-interactive-dev-session=false'];
  for (const [k, v] of Object.entries({ APP_ENV: 'development', ACCESS_CODE_HASH: fingerprint(TEST_CODE), ...vars })) args.push('--var', `${k}:${v}`);
  const proc = spawn(process.execPath, args, { cwd: root, stdio: quiet ? 'ignore' : 'inherit', detached: process.platform !== 'win32' });
  const base = `http://127.0.0.1:${port}`;
  const stop = () => { killTree(proc); try { rmSync(dir, { recursive: true, force: true }); } catch { /* files may still be locked */ } };
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) { stop(); throw new Error(`wrangler dev exited with code ${proc.exitCode}`); }
    try { if ((await fetch(base + '/api/health')).ok) return { base, stop }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error('wrangler dev did not start within 90 s');
}

// CLI mode (Playwright webServer)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const port = Number(argv[argv.indexOf('--port') + 1] || 8791);
  const vars = {};
  argv.forEach((a, i) => { if (a === '--var') { const [k, ...v] = argv[i + 1].split(':'); vars[k] = v.join(':'); } });
  const { base, stop } = await startServer({ port, vars, quiet: false });
  console.log(`Test server ready at ${base}`);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stop(); process.exit(0); });
  process.on('exit', stop);
  setInterval(() => {}, 1 << 30);
}
