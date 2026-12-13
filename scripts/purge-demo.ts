// CLI: npm run purge-demo — takes a VACUUM INTO backup, then removes seeded sample data. Stop the server first.
import { openDb, get } from '../server/db.ts';
import { purgeDemoData } from '../server/purge.ts';

openDb();
let r;
try { r = purgeDemoData(null); } catch (e) { console.error('Not removed: ' + (e as Error).message); process.exit(1); }
console.log(`Backup: ${r.backup}`);
console.log('Removed:', r.removed, '· demo logins', r.demo_logins);
console.log('integrity_check:', get('PRAGMA integrity_check')!.integrity_check, '· foreign key violations:', (get('SELECT count(*) c FROM pragma_foreign_key_check')!.c));
