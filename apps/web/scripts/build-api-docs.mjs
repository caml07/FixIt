import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const source = JSON.parse(readFileSync(join(root, "docs/openapi.json"), "utf8"));
const spec = structuredClone(source);
spec.paths = Object.fromEntries(
  Object.entries(spec.paths).filter(
    ([path]) => path === "/health" || path.startsWith("/api/v1/"),
  ),
);
spec.tags = spec.tags.filter((tag) => tag.name !== "Internal");
delete spec.components.securitySchemes.serviceBearer;
spec.servers = [{ url: "/", description: "Current local gateway" }];
spec.info.description =
  "Read-only reference for the public FixIt API. Requests require the documented session, role, ownership and CSRF rules. Internal service operations are not published.";
// Fail closed if a public operation ever acquires an internal-only reference.
assert.ok(Object.keys(spec.paths).length > 0);
assert.ok(!JSON.stringify(spec).includes('"serviceBearer"'));
function validateRefs(value) {
  if (!value || typeof value !== "object") return;
  if (typeof value.$ref === "string") {
    assert.ok(value.$ref.startsWith("#/"), "External references are not permitted");
    const resolved = value.$ref
      .slice(2)
      .split("/")
      .reduce(
        (node, key) => node?.[key.replaceAll("~1", "/").replaceAll("~0", "~")],
        spec,
      );
    assert.ok(resolved !== undefined, `Unresolved reference: ${value.$ref}`);
  }
  for (const child of Object.values(value)) validateRefs(child);
}
validateRefs(spec);
const output = fileURLToPath(new URL("../dist/api-docs/", import.meta.url));
mkdirSync(output, { recursive: true });
const assets = dirname(require.resolve("swagger-ui-dist/package.json"));
for (const name of [
  "swagger-ui-bundle.js",
  "swagger-ui.css",
  "swagger-ui-bundle.js.LICENSE.txt",
  "LICENSE",
  "NOTICE",
]) {
  copyFileSync(join(assets, name), join(output, name));
}
writeFileSync(join(output, "openapi.json"), JSON.stringify(spec, null, 2) + "\n");
writeFileSync(
  join(output, "index.html"),
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>FixIt API reference</title>
<link rel="stylesheet" href="./swagger-ui.css">
<link rel="stylesheet" href="./reference.css">
</head>
<body>
<header class="reference-header"><a href="/">FixIt</a><span>Developer reference · Read only</span></header>
<main id="swagger-ui"></main>
<script src="./swagger-ui-bundle.js"></script>
<script src="./reference.js"></script>
</body>
</html>
`,
);
writeFileSync(
  join(output, "reference.css"),
  `body{margin:0;background:#fff;color:#26342d}.reference-header{display:flex;justify-content:space-between;align-items:center;gap:1rem;padding:1rem 2rem;border-bottom:1px solid #dce3dd;font:600 14px system-ui}.reference-header a{font-size:20px;color:#254d3b;text-decoration:none}.swagger-ui .info .title{color:#254d3b}`,
);
writeFileSync(
  join(output, "reference.js"),
  `SwaggerUIBundle({url:"./openapi.json",dom_id:"#swagger-ui",layout:"BaseLayout",deepLinking:true,validatorUrl:null,supportedSubmitMethods:[],tryItOutEnabled:false,persistAuthorization:false,queryConfigEnabled:false});\n`,
);
console.log(
  `PASS: generated read-only API reference for ${Object.keys(spec.paths).length} public paths, contract ${spec.info.version}`,
);
