import { type ColorSupport, colorSupport } from "./banner.ts";

// Something to do while the emulator boots: the Android robot walks, and jumps over the rocks on its way. Press space
// and the jumps are yours, with points. When the boot is done the finish comes in and the robot walks through it.

// The classic Android robot as dots, 16 wide. Every character of the terminal is 2 dots wide and 4 high (braille).
const BODY = [
  "...#........#...",
  "....#......#....",
  "....########....",
  "...##########...",
  "..###.####.###..",
  "..############..",
  "................",
  "##.##########.##",
  "##.##########.##",
  "##.##########.##",
  "##.##########.##",
  "##.##########.##",
  "...##########...",
  "...##########...",
];
const BOTH = ".....##..##.....";
const LEFT = ".....##.........";
const RIGHT = ".........##.....";
const NONE = "................";
/** One step, the other step, and in the air */
const LEGS = [[BOTH, BOTH, BOTH, BOTH, LEFT, LEFT], [BOTH, BOTH, BOTH, BOTH, RIGHT, RIGHT], [BOTH, BOTH, BOTH, BOTH, BOTH, NONE]];

const DOTS: [number, number, number][] = [[0, 0, 1], [0, 1, 2], [0, 2, 4], [0, 3, 0x40], [1, 0, 8], [1, 1, 0x10], [1, 2, 0x20], [1, 3, 0x80]];

/** Rows of dots ("#" is a dot) as braille characters. A character without dots is a space, so what is behind it shows. */
export function braille(dots: string[]): string[] {
  const rows: string[] = [];
  for (let y = 0; y < dots.length; y += 4) {
    let line = "";
    for (let x = 0; x < dots[0]!.length; x += 2) {
      const bits = DOTS.reduce((sum, [dx, dy, bit]) => (dots[y + dy]?.[x + dx] === "#" ? sum | bit : sum), 0);
      line += bits ? String.fromCharCode(0x2800 + bits) : " ";
    }
    rows.push(line);
  }
  return rows;
}

const BOT = LEGS.map((legs) => braille([...BODY, ...legs]));
const FLAG = ["┃▚▚▚▚▚▚", "┃▚▚▚▚▚▚", "┃▚▚▚▚▚▚", "┃", "┃", "┃"];
const ROCK = ["▟▙"];

/** Where the robot stands, how wide it is, and the rows above the ground: the robot and a jump */
const X = 6;
const BOT_WIDTH = BOT[0]![0]!.length;
const ROWS = BOT[0]!.length + 2;
/** How high the robot is in every step of a jump: long enough to get a rock under it */
const ARC = [1, 2, 2, 2, 2, 2, 1];
export const MIN_WIDTH = 50;
export const MAX_WIDTH = 56;
/** The lines the game takes: the rows, the ground and the line with the text */
export const HEIGHT = ROWS + 2;

interface Thing {
  x: number;
  art: string[];
  /** This rock was jumped over or walked into, it does not count again */
  counted?: boolean;
}

const RESET = "\x1b[0m";
const CODES = { green: { truecolor: "\x1b[38;2;61;220;132m", ansi: "\x1b[32m" }, red: "\x1b[31m", dim: "\x1b[2m", bold: "\x1b[1m", cyan: "\x1b[36m" };
const FRAMES = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏";
const visible = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").length;

export interface GameOptions {
  width?: number;
  /** The best score of earlier runs */
  best?: number;
  color?: ColorSupport;
  random?: () => number;
}

/** The game itself, one step at a time. It knows nothing about the terminal or the clock, so it can be tested. */
export class Game {
  readonly width: number;
  /** Someone pressed a key: the jumps are theirs now, and there are points */
  playing = false;
  score = 0;
  /** The best score, of this run or an earlier one */
  best: number;
  /** The best score of this run */
  reached = 0;
  cleared = 0;
  /** The boot is done, the finish is on its way */
  finishing = false;
  private things: Thing[] = [];
  private flag: Thing | null = null;
  private ticks = 0;
  private jump = -1;
  private wantJump = false;
  private gap = 14;
  private hurt = 0;
  private readonly color: ColorSupport;
  private readonly random: () => number;

