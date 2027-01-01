import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, mock, test } from "node:test";

const skipOnWindows = { skip: process.platform === "win32" && "paths and executables differ on Windows" };
const IS_MAC = process.platform === "darwin";
const result = (output = "", exitCode = 0) => ({ output, exitCode });

type RunFileArgs = [string, string[], { input?: string; inherit?: boolean }];

const run = mock.fn((_cmd: string): string | null => null);
const runFile = mock.fn((_file: string, _args?: string[], _options?: object) => result());
const download = mock.fn(async (..._args: unknown[]) => {});
const extractArchive = mock.fn(async (_archive: string, _dir: string) => {});
mock.module("../src/shell.ts", { namedExports: { IS_MAC, IS_WIN: process.platform === "win32", run, runFile, runFileAsync: (file: string, args?: string[], options?: object) => Promise.resolve(runFile(file, args, options)) } });
mock.module("../src/download.ts", { namedExports: { download, extractArchive } });

const root = mkdtempSync(join(tmpdir(), "start-android-emulator-sdk-"));
const realHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
process.env.HOME = join(root, "home");
process.env.USERPROFILE = process.env.HOME; // Windows reads the home folder from here
const sdk = await import("../src/android/sdk.ts");

const touch = (file: string, content = "") => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
  return file;
};
const fakeJdk = (home: string, javaVersion: string) => {
  touch(join(home, "bin", "java"));
  versions.set(join(home, "bin", "java"), javaVersion);
  return home;
};
const versions = new Map<string, string>();
const fakeSdk = (name: string) => {
  const dir = join(root, name);
  touch(join(dir, "cmdline-tools", "latest", "bin", "sdkmanager"));
  touch(join(dir, "cmdline-tools", "latest", "bin", "avdmanager"));
  return dir;
};

