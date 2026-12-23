// Call only from a trusted job after an index is active and fresh evidence exists.
import { createHash } from "node:crypto";
import { readEvidence } from "../../cli/read-evidence.mjs";
import { assessScopedChange } from "../../src/index.js";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hold = reason => ({ decision: "HOLD", reasons: [reason], recorded: false });

export async function record(args, env, request = fetch) {
  try {
    const [registry, release, answers, build, event] = args;
    if (args.length !== 5 || !uuid.test(event) || !/^[a-f0-9]{64}$/.test(build))
      return hold("invalid_event");
    const files = await Promise.all([registry, release, answers].map(readEvidence));
    const project = files[0].data.project;
    if (!/^[A-Za-z0-9_-]{1,55}$/.test(project) || typeof project !== "string" ||
        project !== files[1].data.project) return hold("invalid_project");
    const report = await assessScopedChange(...files.map(f => f.data), build);
    const row = {
      project, event_id: event, build,
      evidence: createHash("sha256").update(JSON.stringify(files.map(f =>
        createHash("sha256").update(f.bytes).digest("hex")))).digest("hex"),
      verdict: report.decision, total: report.rows.length,
      blocked: report.rows.filter(r => r.decision === "BLOCK").length,
      held: report.rows.filter(r => r.decision === "HOLD").length,
    };
    const { MEMORA_URL: url, MEMORA_PUBLIC_KEY: apikey, MEMORA_USER_TOKEN: token } = env;
    if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url) || !apikey || !token)
      return hold("missing_history_config");
    const endpoint = url + "/rest/v1/memora_reindex_history";
    const headers = { apikey, Authorization: "Bearer " + token, "Content-Type": "application/json" };
    const send = (path, options) => request(endpoint + path, {
      headers, redirect: "error", signal: AbortSignal.timeout(10000), ...options,
    });
    const res = await send("", { method: "POST", body: JSON.stringify(row) });
    if (res.status === 409) {
      const prior = await send("?select=evidence,build&project=eq." + project +
        "&event_id=eq." + event, { method: "GET" });
      if (!prior.ok) return hold("history_unconfirmed");
      const [found] = await prior.json();
      // A retry may arrive after the answer freshness window. Never reuse a PASS.
      return hold(found && found.evidence === row.evidence && found.build === build
        ? "already_recorded" : "event_conflict");
    }
    if (res.status !== 201) return hold("history_unconfirmed");
    return { ...report, recorded: true };
  } catch {
    return hold("input_or_history_error");
  }
}
