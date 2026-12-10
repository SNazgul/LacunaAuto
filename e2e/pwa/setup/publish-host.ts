import { type ChildProcess } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import { isPortOpen, runCapture, startProcess, waitForHttpOk, waitForPortClosed } from "../../live/setup/process-tools";
import { startStubApi } from "./stub-api";

const repo = path.resolve(__dirname, "../../..");
export const artifacts = path.join(repo, "e2e/e2e-artifacts-pwa");
const lock = path.join(repo, "e2e/pwa/.pwa-run.lock");
const webProject = "src/LacunaAuto.Web/LacunaAuto.Web/LacunaAuto.Web.csproj";
const clientProject = "src/LacunaAuto.Web/LacunaAuto.Web.Client/LacunaAuto.Web.Client.csproj";

function port(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    throw new Error(`${name} must be a TCP port from 1024 to 65535.`);
  }

  return value;
}

function dotnet(args: string[]): void {
  console.log(`dotnet ${args.join(" ")}`);
  const result = runCapture("dotnet", args, repo, 600_000);
  if (result.code !== 0) {
    throw new Error(`dotnet ${args[0]} failed (${result.code}).\n${result.stdout}\n${result.stderr}`);
  }
}

async function stopHost(host: ChildProcess): Promise<void> {
  if (host.exitCode !== null || host.signalCode !== null) {
    return;
  }

  const signal = AbortSignal.timeout(10_000);
  const closed = once(host, "exit", { signal });
  host.kill();
  await closed;
}

export default async function setup() {
  const webPort = port("PWA_E2E_WEB_PORT", 5244);
  const stubPort = port("PWA_E2E_STUB_PORT", 5344);
  const loopback = "127.0.0.1";
  const origin = `http://${loopback}:${webPort}/`;
  const stubOrigin = `http://${loopback}:${stubPort}/`;
  if (webPort === stubPort) {
    throw new Error("The published Web host and the catalog stub need different ports.");
  }

  fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
  let publishDir: string | undefined;
  let stub: Awaited<ReturnType<typeof startStubApi>> | undefined;
  let host: ChildProcess | undefined;

  const cleanup = async () => {
    const results = await Promise.allSettled([
      host && (async () => {
        await stopHost(host);
        await waitForPortClosed(loopback, webPort, "Published Web host");
      })(),
      stub && (async () => {
        await stub.close();
        await waitForPortClosed(loopback, stubPort, "PWA catalog stub");
        fs.writeFileSync(path.join(artifacts, "stub-api-requests.json"), JSON.stringify(stub.requests, null, 2));
      })(),
    ]);
    const failures = results.flatMap(result => result.status === "rejected" ? [String(result.reason)] : []);
    if (publishDir && results[0].status === "fulfilled") {
      try {
        const resolved = fs.realpathSync(publishDir);
        if (path.dirname(resolved) !== fs.realpathSync(artifacts) || !path.basename(resolved).startsWith("publish-")) {
          throw new Error(`Unexpected publish directory: ${resolved}`);
        }
        fs.rmSync(resolved, { recursive: true });
      } catch (error) {
        failures.push(String(error));
      }
    }

    try {
      fs.writeFileSync(path.join(artifacts, "pwa-cleanup.json"), JSON.stringify({
        publishDir, webPort, stubPort, webStarted: Boolean(host), stubStarted: Boolean(stub),
        allPassed: failures.length === 0, failures,
      }, null, 2));
    } finally {
      if (failures.length === 0) {
        fs.unlinkSync(lock);
      }
    }
    if (failures.length) {
      throw new Error(`PWA cleanup failed: ${failures.join("; ")}`);
    }
  };

  try {
    fs.mkdirSync(artifacts, { recursive: true });
    for (const artifact of ["pwa-evidence.json", "pwa-cleanup.json", "stub-api-requests.json", "web.log"]) {
      fs.rmSync(path.join(artifacts, artifact), { force: true });
    }

    for (const target of [webPort, stubPort]) {
      if (await isPortOpen(loopback, target)) {
        throw new Error(`PWA port ${target} is already in use.`);
      }
    }

    publishDir = fs.mkdtempSync(path.join(artifacts, "publish-"));
    const buildFlags = ["-m:1", "-nodeReuse:false", "-p:CopyInParallel=false", "--nologo", "-v", "q"];
    dotnet(["clean", clientProject, "-c", "Release", ...buildFlags]);
    dotnet(["clean", webProject, "-c", "Release", ...buildFlags]);
    dotnet(["publish", webProject, "-c", "Release", "-o", publishDir, ...buildFlags]);

    const worker = fs.readFileSync(path.join(publishDir, "wwwroot/service-worker.js"), "utf8");
    const publishedWorker = fs.readFileSync(path.join(repo, path.dirname(clientProject), "wwwroot/service-worker.published.js"), "utf8");
    const withoutVersionBanner = (body: string) => body.replace(/^\/\* Manifest version: [^\n]*\*\/\s*/, "").trim();
    if (withoutVersionBanner(worker) !== withoutVersionBanner(publishedWorker)) {
      throw new Error("The Release publish did not install the published service worker.");
    }

    stub = await startStubApi(loopback, stubPort);
    const log = fs.openSync(path.join(artifacts, "web.log"), "w");
    try {
      host = startProcess("dotnet", ["LacunaAuto.Web.dll"], {
        cwd: publishDir,
        env: {
          ...process.env,
          DOTNET_ENVIRONMENT: "Production",
          ASPNETCORE_ENVIRONMENT: "Production",
          ASPNETCORE_URLS: origin,
          ListingsApi__BaseUrl: stubOrigin,
        },
        stdio: ["ignore", log, log],
      });
    } finally {
      fs.closeSync(log);
    }

    await waitForHttpOk(origin, "Published Web host", 30_000);
    process.env.PWA_E2E_HOST = origin;
    return cleanup;
  } catch (setupError) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError([setupError, cleanupError], "PWA setup and cleanup failed");
    }
    throw setupError;
  }
}
