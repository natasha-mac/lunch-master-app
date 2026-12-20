// Creates the passphrase that encrypts the weekly database backups and stores it as the GitHub
// repository secret BACKUP_PASSPHRASE (via the GitHub CLI, `gh`, which must be signed in).
// The passphrase is printed once, in this terminal. Save it in your password manager:
// without it, no backup can ever be decrypted.
//
//   node scripts/backup-passphrase.mjs
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const passphrase = randomBytes(32).toString('base64url'); // 256 bits, 43 characters
const put = spawnSync('gh', ['secret', 'set', 'BACKUP_PASSPHRASE'], { input: passphrase, encoding: 'utf8', shell: process.platform === 'win32' });
if (put.status !== 0) {
  console.error(put.stdout || '', put.stderr || '', '\nBACKUP_PASSPHRASE was NOT changed.');
  process.exit(1);
}
const line = '─'.repeat(passphrase.length + 4);
console.log(`\n  Backup passphrase (shown once; save it in your password manager now):\n\n  ┌${line}┐\n  │  ${passphrase}  │\n  └${line}┘\n`);
console.log('  Stored as the GitHub secret BACKUP_PASSPHRASE.\n');
