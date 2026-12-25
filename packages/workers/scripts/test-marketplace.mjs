import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Reuses the disposable database and signed account from test-gateway-billing.mjs.
export async function testMarketplace({ app, env, run, token, signAccessToken }) {
  const pg = env.STORAGE_DRIVER === 'postgres';
  async function fault(event, method, body) {
    if (pg) {
      await run(`CREATE OR REPLACE FUNCTION market_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture rollback'; END; $$`);
      await run(`CREATE TRIGGER market_fail BEFORE ${event} ON marketplace_installs FOR EACH ROW EXECUTE FUNCTION market_failure()`);
    } else {
      await run(`CREATE TRIGGER market_fail BEFORE ${event} ON marketplace_installs BEGIN SELECT RAISE(ABORT,'fixture rollback'); END`);
    }
    await request(method, path, body, 500);
    await run('DROP TRIGGER market_fail' + (pg ? ' ON marketplace_installs' : ''));
  }
  for (const name of ['0004_skills_rules_mcp', '0019_marketplace']) {
    const sql = await readFile(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
    for (const q of sql.replace(/--[^\n]*/g, '').split(';').map(x => x.trim()).filter(Boolean)) await run(q);
  }
  await run("INSERT INTO users(id,email,username,password,role,created_at,updated_at) VALUES('market-admin','market@example.test','market-admin','x','admin','x','x')");
  const admin = await signAccessToken(env, { sub: 'market-admin', role: 'admin' });
  const request = async (method, path, body, status, auth = token) => {
    const res = await app.request('/api/skills/marketplace' + path, {
      method, headers: { authorization: `Bearer ${auth}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }, env);
    const data = await res.json();
    assert.equal(res.status, status, `${method} ${path}: ${JSON.stringify(data)}`);
    return data;
  };
  const entry = { id: 'demo', version: '1', name: 'Demo', kind: 'skill', source_url: 'https://example.test/demo', content: 'demo' };
  await request('POST', '/approve', entry, 403);
  for (const version of ['1', '2']) await request('POST', '/approve', { ...entry, version }, 200, admin);
  await request('POST', '/install', entry, 400);
  const install = version => request('POST', '/install', { id: entry.id, version, confirm: true }, 201);
  const { install_id: id } = await install('1');
  assert.ok(id);
  assert.equal((await install('2')).install_id, id);
  const path = `/install/${id}`;
  await request('DELETE', path, undefined, 404, admin);
  const skills = async () => Array.from(await run("SELECT source,enabled FROM skills WHERE owner_id='u'"));
  const active = [{ source: 'marketplace:demo@2', enabled: 1 }];
  assert.deepEqual(await skills(), active);
  await fault('UPDATE', 'PATCH', { enabled: false });
  assert.deepEqual(await skills(), active);
  await request('PATCH', path, { enabled: false }, 200);
  assert.equal((await skills())[0].enabled, 0);
  const { entries } = await request('GET', '', undefined, 200);
  assert.deepEqual(entries.filter(e => e.install_id).map(e => [e.version, e.enabled]), [['2', false]]);
  await request('PATCH', path, { enabled: true }, 200);
  assert.deepEqual(await skills(), active);
  await fault('DELETE', 'DELETE');
  assert.deepEqual(await skills(), active);
  await request('DELETE', path, undefined, 200);
  assert.deepEqual(await skills(), []);
  assert.equal((await run('SELECT * FROM marketplace_installs')).length, 0);
  console.log(`${env.STORAGE_DRIVER}: marketplace approval, install, upgrade, isolation, rollback, toggle and uninstall passed`);
}
