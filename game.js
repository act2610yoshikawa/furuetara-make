"use strict";

// 画面にも通信にも触らない「ルール」だけのファイル。
// 部屋の全員が同じ種(seed)から計算して、同じ緑と赤の並びを作る。

const GAME_MS = 60000;
const LIVES = 3;
const AWAY_MS = 1500; // 画面を離れたとみなす時間
const START_BONUS_MS = 400; // 緑に変わってから振り始めるまでの余裕

// shake: 緑で必要な振りの強さ(m/s²) / idle: サボれる時間(ms) / still: 赤で許される揺れ
const LEVELS = {
  easy: { shake: 10, idle: 1200, still: 2 },
  normal: { shake: 14, idle: 1000, still: 1 },
  hard: { shake: 18, idle: 800, still: 0.5 },
};
const TURN_SCALE = 20; // 回転は 20度/秒 を 揺れ1 と同じに数える

// 止まれているかの判定に使う値。ゆっくり傾ける動きも見逃さない
function wobbleOf(power, turn) {
  return Math.max(power, turn / TURN_SCALE);
}

// 同じ種からは必ず同じ順番で数が出る乱数
function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 緑と赤の並びを作る。後半ほど短くなり、フェイントが増える
function makeSchedule(seed) {
  const random = makeRandom(seed);
  const segments = [];
  let start = 0;
  let color = "green";
  while (start < GAME_MS) {
    const p = start / GAME_MS;
    const longest = 5500 - 2500 * p;
    const shortest = 3000 - 1000 * p;
    let end = start + Math.round(shortest + random() * (longest - shortest));
    if (GAME_MS - end < 2000) {
      end = GAME_MS;
    }
    const feintRoll = random();
    const feintPlace = random();
    const segment = { color, start, end, feint: null };
    if (start > 8000 && end - start > 2600 && feintRoll < 0.3 + 0.4 * p) {
      segment.feint = start + 1200 + Math.round(feintPlace * (end - start - 2300));
    }
    segments.push(segment);
    start = end;
    color = color === "green" ? "red" : "green";
  }
  return segments;
}

class Judge {
  constructor(schedule, level) {
    this.schedule = schedule;
    this.rule = LEVELS[level];
    this.lives = LIVES;
    this.index = 0;
    this.lastTick = 0;
    this.lastShake = 0;
    this.shownIndex = -1; // 今、画面に出ている色の番号
    this.shownAt = 0;
    this.lastOver = -Infinity;
    this.missed = false; // 1つの色の間に減るライフは1つまで
    this.wobbleSum = 0;
    this.wobbleCount = 0;
    this.outAt = null;
  }

  get segment() {
    return this.schedule[this.index];
  }

  get wobble() {
    return this.wobbleCount ? Math.round((this.wobbleSum / this.wobbleCount) * 100) : 0;
  }

  // 赤に変わってから、判定を始めるまでの猶予
  grace() {
    return this.segment.start < GAME_MS / 2 ? 750 : 600;
  }

  // 色が実際に画面に出たときに呼ぶ。描画が遅れた分だけ判定も遅らせる
  shown(t) {
    this.shownIndex = this.index;
    this.shownAt = t;
  }

  get isShown() {
    return this.shownIndex === this.index;
  }

  // 自分からやめる
  quit(t) {
    this.lives = 0;
    this.outAt = t;
  }

  lose(t, reason) {
    this.missed = true;
    this.lives -= 1;
    if (this.lives === 0) {
      this.outAt = t;
    }
    return reason;
  }

  // 時間を進める。ライフが減ったら理由を返す
  tick(t) {
    if (this.outAt !== null || t < 0) {
      return null;
    }
    const away = t - this.lastTick > AWAY_MS;
    this.lastTick = t;
    while (this.index < this.schedule.length - 1 && t >= this.segment.end) {
      this.index += 1;
      this.missed = false;
      this.lastOver = -Infinity;
    }
    if (t >= GAME_MS) {
      return away ? this.lose(GAME_MS, "away") : null;
    }
    if (away) {
      return this.lose(t, "away");
    }
    if (this.segment.color === "green" && this.isShown && !this.missed) {
      const since = Math.max(this.shownAt + START_BONUS_MS, this.lastShake);
      if (t - since > this.rule.idle) {
        return this.lose(t, "idle");
      }
    }
    return null;
  }

  // センサーの値を受け取る
  motion(t, power, turn = 0) {
    const lost = this.tick(t);
    if (lost || this.outAt !== null || t < 0 || t >= GAME_MS) {
      return lost;
    }
    if (this.segment.color === "green") {
      if (power > this.rule.shake) {
        this.lastShake = t;
      }
      return null;
    }
    if (!this.isShown || t - this.shownAt < this.grace()) {
      return null;
    }
    const wobble = wobbleOf(power, turn);
    this.wobbleSum += wobble;
    this.wobbleCount += 1;
    if (wobble > this.rule.still && !this.missed) {
      // 一瞬のノイズで減らないよう、続けて2回超えたときだけ数える
      if (t - this.lastOver < 150) {
        return this.lose(t, "moved");
      }
      this.lastOver = t;
    }
    return null;
  }
}

if (typeof module !== "undefined") {
  module.exports = { GAME_MS, LIVES, LEVELS, makeSchedule, Judge };
}
