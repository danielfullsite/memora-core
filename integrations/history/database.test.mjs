import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const db = new PGlite();
try {
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select current_setting('app.uid')::uuid $$;
    grant usage on schema auth to authenticated;
    insert into auth.users values (gen_random_uuid()), (gen_random_uuid());`);
  await db.exec(await readFile(new URL("history.sql", import.meta.url),"utf8"));
  const [a,b] = (await db.query("select id from auth.users")).rows;
  const login = user => db.exec("set app.uid = '" + user.id + "'");
  const table = "public.memora_reindex_history";
  const read = async () => (await db.query("select * from " + table)).rows;
  const insert = () => db.exec(`insert into ${table}(project,event_id,build,evidence,verdict,total,blocked,held)
    values ('shop','00000000-0000-4000-8000-000000000000',repeat('a',64),repeat('b',64),'PASS',1,0,0)`);
  await db.exec("set role authenticated");
  await login(a);
  await insert();
  await assert.rejects(insert, {code:"23505"});
  await assert.rejects(db.exec("delete from " + table), {code:"42501"});
  await assert.rejects(db.exec("update " + table + " set total=2"), {code:"42501"});
  await login(b);
  assert.equal((await read()).length, 0);
  await insert();
  assert.deepEqual((await read()).map(r=>r.owner_id),[b.id]);
  await db.exec("set role anon");
  await assert.rejects(read, {code:"42501"});
  console.log("PASS: unique events, isolated accounts, append only, anonymous access denied");
} finally {
  await db.close();
}
