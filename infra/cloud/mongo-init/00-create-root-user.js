const username = cat("/run/fixit-mongo/root.username").replace(/\r?\n$/, "");
const password = cat("/run/fixit-mongo/root.password").replace(/\r?\n$/, "");

if (!username || !password) {
  throw new Error("MongoDB root credentials are missing");
}

db.getSiblingDB("admin").createUser({
  user: username,
  pwd: password,
  roles: ["root"],
});
