import { parseArgs } from "node:util";
import { aboutText } from "./about.ts";

export interface Options {
  /** The emulator to start, instead of picking one from a list */
  emulator?: string;
  wipeData: boolean;
  coldBoot: boolean;
  verbose: boolean;
  /** Log every program we run, with its output and exit code, to help find out why something fails */
  debug: boolean;
  /** Start without a window (-qt-hide-window): the emulator runs in the background */
  hideWindow: boolean;
  /** A DNS server to start with, false for --no-dns, undefined when not given (the saved choice or the default is used) */
  dns?: string | false;
  /** Wait until the emulator has booted. --no-wait starts it and returns. */
  wait: boolean;
  /** Show the game while the emulator boots. --no-game shows the plain spinner. */
  game: boolean;
  /** true for --setup (always show the setup plan), false for --no-setup (never offer it), undefined to offer it when something is missing */
  setup?: boolean;
  /** Only show what is there and what is missing */
  check: boolean;
  /** Answer yes to every question */
  yes: boolean;
  dryRun: boolean;
  /** The Android version, like 37 or 37.0 */
  api?: string;
  /** Emulators to create, by name. {api} in a name becomes the Android version, like 37_0 */
  create: string[];
  /** Emulators to delete, by name */
  delete: string[];
  /** Show the emulators that are running, and offer to show or hide their window or to stop them */
  running: boolean;
  /** Running emulators to stop, by name */
  stop: string[];
  /** Install the newer versions of the SDK packages that are in use */
  update: boolean;
  /** Remove the SDK packages that no emulator uses */
  prune: boolean;
  /** The hardware profile of avdmanager for the emulators to create, like pixel_9 */
  device?: string;
  /** The device frame, like pixel_10: for the emulators to create (default: the same as the device), or to give to the emulator that is started */
  skin?: string;
  help: boolean;
  version: boolean;
}

/** A mistake in how the command was used. The message is meant for the user. */
export class UsageError extends Error {}

export const HELP = `${aboutText()}

Usage: start-android-emulator [emulator] [options]

Start options
  --wipe-data        Delete all user data of the emulator before starting
  --cold-boot        Start without using or saving a snapshot
  --dns <ip>         DNS server for the emulator (default: 8.8.8.8, needed when the emulator has no wifi)
  --no-dns           Use the DNS of your computer
  --hide-window      Start without a window: the emulator runs in the background, for tests that only need adb.
                     Show its window later, or stop it, with --running
  --skin <skin>      Give the emulator this device frame, like pixel_9, and keep it. For an emulator that shows
                     no frame around its screen. The skin is downloaded when it is not in the SDK yet
  --verbose          Show the output of the emulator while it boots
  --no-wait          Start the emulator and return, without waiting for it to boot
  --no-game          Wait with a plain spinner. Without it the Android robot walks while the emulator boots:
                     press space to make it jump over the rocks yourself, for points

Running emulators
  --running          Show the emulators that are running, then show or hide the window of one, or stop it
  --stop [name]      Stop the running emulator with this name, repeat it for more.
                     Without a name you pick the emulators to stop from a list (with --yes: all of them)

Setup
  --setup            Show the setup plan, also when nothing is missing
  --no-setup         Never offer to install anything, only report what is missing
  --api <level>      Android version to create an emulator for, like 36 or 37.0 (default: the newest)
  --create [name]    Create an emulator with this name, repeat it for more. {api} becomes the version,
                     like --create "Pixel_API_{api}" for Pixel_API_37_0.
                     Without a name you pick the version, the device and the name from a list
  --delete [name]    Delete the emulator with this name, repeat it for more.
                     Without a name you pick the emulators to delete from a list
  --update           Install the newer versions of the SDK packages in use, like the emulator and the system
                     images of your emulators (the emulators themselves keep their data)
  --prune            Remove the system images, platforms and sources no emulator uses, all selected
  --device <profile> Hardware profile for the emulators to create (default: pixel_9)
  --skin <skin>      Device frame for the emulators to create (default: the same as the device)
  --dry-run          Show what the setup would do, without changing anything

Other
  --check            Only show what is set up and what is missing, exits with 1 when something is missing
  --debug            Log every command that is run, with its exit code and output (for a bug report)
  -y, --yes          Answer yes to every question (also needed to set up without a terminal)
  -h, --help         Show this help
  -v, --version      Show the version

Examples
  Create an emulator by picking the version, device and name from a list:
    start-android-emulator --create
  Create an emulator with the newest Android version, then start it:
    start-android-emulator --create "Pixel_API_{api}"
    start-android-emulator Pixel_API_37_0
  Create two emulators for Android 36 with another device and frame, without questions:
    start-android-emulator --create "Test_1_API_{api}" --create "Test_2_API_{api}" --api 36 --device pixel_9 --skin pixel_10 --yes
  See what would happen without changing anything:
    start-android-emulator --create "Pixel_API_{api}" --dry-run
  Give an emulator that shows no device frame the frame of a Pixel 9, and start it:
    start-android-emulator Pixel_API_37_0 --skin pixel_9
  Start an emulator without a window, see what is running and stop it again:
    start-android-emulator Pixel_API_37_0 --hide-window
    start-android-emulator --running
    start-android-emulator --stop Pixel_API_37_0
  Keep the SDK up to date, and remove what no emulator needs:
    start-android-emulator --update
    start-android-emulator --prune
  Delete emulators by picking them from a list:
    start-android-emulator --delete
  Delete emulators (asks first, --yes skips the question):
    start-android-emulator --delete Test_1_API_37_0 --delete Test_2_API_37_0
`;

