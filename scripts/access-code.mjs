// Creates a new random group code and stores ONLY its SHA-256 fingerprint where the app reads it.
// The code itself is printed once, in this terminal. Save it in a password manager and share it
// with the group privately. It is never written to a file and never sent anywhere.
//
//   node scripts/access-code.mjs --production                 set the live code (Cloudflare secret ACCESS_CODE_HASH)
//   node scripts/access-code.mjs --production --sign-out-everyone   …and end every existing session
//   node scripts/access-code.mjs --local                      set the code for `npm run dev` (.dev.vars)
//
// If wrangler can't sign in from the terminal you use (it then says "non-interactive environment"),
// split it in two. The fingerprint can't be turned back into the code, so step 2 can run anywhere:
//   node scripts/access-code.mjs --prepare       makes and shows the code; saves only its fingerprint in .access-code-hash
//   node scripts/access-code.mjs --upload [--sign-out-everyone]   sends that fingerprint to Cloudflare, then deletes the file
import { randomInt, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const pendingFile = join(root, '.access-code-hash');

/** Store the fingerprint as the live secret; optionally end every session. Returns false on failure. */
function upload(hash, signOut) {
  const put = spawnSync(process.execPath, [wrangler, 'secret', 'put', 'ACCESS_CODE_HASH'], { cwd: root, input: hash, encoding: 'utf8' });
  if (put.status !== 0) {
    console.error(put.stdout, put.stderr, '\nThe code was NOT changed.');
    return false;
  }
  if (signOut) {
    const out = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'lunch_master', '--remote', '--command', 'DELETE FROM sessions'], { cwd: root, encoding: 'utf8' });
    console.log(out.status === 0 ? '  Everyone has been signed out.' : '  Could not sign everyone out:\n' + out.stderr);
  }
  return true;
}

// No look-alike characters (0/O, 1/l/I) and only symbols that are easy on phone keyboards.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ', LOWER = 'abcdefghijkmnpqrstuvwxyz', DIGITS = '23456789', SYMBOLS = '!#$%&*+-=?@';
const ALL = UPPER + LOWER + DIGITS + SYMBOLS;

/** 20 characters, at least one of each kind, uniformly random (about 121 bits). */
export function makeCode(length = 20) {
  for (;;) {
    const c = Array.from({ length }, () => ALL[randomInt(ALL.length)]).join('');
    if ([UPPER, LOWER, DIGITS, SYMBOLS].every((set) => [...c].some((ch) => set.includes(ch)))) return c;
  }
}

/** Must match sha256() in src/http.ts: SHA-256, base64url without padding. */
export const fingerprint = (code) => createHash('sha256').update(code.trim(), 'utf8').digest('base64url');

function show(code) {
  const line = '─'.repeat(code.length + 4);
  console.log(`\n  New group code (shown once; save it in your password manager now):\n\n  ┌${line}┐\n  │  ${code}  │\n  └${line}┘\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const code = makeCode();
  const hash = fingerprint(code);

  if (args.includes('--local')) {
    const file = join(root, '.dev.vars');
    let text = existsSync(file) ? readFileSync(file, 'utf8') : 'APP_ENV=development\n';
    text = /^ACCESS_CODE_HASH=.*$/m.test(text) ? text.replace(/^ACCESS_CODE_HASH=.*$/m, `ACCESS_CODE_HASH=${hash}`) : text.trimEnd() + `\nACCESS_CODE_HASH=${hash}\n`;
    writeFileSync(file, text);
    show(code);
    console.log('  Saved its fingerprint in .dev.vars. Restart `npm run dev` to use it.\n');
  } else if (args.includes('--production')) {
    if (!upload(hash, args.includes('--sign-out-everyone'))) {
      console.error('If the error mentions a "non-interactive environment", use --prepare here and --upload where wrangler is signed in.');
      process.exit(1);
    }
    show(code);
    console.log('  The live app accepts this code now (the old one, if any, stopped working).\n');
  } else if (args.includes('--prepare')) {
    writeFileSync(pendingFile, hash + '\n');
    show(code);
    console.log('  NOT live yet. Only its fingerprint was saved, in .access-code-hash.');
    console.log('  Next: node scripts/access-code.mjs --upload   (it deletes the file afterwards)\n');
  } else if (args.includes('--upload')) {
    if (!existsSync(pendingFile)) {
      console.error('No .access-code-hash file. Run --prepare first.');
      process.exit(1);
    }
    const pending = readFileSync(pendingFile, 'utf8').trim();
    if (!/^[A-Za-z0-9_-]{43}$/.test(pending)) {
      console.error('.access-code-hash does not hold a fingerprint. Run --prepare again.');
      process.exit(1);
    }
    if (!upload(pending, args.includes('--sign-out-everyone'))) process.exit(1);
    unlinkSync(pendingFile);
    console.log('  The prepared code is live now (the old one, if any, stopped working). .access-code-hash deleted.\n');
  } else {
    console.error('Use --production, --prepare, --upload or --local. See the comment at the top of this file.');
    process.exit(2);
  }
}
