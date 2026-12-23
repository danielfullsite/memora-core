const { MEMORA_URL: url, MEMORA_PUBLIC_KEY: apikey, MEMORA_USER_TOKEN: token } = process.env;
const project = process.argv[2];
try {
  if (!project || !/^[A-Za-z0-9_-]{1,55}$/.test(project) ||
      !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !apikey || !token) throw Error();
  const r = await fetch(url + "/rest/v1/memora_reindex_history?project=eq." + project +
    "&select=recorded_at,event_id,verdict,total,blocked,held&order=recorded_at.desc,event_id.desc&limit=25",
    { headers: { apikey, Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw Error();
  console.table(await r.json());
} catch {
  console.error("History unavailable");
  process.exitCode = 2;
}
