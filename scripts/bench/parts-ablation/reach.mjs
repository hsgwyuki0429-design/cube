// src の到達できるファイル（入口: main.tsx・各 Worker）と、どこからも import されないファイル・行数
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { dirname, resolve, relative } from "node:path";
const root = resolve(process.argv[2]);
const all = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = `${d}/${f}`; if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(f)) all.push(p); } };
walk(`${root}/src`);
const res = (from, spec) => {
  if (!spec.startsWith(".")) return null;
  const b = resolve(dirname(from), spec);
  for (const c of [b, `${b}.ts`, `${b}.tsx`, `${b}/index.ts`]) if (existsSync(c) && statSync(c).isFile()) return c;
  return null;
};
const deps = new Map();
for (const f of all) {
  const s = readFileSync(f, "utf8");
  const out = new Set();
  for (const m of s.matchAll(/(?:import|export)\s[^'"]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|new URL\(\s*["']([^"']+)["']|^import\s+["']([^"']+)["']/gm)) {
    const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
    const r = res(f, spec); if (r) out.add(r);
  }
  // import type だけのものは別に
  deps.set(f, out);
}
const typeOnly = (from, to) => { const s = readFileSync(from, "utf8"); const rel = [...s.matchAll(/(import|export)\s+(type\s+)?[^'"]*?from\s+["']([^"']+)["']/g)].filter((m) => res(from, m[3]) === to); return rel.length > 0 && rel.every((m) => m[2]); };
const seen = new Set();
const entries = process.argv.slice(3).map((e) => resolve(root, e));
const st = [...entries];
while (st.length) { const f = st.pop(); if (seen.has(f)) continue; seen.add(f); for (const d of deps.get(f) ?? []) if (!typeOnly(f, d)) st.push(d); }
const lines = (f) => readFileSync(f, "utf8").split("\n").length;
const un = all.filter((f) => !seen.has(f));
for (const f of un) { const by = all.filter((g) => deps.get(g)?.has(f)).map((g) => relative(root, g)); console.log(`${lines(f)}\t${relative(root, f)}\t← ${by.join(", ") || "-"}`); }
console.log(`計 ${un.reduce((a, f) => a + lines(f), 0)} 行 / src 全体 ${all.reduce((a, f) => a + lines(f), 0)} 行`);
