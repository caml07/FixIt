const { readFileSync } = require("fs");
const username = readFileSync("/run/fixit-mongo/chat.username", "utf8").replace(/\r?\n$/, "");
const password = readFileSync("/run/fixit-mongo/chat.password", "utf8").replace(/\r?\n$/, "");
const rootUsername = readFileSync("/run/fixit-mongo/root.username", "utf8").replace(/\r?\n$/, "");
const rootPassword = readFileSync("/run/fixit-mongo/root.password", "utf8").replace(/\r?\n$/, "");

if (!username || !password || !rootUsername || !rootPassword) {
  throw new Error("MongoDB initialization credentials are missing");
}

if (!db.getSiblingDB("admin").auth(rootUsername, rootPassword)) {
  throw new Error("MongoDB root authentication failed during initialization");
}

db.getSiblingDB("fixit_chat").createUser({
  user: username,
  pwd: password,
  roles: [{ role: "readWrite", db: "fixit_chat" }],
});