  constructor({ width = MAX_WIDTH, best = 0, color = "none", random = Math.random }: GameOptions = {}) {
    this.width = width;
    this.best = best;
    this.color = color;
    this.random = random;
    this.drawn = this.draw(0);
  }

  /** Space or arrow up: jump, and from now on the robot does not jump by itself */
  press(): void {
    this.playing = true;
    this.wantJump = true;
  }

  private get height(): number {
    return this.jump >= 0 ? ARC[this.jump]! : 0;
  }

  /** Move everything one step. `done` says the boot is finished. Returns true when the robot is through the finish. */
  step(done = false): boolean {
    if (done && !this.finishing) {
      this.finishing = true;
      // Nobody should have to wait for rocks that are still far away
      this.things = this.things.filter((thing) => thing.x <= X + BOT_WIDTH + 2);
    }
    // With the finish in sight the robot runs
    const speed = this.flag ? 3 : 2;
    for (const thing of this.things) thing.x -= speed;
    this.things = this.things.filter((thing) => thing.x > -FLAG[0]!.length - 1);

    if (this.finishing && !this.flag && !this.things.some((thing) => thing.x + 1 >= X)) this.things.push((this.flag = { x: this.width, art: FLAG }));
    else if (!this.finishing && --this.gap <= 0) {
      this.gap = 12 + Math.floor(this.random() * 12);
      this.things.push({ x: this.width, art: ROCK });
    }

    const rockAhead = this.things.some((thing) => thing.art === ROCK && thing.x > X + BOT_WIDTH && thing.x <= X + BOT_WIDTH + 2);
    if (this.jump < 0 && (this.playing ? this.wantJump : rockAhead)) this.jump = 0;
    this.wantJump = false;
    const up = this.height;

    if (this.playing) {
      // A point for every step, ten for every rock jumped over. Walk into a rock and the score starts again from zero.
      for (const thing of this.things) {
        if (thing.art !== ROCK || thing.counted) continue;
        if (up === 0 && thing.x <= X + 5 && thing.x + 1 >= X + 2) {
          thing.counted = true;
          this.score = 0;
          this.hurt = 6;
        } else if (thing.x + 1 < X + 2) {
          thing.counted = true;
          this.score += 10;
          this.cleared++;
        }
      }
      if (this.hurt === 0 && !this.flag) this.score++;
      this.reached = Math.max(this.reached, this.score);
      this.best = Math.max(this.best, this.score);
    }

    this.drawn = this.draw(up);
    if (this.hurt > 0) this.hurt--;
    if (this.jump >= 0 && ++this.jump >= ARC.length) this.jump = -1;
    this.ticks++;
    return this.flag !== null && this.flag.x < X - BOT_WIDTH;
  }

  private drawn: string[] = [];

  private paint(code: string, text: string): string {
    return this.color === "none" ? text : `${code}${text}${RESET}`;
  }

  private draw(up: number): string[] {
    const rows = Array.from({ length: ROWS }, () => Array<string>(this.width).fill(" "));
    const put = (art: string[], x: number, bottom: number, code: string) =>
      art.forEach((line, i) =>
        [...line].forEach((char, j) => {
          const row = rows[bottom - art.length + 1 + i];
          if (char !== " " && row && x + j >= 0 && x + j < this.width) row[x + j] = this.paint(code, char);
        }),
      );
    for (const thing of this.things) put(thing.art, thing.x, ROWS - 1, thing.art === FLAG ? CODES.bold : CODES.dim);
    const green = CODES.green[this.color === "truecolor" ? "truecolor" : "ansi"];
    put(BOT[up > 0 ? 2 : Math.floor(this.ticks / 2) % 2]!, X, ROWS - 1 - up, this.hurt > 0 && this.hurt % 2 === 0 ? CODES.red : green);
    return [...rows.map((row) => row.join("")), this.paint(CODES.dim, "▔".repeat(this.width))];
  }

