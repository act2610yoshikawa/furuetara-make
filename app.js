"use strict";

const $ = (id) => document.getElementById(id);

const REASONS = {
  moved: "動いた！",
  idle: "振りが弱い！",
  away: "画面を離れた！",
};
const NOTICE_MS = 1000;
const FEINT_MS = 700;
const LOCK_MS = 1000; // 画面が変わった直後の押し間違いを防ぐ時間
const METER_MAX = 30;

const screens = {
  start: $("screen-start"),
  code: $("screen-code"),
  lobby: $("screen-lobby"),
  count: $("screen-count"),
  play: $("screen-play"),
  result: $("screen-result"),
};

let current = "start";
let shownAt = 0;
let room = null;
let channel = null; // 1人で練習するときは null
let heartbeat = 0;
let judge = null;
let typed = "";
let sensorSeen = false;
let meter = 0;
let gravity = null;
let noticeUntil = 0;
let shownColor = "";
let shownList = "";
let audio = null;

const gameTime = () => Date.now() - room.round.at;

function showScreen(name) {
  current = name;
  shownAt = Date.now();
  shownColor = "";
  shownList = "";
  for (const key in screens) {
    screens[key].hidden = key !== name;
  }
  document.body.className = "";
  window.scrollTo(0, 0);
}

function beep(frequency, seconds, type = "square") {
  if (!audio) {
    return;
  }
  const oscillator = audio.createOscillator();
  const gain = audio.createGain();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, audio.currentTime);
  gain.gain.setValueAtTime(0.25, audio.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + seconds);
  oscillator.connect(gain).connect(audio.destination);
  oscillator.start();
  oscillator.stop(audio.currentTime + seconds);
}

async function keepAwake() {
  try {
    await navigator.wakeLock.request("screen");
  } catch {
    // 使えないスマホもある
  }
}

// ---- 動きセンサー ----

// 重力を除いた揺れの強さ
function powerOf(event) {
  const a = event.acceleration;
  if (a && a.x !== null) {
    return Math.hypot(a.x, a.y, a.z);
  }
  const g = event.accelerationIncludingGravity;
  if (!g || g.x === null) {
    return null;
  }
  if (!gravity) {
    gravity = { x: g.x, y: g.y, z: g.z };
  }
  for (const axis of ["x", "y", "z"]) {
    gravity[axis] = gravity[axis] * 0.9 + g[axis] * 0.1;
  }
  return Math.hypot(g.x - gravity.x, g.y - gravity.y, g.z - gravity.z);
}

function onMotion(event) {
  const power = powerOf(event);
  if (power === null) {
    return;
  }
  sensorSeen = true;
  meter = Math.max(meter, power);
  if (current === "play") {
    const r = event.rotationRate;
    const turn = r ? Math.hypot(r.alpha || 0, r.beta || 0, r.gamma || 0) : 0;
    report(judge.motion(gameTime(), power, turn));
  }
}

// iPhoneは、ボタンを押したときに許可をもらう必要がある
async function allowSensor() {
  const AudioClass = window.AudioContext || window.webkitAudioContext;
  if (AudioClass && !audio) {
    audio = new AudioClass();
  }
  audio?.resume();
  if (typeof DeviceMotionEvent !== "undefined" && DeviceMotionEvent.requestPermission) {
    let answer = "denied";
    try {
      answer = await DeviceMotionEvent.requestPermission();
    } catch {
      // 許可の画面を出せないブラウザ
    }
    if (answer !== "granted") {
      showScreen("start");
      $("start-error").textContent = "動きの許可が必要です。SafariかChromeで開き直して「許可」を押してね";
      return false;
    }
  }
  $("start-error").textContent = "";
  window.addEventListener("devicemotion", onMotion);
  return true;
}

// ---- 部屋の入退室 ----

async function enterRoom(code) {
  if (room || !(await allowSensor()) || room) {
    return;
  }
  const id = Math.random().toString(36).slice(2, 12);
  room = new Room(id, (message) => channel?.send(message));
  if (code) {
    channel = new Channel(code, (message) => room?.receive(message));
    heartbeat = setInterval(() => room.send(), 1000);
  }
  $("room-label").textContent = code ? "部屋の番号" : "ひとりで";
  $("room-code").textContent = code || "練習";
  keepAwake();
  showScreen("lobby");
}

