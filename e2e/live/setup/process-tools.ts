// Small process and readiness helpers for the live harness. Every process the harness starts is
// returned to the caller and stopped by name in the teardown, and every readiness wait polls the
// observable state (an open port, a successful GET) instead of sleeping for a fixed delay.
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import * as http from "node:http";
import * as net from "node:net";

export type CommandResult = {
  code: number;
  stdout: string;
  stderr: string;
};

export const sleep = (milliseconds: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, milliseconds));

export const runCapture = (
  command: string,
  args: string[],
  cwd?: string,
  timeoutMs = 120_000,
): CommandResult => {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: timeoutMs,
  });

  if (result.error !== undefined) {
    throw new Error(`'${command} ${args.join(" ")}' could not be started: ${result.error.message}`);
  }

  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
};

export const commandExists = (command: string): boolean => {
  const probe = process.platform === "win32" ? "where" : "which";
  return runCapture(probe, [command]).code === 0;
};

export const startProcess = (
  command: string,
  args: string[],
  options: SpawnOptions,
): ChildProcess => {
  const child = spawn(command, args, { ...options, windowsHide: true });
  if (child.pid === undefined) {
    throw new Error(`'${command} ${args.join(" ")}' did not start.`);
  }

  return child;
};

export const isPortOpen = (host: string, port: number, timeoutMs = 1_500): Promise<boolean> =>
  new Promise(resolve => {
    const socket = net.createConnection({ host, port });
    const settle = (open: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };

    socket.setTimeout(timeoutMs);
    socket.once("connect", () => settle(true));
    socket.once("timeout", () => settle(false));
    socket.once("error", () => settle(false));
  });

const httpGetStatus = (url: string, timeoutMs = 10_000): Promise<number> =>
  new Promise(resolve => {
    const request = http.get(url, { timeout: timeoutMs }, response => {
      const statusCode = response.statusCode ?? 0;
      response.resume();
      resolve(statusCode);
    });

    request.setTimeout(timeoutMs, () => {
      request.destroy();
      resolve(0);
    });
    request.on("error", () => resolve(0));
  });

export const httpGetJson = async <T>(url: string, timeoutMs = 20_000): Promise<{ status: number; body: T | null }> =>
  new Promise(resolve => {
    const request = http.get(url, { timeout: timeoutMs }, response => {
      const statusCode = response.statusCode ?? 0;
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let body: T | null = null;
        try {
          body = JSON.parse(text) as T;
        } catch {
          body = null;
        }

        resolve({ status: statusCode, body });
      });
    });

    request.setTimeout(timeoutMs, () => {
      request.destroy();
      resolve({ status: 0, body: null });
    });
    request.on("error", () => resolve({ status: 0, body: null }));
  });

export const waitForHttpOk = async (
  url: string,
  label: string,
  timeoutMs = 120_000,
  acceptableStatuses: number[] = [200],
): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  let lastStatus = 0;
  while (Date.now() < deadline) {
    lastStatus = await httpGetStatus(url);
    if (acceptableStatuses.includes(lastStatus)) {
      return;
    }

    await sleep(500);
  }

  throw new Error(`${label} did not answer ${acceptableStatuses.join("/")} at ${url} within ${timeoutMs} ms (last status ${lastStatus}).`);
};

export const waitForPortClosed = async (host: string, port: number, label: string, timeoutMs = 30_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isPortOpen(host, port))) {
      return;
    }

    await sleep(500);
  }

  throw new Error(`${label} still holds port ${port} after the teardown.`);
};
