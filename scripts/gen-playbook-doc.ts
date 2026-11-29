// Generates docs/PLAYBOOK.md from the playbook code, so the documentation can never drift from
// what the system actually does. Run: npm run docs
import fs from "node:fs";
import path from "node:path";
import { PLAYBOOKS } from "../server/playbook/playbooks.js";
import { GLOBAL_RULES, TEAMS, COMPENSATION } from "../server/playbook/ontology.js";
import "../server/radar.js"; // registers the proactive (radar) playbooks

const team = (k: string) => (TEAMS as any)[k]?.label || k;
const out: string[] = [];
out.push("# Playbook reference");
out.push("");
out.push("_Generated from `server/playbook/` by `npm run docs`. This is exactly what the running system does._");
out.push("");
out.push("The playbook decides what happens in a case: which steps, which team, when to escalate, what the guest is told and what nobody may do. Gemini only understands messages and words replies; every promise comes from here.");
out.push("");
out.push("## Global rules");
out.push("");
out.push("| Id | Rule | Source |");
out.push("|---|---|---|");
for (const r of GLOBAL_RULES) out.push(`| ${r.id} | ${r.text} | ${r.src} |`);
out.push("");
out.push("## Teams");
out.push("");
out.push("| Team | Does |");
out.push("|---|---|");
for (const t of Object.values(TEAMS)) if (t.key !== "guest") out.push(`| ${t.label} | ${t.does} |`);
out.push("");
out.push("## Compensation limits (our assumption, editable in `server/playbook/ontology.ts`)");
out.push("");
out.push(`- Guest Communication alone: up to ${COMPENSATION.gcMaxPctOfStay}% of the stay and at most ${COMPENSATION.gcMaxEur} EUR.`);
out.push(`- Guest Experience approves up to ${COMPENSATION.gxMaxEur} EUR; above that, senior + Finance.`);
out.push(`- Share of the nightly rate per affected night: ${Object.entries(COMPENSATION.severity).map(([k, v]) => `${k} ${Math.round((v as number) * 100)}%`).join(", ")}.`);
out.push(`- Approving above the GC limit requires a Vonage step-up code.`);
out.push("");
const groups = new Map<string, typeof PLAYBOOKS>();
for (const p of PLAYBOOKS) groups.set(p.group, [...(groups.get(p.group) || []), p]);
out.push("## Case types");
out.push("");
out.push("| Group | Case type | Key | Starts at | Scope |");
out.push("|---|---|---|---|---|");
for (const [g, list] of groups) for (const p of list) out.push(`| ${g} | ${p.name} | \`${p.key}\` | ${p.basePriority} | ${p.scope} |`);
out.push("");
for (const [g, list] of groups) {
  out.push(`## ${g}`);
  out.push("");
  for (const p of list) {
    out.push(`### ${p.name} · \`${p.key}\``);
    out.push("");
    out.push(p.description);
    out.push("");
    out.push(`**Starts at** ${p.basePriority} · **scope** ${p.scope} · **teams** ${p.teams.map(team).join(", ")}`);
    out.push("");
    out.push("**Steps**");
    out.push("");
    p.steps.forEach((s, i) => out.push(`${i + 1}. ${s.title} _(${team(s.team)})_`));
    out.push("");
    if (p.selfHelp.length) { out.push(`**The AI may do alone:** ${p.selfHelp.join("; ")}.`); out.push(""); }
    if (p.escalation.length) { out.push(`**Escalate when:** ${p.escalation.join("; ")}.`); out.push(""); }
    if (p.guestSteps.length) { out.push(`**What the guest sees (tracker):** ${p.guestSteps.join(" → ")}`); out.push(""); }
    if (p.neverDo.length) { out.push(`**Never:** ${p.neverDo.join("; ")}.`); out.push(""); }
    if (p.tips.length) { out.push(`**Knowledge from the data:** ${p.tips.join(" ")}`); out.push(""); }
    out.push(`**Done when:** ${p.closeWhen}`);
    out.push("");
    out.push(`_Sources: ${p.sources.join(" · ")}_`);
    out.push("");
  }
}
fs.mkdirSync(path.resolve("docs"), { recursive: true });
fs.writeFileSync(path.resolve("docs/PLAYBOOK.md"), out.join("\n"));
console.log(`docs/PLAYBOOK.md: ${PLAYBOOKS.length} case types, ${GLOBAL_RULES.length} rules`);
