const rootUsername = cat("/run/fixit-mongo/root.username").replace(/\r?\n$/, "");
const rootPassword = cat("/run/fixit-mongo/root.password").replace(/\r?\n$/, "");
const chatUsername = cat("/run/fixit-mongo/chat.username").replace(/\r?\n$/, "");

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