  /** What is on the screen after the last step: the rows, the ground, and the line with the text and the score */
  lines(text: string): string[] {
    const wait = `${this.paint(CODES.cyan, FRAMES[this.ticks % FRAMES.length]!)} ${this.paint(CODES.dim, text)}`;
    const side = this.playing ? `${this.paint(CODES.bold, String(this.score))} ${this.paint(CODES.dim, `best ${this.best}`)}` : this.paint(CODES.dim, "space to play");
    return [...this.drawn, `${wait}${" ".repeat(Math.max(2, this.width - visible(wait) - visible(side)))}${side}`];
  }
}

/** The time between two steps: it goes faster the longer the boot takes, and fastest on the way to the finish. */
export const stepDelay = (seconds: number, finishing: boolean): number => (finishing ? 40 : Math.round(90 - 45 * Math.min(1, seconds / 40)));

export interface GameResult {
  /** False when nobody pressed a key: then there is nothing to tell */
  played: boolean;
  /** The best score of this run */
  score: number;
  cleared: number;
}

export interface RunningGame {
  /** The boot is done: let the robot walk through the finish, then take the game off the screen */
  finish(): Promise<GameResult>;
  /** Take the game off the screen now, because something went wrong */
  stop(): void;
}

interface Output {
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write(text: string): unknown;
}
interface Input {
  isTTY?: boolean;
  setRawMode?(mode: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: "data", listener: (key: Buffer) => void): unknown;
  off(event: "data", listener: (key: Buffer) => void): unknown;
}

export interface StartGameOptions {
  output?: Output;
  input?: Input;
  env?: NodeJS.ProcessEnv;
  /** What Ctrl+C does. The keys come to us one by one, so the terminal does not do it for us. */
  interrupt?: () => void;
}

/**
 * Show the game with this text under it until finish() or stop(). Null when there is no place for it: no terminal
 * with a keyboard, or a window that is too small. Then the caller shows its usual spinner.
 */
export function startGame(
  text: string,
  best: number,
  { output = process.stdout, input = process.stdin, env = process.env, interrupt = () => process.kill(process.pid, "SIGINT") }: StartGameOptions = {},
): RunningGame | null {
  if (!output.isTTY || !input.isTTY || !input.setRawMode || (output.columns ?? 0) < MIN_WIDTH || (output.rows ?? 0) < HEIGHT + 4) return null;

  const game = new Game({ width: Math.min(MAX_WIDTH, output.columns! - 1), best, color: colorSupport(env) });
  const started = Date.now();
  const seconds = () => (Date.now() - started) / 1000;
  let drawn = false;
  let done = false;
  let timer: NodeJS.Timeout | undefined;
  let ended = false;
  let whenFinished: (() => void) | undefined;

  const showCursor = () => output.write("\x1b[?25h");
  const onKey = (key: Buffer) => {
    const pressed = key.toString();
    if (pressed === "\x03") {
      end();
      interrupt();
    } else if (pressed === " " || pressed === "\x1b[A") game.press();
  };
  /** Off the screen, and the keyboard back to how it was */
  function end(): void {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (drawn) output.write(`\x1b[${HEIGHT}A\x1b[0J`);
    showCursor();
    process.off("exit", showCursor);
    input.off("data", onKey);
    input.setRawMode!(false);
    input.pause();
  }
  const tick = () => {
    const through = game.step(done);
    const lines = game.lines(`${text} ${Math.round(seconds())}s`);
    output.write((drawn ? `\x1b[${HEIGHT}A` : "") + lines.map((line) => `\x1b[2K${line}`).join("\n") + "\n");
    drawn = true;
    if (through) {
      end();
      whenFinished?.();
      return;
    }
    timer = setTimeout(tick, stepDelay(seconds(), game.finishing));
  };

  output.write("\x1b[?25l");
  process.once("exit", showCursor);
  input.setRawMode(true);
  input.resume();
  input.on("data", onKey);
  tick();

  const result = (): GameResult => ({ played: game.playing, score: game.reached, cleared: game.cleared });
  return {
    finish: () =>
      new Promise((resolve) => {
        if (ended) return resolve(result());
        done = true;
        whenFinished = () => resolve(result());
      }),
    stop: end,
  };
}
