import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, mock, test } from "node:test";

const result = (output = "", exitCode = 0) => ({ output, exitCode });
const runFile = mock.fn((_file: string, _args?: string[]) => result());
mock.module("../src/shell.ts", { namedExports: { IS_MAC: process.platform === "darwin", IS_WIN: process.platform === "win32", run: () => null, runFile, runFileAsync: async () => result() } });
const running = await import("../src/android/running.ts");

const root = mkdtempSync(join(tmpdir(), "start-android-emulator-running-"));
after(() => rmSync(root, { recursive: true, force: true }));

// What the emulator (37.2) writes on a Mac, with the secrets left out
const ini = (avd: string, port: number, args: string[] = []) =>
  [
    "emulator.build=16740729",
    `avd.id=${avd}`,
    `port.serial=${port}`,
    `port.adb=${port + 1}`,
    `avd.name=${avd}`,
    `avd.dir=/Users/me/.android/avd/${avd}.avd`,
    `cmdline=${["/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64", "-avd", avd, ...args].map((arg) => `"${arg}"`).join(" ")}`,
    "grpc.port=8554",
    "",
  ].join("\n");

/** The processes that exist, and the signals they got. A signal listed in `dies` ends the process. */
let alive: Set<number>;
let signals: [number, string | number][];
let dies: (string | number)[];
let dir: string;
let count = 0;

const write = (pid: number, text: string) => writeFileSync(join(dir, `pid_${pid}.ini`), text);

/** What adb says: these emulators, in this state, with this AVD name and whether they booted. */
function adbSays(devices: { serial: string; state?: string; avd?: string; booted?: boolean }[]) {
  runFile.mock.mockImplementation((_file, args = []) => {
    if (args[0] === "devices") return result(`List of devices attached\n${devices.map((d) => `${d.serial}\t${d.state ?? "device"}`).join("\n")}\n`);
    const device = devices.find((d) => d.serial === args[1]);
    if (args.includes("ro.boot.qemu.avd_name")) return result(device?.avd ?? "");
    if (args.includes("sys.boot_completed")) return result(device?.booted === false ? "" : "1\n");
    return result();
  });
}

beforeEach(() => {
  dir = join(root, `run-${++count}`);
  mkdirSync(dir);
  alive = new Set();
  signals = [];
  dies = ["SIGTERM", "SIGKILL"];
  runFile.mock.resetCalls();
  adbSays([]);
  mock.method(process, "kill", (pid: number, signal: string | number = "SIGTERM") => {
    if (!alive.has(pid)) throw Object.assign(new Error("kill ESRCH"), { code: "ESRCH" });
    if (signal !== 0) signals.push([pid, signal]);
    if (dies.includes(signal)) alive.delete(pid);
    return true;
  });
});
afterEach(() => mock.restoreAll());