function leaveRoom() {
  if (channel) {
    room.leave();
    const old = channel;
    setTimeout(() => old.close(), 300); // 退室の知らせを送り終えてから切る
  }
  clearInterval(heartbeat);
  channel = null;
  room = null;
  showScreen("start");
}

function makeIcon(index, me, dim) {
  const item = document.createElement("li");
  item.textContent = ICONS[index];
  if (me) {
    const label = document.createElement("small");
    label.textContent = "あなた";
    item.append(label);
  }
  item.classList.toggle("is-dim", dim);
  return item;
}

function drawLobby() {
  if (!room.waiting) {
    $("my-icon").textContent = ICONS[room.icon];
    showScreen("count");
    return;
  }
  const members = room.members();
  const busy = room.busy();
  const connected = !channel || channel.ready;
  const list = JSON.stringify([room.icon, members.map((p) => [p.icon, p.waiting])]);
  if (list !== shownList) {
    shownList = list;
    $("members").replaceChildren(
      makeIcon(room.icon, true, false),
      ...members.map((p) => makeIcon(p.icon, false, !p.waiting)),
    );
  }
  const notReady = members.filter((p) => !p.waiting).length;
  let text = `${members.length + 1}人います`;
  if (!channel) {
    text = "本番と同じルールです";
  } else if (!connected) {
    text = Date.now() - shownAt > 8000 ? "つながりません。電波を確かめてね" : "つないでいます…";
  } else if (busy) {
    text = "ゲーム中。終わるまで待ってね";
  } else if (notReady) {
    text = `あと${notReady}人が結果を見ています`;
  }
  $("member-count").textContent = text;
  $("go-button").disabled = !connected || busy || Date.now() - shownAt < LOCK_MS;
  document.querySelector(`input[name=level][value=${room.level}]`).checked = true;

  const { shake } = LEVELS[room.level];
  meter *= 0.92;
  $("meter-bar").style.width = `${Math.min(100, (meter / METER_MAX) * 100)}%`;
  $("meter-line").style.left = `${(shake / METER_MAX) * 100}%`;
  if (!sensorSeen && Date.now() - shownAt > 2000) {
    $("practice-text").textContent = "動きを感じ取れません。SafariかChromeで開き直してね";
  } else {
    $("practice-text").textContent = meter > shake ? "OK！その強さで振り続ける" : "線を超えるまで振ってみて";
  }
}

// ---- ゲーム ----

function drawCount() {
  const left = -gameTime();
  if (left <= 0) {
    judge = new Judge(makeSchedule(room.round.id), room.round.level);
    judge.lastTick = Math.max(0, gameTime());
    noticeUntil = 0;
    $("notice").textContent = "";
    showScreen("play");
    return;
  }
  const seconds = String(Math.ceil(left / 1000));
  if ($("countdown").textContent !== seconds) {
    $("countdown").textContent = seconds;
    beep(660, 0.12);
  }
}

function report(reason) {
  if (!reason) {
    return;
  }
  $("notice").textContent = REASONS[reason];
  noticeUntil = Date.now() + NOTICE_MS;
  beep(110, 0.5, "sawtooth");
  navigator.vibrate?.(200);
  if (judge.outAt !== null) {
    finishGame();
  }
}

function drawPlay() {
  const t = gameTime();
  report(judge.tick(t));
  if (current !== "play") {
    return;
  }
  if (t >= GAME_MS || room.isLastOne()) {
    finishGame();
    return;
  }
  const { color, feint } = judge.segment;
  if (!judge.isShown) {
    judge.shown(t);
  }
  if (color !== shownColor) {
    shownColor = color;
    document.body.className = `is-${color}`;
    beep(color === "green" ? 880 : 330, 0.2);
  }
  const isFeint = feint !== null && t >= feint && t < feint + FEINT_MS;
  let order = color === "green" ? "振れ！" : "止まれ";
  if (isFeint) {
    order = color === "green" ? "止ま…るな！" : "振…るな！";
  }
  $("order").textContent = order;
  $("order").classList.toggle("is-feint", isFeint);
  $("lives").textContent = "❤️".repeat(judge.lives) + "🖤".repeat(LIVES - judge.lives);
  $("time-left").textContent = `あと${Math.ceil((GAME_MS - t) / 1000)}秒`;
  if (Date.now() > noticeUntil) {
    $("notice").textContent = "";
  }
}

