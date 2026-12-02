const { existsSync, readFileSync } = require("fs");
if (!existsSync("/run/fixit-mongo-ready")) quit(1);
const username = readFileSync("/run/fixit-mongo/root.username", "utf8").replace(/\r?\n$/, "");
const password = readFileSync("/run/fixit-mongo/root.password", "utf8").replace(/\r?\n$/, "");
if (!username || !password) quit(1);

const admin = db.getSiblingDB("admin");
if (!admin.auth(username, password)) quit(1);
if (admin.runCommand({ ping: 1 }).ok !== 1) quit(1);
quit(0);
