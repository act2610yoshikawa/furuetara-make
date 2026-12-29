"use strict";
const test = require("node:test");
const assert = require("node:assert");
const { Room } = require("./room.js");

// 遅れが人ごとに違う、にせものの通信。時間も手で進める
function world(delays) {
  let time = 0;
  const queue = [];
  const rooms = delays.map((_, i) => {
    let s = i * 7 + 1;
    const random = () => (s = (s * 16807) % 2147483647) / 2147483647;
    return new Room("p" + i, (m) => {
      const text = JSON.stringify(m);
      delays.forEach((d, k) => queue.push([time + delays[i] + d, k, text], [time + delays[i] + d + 90, k, text]));
    }, () => time, random);
  });
  const run = (ms, online = rooms.map((_, i) => i)) => {
    for (const end = time + ms; time < end; time += 10) {
      if (time % 1000 === 0) online.forEach((i) => rooms[i].send());
      for (let q = queue.length - 1; q >= 0; q--)
        if (queue[q][0] <= time) { const [, k, text] = queue.splice(q, 1)[0]; if (online.includes(k)) rooms[k].receive(JSON.parse(text)); }
    }
  };
  return { rooms, run, now: () => time };
}

test("3人が入ると、お互いが見えてマークも重ならない", () => {
  const { rooms, run } = world([100, 150, 200]);
  rooms.forEach((r) => (r.icon = 3));
  run(5000);
  rooms.forEach((r) => assert.equal(r.members().length, 2));
  assert.equal(new Set(rooms.map((r) => r.icon)).size, 3);
});
test("誰かが押すと、全員がほぼ同時に同じ回を始める", () => {
  const { rooms, run } = world([50, 150, 300]);
  run(3000);
  rooms[2].setLevel("hard");
  run(1500);
  rooms[0].start();
  run(3000);
  assert.equal(new Set(rooms.map((r) => r.round.id)).size, 1);
  assert.ok(rooms.every((r) => r.round.level === "hard"));
  const at = rooms.map((r) => r.round.at);
  assert.ok(Math.max(...at) - Math.min(...at) < 300, String(at));
});
test("2人が同時に押しても、1つの回にそろう", () => {
  const { rooms, run } = world([100, 100, 100]);
  run(3000);
  rooms[0].start();
  rooms[1].start();
  run(3000);
  assert.equal(new Set(rooms.map((r) => r.round.id)).size, 1);
  rooms.forEach((r) => assert.equal(r.scores.size, 2));
});
test("退室した人と、連絡が切れた人は名簿から消える", () => {
  const { rooms, run } = world([100, 100, 100]);
  run(3000);
  rooms[1].leave();
  run(1000, [0, 2]);
  assert.equal(rooms[0].members().length, 1);
  run(7000, [0]);
  assert.equal(rooms[0].members().length, 0);
});
test("最後の1人が分かり、順位も全員同じになる。途中参加の人は次まで待つ", () => {
  const { rooms, run, now } = world([100, 100, 100, 100]);
  const three = [0, 1, 2];
  run(3000, three);
  rooms[0].start();
  run(9000, three);
  assert.ok(!rooms[0].isLastOne());
  rooms[1].finish({ t: 5000, lives: 0, wobble: 90 });
  run(2000);
  assert.ok(rooms[3].busy());
  rooms[3].start();
  assert.equal(rooms[3].round, null);
  rooms[2].finish({ t: 8000, lives: 0, wobble: 50 });
  run(2000);
  assert.ok(rooms[0].isLastOne());
  rooms[0].finish({ t: 10000, lives: 2, wobble: 30 });
  run(2000);
  const order = [rooms[0], rooms[2], rooms[1]].map((r) => r.icon);
  three.forEach((i) => assert.deepEqual(rooms[i].ranking().map((s) => s.icon), order));
  assert.ok(!rooms[3].busy());
  // 待合室に戻った人だけで次の回を始める
  rooms[0].backToLobby();
  rooms[1].backToLobby();
  run(1500);
  rooms[3].start();
  run(3000);
  assert.equal(rooms[0].round.id, rooms[3].round.id);
  assert.equal(rooms[1].round.id, rooms[3].round.id);
  assert.notEqual(rooms[2].round.id, rooms[3].round.id);
  assert.equal(rooms[2].ranking().length, 3);
});
test("壊れたメッセージで止まらない", () => {
  const { rooms } = world([100]);
  for (const m of [null, 1, {}, { id: "x" }, { id: "x", n: 1 }, { id: "x", n: 1, icon: 99, lv: "easy" }, { id: "x", n: 2, icon: 1, lv: "easy", r: { id: 1 } }, { id: "x", n: 3, icon: 1, lv: "__proto__" }])
    rooms[0].receive(m);
});