function finishGame() {
  const out = judge.outAt !== null;
  room.finish({ t: Math.round(out ? judge.outAt : gameTime()), lives: judge.lives, wobble: judge.wobble });
  $("result-title").textContent = out ? "脱落！" : "生き残り！";
  showScreen("result");
  document.body.className = out ? "is-out" : "is-clear";
  if (!out) {
    beep(1046, 0.5, "triangle");
  }
}

function resultText(score) {
  if (!score.done) {
    return score.left ? "退室" : "プレイ中…";
  }
  if (score.done.lives > 0) {
    return `${"❤️".repeat(Math.min(LIVES, score.done.lives))} ブレ${score.done.wobble}`;
  }
  return `${(score.done.t / 1000).toFixed(1)}秒`;
}

function drawResult() {
  $("again-button").disabled = Date.now() - shownAt < LOCK_MS;
  const ranking = room.ranking();
  const list = JSON.stringify(ranking);
  if (list === shownList) {
    return;
  }
  shownList = list;
  const finished = ranking.every((s) => s.done || s.left);
  const played = ranking.filter((s) => s.done);
  const loser = finished && played.length > 1 ? played.at(-1) : null;
  $("ranking").replaceChildren(
    ...ranking.map((score) => {
      const row = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = `${ICONS[score.icon]}${score.me ? " あなた" : ""}`;
      const value = document.createElement("span");
      value.textContent = `${resultText(score)}${score === loser ? " 負け" : ""}`;
      row.append(name, value);
      row.classList.toggle("is-loser", score === loser);
      return row;
    }),
  );
  if (loser) {
    $("result-hint").textContent = `${ICONS[loser.icon]} の負け！`;
  } else {
    $("result-hint").textContent = finished ? "" : "全員が終わるのを待っています";
  }
}

const draw = { lobby: drawLobby, count: drawCount, play: drawPlay, result: drawResult };

function loop() {
  draw[current]?.();
  requestAnimationFrame(loop);
}

// ---- ボタン ----

// 文字入力欄を使うと、iPhoneで振ったときに「取り消す」の画面が出るので、数字ボタンを自前で作る
function drawCode() {
  $("code-digits").textContent = typed.padEnd(4, "–");
  $("enter-button").disabled = typed.length < 4;
}

for (const key of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "消す"]) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = key;
  if (key === "") {
    button.style.visibility = "hidden";
  }
  button.addEventListener("click", () => {
    typed = key === "消す" ? typed.slice(0, -1) : (typed + key).slice(0, 4);
    drawCode();
  });
  $("keypad").append(button);
}

$("create-button").addEventListener("click", () => {
  enterRoom(String(1000 + Math.floor(Math.random() * 9000)));
});
$("code-button").addEventListener("click", () => {
  typed = "";
  drawCode();
  showScreen("code");
});
$("code-back").addEventListener("click", () => showScreen("start"));
$("enter-button").addEventListener("click", () => enterRoom(typed));
$("solo-button").addEventListener("click", () => enterRoom(null));
$("go-button").addEventListener("click", () => room.start());
$("leave-button").addEventListener("click", leaveRoom);
$("exit-button").addEventListener("click", leaveRoom);
$("again-button").addEventListener("click", () => {
  room.backToLobby();
  showScreen("lobby");
});
for (const input of document.querySelectorAll("input[name=level]")) {
  input.addEventListener("change", () => room.setLevel(input.value));
}

let quitTimer = 0;
$("quit-button").addEventListener("pointerdown", () => {
  quitTimer = setTimeout(() => {
    if (current === "play") {
      judge.quit(gameTime());
      finishGame();
    }
  }, 1000);
});
for (const type of ["pointerup", "pointerleave", "pointercancel"]) {
  $("quit-button").addEventListener(type, () => clearTimeout(quitTimer));
}
$("quit-button").addEventListener("contextmenu", (event) => event.preventDefault());

window.addEventListener("pagehide", () => {
  if (channel) {
    room.leave();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && room) {
    keepAwake();
  }
});

loop();
