import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import argon2 from "argon2";

const state = process.env.FIXIT_LOCAL_STATE;
if (!state) throw new Error("Local state directory required");
const accounts = {};
const sql = ["BEGIN;"];
const identities = [["reporter", "REPORTER"], ["agent", "SUPPORT_AGENT"], ["other", "REPORTER"], ["agent2", "SUPPORT_AGENT"], ["admin", "ADMIN"]];
if (process.env.FIXIT_LOCAL_PROFILE === "verification") {
  for (let i = 1; i <= 5; i++) identities.push(["load" + i, "REPORTER"]);
}
for (const [key, role] of identities) {
  const email = `${key}@example.test`;
  const password = randomBytes(24).toString("hex");
  const hash = await argon2.hash(password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  accounts[key] = { email, password };
  sql.push(`INSERT INTO auth.users (email,display_name,role,account_status,password_hash) VALUES ('${email}','Local ${key}','${role}','ACTIVE','${hash}');`);
}
sql.push("COMMIT;");
writeFileSync(`${state}/accounts.json`, JSON.stringify(accounts, null, 2), { mode: 0o600, flag: "wx" });
console.log(sql.join("\n"));