const IP = /^[0-9a-f.:]+$/i;
export const NAME = /^[\w.{}-]+$/;

export function parseOptions(argv: string[]): Options {
  // parseArgs can negate a boolean (--no-wait) but not a string option, so --no-dns is taken out first
  const noDns = argv.includes("--no-dns");
  // A --create, --delete or --stop without a name (last, or before another option) starts the questions, parseArgs wants a value for it
  const rest = argv.filter((arg) => arg !== "--no-dns").map((arg, i, all) => ((arg === "--create" || arg === "--delete" || arg === "--stop") && (all[i + 1] === undefined || all[i + 1]!.startsWith("-")) ? `${arg}=` : arg));

  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: true,
      allowNegative: true,
      options: {
        "wipe-data": { type: "boolean" },
        "cold-boot": { type: "boolean" },
        "hide-window": { type: "boolean" },
        verbose: { type: "boolean" },
        debug: { type: "boolean" },
        dns: { type: "string" },
        wait: { type: "boolean" },
        game: { type: "boolean" },
        setup: { type: "boolean" },
        check: { type: "boolean" },
        yes: { type: "boolean", short: "y" },
        "dry-run": { type: "boolean" },
        api: { type: "string" },
        create: { type: "string", multiple: true },
        delete: { type: "string", multiple: true },
        running: { type: "boolean" },
        stop: { type: "string", multiple: true },
        update: { type: "boolean" },
        prune: { type: "boolean" },
        device: { type: "string" },
        skin: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (e) {
    throw new UsageError(`${(e as Error).message}\n\nRun start-android-emulator --help for the options.`);
  }

  const { values, positionals } = parsed;
  if (positionals.length > 1) throw new UsageError(`Only one emulator can be started at a time, but you gave ${positionals.length}: ${positionals.join(", ")}`);
  if (values.dns !== undefined && noDns) throw new UsageError("Use either --dns <ip> or --no-dns, not both.");
  if (values.dns !== undefined && !IP.test(values.dns)) throw new UsageError(`"${values.dns}" is not an IP address, use for example --dns 8.8.8.8`);
  const create = values.create ?? [];
  if (create.includes("") && create.length > 1) throw new UsageError("Use --create on its own to be asked for the details, or give every --create a name.");
  for (const name of create.filter(Boolean)) {
    if (!NAME.test(name)) throw new UsageError(`"${name}" is not a valid emulator name, use letters, numbers, _ . - and {api}`);
  }
  const del = values.delete ?? [];
  if (del.includes("") && del.length > 1) throw new UsageError("Use --delete on its own to pick the emulators from a list, or give every --delete a name.");
  for (const name of del.filter(Boolean)) {
    if (!NAME.test(name) || name.includes("{")) throw new UsageError(`"${name}" is not a valid emulator name, use letters, numbers, _ . -`);
  }
  if (del.length > 0 && (positionals[0] || create.length > 0)) throw new UsageError("--delete removes emulators, it cannot be combined with --create or an emulator to start.");
  if ((values.update || values.prune) && (positionals[0] || create.length > 0 || del.length > 0)) throw new UsageError("--update and --prune maintain the SDK, they cannot be combined with --create, --delete or an emulator to start.");
  const stop = values.stop ?? [];
  if (stop.includes("") && stop.length > 1) throw new UsageError("Use --stop on its own to pick the emulators from a list, or give every --stop a name.");
  for (const name of stop.filter(Boolean)) {
    if (!NAME.test(name) || name.includes("{")) throw new UsageError(`"${name}" is not a valid emulator name, use letters, numbers, _ . -`);
  }
  if ((values.running || stop.length > 0) && (positionals[0] || create.length > 0 || del.length > 0 || values.update || values.prune || values.setup || values.check))
    throw new UsageError("--running and --stop are about the emulators that are running, they cannot be combined with an emulator to start or with the setup options.");
  if (values.running && stop.length > 0) throw new UsageError("Use either --running or --stop, not both.");
  if (positionals[0] && create.length > 0) throw new UsageError("--create sets up emulators, it does not start one. Start them afterwards with their name.");
  if (values.device && create.length === 0) throw new UsageError("--device is for the emulators you create, add --create <name>.");
  if (values.skin !== undefined && !/^[\w.-]+$/.test(values.skin)) throw new UsageError(`"${values.skin}" is not the name of a skin, use for example --skin pixel_9`);
  if (values.skin && create.length === 0 && (del.length > 0 || stop.length > 0 || values.running || values.update || values.prune || values.check || values.setup))
    throw new UsageError("--skin is for the emulators you create or the emulator you start, it cannot be combined with the other commands.");

  return {
    emulator: positionals[0],
    wipeData: values["wipe-data"] ?? false,
    coldBoot: values["cold-boot"] ?? false,
    hideWindow: values["hide-window"] ?? false,
    verbose: values.verbose ?? false,
    debug: values.debug ?? false,
    dns: noDns ? false : values.dns,
    wait: values.wait ?? true,
    game: values.game ?? true,
    setup: values.setup,
    check: values.check ?? false,
    yes: values.yes ?? false,
    dryRun: values["dry-run"] ?? false,
    api: values.api,
    create,
    delete: del,
    running: values.running ?? false,
    stop,
    update: values.update ?? false,
    prune: values.prune ?? false,
    device: values.device,
    skin: values.skin,
    help: values.help ?? false,
    version: values.version ?? false,
  };
}

/** Any option about how to start: when one is given the user knows what they want, so we do not ask. */
export const hasStartOptions = (o: Options) => o.wipeData || o.coldBoot || o.hideWindow || Boolean(o.skin) || o.verbose || o.dns !== undefined;
