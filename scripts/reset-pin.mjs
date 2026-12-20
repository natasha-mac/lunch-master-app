// Clear one person's PIN and end their sessions, so they choose a new PIN at their next sign-in.
// Used by the "Reset a PIN" GitHub workflow; the name comes from LM_NAME (never through a shell).
//   LM_NAME='Asha' node scripts/reset-pin.mjs            (needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID)
//   LM_NAME='Asha' node scripts/reset-pin.mjs --local    (the local development database)
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run wrangler's own entry with this Node, so the SQL is passed as one argument and no shell sees it.
const WRANGLER = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));

/** SQL string literal for a sign-in name: 1-40 characters, no control characters. */
export function nameLiteral(raw) {
  const name = String(raw ?? '').trim();
  if (!name || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('Give a sign-in name of 1 to 40 characters.');
  return `'${name.replace(/'/g, "''")}'`;
}

function d1(sql, where) {
  const out = execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'lunch_master', ...where, '--json', '--command', sql],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  return JSON.parse(out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--persist-to');   // local only: a copy kept somewhere else
  const where = process.argv.includes('--local') ? ['--local', ...(i > 0 ? ['--persist-to', process.argv[i + 1]] : [])] : ['--remote'];
  let lit;
  try { lit = nameLiteral(process.env.LM_NAME); } catch (e) { console.error(e.message); process.exit(2); }
  const found = d1(`SELECT name, pin_hash IS NOT NULL AS has_pin FROM users WHERE name = ${lit}`, where)[0]?.results ?? [];
  if (!found.length) { console.error('No one signs in with that name. Nothing was changed.'); process.exit(1); }
  d1(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE name = ${lit}); UPDATE users SET pin_hash = NULL WHERE name = ${lit};`, where);
  console.log(`${found[0].name}: PIN cleared${found[0].has_pin ? '' : ' (there was none)'} and signed out everywhere. They choose a new PIN at their next sign-in.`);
}
