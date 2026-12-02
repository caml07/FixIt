const { readFileSync } = require("fs");
const rootUsername = readFileSync("/run/fixit-mongo/root.username", "utf8").replace(/\r?\n$/, "");
const rootPassword = readFileSync("/run/fixit-mongo/root.password", "utf8").replace(/\r?\n$/, "");
const chatUsername = readFileSync("/run/fixit-mongo/chat.username", "utf8").replace(/\r?\n$/, "");

if (!db.getSiblingDB("admin").auth(rootUsername, rootPassword)) {
  throw new Error("MongoDB root authentication failed");
}

const result = db.getSiblingDB("fixit_chat").runCommand({ usersInfo: chatUsername });
const roles = result.users?.[0]?.roles;
if (result.ok !== 1 || result.users?.length !== 1 ||
    roles?.length !== 1 || roles[0].role !== "readWrite" || roles[0].db !== "fixit_chat") {
  throw new Error("MongoDB Chat application user is not initialized correctly");
}
