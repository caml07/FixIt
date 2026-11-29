import assert from "node:assert/strict";
import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "../../apps/web/node_modules/playwright/index.mjs";

const state = process.env.FIXIT_LOCAL_STATE;
if (!state) throw new Error("Local runtime directory required");
const origin = "https://localhost:8443";
const accounts = JSON.parse(readFileSync(join(state, "accounts.json"), "utf8"));
const certificate = new X509Certificate(readFileSync(join(state, "certs/nginx.crt")));
const spki = createHash("sha256").update(certificate.publicKey.export({ type: "spki", format: "der" })).digest("base64");
const browser = await chromium.launch({
  executablePath: process.env.FIXIT_CHROMIUM_PATH,
  headless: true,
  args: [`--ignore-certificate-errors-spki-list=${spki}`],
});
const evidence = join(state, "evidence");
mkdirSync(evidence, {recursive:true});
const errors = [];
async function pageFor() {
  const page = await browser.newPage({ viewport:{width:1440,height:900} });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(origin);
  return page;
}
async function login(page, email, password, heading) {
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password",{exact:true}).fill(password);
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await page.getByRole("heading",{name:heading,exact:true}).waitFor({timeout:15000});
}
const email = `admin-smoke-${randomUUID().slice(0,8)}@example.test`;
const name = "Synthetic admin smoke";
try {
  const admin = await pageFor();
  await login(admin,accounts.admin.email,accounts.admin.password,"All tickets");
  await admin.goto(origin+"/users");
  await admin.getByRole("heading",{name:"User management"}).waitFor();
  const protectedRow = admin.getByRole("row").filter({hasText:accounts.admin.email});
  await protectedRow.getByText("Protected",{exact:true}).waitFor();
  assert.equal(await protectedRow.getByRole("button").count(),0);
  await admin.screenshot({path:join(evidence,"admin-users-desktop.png"),animations:"disabled"});
  await admin.getByRole("button",{name:"Add user"}).click();
  await admin.getByLabel("Full name").fill(name);
  await admin.getByLabel("Work email").fill(email);
  await admin.getByLabel("Role",{exact:true}).selectOption("REPORTER");
  await admin.getByRole("button",{name:"Create account"}).click();
  const issued = admin.getByLabel("Temporary password",{exact:true});
  await issued.waitFor();
  const temporary = await issued.inputValue();
  assert.ok(temporary.length>=15);
  await admin.getByRole("button",{name:"Done",exact:true}).click();
  assert.equal(await issued.count(),0);
  const row = admin.getByRole("row").filter({hasText:email});
  await row.getByText("Pending password change",{exact:true}).waitFor();
  const user = await pageFor();
  await login(user,email,temporary,"Choose a new password");
  const password = randomUUID()+randomUUID();
  await user.getByLabel("Temporary password",{exact:true}).fill(temporary);
  await user.getByLabel("New password",{exact:true}).fill(password);
  await user.getByRole("button",{name:"Update password"}).click();
  await user.getByRole("heading",{name:"Welcome back"}).waitFor();
  await login(user,email,password,"My requests");
  const denied=await user.evaluate(async()=> (await fetch("/api/v1/admin/users",{credentials:"include"})).status);
  assert.equal(denied,403);
  await admin.getByRole("button",{name:"Refresh",exact:true}).click();
  await row.getByText("Active",{exact:true}).waitFor();
  await row.getByRole("button",{name:"Reset password"}).click();
  await admin.getByRole("button",{name:"Confirm",exact:true}).click();
  await issued.waitFor();
  assert.notEqual(await issued.inputValue(),temporary);
  await admin.getByRole("button",{name:"Done",exact:true}).click();
  await row.getByText("Pending password change",{exact:true}).waitFor();
  assert.equal(await user.evaluate(async()=> (await fetch("/api/v1/auth/me",{credentials:"include"})).status),401);
  await row.getByRole("button",{name:"Disable",exact:true}).click();
  await admin.getByRole("button",{name:"Confirm",exact:true}).click();
  await row.getByText("Disabled",{exact:true}).waitFor();
  await row.getByRole("button",{name:"Reactivate",exact:true}).click();
  await admin.getByRole("button",{name:"Confirm",exact:true}).click();
  await issued.waitFor();
  await admin.getByRole("button",{name:"Done",exact:true}).click();
  await row.getByText("Pending password change",{exact:true}).waitFor();
  await row.getByRole("button",{name:"Disable",exact:true}).click();
  await admin.getByRole("button",{name:"Confirm",exact:true}).click();
  await row.getByText("Disabled",{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log("PASS: real admin listing, protected admin, provisioning, password activation, reporter denied admin, reset and revoked session, disable/reactivate; synthetic test account disabled.");
} finally {
  await browser.close();
}
