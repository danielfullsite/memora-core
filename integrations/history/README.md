# Reindex and review

Opt-in adapter for a trusted private Linux job, Node 22.13+ and Supabase.
The existing publication gate remains authoritative. History is self-reported
and cannot approve a deployment. It stores no documents, answers or rankings.

1. Apply history.sql once in the selected database. Review RLS and retention.
   Use a dedicated authenticated account per workspace. Set MEMORA_URL
   (https://PROJECT.supabase.co), MEMORA_PUBLIC_KEY (publishable key) and
   MEMORA_USER_TOKEN (fresh user access token) via the trusted job secret store.
   Never supply a service role key. Keep these variables out of pull requests.
2. Trigger the following command on an approved knowledge change. Use an opaque
   project alias, a trusted lowercase 64-hex build digest, and a stable lowercase
   UUID for this index job. The registry must list all allowed sources.
   Use immutable absolute paths for both executables.

       integrations/history/on-reindex.sh registry.json "$BUILD_DIGEST" "$EVENT_UUID" /opt/index /opt/replay

   The indexer receives the digest and event ID. It must wait for the target
   index to become queryable and return zero only on success. The replay
   executable receives the same arguments plus a new private directory. It
   must verify the active index, run the reviewed cases and write release.json
   and answers.json in that directory. See tests/gateCli.test.js for formats.
   Both processes run without stdin. Route diagnostics to private logs.
3. If the provider already performs reindexing, invoke this command from
   its authenticated completion job after fresh replay instead:

       node integrations/history/after-index.mjs registry.json release.json answers.json "$BUILD_DIGEST" "$EVENT_UUID"

4. Require exit 0 and PASS to promote. BLOCK exits 1 and HOLD exits 2.
   Missing traces, unavailable storage, duplicate events and changed evidence
   on reused IDs prevent promotion. Inspect history before retrying a lost
   response. Never interpret a historical PASS as fresh permission. Use a new
   event for a new verified replay. A failed index job stops before recording.
   Alerts and job scheduling belong to the invoking pipeline.

       node integrations/history/recent.mjs PROJECT_ALIAS

The last 25 records are private to the account. Administrative deletion
requires a database operator. The database does not authenticate trace
provenance or provide a shared team view. No raw event endpoint is exposed.

Test with npm test. To exercise PostgreSQL policies independently, copy
database.test.mjs and history.sql into a temporary directory, install
@electric-sql/pglite@0.6.4 there and run node database.test.mjs.
