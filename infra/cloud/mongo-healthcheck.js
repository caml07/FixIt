if (!require("fs").existsSync("/run/fixit-mongo-ready")) quit(1);
const username = cat("/run/fixit-mongo/root.username").replace(/\r?\n$/, "");
const password = cat("/run/fixit-mongo/root.password").replace(/\r?\n$/, "");
if (!username || !password) quit(1);

const admin = db.getSiblingDB("admin");
if (!admin.auth(username, password)) quit(1);
if (admin.runCommand({ ping: 1 }).ok !== 1) quit(1);
quit(0);
