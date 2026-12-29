"use strict";
const test = require("node:test");
const assert = require("node:assert");
const G = require("./game.js");

// power(色, 経過ms) の揺れで1回分を通して遊ぶ
function play(slot, level, power, lag = 0) {
  const judge = new G.Judge(G.makeSchedule(slot), level);
  const reasons = [];
  for (let t = 0; t <= G.GAME_MS; t += 16) {
    const idle = judge.tick(t); const s = judge.segment; if (!judge.isShown && t >= s.start + lag) judge.shown(t);
    const r = idle || judge.motion(t, power(s.color, t - s.start));
    if (r) reasons.push(r);
  }
  return { judge, reasons };
}
const good = (color, since) => (color === "green" || since < 500 ? 15 : 0.4);

test("並びは隙間なく60秒、フェイントは区間の中に収まる", () => {
  for (let slot = 1; slot < 5000; slot++) {
    const list = G.makeSchedule(slot);
    assert.deepStrictEqual(list, G.makeSchedule(slot));
    assert.equal(list[0].color, "green");
    assert.equal(list.at(-1).end, G.GAME_MS);
    list.forEach((s, i) => {
      if (i) { assert.equal(s.start, list[i - 1].end); assert.notEqual(s.color, list[i - 1].color); }
      assert.ok(s.end - s.start >= 1990, `${slot}: ${s.end - s.start}`);
      if (s.feint !== null) assert.ok(s.feint >= s.start + 1200 && s.feint + 700 <= s.end);
    });
  }
});
test("正しく動けば、どの難しさでもライフは減らない", () => {
  for (const level of ["easy", "normal", "hard"])
    for (let slot = 1; slot < 200; slot++) assert.deepEqual(play(slot, level, good).reasons, []);
});
test("振り続けても、置きっぱなしでも脱落する", () => {
  assert.deepEqual(play(5, "normal", () => 15).reasons, ["moved", "moved", "moved"]);
  assert.deepEqual(play(5, "normal", () => 0).reasons, ["idle", "idle", "idle"]);
});
test("色の表示が0.6秒遅れても、見てから動けばライフは減らない", () => {
  const late = (color, since) => {
    const seen = since < 600 ? (color === "green" ? "red" : "green") : color;
    return seen === "green" || since < 1100 ? 15 : 0.4;
  };
  for (let slot = 1; slot < 200; slot++) assert.deepEqual(play(slot, "normal", late, 600).reasons, []);
});
test("一瞬だけのノイズでは減らない", () => {
  const j = new G.Judge(G.makeSchedule(5), "normal");
  const red = j.schedule[1];
  for (let t = 0; t < red.end; t += 16) {
    j.tick(t);
    if (!j.isShown) j.shown(t);
    const noise = Math.abs(t - (red.start + 1500)) < 8;
    assert.equal(j.motion(t, t < red.start ? 15 : noise ? 9 : 0.3), null);
  }
});
test("画面を離れるとライフが1つ減る", () => {
  const j = new G.Judge(G.makeSchedule(5), "normal");
  j.motion(100, 15);
  assert.equal(j.tick(9000), "away");
  assert.equal(j.lives, 2);
});
test("スタートまで8〜28秒", () => {
  for (let n = 1e12; n < 1e12 + 40000; n += 7) {
    const wait = G.pickSlot(n) * G.SLOT_MS - n;
    assert.ok(wait >= G.MIN_WAIT_MS && wait < G.MIN_WAIT_MS + G.SLOT_MS);
  }
});
