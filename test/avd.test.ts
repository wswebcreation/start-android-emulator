import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, mock, test } from "node:test";

const skipOnWindows = { skip: process.platform === "win32" && "paths and executables differ on Windows" };
const result = (output = "", exitCode = 0) => ({ output, exitCode });
type RunFileArgs = [string, string[], { input?: string }];

const runFile = mock.fn((_file: string, _args?: string[], _options?: object) => result());
const download = mock.fn(async (..._args: unknown[]) => {});
const extractArchive = mock.fn(async (_archive: string, _dir: string) => {});
mock.module("../src/shell.ts", { namedExports: { IS_MAC: process.platform === "darwin", IS_WIN: process.platform === "win32", run: () => null, runFile, runFileAsync: (file: string, args?: string[], options?: object) => Promise.resolve(runFile(file, args, options)) } });
mock.module("../src/download.ts", { namedExports: { download, extractArchive } });
const avd = await import("../src/android/avd.ts");
const { abi } = await import("../src/android/versions.ts");

const root = mkdtempSync(join(tmpdir(), "start-android-emulator-avd-"));
after(() => rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  for (const fn of [runFile, download, extractArchive]) fn.mock.resetCalls();
  runFile.mock.mockImplementation(() => result());
});

const touch = (file: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, "");
  return file;
};
const fakeSdk = (name: string) => {
  const sdk = join(root, name);
  touch(join(sdk, "cmdline-tools", "latest", "bin", "avdmanager"));
  return sdk;
};
const v37 = { api: "37.0", label: "Android 17 (API 37.0)" };
const v36 = { api: "36", label: "Android 16 (API 36)" };

test("emulators are named like Android Studio does, and a given name gets the version filled in", () => {
  assert.equal(avd.avdName(v37), "Pixel_9_API_37_0");
  assert.equal(avd.avdName(v36), "Pixel_9_API_36");
  assert.equal(avd.expandName("Test_{api}_a", v37), "Test_37_0_a");
  assert.equal(avd.expandName("Test_{api}_{api}", v36), "Test_36_36");
  assert.equal(avd.expandName("Fixed", v36), "Fixed");
});

test("listAvds returns emulator names and ignores warning lines", skipOnWindows, async () => {
  runFile.mock.mockImplementation(() => result("WARNING: A Java warning with spaces\nPixel_9_API_37_0\n\nPixel_8_API_35\n"));
  assert.deepEqual(await avd.listAvds(fakeSdk("avd-sdk"), "/jdk"), ["Pixel_9_API_37_0", "Pixel_8_API_35"]);
});

test("listAvds is null without avdmanager or when it fails", skipOnWindows, async () => {
  assert.equal(await avd.listAvds(join(root, "no-tools"), "/jdk"), null);
  runFile.mock.mockImplementation(() => result("", 1));
  assert.equal(await avd.listAvds(fakeSdk("avd-failing-sdk"), "/jdk"), null);
});

test("the device skin is only there when its layout file is", skipOnWindows, async () => {
  const sdk = join(root, "skin-sdk");
  assert.equal(avd.hasSkin(sdk, "pixel_9"), false);

  extractArchive.mock.mockImplementation(async (_archive, dir) => {
    touch(join(dir, "layout"));
  });
  await avd.installSkin(sdk, "pixel_9");
  assert.match(download.mock.calls[0]!.arguments[0] as string, /device-art-resources\/pixel_9\.tar\.gz$/);
  assert.equal(avd.hasSkin(sdk, "pixel_9"), true);
  assert.equal(avd.hasSkin(sdk, "pixel_10"), false, "a skin is per device");
});

test("installSkin fails when the archive has no layout file", skipOnWindows, async () => {
  extractArchive.mock.mockImplementation(async (_archive, dir) => {
    mkdirSync(dir, { recursive: true });
  });
  await assert.rejects(avd.installSkin(join(root, "skin-sdk-empty"), "pixel_10"), /pixel_10\/layout is missing/);
});

test("createAvd creates the emulator from the system image of the version, with the skin when we have it", skipOnWindows, () => {
  const sdk = fakeSdk("create-sdk");
  touch(join(sdk, "skins", "pixel_9", "layout"));

  assert.equal(avd.createAvd(sdk, "/jdk", { name: "Pixel_9_API_37_0", version: v37 }).exitCode, 0);
  const [, args, options] = runFile.mock.calls[0]!.arguments as RunFileArgs;
  assert.deepEqual(args, ["create", "avd", "--force", "-n", "Pixel_9_API_37_0", "-k", `system-images;android-37.0;google_apis;${abi()}`, "-d", "pixel_9", "--skin", "pixel_9"]);
  assert.equal(options.input, "no\n");
});

