import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { Game, HEIGHT, MAX_WIDTH, braille, startGame, stepDelay } from "../src/game.ts";

/** The line with the score is the last one, the robot is green braille above the ground. */
const robotRows = (game: Game) => game.lines("").slice(0, -2).map((line, row) => (/[\u2801-\u28ff]/.test(line) ? row : -1)).filter((row) => row >= 0);
const rocks = (game: Game) => [...game.lines("").at(-3)!.matchAll(/▟▙/g)].map((match) => match.index);
/** Rocks come at a fixed distance, so a test knows what happens. */
const steady = () => 0;

test("dots become braille, and a place without dots stays open", () => {
  assert.deepEqual(braille(["##", "##", "##", "##"]), ["⣿"]);
  assert.deepEqual(braille(["#...", "....", "....", "...#"]), ["⠁⢀"]);
  assert.deepEqual(braille(["....", "....", "....", "....", "##.."]), [" ".repeat(2), "⠉ "]);
});

test("the game is as high as it says, as wide as asked, and the robot stands on the ground", () => {
  const game = new Game({ width: 50 });
  game.step();
  const lines = game.lines("Waiting... 0s");
  assert.equal(lines.length, HEIGHT);
  for (const line of lines) assert.equal(line.length, 50);
  assert.deepEqual(robotRows(game), [2, 3, 4, 5, 6], "two rows of air above it, for the jump");
  assert.match(lines.at(-2)!, /^▔{50}$/);
  assert.match(lines.at(-1)!, /Waiting\.\.\. 0s +space to play$/);
  assert.doesNotMatch(lines.join(""), /\x1b/, "no colours unless asked");
  assert.match(new Game({ color: "truecolor" }).lines("x").at(-1)!, /\x1b\[/);
});

test("left alone the robot jumps over every rock by itself, and there are no points", () => {
  const game = new Game({ random: steady });
  let jumped = false;
  for (let i = 0; i < 300; i++) {
    game.step();
    const under = rocks(game).some((x) => x >= 7 && x <= 11);
    const inAir = robotRows(game)[0]! < 2;
    jumped ||= inAir;
    if (under) assert.ok(inAir, `step ${i}: a rock under the robot while it is on the ground`);
  }
  assert.ok(jumped);
  assert.deepEqual([game.playing, game.score, game.cleared], [false, 0, 0]);
});

test("a key makes the robot jump, and from then on it only jumps when you say so", () => {
  const game = new Game({ random: steady });
  game.step();
  game.press();
  game.step();
  assert.equal(game.playing, true);
  assert.equal(robotRows(game)[0], 1, "one row up in the first step of the jump");
  game.step();
  assert.equal(robotRows(game)[0], 0);
  for (let i = 0; i < 10; i++) game.step();
  assert.equal(robotRows(game)[0], 2, "back on the ground");
  assert.match(game.lines("x").at(-1)!, /\d+ best \d+$/);
});

test("a point for every step, ten for a rock you jump over, and back to zero when you walk into one", () => {
  const game = new Game({ random: steady, best: 40 });
  game.press();
  let before = 0;
  // jump whenever a rock is right in front of the robot
  const play = (jump: boolean) => {
    before = game.score;
    if (jump && rocks(game).some((x) => x >= 15 && x <= 16)) game.press();
    game.step();
  };
  while (game.cleared === 0) play(true);
  assert.equal(game.score, before + 11, "the step and the rock");
  assert.ok(game.score > 40);
  assert.equal(game.best, game.score, "a new best while you play");
  const high = game.score;

  while (game.score >= before) play(false);
  assert.equal(game.score, 0);
  assert.equal(game.cleared, 1);
  assert.ok(game.reached >= high && game.best === game.reached, "the best score of this run is kept");
  for (let i = 0; i < 6; i++) game.step();
  assert.ok(game.score > 0, "and it counts again after the fall");
});

test("a saved best score that is not beaten stays the best", () => {
  const game = new Game({ best: 5000 });
  game.press();
  for (let i = 0; i < 5; i++) game.step();
  assert.equal(game.best, 5000);
  assert.ok(game.reached > 0 && game.reached < 5000);
});

test("when the boot is done the finish comes in, no more rocks, and the robot walks through it", () => {
  const game = new Game({ random: steady });
  for (let i = 0; i < 40; i++) assert.equal(game.step(), false);
  let steps = 0;
  let sawFlag = false;
  while (!game.step(true)) {
    sawFlag ||= game.lines("").some((line) => line.includes("┃▚▚▚"));
    assert.ok(++steps < 60, "the finish must not take long");
  }
  assert.ok(sawFlag);
  assert.equal(game.finishing, true);
  assert.equal(rocks(game).length, 0);
  assert.ok(steps > 10, "it is seen coming");
});

test("it goes faster the longer the boot takes, and fastest on the way to the finish", () => {
  assert.equal(stepDelay(0, false), 90);
  assert.ok(stepDelay(10, false) < stepDelay(0, false));
  assert.ok(stepDelay(30, false) < stepDelay(10, false));
  assert.equal(stepDelay(40, false), 45);
  assert.equal(stepDelay(500, false), 45, "but never faster than that");
  assert.ok(stepDelay(0, true) < 45);
});

// ─── on the terminal ────────────────────────────────────────────────────────

function terminal({ columns = 80, rows = 30, tty = true } = {}) {
  const written: string[] = [];
  const raw: boolean[] = [];
  const input = Object.assign(new EventEmitter(), { isTTY: tty, setRawMode: (mode: boolean) => raw.push(mode), resume: () => {}, pause: () => raw.push(false) });
  const output = { isTTY: tty, columns, rows, write: (text: string) => written.push(text) };
  const key = (text: string) => input.emit("data", Buffer.from(text));
  return { input, output, written, raw, key, screen: () => written.join("") };
}

test("there is no game without a terminal, without a keyboard or in a window that is too small", () => {
  assert.equal(startGame("x", 0, terminal({ tty: false })), null);
  assert.equal(startGame("x", 0, terminal({ columns: 40 })), null);
  assert.equal(startGame("x", 0, terminal({ rows: 10 })), null);
  const noKeyboard = terminal();
  assert.equal(startGame("x", 0, { ...noKeyboard, input: Object.assign(new EventEmitter(), { isTTY: false, resume: () => {}, pause: () => {} }) }), null);
  assert.equal(noKeyboard.written.length, 0, "and nothing is written");
});

test("the game takes the keyboard, plays to the finish, and leaves the terminal as it was", async () => {
  const term = terminal({ columns: 200 });
  const game = startGame("Waiting...", 7, { ...term, env: { NO_COLOR: "1" } })!;
  assert.deepEqual(term.raw, [true]);
  assert.match(term.screen(), /^\x1b\[\?25l/, "the cursor is hidden");
  assert.match(term.screen(), /Waiting\.\.\. 0s +space to play/);
  assert.equal(term.written.at(-1)!.split("\n")[1]!.replace(/\x1b\[2K/, "").length, MAX_WIDTH, "a wide window does not make it wider");

  term.key(" ");
  term.key("\x1b[A");
  term.key("x");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const result = await game.finish();
  assert.equal(result.played, true);
  assert.ok(result.score > 0);
  assert.match(term.screen(), /best 7/);
  assert.match(term.screen(), /┃▚▚▚/);
  assert.ok(term.screen().endsWith(`\x1b[${HEIGHT}A\x1b[0J\x1b[?25h`), "erased, and the cursor is back");
  assert.deepEqual(term.raw, [true, false, false]);
  assert.equal(term.input.listenerCount("data"), 0);
  assert.deepEqual(await game.finish(), result, "asking again is fine");
});

test("stop takes the game away at once, and Ctrl+C does that and then what Ctrl+C always does", () => {
  const stopped = terminal();
  startGame("x", 0, stopped)!.stop();
  assert.ok(stopped.screen().endsWith(`\x1b[${HEIGHT}A\x1b[0J\x1b[?25h`));
  assert.equal(stopped.input.listenerCount("data"), 0);

  const term = terminal();
  let interrupted = 0;
  startGame("x", 0, { ...term, interrupt: () => interrupted++ });
  term.key("\x03");
  assert.equal(interrupted, 1);
  assert.deepEqual(term.raw, [true, false, false]);
  assert.ok(term.screen().endsWith("\x1b[?25h"));
});
