const { readFileSync } = require("fs");
const rootUsername = readFileSync("/run/fixit-mongo/root.username", "utf8").replace(/\r?\n$/, "");
const rootPassword = readFileSync("/run/fixit-mongo/root.password", "utf8").replace(/\r?\n$/, "");
const chatUsername = readFileSync("/run/fixit-mongo/chat.username", "utf8").replace(/\r?\n$/, "");

if (!db.getSiblingDB("admin").auth(rootUsername, rootPassword)) {
  throw new Error("MongoDB root authentication failed");
}

const chatUser = db.getSiblingDB("fixit_chat").getUser(chatUsername);
const hasChatWrite = chatUser?.roles.some(
  (role) => role.role === "readWrite" && role.db === "fixit_chat",
);
if (!chatUser || !hasChatWrite) {
  throw new Error("MongoDB Chat application user is not initialized correctly");
}