const savedEnv = { ...process.env };
before(() => mkdirSync(process.env.HOME!, { recursive: true }));
after(() => {
  Object.assign(process.env, realHome);
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  for (const fn of [run, runFile, download, extractArchive]) fn.mock.resetCalls();
  runFile.mock.mockImplementation((file) => (versions.has(file) ? result(`openjdk version "${versions.get(file)}" 2025`) : result()));
  for (const name of ["JAVA_HOME", "ANDROID_HOME", "ANDROID_SDK_ROOT", "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]) delete process.env[name];
});
afterEach(() => {
  mock.restoreAll();
  Object.assign(process.env, savedEnv);
});

test("defaultSdkPath is the usual place for the operating system", skipOnWindows, () => {
  const expected = IS_MAC ? join(homedir(), "Library", "Android", "sdk") : join(homedir(), "Android", "Sdk");
  assert.equal(sdk.defaultSdkPath(), expected);
});

test("detectSdkPath prefers ANDROID_HOME, then a SDK in a known place, else null", skipOnWindows, () => {
  assert.equal(sdk.detectSdkPath(), null);

  mkdirSync(join(sdk.defaultSdkPath(), "platform-tools"), { recursive: true });
  assert.equal(sdk.detectSdkPath(), sdk.defaultSdkPath());

  process.env.ANDROID_HOME = "/does/not/exist";
  assert.equal(sdk.detectSdkPath(), sdk.defaultSdkPath());

  process.env.ANDROID_HOME = join(root, "custom-sdk");
  mkdirSync(process.env.ANDROID_HOME);
  assert.equal(sdk.detectSdkPath(), process.env.ANDROID_HOME);

  delete process.env.ANDROID_HOME;
  process.env.ANDROID_SDK_ROOT = homedir();
  assert.equal(sdk.detectSdkPath(), homedir());
});

const osName = IS_MAC ? "mac" : process.platform === "win32" ? "win" : "linux";
const repositoryXml = (os: string) =>
  [`commandlinetools-${os}-9477386_latest.zip`, `commandlinetools-${os}-13114758_latest.zip`, "commandlinetools-other-99999999_latest.zip"].join("\n");
const fakeFetch = (response: { ok: boolean; status?: number; text?: () => Promise<string> }) =>
  mock.method(globalThis, "fetch", async () => response as Response);

test("installCmdlineTools downloads the newest build for this OS into cmdline-tools/latest", skipOnWindows, async () => {
  fakeFetch({ ok: true, text: async () => repositoryXml(osName) });
  extractArchive.mock.mockImplementation(async (_zip, out) => {
    touch(join(out, "cmdline-tools", "bin", "sdkmanager"));
  });
  const dir = join(root, "new-sdk");

  await sdk.installCmdlineTools(dir);

  assert.equal(download.mock.calls[0]!.arguments[0], `https://dl.google.com/android/repository/commandlinetools-${osName}-13114758_latest.zip`);
  assert.ok(existsSync(join(dir, "cmdline-tools", "latest", "bin", "sdkmanager")));
  assert.equal(existsSync(join(dir, ".cmdline-tools-download")), false, "temporary download folder is removed");
});

test("installCmdlineTools explains what went wrong when it cannot find the tools", skipOnWindows, async () => {
  fakeFetch({ ok: false, status: 503 });
  await assert.rejects(sdk.installCmdlineTools(join(root, "sdk-a")), /HTTP 503/);
  fakeFetch({ ok: true, text: async () => "nothing useful" });
  await assert.rejects(sdk.installCmdlineTools(join(root, "sdk-b")), new RegExp(`No command-line tools found for ${osName}`));
});

test("sdkTool finds a tool in cmdline-tools/latest/bin, or null", skipOnWindows, () => {
  const dir = fakeSdk("tools-sdk");
  assert.equal(sdk.sdkTool(dir, "sdkmanager"), join(dir, "cmdline-tools", "latest", "bin", "sdkmanager"));
  assert.equal(sdk.sdkTool(dir, "nope"), null);
});

test("platformToolsDirs and toolEnv point at the SDK and the JDK", () => {
  assert.deepEqual(sdk.platformToolsDirs("/sdk"), [join("/sdk", "platform-tools"), join("/sdk", "emulator")]);
  const env = sdk.toolEnv("/sdk", "/jdk");
  assert.equal(env.ANDROID_HOME, "/sdk");
  assert.equal(env.JAVA_HOME, "/jdk");
});

const SDKMANAGER_LIST = `Installed packages:
  Path                 | Version | Description                  | Location
  -------              | ------- | -------                      | -------
  emulator             | 36.4.9  | Android Emulator             | emulator
  platform-tools       | 37.0.0  | Android SDK Platform-Tools   | platform-tools
  platforms;android-37.0 | 1     | Android SDK Platform 37.0    | platforms/android-37.0
`;

test("listInstalledPackages returns the package ids sdkmanager prints", skipOnWindows, async () => {
  const dir = fakeSdk("list-sdk");
  runFile.mock.mockImplementation(() => result(SDKMANAGER_LIST));
  assert.deepEqual([...(await sdk.listInstalledPackages(dir, "/jdk"))!].sort(), ["emulator", "platform-tools", "platforms;android-37.0"]);
  assert.deepEqual(runFile.mock.calls[0]!.arguments[1], [`--sdk_root=${dir}`, "--list_installed"]);
});

// What cmdline-tools 23 prints: no "|", columns separated by spaces, "/" in the ids, and a deprecation warning on top
const SDKMANAGER_LIST_23 = `WARNING: The SDK Manager CLI tool (sdkmanager) is deprecated. Android CLI will be used instead.
The 'android' binary can also be found in the cmdline-tools directory, and 'android sdk' is the replacement for 'sdkmanager'.

Installed packages:
  build-tools/36.0.0                                               36.0.0                 Android SDK Build-Tools 36
  cmdline-tools/latest                                             23.0.0                 Android SDK Command-line Tools (latest)
  emulator                                                         37.2.12                Android Emulator
  platform-tools                                                   37.0.1                 Android SDK Platform-Tools
  platforms/android-37.0                                           2.0.0                  Android SDK Platform 37.0
  system-images/android-37.0/google_apis/arm64-v8a                 6.0.0                  Google APIs ARM 64 v8a System Image
`;

test("listInstalledPackages reads the output of cmdline-tools 23 and gives the ids with ;", skipOnWindows, async () => {
  const dir = fakeSdk("list-sdk-23");
  runFile.mock.mockImplementation(() => result(SDKMANAGER_LIST_23));
  assert.deepEqual([...(await sdk.listInstalledPackages(dir, "/jdk"))!].sort(), [
    "build-tools;36.0.0",
    "cmdline-tools;latest",
    "emulator",
    "platform-tools",
    "platforms;android-37.0",
    "system-images;android-37.0;google_apis;arm64-v8a",
  ]);
});

test("packageColumns splits on | or on spaces, and gives the id with ;", () => {
  assert.deepEqual(sdk.packageColumns("  emulator | 36.4.9 | Android Emulator | emulator"), ["emulator", "36.4.9", "Android Emulator", "emulator"]);
  assert.deepEqual(sdk.packageColumns("  platforms;android-37.0 | 1 | Android SDK Platform 37.0"), ["platforms;android-37.0", "1", "Android SDK Platform 37.0"]);
  assert.deepEqual(sdk.packageColumns("  platforms/android-37.0    2.0.0    Android SDK Platform 37.0"), ["platforms;android-37.0", "2.0.0", "Android SDK Platform 37.0"]);
  assert.deepEqual(sdk.packageColumns(""), [""]);
});

test("listInstalledPackages is null without sdkmanager or when it fails", skipOnWindows, async () => {
  assert.equal(await sdk.listInstalledPackages(join(root, "no-tools"), "/jdk"), null);
  runFile.mock.mockImplementation(() => result("boom", 1));
  assert.equal(await sdk.listInstalledPackages(fakeSdk("failing-sdk"), "/jdk"), null);
});

test("acceptLicenses answers yes to every question", skipOnWindows, () => {
  runFile.mock.mockImplementation(() => result());
  assert.equal(sdk.acceptLicenses(fakeSdk("licence-sdk"), "/jdk"), true);
  assert.match((runFile.mock.calls[0]!.arguments as RunFileArgs)[2].input!, /^(y\n)+$/);
  runFile.mock.mockImplementation(() => result("", 1));
  assert.equal(sdk.acceptLicenses(fakeSdk("licence-sdk"), "/jdk"), false);
});

test("installPackages installs the given packages and shows the progress", skipOnWindows, () => {
  const dir = fakeSdk("install-sdk");
  runFile.mock.mockImplementation(() => result());
  assert.equal(sdk.installPackages(dir, "/jdk", ["emulator", "platform-tools"]), true);
  const [, args, options] = runFile.mock.calls[0]!.arguments as RunFileArgs;
  assert.deepEqual(args, [`--sdk_root=${dir}`, "--install", "emulator", "platform-tools"]);
  assert.equal(options.inherit, true);
  runFile.mock.mockImplementation(() => result("", 1));
  assert.equal(sdk.installPackages(dir, "/jdk", ["emulator"]), false);
});

test("licenses and packages report failure instead of crashing when sdkmanager is missing", skipOnWindows, () => {
  assert.equal(sdk.acceptLicenses(join(root, "no-tools"), "/jdk"), false);
  assert.equal(sdk.installPackages(join(root, "no-tools"), "/jdk", ["emulator"]), false);
  assert.equal(runFile.mock.callCount(), 0);
});

test("the SDK manager gets the proxy from the environment as options", skipOnWindows, () => {
  const dir = fakeSdk("proxy-sdk");
  runFile.mock.mockImplementation(() => result());
  process.env.HTTPS_PROXY = "http://proxy.company.com:8080";
  sdk.installPackages(dir, "/jdk", ["emulator"]);
  sdk.acceptLicenses(dir, "/jdk");
  const proxy = ["--proxy=http", "--proxy_host=proxy.company.com", "--proxy_port=8080"];
  assert.deepEqual(runFile.mock.calls[0]!.arguments[1], [`--sdk_root=${dir}`, ...proxy, "--install", "emulator"]);
  assert.deepEqual(runFile.mock.calls[1]!.arguments[1], [`--sdk_root=${dir}`, ...proxy, "--licenses"]);
});

// ─── the Android CLI, which replaces sdkmanager from the command-line tools 24 on ───

/** An SDK with the command-line tools 24: sdkmanager is still there, and so is `android`. */
const cliSdk = (name: string) => {
  const dir = fakeSdk(name);
  return { dir, cli: touch(join(dir, "cmdline-tools", "latest", "bin", "android")) };
};

// What `android sdk list` printed on the author's Mac, with one package made older
const ANDROID_SDK_LIST = `Installed packages:
  build-tools/37.0.0                                               37.0.0                 Android SDK Build-Tools 37             
  cmdline-tools/latest                                             24.0.0                 Android SDK Command-line Tools (latest)
  emulator                                                         37.3.10                Android Emulator                       
  platform-tools                                                   37.0.1   ->        37.0.3  Android SDK Platform-Tools
  platforms/android-37.0                                           2.0.0                  Android SDK Platform 37.0              
  system-images/android-37.0/google_apis/arm64-v8a                 8.0.0                  Google APIs ARM 64 v8a System Image    
`;

test("androidCli finds the Android CLI next to sdkmanager, or null with older command-line tools", skipOnWindows, () => {
  const { dir, cli } = cliSdk("cli-sdk");
  assert.equal(sdk.androidCli(dir), cli);
  assert.equal(sdk.androidCli(fakeSdk("old-tools-sdk")), null);
});

test("with the Android CLI the installed packages and the updates come from android sdk list, not from sdkmanager", skipOnWindows, async () => {
  const { dir, cli } = cliSdk("cli-list-sdk");
  runFile.mock.mockImplementation(() => result(ANDROID_SDK_LIST));
  assert.deepEqual([...(await sdk.listInstalledPackages(dir, "/jdk"))!], [
    "build-tools;37.0.0", "cmdline-tools;latest", "emulator", "platform-tools", "platforms;android-37.0", "system-images;android-37.0;google_apis;arm64-v8a",
  ]);
  assert.deepEqual(await sdk.listUpdates(dir, "/jdk"), [{ id: "platform-tools", installed: "37.0.1", available: "37.0.3" }]);
  for (const call of runFile.mock.calls) assert.deepEqual(call.arguments.slice(0, 2), [cli, [`--sdk=${dir}`, "sdk", "list"]]);

  runFile.mock.mockImplementation(() => result("Installed packages:\n  (no installed packages)\n"));
  assert.deepEqual([...(await sdk.listInstalledPackages(dir, "/jdk"))!], []);
  runFile.mock.mockImplementation(() => result("boom", 1));
  assert.equal(await sdk.listInstalledPackages(dir, "/jdk"), null);
  assert.equal(await sdk.listUpdates(dir, "/jdk"), null);
});

test("with the Android CLI packages are installed and removed through it, and the proxy is left to it", skipOnWindows, async () => {
  const { dir, cli } = cliSdk("cli-install-sdk");
  process.env.HTTPS_PROXY = "http://proxy.company.com:8080";
  runFile.mock.mockImplementation(() => result());
  assert.equal(sdk.installPackages(dir, "/jdk", ["emulator", "platforms;android-37.0"]), true);
  const [file, args, options] = runFile.mock.calls[0]!.arguments as RunFileArgs;
  assert.equal(file, cli);
  assert.deepEqual(args, [`--sdk=${dir}`, "sdk", "install", "emulator", "platforms;android-37.0"], "no proxy options, it reads HTTPS_PROXY itself");
  assert.equal(options.inherit, true);
  delete process.env.HTTPS_PROXY;

  assert.deepEqual(await sdk.uninstallPackage(dir, "/jdk", "sources;android-35"), result());
  assert.deepEqual(runFile.mock.calls[1]!.arguments.slice(0, 2), [cli, [`--sdk=${dir}`, "sdk", "remove", "sources;android-35"]]);
  runFile.mock.mockImplementation(() => result("None of the specified packages were found.", 1));
  assert.equal((await sdk.uninstallPackage(dir, "/jdk", "nope")).exitCode, 1);
});

test("with the Android CLI there are no licenses to accept first, it does that when it installs", skipOnWindows, () => {
  const { dir } = cliSdk("cli-licence-sdk");
  assert.equal(sdk.acceptLicenses(dir, "/jdk"), true);
  assert.equal(runFile.mock.callCount(), 0);
});

test("without the Android CLI packages are still removed with sdkmanager", skipOnWindows, async () => {
  const dir = fakeSdk("old-remove-sdk");
  await sdk.uninstallPackage(dir, "/jdk", "sources;android-35");
  assert.deepEqual(runFile.mock.calls[0]!.arguments[1], [`--sdk_root=${dir}`, "--verbose", "--uninstall", "sources;android-35"]);
  assert.equal((await sdk.uninstallPackage(join(root, "no-tools"), "/jdk", "x")).exitCode, 1);
});

test("androidEnvGaps lists what the terminal is missing", skipOnWindows, () => {
  run.mock.mockImplementation(() => null);
  assert.deepEqual(sdk.androidEnvGaps(), { vars: ["ANDROID_HOME", "JAVA_HOME"], pathMissing: true });

  process.env.ANDROID_HOME = "/does/not/exist";
  assert.deepEqual(sdk.androidEnvGaps().vars, ["ANDROID_HOME", "JAVA_HOME"], "a folder that is not there does not count");

  process.env.ANDROID_HOME = root;
  process.env.JAVA_HOME = fakeJdk(join(root, "gaps-old"), "1.8.0_1");
  assert.deepEqual(sdk.androidEnvGaps().vars, ["JAVA_HOME"], "Java 8 is too old");

  process.env.JAVA_HOME = fakeJdk(join(root, "gaps-new"), "21.0.1");
  run.mock.mockImplementation(() => "Android Debug Bridge version 1.0.41");
  assert.deepEqual(sdk.androidEnvGaps(), { vars: [], pathMissing: false });
});
