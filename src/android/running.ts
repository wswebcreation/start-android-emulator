import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runFile } from "../shell.ts";
import { avdNameOf, type StartOptions } from "./emulator.ts";

/** An emulator that is running now. */
export interface RunningInfo {
  /** The name of the AVD */
  avd: string;
  /** How adb calls it, like emulator-5554 */
  serial: string;
  booted: boolean;
  /** The process, when the emulator told us. Without it we can only ask the emulator to stop. */
  pid?: number;
  /** It runs without a window. Undefined when we cannot tell, because we do not know how it was started. */
  hidden?: boolean;
  /** How it was started, as far as we know: needed to start it again the same way */
  coldBoot: boolean;
  dns: string | false;
}

/**
 * Where a running emulator writes a file about itself (pid_<pid>.ini): its port, the name of its AVD and how it was
 * started. Android Studio finds its emulators the same way. On Linux the place depends on what is set, so we look in all.
 */
export function discoveryDirs(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform, home = homedir()): string[] {
  const parents =
    platform === "darwin"
      ? [join(home, "Library", "Caches", "TemporaryItems")]
      : platform === "win32"
        ? [join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "Temp")]
        : [env.XDG_RUNTIME_DIR, process.getuid ? `/run/user/${process.getuid()}` : undefined, env.ANDROID_EMULATOR_HOME, env.ANDROID_SDK_HOME && join(env.ANDROID_SDK_HOME, ".android"), join(home, ".android")];
  return [...new Set(parents.filter((parent): parent is string => Boolean(parent)).map((parent) => join(parent, "avd", "running")))];
}

/** Is there a process with this id? A process of someone else (EPERM) is there too. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

type Discovered = Omit<RunningInfo, "booted"> & { pid: number };

/** Read one pid_<pid>.ini. Null when it does not say which emulator it is. */
export function parseDiscovery(pid: number, text: string): Discovered | null {
  const values = new Map(text.split(/\r?\n/).flatMap((line): [string, string][] => (line.includes("=") ? [[line.slice(0, line.indexOf("=")).trim(), line.slice(line.indexOf("=") + 1).trim()]] : [])));
  const port = values.get("port.serial");
  const avd = values.get("avd.name") || values.get("avd.id");
  if (!port || !avd) return null;
  // cmdline="/path/to/qemu" "-avd" "Pixel_9" "-qt-hide-window" ...
  const args = [...(values.get("cmdline") ?? "").matchAll(/"([^"]*)"/g)].map((match) => match[1]!);
  const dnsAt = args.indexOf("-dns-server");
  return {
    avd,
    serial: `emulator-${port}`,
    pid,
    hidden: args.includes("-qt-hide-window") || args.includes("-no-window"),
    coldBoot: args.includes("-no-snapshot"),
    dns: (dnsAt >= 0 && args[dnsAt + 1]) || false,
  };
}

function discovered(dirs: string[]): Discovered[] {
  const found = new Map<number, Discovered>();
  for (const dir of dirs) {
    let files: string[];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const file of files) {
      const pid = Number(/^pid_(\d+)\.ini$/.exec(file)?.[1]);
      // An emulator that crashed leaves its file behind
      if (!pid || found.has(pid) || !isAlive(pid)) continue;
      try {
        const entry = parseDiscovery(pid, readFileSync(join(dir, file), "utf8"));
        if (entry) found.set(pid, entry);
      } catch {
        // the emulator is writing or removing it
      }
    }
  }
  return [...found.values()];
}

/** The emulators adb can talk to. One that just stopped stays in the list as "offline" for a moment, that one is gone. */
const onlineSerials = (adb: string): string[] => [...runFile(adb, ["devices"]).output.matchAll(/^(emulator-\d+)\s+device\b/gm)].map((match) => match[1]!);

/**
 * Every emulator that is running, also the ones without a window and the ones something else started.
 * The emulators tell us themselves (see discoveryDirs). adb adds whether they have booted, and the emulators that did
 * not write a file. Without adb (null) every emulator counts as booted.
 */
export function listRunning(adb: string | null, dirs: string[] = discoveryDirs()): RunningInfo[] {
  const found = discovered(dirs);
  const online = adb ? onlineSerials(adb) : [];
  const unknown = online
    .filter((serial) => !found.some((entry) => entry.serial === serial))
    .map((serial) => ({ avd: avdNameOf(adb!, serial), serial, coldBoot: false, dns: false as const }))
    .filter((entry) => entry.avd !== "");
  return [...found, ...unknown]
    .map((entry) => ({ ...entry, booted: adb ? online.includes(entry.serial) && runFile(adb, ["-s", entry.serial, "shell", "getprop", "sys.boot_completed"]).output.trim() === "1" : true }))
    .sort((a, b) => a.serial.localeCompare(b.serial, undefined, { numeric: true }));
}

/** The options to start a running emulator again the way it runs now, with or without a window. Its data is never wiped. */
export const restartOptions = (entry: RunningInfo, hideWindow: boolean): StartOptions => ({ name: entry.avd, wipeData: false, coldBoot: entry.coldBoot, dns: entry.dns, ...(hideWindow ? { hideWindow } : {}) });

export interface StopOptions {
  /** How long every way to stop it gets. Saving the state of a big emulator takes a while. */
  timeoutMs?: number;
  intervalMs?: number;
  win?: boolean;
  /** Replaced in tests, so they do not really wait */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Stop a running emulator and wait until it is gone. First the friendly way, so the emulator saves its state for the
 * next quick boot: a SIGTERM, or on Windows (where a signal just ends the process) a request through its console.
 * When that does not work and we know the process, it is ended. Returns false when it is still there.
 */
export async function stopEmulator(
  adb: string | null,
  { serial, pid }: Pick<RunningInfo, "serial" | "pid">,
  { timeoutMs = 60_000, intervalMs = 500, win = process.platform === "win32", sleep = (ms) => new Promise<void>((r) => setTimeout(r, ms)) }: StopOptions = {},
): Promise<boolean> {
  const gone = () => (pid !== undefined ? !isAlive(pid) : adb !== null && !onlineSerials(adb).includes(serial));
  const signal = (name: NodeJS.Signals) => () => {
    try {
      process.kill(pid!, name);
    } catch {
      // it is gone already, or not ours: the wait below tells
    }
  };
  const askConsole = adb ? [() => void runFile(adb, ["-s", serial, "emu", "kill"])] : [];
  const ways = pid === undefined ? askConsole : win ? [...askConsole, signal("SIGKILL")] : [signal("SIGTERM"), signal("SIGKILL")];

  for (const way of ways) {
    way();
    for (let waited = 0; waited <= timeoutMs; waited += intervalMs) {
      if (gone()) return true;
      await sleep(intervalMs);
    }
  }
  return false;
}