test("createAvd leaves the skin out when it is not installed, and uses the device of a preset", skipOnWindows, () => {
  const sdk = fakeSdk("create-sdk-no-skin");
  avd.createAvd(sdk, "/jdk", { name: "Workshop_1", version: v36, device: { profile: "pixel_9", skin: "pixel_10" } });
  const [, args] = runFile.mock.calls[0]!.arguments as RunFileArgs;
  assert.ok(!args.includes("--skin"));
  assert.equal(args[args.indexOf("-d") + 1], "pixel_9");
});

test("createAvd fails clearly without avdmanager", skipOnWindows, () => {
  const result = avd.createAvd(join(root, "no-tools"), "/jdk", { name: "x", version: v37 });
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /avdmanager was not found/);
  assert.equal(runFile.mock.callCount(), 0);
});

test("deleteAvd deletes the emulator by name, and fails clearly without avdmanager", skipOnWindows, async () => {
  const sdk = fakeSdk("delete-sdk");
  assert.equal((await avd.deleteAvd(sdk, "/jdk", "Workshop_1")).exitCode, 0);
  const [, args] = runFile.mock.calls[0]!.arguments as RunFileArgs;
  assert.deepEqual(args, ["delete", "avd", "-n", "Workshop_1"]);
  assert.equal((await avd.deleteAvd(join(sdk, "nothing"), "/jdk", "Workshop_1")).exitCode, 1);
});

// ─── a device frame for an emulator that exists ─────────────────────────────

test("settings are changed where they are and added where they are not, and the line ends are kept", () => {
  assert.equal(avd.withSettings("a=1\nskin.name=old\nb=2\n", { "skin.name": "pixel_9", "skin.dynamic": "yes" }), "a=1\nb=2\nskin.name=pixel_9\nskin.dynamic=yes\n");
  assert.equal(avd.withSettings("a=1\r\nb = 2\r\n", { b: "3" }), "a=1\r\nb=3\r\n");
  assert.equal(avd.withSettings("a=1", { b: "2" }), "a=1\nb=2\n");
});

test("setAvdSkin writes the skin into the config.ini of the emulator, also when it is kept somewhere else", () => {
  const home = join(root, "skin-home");
  const saved = process.env.ANDROID_AVD_HOME;
  process.env.ANDROID_AVD_HOME = home;
  try {
    const here = join(home, "Here.avd", "config.ini");
    mkdirSync(join(here, ".."), { recursive: true });
    writeFileSync(here, "hw.device.name=pixel_9\nshowDeviceFrame=no\nimage.sysdir.1=system-images/android-37.0/google_apis/arm64-v8a/\n");
    assert.equal(avd.avdConfigFile("Here"), here);
    assert.equal(avd.setAvdSkin("/sdk", "Here", "pixel_9"), true);
    assert.equal(readFileSync(here, "utf8"), [
      "hw.device.name=pixel_9", "image.sysdir.1=system-images/android-37.0/google_apis/arm64-v8a/",
      "skin.name=pixel_9", `skin.path=${join("/sdk", "skins", "pixel_9")}`, "skin.dynamic=yes", "showDeviceFrame=yes", "",
    ].join("\n"));
    assert.equal(avd.avdImage("Here"), "system-images;android-37.0;google_apis;arm64-v8a", "the rest is still there");

    const elsewhere = join(root, "moved", "config.ini");
    mkdirSync(join(elsewhere, ".."), { recursive: true });
    writeFileSync(elsewhere, "skin.name=pixel_4\n");
    writeFileSync(join(home, "Moved.ini"), `avd.ini.encoding=UTF-8\npath=${join(root, "moved")}\n`);
    assert.equal(avd.setAvdSkin("/sdk", "Moved", "pixel_10"), true);
    assert.match(readFileSync(elsewhere, "utf8"), /^skin\.name=pixel_10$/m);

    assert.equal(avd.avdConfigFile("Nope"), null);
    assert.equal(avd.setAvdSkin("/sdk", "Nope", "pixel_9"), false);
  } finally {
    if (saved === undefined) delete process.env.ANDROID_AVD_HOME;
    else process.env.ANDROID_AVD_HOME = saved;
  }
});
