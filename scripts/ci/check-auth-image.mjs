import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const suffix = randomBytes(8).toString('hex');
const network = `fixit-auth-test-${suffix}`;
const db = `fixit-auth-db-${suffix}`;
const auth = `fixit-auth-app-${suffix}`;
const secret = randomBytes(32).toString('hex');
const scratch = mkdtempSync(join(tmpdir(), 'fixit-auth-image-'));
const blocklist = join(scratch, 'blocklist.txt');
writeFileSync(blocklist, 'Synthetic blocked password 38745\n', { mode: 0o644 });
const run = (args, extra = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 120000, ...extra }).trim();
const sql = (text) => run(['exec', '-i', db, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], { input: text });
try {
  run(['network', 'create', '--internal', network]);
  run(['run', '-d', '--name', db, '--network', network, '--tmpfs', '/var/lib/postgresql/data:rw,size=256m', '-e', `POSTGRES_PASSWORD=${secret}`, 'postgres:17-alpine']);
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    try { run(['exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres']); ready = true; }
    catch { await new Promise(r => setTimeout(r, 500)); }
  }
  if (!ready) throw Error('Disposable PostgreSQL did not start');
  const migrations = 'docs/database/migrations';
  const files = readdirSync(migrations, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(migrations, entry.name, 'migration.sql')))
    .map(entry => join(migrations, entry.name, 'migration.sql')).sort();
  if (!files.length) throw Error('Missing migrations');
  for (const file of [...files, 'ops/postgres/runtime-roles.sql']) sql(readFileSync(file, 'utf8'));
  sql(`CREATE ROLE auth_test LOGIN PASSWORD '${secret}'; GRANT fixit_auth_runtime TO auth_test;`);
  run(['run', '-d', '--name', auth, '--network', network, '--read-only', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--cpus', '0.25', '--memory', '512m', '--memory-swap', '512m',
    '--mount', `type=bind,src=${blocklist.replaceAll('\\','/')},dst=/run/auth-blocklist.txt,readonly`,
    '-e', `AUTH_DATABASE_URL=postgresql://auth_test:${secret}@${db}:5432/postgres`, '-e', 'AUTH_PUBLIC_ORIGIN=https://auth.example.invalid',
    '-e', `AUTH_CSRF_KEY=${secret}`, '-e', `AUTH_TICKETS_SERVICE_TOKEN=${secret}`, '-e', `AUTH_CHAT_SERVICE_TOKEN=${randomBytes(32).toString('hex')}`,
    '-e', 'AUTH_PASSWORD_BLOCKLIST_FILE=/run/auth-blocklist.txt', 'fixit-auth:local-check']);
  let response;
  for (let i = 0; i < 90; i++) {
    try {
      response = run(['exec', auth, 'node', '-e', `Promise.all([fetch('http://127.0.0.1:3001/health'),fetch('http://127.0.0.1:3001/internal/v1/auth/ready'),fetch('http://127.0.0.1:3001/internal/v1/auth/ready',{headers:{authorization:'Bearer '+process.env.AUTH_TICKETS_SERVICE_TOKEN}})]).then(r=>console.log(r.map(x=>x.status).join(','))).catch(()=>process.exit(1))`]);
      if (response === '200,401,200') break;
    } catch {
      if (run(['inspect', '--format', '{{.State.Running}}', auth]) === 'false') break;
    }
    await new Promise(r => setTimeout(r, 500));
  }
  if (response !== '200,401,200') {
    const state = run(['inspect', '--format', '{{.State.Status}} (exit {{.State.ExitCode}})', auth]);
    const logs = spawnSync('docker', ['logs', '--tail', '20', auth], { encoding: 'utf8', timeout: 5000 });
    console.error((logs.stdout ?? '') + (logs.stderr ?? ''));
    throw Error(`Auth health/readiness failed: ${state}; response=${response ?? 'none'}`);
  }
  const hash = run(['exec', auth, 'node', '-e', `require('argon2').hash('Synthetic password 41729057',{type:require('argon2').argon2id,memoryCost:19456,timeCost:2,parallelism:1}).then(console.log)`]);
  sql(`INSERT INTO auth.users (email,display_name,role,account_status,password_hash) VALUES ('auth-test@example.invalid','Synthetic','REPORTER','ACTIVE','${hash}');`);
  const loginTest = `const p={email:'auth-test@example.invalid',password:'Synthetic password 41729057'};const req=(origin)=>fetch('http://127.0.0.1:3001/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(p)});Promise.all([req('https://auth.example.invalid'),req('https://other.example.invalid')]).then(r=>console.log(r.map(x=>x.status).join(','))).catch(()=>process.exit(1))`;
  const login = run(['exec', auth, 'node', '-e', loginTest]);
  if (login !== '200,403') throw Error(`Synthetic login failed: ${login}`);
  console.log('PASS: imagen Auth con corpus sintetico, rol SQL limitado y 0.25 vCPU/512 MiB; health 200, readiness 401/200 y login 200/403.');
} finally {
  for (const name of [auth, db]) { try { run(['rm', '-f', name]); } catch {} }
  try { run(['network', 'rm', network]); } catch {}
  rmSync(scratch, { recursive: true, force: true });
}
