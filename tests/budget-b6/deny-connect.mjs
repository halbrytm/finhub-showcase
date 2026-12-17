// A malformed file must fail before even opening a database socket.
import net from "node:net";
net.Socket.prototype.connect = function () { throw new Error("B6_DATABASE_CONNECTION_ATTEMPTED"); };
