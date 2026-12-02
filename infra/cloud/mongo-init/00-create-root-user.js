const { readFileSync } = require("fs");
const username = readFileSync("/run/fixit-mongo/root.username", "utf8").replace(/\r?\n$/, "");
const password = readFileSync("/run/fixit-mongo/root.password", "utf8").replace(/\r?\n$/, "");

if (!username || !password) {
  throw new Error("MongoDB root credentials are missing");
}

db.getSiblingDB("admin").createUser({
  user: username,
  pwd: password,
  roles: ["root"],
});
