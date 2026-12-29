"use strict";

const $ = (id) => document.getElementById(id);

const REASONS = {
  moved: "動いた！",
  idle: "サボった！",
  away: "画面を離れた！",
};
const NOTICE_MS = 1000;
const FEINT_MS = 700;
const LOCK_MS = 1000; // 終わった直後の押し間違いを防ぐ時間

const screens = {
  start: $("screen-start"),
  lobby: $("screen-lobby"),
  play: $("screen-play"),
  result: $("screen-result"),
};

let current = "start";
let slot = 0;
let judge = null;
let level = "normal";
let clockOffset = 0;
let sensorSeen = false;
let lobbyStart = 0;
let meter = 0;
let gravity = null;
let noticeUntil = 0;
let shownColor = "";
let audio = null;
let wakeLock = null;

const now = () => Date.now() + clockOffset;
const gameTime = () => now() - slot * SLOT_MS;

function showScreen(name) {
  current = name;
  for (const key in screens) {
    screens[key].hidden = key !== name;
  }
  document.body.className = "";
  shownColor = "";
  window.scrollTo(0, 0);
}

// スマホの時計が2秒以上ずれているときだけ、サーバーの時刻に合わせる
async function checkClock() {
  try {
    const before = Date.now();
    const response = await fetch(`index.html?t=${before}`, { method: "HEAD", cache: "no-store" });
    const after = Date.now();
    const server = Date.parse(response.headers.get("Date"));
    const difference = server + 500 - (before + after) / 2;
    if (after - before < 2000 && Math.abs(difference) > 2000) {
      clockOffset = difference;
    }
  } catch {
    // 圏外ならスマホの時計をそのまま使う
  }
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
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null; // 使えないスマホもある
  }
}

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
    report(judge.motion(gameTime(), power));
  }
}

async function join() {
  $("start-error").textContent = "";
  level = document.querySelector("input[name=level]:checked").value;
  const AudioClass = window.AudioContext || window.webkitAudioContext;
  if (AudioClass && !audio) {
    audio = new AudioClass();
  }
  audio?.resume();

  // iPhoneは、ボタンを押したときに許可をもらう必要がある
  if (typeof DeviceMotionEvent !== "undefined" && DeviceMotionEvent.requestPermission) {
    let answer = "denied";
    try {
      answer = await DeviceMotionEvent.requestPermission();
    } catch {
      // 許可の画面を出せないブラウザ
    }
    if (answer !== "granted") {
      $("start-error").textContent = "動きの許可が必要です。SafariかChromeで開き直して「許可」を押してね";
      return;
    }
  }
  window.removeEventListener("devicemotion", onMotion);
  window.addEventListener("devicemotion", onMotion);
  keepAwake();
  enterLobby(pickSlot(now()));
}

function enterLobby(nextSlot) {
  slot = nextSlot;
  lobbyStart = Date.now();
  $("mark").textContent = markOf(slot);
  showScreen("lobby");
}

function drawLobby() {
  const left = -gameTime();
  if (left <= 0) {
    startGame();
    return;
  }
  const seconds = Math.ceil(left / 1000);
  if ($("countdown").textContent !== String(seconds)) {
    $("countdown").textContent = seconds;
    if (seconds <= 3) {
      beep(660, 0.12);
    }
  }
  // 連打で先送りし続けないよう、待てるのは次の回まで
  $("wait-button").disabled = left < 3000 || slot > pickSlot(now());
  meter *= 0.92;
  $("meter-bar").style.width = `${Math.min(100, (meter / 20) * 100)}%`;
  if (!sensorSeen && Date.now() - lobbyStart > 2000) {
    $("practice-text").textContent = "動きを感じ取れません。SafariかChromeで開き直してね";
  } else if (meter > SHAKE_LEVEL) {
    $("practice-text").textContent = "OK！その強さ";
  } else {
    $("practice-text").textContent = "試しに振ってみて";
  }
}

function startGame() {
  if (!sensorSeen) {
    showScreen("start");
    $("start-error").textContent = "動きを感じ取れません。SafariかChromeで開き直してね";
    return;
  }
  judge = new Judge(makeSchedule(slot), level);
  noticeUntil = 0;
  $("notice").textContent = "";
  showScreen("play");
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
    showResult();
  }
}

function drawPlay() {
  const t = gameTime();
  report(judge.tick(t));
  if (current !== "play") {
    return;
  }
  if (t >= GAME_MS) {
    showResult();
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

function showResult() {
  showScreen("result");
  const out = judge.outAt !== null;
  document.body.className = out ? "is-out" : "is-clear";
  $("result-title").textContent = out ? "脱落！" : "生き残り！";
  $("result-main").textContent = out
    ? `${(judge.outAt / 1000).toFixed(1)}秒`
    : "❤️".repeat(judge.lives);
  $("result-sub").textContent = `ブレ ${judge.wobble}`;
  $("result-hint").textContent = out
    ? "一番早く脱落した人の負け"
    : "全員生き残ったら、ハートが少ない人の負け。同じなら、ブレが大きい人の負け";
  if (!out) {
    beep(1046, 0.5, "triangle");
  }
  $("again-button").disabled = true;
  setTimeout(() => {
    $("again-button").disabled = false;
  }, LOCK_MS);
}

function loop() {
  if (current === "lobby") {
    drawLobby();
  } else if (current === "play") {
    drawPlay();
  }
  requestAnimationFrame(loop);
}

let quitTimer = 0;
$("quit-button").addEventListener("pointerdown", () => {
  quitTimer = setTimeout(() => showScreen("start"), 1000);
});
for (const type of ["pointerup", "pointerleave", "pointercancel"]) {
  $("quit-button").addEventListener(type, () => clearTimeout(quitTimer));
}
$("quit-button").addEventListener("contextmenu", (event) => event.preventDefault());

$("join-button").addEventListener("click", join);
$("again-button").addEventListener("click", join);
$("wait-button").addEventListener("click", () => {
  if (slot <= pickSlot(now())) {
    enterLobby(slot + 1);
  }
});
$("home-button").addEventListener("click", () => showScreen("start"));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && current !== "start") {
    keepAwake();
  }
});

checkClock();
loop();
