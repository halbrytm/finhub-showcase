/** The bootstrap subprocess guard must reject non-local options before DNS or TCP. */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("refuses a non-local host in the net.connect options form before opening a socket", () => {
  const guard = new URL("./local-database-only.mjs", import.meta.url).href;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import net from 'node:net';
    net.Socket.prototype.connect = function () { throw new Error('UNGUARDED_TCP'); };
    await import(${JSON.stringify(guard)});
    try {
      net.connect({ port: 54322, host: 'non-local.example.invalid' });
      process.exitCode = 2;
    } catch (error) {
      if (error.message !== 'bootstrap test refused a TCP connection outside the local test database') {
        process.stderr.write(error.message);
        process.exitCode = 3;
      }
    }
  `], { encoding: "utf8", timeout: 5000 });
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
});