test("the emulators say where they run: one place on a Mac and on Windows, several candidates on Linux", () => {
  assert.deepEqual(running.discoveryDirs({}, "darwin", "/Users/me"), [join("/Users/me", "Library", "Caches", "TemporaryItems", "avd", "running")]);
  assert.deepEqual(running.discoveryDirs({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "win32", "C:\\Users\\me"), [join("C:\\Users\\me\\AppData\\Local", "Temp", "avd", "running")]);
  assert.deepEqual(running.discoveryDirs({}, "win32", "/home/me"), [join("/home/me", "AppData", "Local", "Temp", "avd", "running")]);
  const linux = running.discoveryDirs({ XDG_RUNTIME_DIR: "/run/user/1000", ANDROID_EMULATOR_HOME: "/custom" }, "linux", "/home/me");
  assert.equal(linux[0], join("/run/user/1000", "avd", "running"));
  assert.ok(linux.includes(join("/custom", "avd", "running")));
  assert.equal(linux.at(-1), join("/home/me", ".android", "avd", "running"));
  assert.equal(new Set(linux).size, linux.length, "no folder twice");
});

test("the file of an emulator tells its name, its adb serial and how it was started", () => {
  assert.deepEqual(running.parseDiscovery(72700, ini("Pixel_9_API_37_0", 5554, ["-qt-hide-window", "-dns-server", "8.8.8.8"])), {
    avd: "Pixel_9_API_37_0", serial: "emulator-5554", pid: 72700, hidden: true, coldBoot: false, dns: "8.8.8.8",
  });
  assert.deepEqual(running.parseDiscovery(1, ini("A", 5556, ["-no-snapshot"])), { avd: "A", serial: "emulator-5556", pid: 1, hidden: false, coldBoot: true, dns: false });
  assert.equal(running.parseDiscovery(1, ini("A", 5556, ["-no-window"]))!.hidden, true, "started without any window, by a CI for example");
  assert.equal(running.parseDiscovery(1, "avd.name=A\r\nport.serial=5558\r\n")!.serial, "emulator-5558", "a file with Windows line ends and no cmdline");
  assert.equal(running.parseDiscovery(1, "emulator.build=1\n"), null);
});

test("listRunning finds every running emulator, with and without a window, and skips what a crash left behind", () => {
  alive = new Set([100, 200]);
  write(200, ini("Second", 5556));
  write(100, ini("First", 5554, ["-qt-hide-window"]));
  write(300, ini("Crashed", 5558));
  writeFileSync(join(dir, "notes.txt"), "not ours");
  adbSays([{ serial: "emulator-5554" }, { serial: "emulator-5556", booted: false }]);

  assert.deepEqual(running.listRunning("adb", [join(root, "missing"), dir]), [
    { avd: "First", serial: "emulator-5554", pid: 100, hidden: true, coldBoot: false, dns: false, booted: true },
    { avd: "Second", serial: "emulator-5556", pid: 200, hidden: false, coldBoot: false, dns: false, booted: false },
  ]);
});

test("listRunning adds the emulators only adb knows, and leaves out real devices and an emulator that just stopped", () => {
  alive = new Set([100]);
  write(100, ini("First", 5554));
  adbSays([{ serial: "emulator-5554" }, { serial: "emulator-5556", avd: "From_Elsewhere" }, { serial: "emulator-5558", state: "offline", avd: "Gone" }, { serial: "R58M123ABC" }, { serial: "emulator-5560" }]);

  const found = running.listRunning("adb", [dir]);
  assert.deepEqual(found.map((e) => e.avd), ["First", "From_Elsewhere"]);
  assert.deepEqual(found[1], { avd: "From_Elsewhere", serial: "emulator-5556", coldBoot: false, dns: false, booted: true });
  assert.equal(found[1]!.hidden, undefined, "we do not know how it was started");
});

test("listRunning works without adb, and an emulator adb does not see yet has not booted", () => {
  alive = new Set([100]);
  write(100, ini("First", 5554));
  assert.deepEqual(running.listRunning(null, [dir]).map((e) => [e.avd, e.booted]), [["First", true]]);
  assert.equal(runFile.mock.callCount(), 0);
  assert.deepEqual(running.listRunning("adb", [dir]).map((e) => [e.avd, e.booted]), [["First", false]]);
});

test("an emulator is started again the way it runs, and its data is never wiped", () => {
  const entry = { avd: "A", serial: "emulator-5554", booted: true, pid: 1, hidden: true, coldBoot: true, dns: "1.1.1.1" as const };
  assert.deepEqual(running.restartOptions(entry, false), { name: "A", wipeData: false, coldBoot: true, dns: "1.1.1.1" });
  assert.deepEqual(running.restartOptions({ ...entry, coldBoot: false, dns: false }, true), { name: "A", wipeData: false, coldBoot: false, dns: false, hideWindow: true });
});

const quick = { sleep: async () => {}, intervalMs: 1000, timeoutMs: 3000, win: false };

test("stopEmulator asks the emulator to stop, so it saves where it is", async () => {
  alive = new Set([100]);
  assert.equal(await running.stopEmulator("adb", { serial: "emulator-5554", pid: 100 }, quick), true);
  assert.deepEqual(signals, [[100, "SIGTERM"]]);
  assert.equal(runFile.mock.callCount(), 0);
});

test("stopEmulator waits for the emulator to be gone", async () => {
  alive = new Set([100]);
  dies = ["SIGKILL"];
  let sleeps = 0;
  const sleep = async () => {
    if (++sleeps === 2) alive.delete(100);
  };
  assert.equal(await running.stopEmulator(null, { serial: "emulator-5554", pid: 100 }, { ...quick, sleep }), true);
  assert.deepEqual(signals, [[100, "SIGTERM"]], "it was on its way out, no need to end it");
});

test("stopEmulator ends an emulator that does not listen, and says when that does not help either", async () => {
  alive = new Set([100]);
  dies = ["SIGKILL"];
  assert.equal(await running.stopEmulator(null, { serial: "emulator-5554", pid: 100 }, quick), true);
  assert.deepEqual(signals.map(([, signal]) => signal), ["SIGTERM", "SIGKILL"]);

  alive = new Set([100]);
  dies = [];
  assert.equal(await running.stopEmulator(null, { serial: "emulator-5554", pid: 100 }, quick), false);
});

test("stopEmulator on Windows asks through the console first, a signal there ends the process at once", async () => {
  alive = new Set([100]);
  runFile.mock.mockImplementation((_file, args = []) => {
    if (args.includes("kill")) alive.delete(100);
    return result();
  });
  assert.equal(await running.stopEmulator("adb", { serial: "emulator-5554", pid: 100 }, { ...quick, win: true }), true);
  assert.deepEqual(runFile.mock.calls[0]!.arguments.slice(0, 2), ["adb", ["-s", "emulator-5554", "emu", "kill"]]);
  assert.deepEqual(signals, []);

  alive = new Set([100]);
  runFile.mock.mockImplementation(() => result());
  assert.equal(await running.stopEmulator("adb", { serial: "emulator-5554", pid: 100 }, { ...quick, win: true }), true);
  assert.deepEqual(signals, [[100, "SIGKILL"]]);
});

test("stopEmulator without a process id asks through the console and watches adb", async () => {
  let online = true;
  runFile.mock.mockImplementation((_file, args = []) => {
    if (args.includes("kill")) online = false;
    if (args[0] === "devices") return result(`List of devices attached\nemulator-5554\t${online ? "device" : "offline"}\n`);
    return result();
  });
  assert.equal(await running.stopEmulator("adb", { serial: "emulator-5554" }, quick), true);
  assert.deepEqual(signals, []);

  runFile.mock.mockImplementation((_file, args = []) => (args[0] === "devices" ? result("List of devices attached\nemulator-5554\tdevice\n") : result()));
  assert.equal(await running.stopEmulator("adb", { serial: "emulator-5554" }, quick), false);
  assert.equal(await running.stopEmulator(null, { serial: "emulator-5554" }, quick), false, "no way to reach it");
});
