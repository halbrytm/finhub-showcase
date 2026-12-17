/**
 * Child-process-only host aliases: never touch /etc/hosts or resolve a real host.
 * postgres uses Socket.connect(port, host) or net.connect(options). Only the test DB port is permitted;
 * the non-local names below are redirected before DNS or TCP can see them.
 * fetch is separately replaced by fetch-stub.mjs.
 */
import net from "node:net";

const aliases = new Set([
  "bootstrap-db.test",
  "127.0.0.1.example.com",
  "localhost.attacker.test",
  "aws-0-eu-central-1.pooler.supabase.com",
]);
const local = new Set(["127.0.0.1", "localhost", "::1"]);
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (port, host, ...rest) {
  // net.connect normalizes its arguments to [options, callback] before calling Socket.connect.
  const normalized = Array.isArray(port) ? port : null;
  const options = normalized ? normalized[0] : port;
  if (options !== null && typeof options === "object") {
    if (options.path !== undefined || Number(options.port) !== 54322 ||
        (!local.has(options.host) && !aliases.has(options.host))) {
      throw new Error("bootstrap test refused a TCP connection outside the local test database");
    }
    const target = { ...options, host: aliases.has(options.host) ? "127.0.0.1" : options.host };
    return normalized
      ? originalConnect.call(this, target, ...normalized.slice(1))
      : originalConnect.call(this, target, host, ...rest);
  }
  if (Number(port) !== 54322 || (!local.has(host) && !aliases.has(host))) {
    if (host === "[" && new URL(process.env.FINHUB_DATABASE_URL).hostname === "[::1]") {
      throw new Error("postgres truncated the local IPv6 URL host [::1] to [ before TCP; no DNS or TCP attempted");
    }
    throw new Error("bootstrap test refused a TCP connection outside the local test database");
  }
  return originalConnect.call(this, port, aliases.has(host) ? "127.0.0.1" : host, ...rest);
};
