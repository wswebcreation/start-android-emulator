import { existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { download, extractArchive } from "../download.ts";
import { MIN_JAVA, exe, isValidJavaHome, javaMajor } from "../java.ts";
import { sdkManagerProxyArgs } from "../network.ts";
import { IS_MAC, IS_WIN, run, runFile, runFileAsync, type RunResult } from "../shell.ts";

const OS_NAME = IS_MAC ? "mac" : IS_WIN ? "win" : "linux";

export function defaultSdkPath(): string {
  const home = homedir();
  return IS_MAC
    ? join(home, "Library", "Android", "sdk")
    : IS_WIN
      ? join(process.env.LOCALAPPDATA || home, "Android", "Sdk")
      : join(home, "Android", "Sdk");
}

/** An existing SDK: ANDROID_HOME, or the default location for this OS. */
export function detectSdkPath(): string | null {
  const configured = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (configured && existsSync(configured)) return configured;
  const candidates = [defaultSdkPath(), join(homedir(), "android", "sdk")];
  return candidates.find((p) => existsSync(join(p, "platform-tools")) || existsSync(join(p, "cmdline-tools"))) ?? null;
}

/** Google publishes a new build number per OS, so read the latest from the repository listing. */
async function latestCmdlineToolsUrl(): Promise<string> {
  const base = "https://dl.google.com/android/repository";
  const res = await fetch(`${base}/repository2-3.xml`);
  if (!res.ok) throw new Error(`Could not read the Android repository listing (HTTP ${res.status})`);
  const xml = await res.text();
  const builds = [...xml.matchAll(new RegExp(`commandlinetools-${OS_NAME}-(\\d+)_latest\\.zip`, "g"))].map((m) => Number(m[1]));
  if (builds.length === 0) throw new Error(`No command-line tools found for ${OS_NAME}`);
  return `${base}/commandlinetools-${OS_NAME}-${Math.max(...builds)}_latest.zip`;
}

/** Download the Android command-line tools into <sdk>/cmdline-tools/latest. */
export async function installCmdlineTools(sdk: string): Promise<void> {
  const url = await latestCmdlineToolsUrl();
  const tmp = join(sdk, ".cmdline-tools-download");
  const zip = join(tmp, "tools.zip");

  await rm(tmp, { recursive: true, force: true });
  await download(url, zip, "Downloading Android command-line tools");
  await extractArchive(zip, join(tmp, "out"));

  await mkdir(join(sdk, "cmdline-tools"), { recursive: true });
  await rm(join(sdk, "cmdline-tools", "latest"), { recursive: true, force: true });
  await rename(join(tmp, "out", "cmdline-tools"), join(sdk, "cmdline-tools", "latest"));
  await rm(tmp, { recursive: true, force: true });
}

export function sdkTool(sdk: string, name: string): string | null {
  const file = join(sdk, "cmdline-tools", "latest", "bin", exe(name, ".bat"));
  return existsSync(file) ? file : null;
}

/** The emulator program, or null when the emulator package is not installed. */
export function emulatorBinary(sdk: string): string | null {
  const file = join(sdk, "emulator", exe("emulator"));
  return existsSync(file) ? file : null;
}

/** adb, or null when platform-tools is not installed. */
export function adbBinary(sdk: string): string | null {
  const file = join(sdk, "platform-tools", exe("adb"));
  return existsSync(file) ? file : null;
}

export function platformToolsDirs(sdk: string): string[] {
  return [join(sdk, "platform-tools"), join(sdk, "emulator")];
}

/** The SDK tools need Java 17+, so pass the JDK we picked instead of whatever JAVA_HOME points to. */
export function toolEnv(sdk: string, jdk: string): NodeJS.ProcessEnv {
  return { ...process.env, JAVA_HOME: jdk, ANDROID_HOME: sdk };
}

const PACKAGE_ID = /^[a-z][\w.-]*(;[\w.-]+)*$/i;

/**
 * The columns of one line of `sdkmanager --list`. Up to cmdline-tools 20 they are separated by "|" and the id is
 * "platforms;android-37.0". From version 23 on there is no "|", the columns are separated by spaces and the id is
 * "platforms/android-37.0". We always return the id with ";", the way `--install` and requiredPackages use it.
 */
export function packageColumns(line: string): string[] {
  const [id = "", ...rest] = (line.includes("|") ? line.split("|") : line.trim().split(/\s{2,}/)).map((part) => part.trim());
  return [id.replaceAll("/", ";"), ...rest];
}

/** The package ids that are installed (like "emulator"), or null when sdkmanager is missing or fails. */
export async function listInstalledPackages(sdk: string, jdk: string): Promise<Set<string> | null> {
  const sdkmanager = sdkTool(sdk, "sdkmanager");
  if (!sdkmanager) return null;
  const { output, exitCode } = await runFileAsync(sdkmanager, [`--sdk_root=${sdk}`, "--list_installed"], { env: toolEnv(sdk, jdk) });
  if (exitCode !== 0) return null;
  const installed = new Set<string>();
  for (const line of output.split("\n")) {
    const [id = ""] = packageColumns(line);
    if (PACKAGE_ID.test(id) && id !== "Path") installed.add(id);
  }
  return installed;
}

export function acceptLicenses(sdk: string, jdk: string): boolean {
  const sdkmanager = sdkTool(sdk, "sdkmanager");
  if (!sdkmanager) return false;
  return runFile(sdkmanager, [`--sdk_root=${sdk}`, ...sdkManagerProxyArgs(), "--licenses"], {
    env: toolEnv(sdk, jdk),
    input: "y\n".repeat(50),
  }).exitCode === 0;
}

export function installPackages(sdk: string, jdk: string, packages: string[]): boolean {
  const sdkmanager = sdkTool(sdk, "sdkmanager");
  if (!sdkmanager) return false;
  return runFile(sdkmanager, [`--sdk_root=${sdk}`, ...sdkManagerProxyArgs(), "--install", ...packages], {
    env: toolEnv(sdk, jdk),
    inherit: true,
  }).exitCode === 0;
}

export interface EnvGaps {
  vars: ("ANDROID_HOME" | "JAVA_HOME")[];
  pathMissing: boolean;
}

/** What this terminal is missing: ANDROID_HOME, a usable JAVA_HOME (17+) and adb on the PATH. Shared by the setup and the check. */
export function androidEnvGaps(): EnvGaps {
  const vars: EnvGaps["vars"] = [];
  const androidHome = process.env.ANDROID_HOME;
  if (!androidHome || !existsSync(androidHome)) vars.push("ANDROID_HOME");
  const javaHome = process.env.JAVA_HOME;
  if (!isValidJavaHome(javaHome) || (javaMajor(javaHome) ?? 0) < MIN_JAVA) vars.push("JAVA_HOME");
  return { vars, pathMissing: !run("adb --version") };
}

export interface PackageUpdate {
  id: string;
  installed: string;
  available: string;
}

/**
 * The packages with a newer version, from `sdkmanager --list`. Up to cmdline-tools 20 they are in a part of their own,
 * "Available Updates". From version 23 on that part is gone: the newer version is behind an arrow in the list of
 * installed packages, "emulator  37.2.13  ->  37.3.10  Android Emulator".
 */
export function parseUpdates(output: string): PackageUpdate[] {
  const updates = new Map<string, PackageUpdate>();
  let inSection = false;
  for (const line of output.replace(/\r/g, "\n").split("\n")) {
    if (/^\s*Available Updates:/i.test(line)) {
      inSection = true;
      continue;
    }
    const [id = "", installed = "", ...rest] = packageColumns(line);
    const available = rest[0] === "->" ? rest[1] : inSection ? rest[0] : undefined;
    if (PACKAGE_ID.test(id) && id !== "ID" && available) updates.set(id, { id, installed, available });
  }
  return [...updates.values()];
}

/** The packages that have a newer version, or null when sdkmanager is missing or fails (offline). */
export async function listUpdates(sdk: string, jdk: string): Promise<PackageUpdate[] | null> {
  const sdkmanager = sdkTool(sdk, "sdkmanager");
  if (!sdkmanager) return null;
  const { output, exitCode } = await runFileAsync(sdkmanager, [`--sdk_root=${sdk}`, ...sdkManagerProxyArgs(), "--list"], { env: toolEnv(sdk, jdk) });
  return exitCode === 0 ? parseUpdates(output) : null;
}

/** The folder of a package in the SDK: "system-images;android-30;google_apis;arm64-v8a" is system-images/android-30/google_apis/arm64-v8a. */
export const packageFolder = (sdk: string, id: string) => join(sdk, ...id.split(";"));

/** Uninstall one package. The output is kept: sdkmanager says little when it fails, and a progress bar would hide it. */
export async function uninstallPackage(sdk: string, jdk: string, id: string): Promise<RunResult> {
  const sdkmanager = sdkTool(sdk, "sdkmanager");
  if (!sdkmanager) return { output: "sdkmanager was not found, the command-line tools are not installed", exitCode: 1 };
  return runFileAsync(sdkmanager, [`--sdk_root=${sdk}`, "--verbose", "--uninstall", id], { env: toolEnv(sdk, jdk) });
}

/** What sdkmanager said, without the progress bar and the list of everything that is installed. */
export const sdkManagerMessages = (output: string): string[] =>
  output.replace(/\r/g, "\n").split("\n").map((l) => l.trim()).filter((l) => l && !/^\[[ =]*\]/.test(l) && !/^Loading |^Info: SDK Manager found/.test(l));
