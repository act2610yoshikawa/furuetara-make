"use strict";

// 部屋の名簿と、スタートの合わせ方。通信そのものは net.js に任せる。
// 親はいない。全員が自分の状態を1秒ごとに送り合い、誰でもスタートを押せる。

const ICONS = ["🐙", "🍣", "🚀", "🌵", "🍩", "👻", "🐧", "🔔", "🦊", "🍄", "⚽", "🎸", "🐸", "🍕", "👑", "🦖"];
const GONE_MS = 6000; // これだけ連絡がなければ、いなくなったとみなす
const COUNTDOWN_MS = 6000;
const ROUND_MS = 60000;

class Room {
  constructor(id, send, now = Date.now, random = Math.random) {
    this.id = id;
    this.sendRaw = send;
    this.now = now;
    this.random = random;
    this.icon = Math.floor(random() * ICONS.length);
    this.level = "normal";
    this.levelTurn = 0; // 設定が変わるたびに増える。大きい方が新しい
    this.waiting = true; // 待合室にいるか
    this.round = null; // {id, level, at}
    this.done = null; // 自分の結果 {t, lives, wobble}
    this.peers = new Map();
    this.scores = new Map(); // 今の回に参加した、自分以外の人
    this.count = 0;
    this.sentAt = new Map();
    this.echoed = 0;
    this.delay = 150; // 片道の遅れの見積もり
  }

  send() {
    this.count += 1;
    const now = this.now();
    this.sentAt.set(this.count, now);
    this.sentAt.delete(this.count - 20);
    const message = {
      id: this.id,
      n: this.count,
      icon: this.icon,
      lv: this.level,
      lt: this.levelTurn,
      w: this.waiting,
      d: this.done,
    };
    if (this.round) {
      message.r = { id: this.round.id, lv: this.round.level, in: Math.round(this.round.at - now) };
    }
    this.sendRaw(message);
  }

  leave() {
    this.count += 1;
    this.sendRaw({ id: this.id, n: this.count, bye: true });
  }

  receive(m) {
    if (!m || typeof m.id !== "string" || !Number.isInteger(m.n)) {
      return;
    }
    const now = this.now();
    if (m.id === this.id) {
      // 自分の声が戻ってくるまでの時間から、遅れを測る
      if (m.n > this.echoed && this.sentAt.has(m.n)) {
        this.echoed = m.n;
        this.delay = Math.min(1000, (now - this.sentAt.get(m.n)) / 2);
      }
      return;
    }
    const old = this.peers.get(m.id);
    if (old && m.n <= old.n) {
      return; // 2つの中継サーバーから同じものが届く
    }
    if (m.bye) {
      if (old) {
        old.n = m.n;
        old.left = true;
      }
      if (this.scores.has(m.id)) {
        this.scores.get(m.id).left = true;
      }
      return;
    }
    if (!ICONS[m.icon] || !this.isLevel(m.lv)) {
      return;
    }
    this.peers.set(m.id, { n: m.n, icon: m.icon, waiting: m.w === true, left: false, seen: now, round: null });
    const peer = this.peers.get(m.id);

    // マークが重なったら、idが大きい方が変える
    if (m.icon === this.icon && this.id > m.id) {
      const used = new Set(this.members().map((p) => p.icon));
      const free = ICONS.map((_, i) => i).filter((i) => !used.has(i));
      if (free.length) {
        this.icon = free[Math.floor(this.random() * free.length)];
      }
    }
    if (m.lt > this.levelTurn || (m.lt === this.levelTurn && m.id < this.id)) {
      this.level = m.lv;
      this.levelTurn = m.lt;
    }
    const r = m.r;
    if (r && Number.isInteger(r.id) && Number.isFinite(r.in) && this.isLevel(r.lv)) {
      peer.round = { id: r.id, playing: !m.d, at: now - this.delay + r.in };
      this.hearRound(r, peer.round.at, now);
      if (this.round && r.id === this.round.id) {
        const d = m.d;
        const ok = d && Number.isFinite(d.t) && Number.isFinite(d.lives) && Number.isFinite(d.wobble);
        this.scores.set(m.id, { icon: m.icon, done: ok ? d : null, left: false });
      }
    }
  }

  isLevel(level) {
    return level === "easy" || level === "normal" || level === "hard";
  }

  hearRound(r, at, now) {
    const mine = this.round;
    if (mine && mine.id === r.id) {
      // 遅れの少ない知らせほど早い時刻になる。始まる前だけ合わせる
      if (mine.at > now && at < mine.at) {
        mine.at = at;
      }
      return;
    }
    const counting = mine && !this.waiting && mine.at > now;
    // 2人が同時に押したら、番号が小さい方にそろえる
    if (at > now + 500 && (this.waiting || (counting && r.id < mine.id))) {
      this.begin({ id: r.id, level: r.lv, at });
    }
  }

  begin(round) {
    this.round = round;
    this.done = null;
    this.waiting = false;
    this.scores.clear();
  }

  start() {
    if (!this.waiting || this.busy()) {
      return;
    }
    const id = Math.floor(this.random() * 2 ** 31);
    this.begin({ id, level: this.level, at: this.now() + COUNTDOWN_MS });
    this.send();
  }

  setLevel(level) {
    this.level = level;
    this.levelTurn += 1;
    this.send();
  }

  finish(done) {
    this.done = done;
    this.send();
  }

  backToLobby() {
    this.waiting = true;
    this.send();
  }

  // 今つながっている、自分以外の人
  members() {
    return [...this.peers.values()].filter((p) => !p.left && this.now() - p.seen < GONE_MS);
  }

  // 途中から入った部屋で、まだ遊んでいる人がいるか
  busy() {
    const now = this.now();
    return this.members().some(
      (p) => !p.waiting && p.round && p.round.playing && now < p.round.at + ROUND_MS,
    );
  }

  // 自分以外が全員脱落したか
  isLastOne() {
    const others = [...this.scores.values()];
    return others.length > 0 && others.every((s) => s.left || (s.done && s.done.lives === 0));
  }

  // 結果の表。上が勝ち
  ranking() {
    const list = [...this.scores.values(), { icon: this.icon, done: this.done, left: false, me: true }];
    const group = (s) => (s.done ? (s.done.lives > 0 ? 0 : 2) : s.left ? 3 : 1);
    return list.sort((a, b) => {
      if (group(a) !== group(b)) {
        return group(a) - group(b);
      }
      if (!a.done || !b.done) {
        return 0;
      }
      if (a.done.lives > 0) {
        return b.done.lives - a.done.lives || a.done.wobble - b.done.wobble;
      }
      return b.done.t - a.done.t;
    });
  }
}

if (typeof module !== "undefined") {
  module.exports = { Room, ICONS };
}
