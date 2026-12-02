const username = cat("/run/fixit-mongo/chat.username").replace(/\r?\n$/, "");
const password = cat("/run/fixit-mongo/chat.password").replace(/\r?\n$/, "");
const rootUsername = cat("/run/fixit-mongo/root.username").replace(/\r?\n$/, "");
const rootPassword = cat("/run/fixit-mongo/root.password").replace(/\r?\n$/, "");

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
