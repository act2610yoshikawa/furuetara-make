"use strict";

// 部屋の通信。登録不要の公開MQTT中継サーバーを2つ同時に使い、片方が止まっても遊べるようにする。
// 送るのは部屋番号・動物マーク・ゲームの状態だけ。

const BROKERS = ["wss://broker.emqx.io:8084/mqtt", "wss://broker.hivemq.com:8884/mqtt"];
const TOPIC = "furuetara-make/v2/";
const PING_MS = 20000;
const RETRY_MS = 2000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function mqttText(text) {
  const bytes = encoder.encode(text);
  return [bytes.length >> 8, bytes.length & 255, ...bytes];
}

function mqttPacket(type, body) {
  const size = [];
  let n = body.length;
  do {
    size.push((n & 127) | (n > 127 ? 128 : 0));
    n >>= 7;
  } while (n > 0);
  return new Uint8Array([type, ...size, ...body]);
}

// 受け取ったバイト列から、そろっている分の [種類, 中身] と残りを返す
function mqttSplit(bytes) {
  const packets = [];
  let at = 0;
  while (at + 2 <= bytes.length) {
    let size = 0;
    let shift = 0;
    let head = at + 1;
    let more = true;
    while (more && head < bytes.length) {
      size |= (bytes[head] & 127) << shift;
      more = bytes[head] > 127;
      shift += 7;
      head += 1;
    }
    if (more || head + size > bytes.length) {
      break;
    }
    packets.push([bytes[at], bytes.subarray(head, head + size)]);
    at = head + size;
  }
  return [packets, bytes.slice(at)];
}

class Channel {
  constructor(code, onMessage) {
    this.topic = TOPIC + code;
    this.onMessage = onMessage;
    this.closed = false;
    this.links = BROKERS.map((url) => ({ url, socket: null, ready: false, ping: 0 }));
    this.links.forEach((link) => this.connect(link));
  }

  get ready() {
    return this.links.some((link) => link.ready);
  }

  connect(link) {
    if (this.closed) {
      return;
    }
    const socket = new WebSocket(link.url, "mqtt");
    let rest = new Uint8Array();
    socket.binaryType = "arraybuffer";
    link.socket = socket;
    socket.onopen = () => {
      const id = "fm" + Math.random().toString(36).slice(2, 14);
      socket.send(mqttPacket(0x10, [...mqttText("MQTT"), 4, 2, 0, 60, ...mqttText(id)]));
    };
    socket.onmessage = (event) => {
      const joined = new Uint8Array(rest.length + event.data.byteLength);
      joined.set(rest);
      joined.set(new Uint8Array(event.data), rest.length);
      const [packets, left] = mqttSplit(joined);
      rest = left;
      for (const [type, body] of packets) {
        this.receive(link, type >> 4, body);
      }
    };
    socket.onclose = () => {
      link.ready = false;
      clearInterval(link.ping);
      setTimeout(() => this.connect(link), RETRY_MS);
    };
  }

  receive(link, type, body) {
    if (type === 2 && body[1] === 0) {
      link.socket.send(mqttPacket(0x82, [0, 1, ...mqttText(this.topic), 0]));
      link.ping = setInterval(() => link.socket.send(mqttPacket(0xc0, [])), PING_MS);
    } else if (type === 9) {
      link.ready = body[2] !== 128;
    } else if (type === 3) {
      const start = 2 + ((body[0] << 8) | body[1]);
      try {
        this.onMessage(JSON.parse(decoder.decode(body.subarray(start))));
      } catch {
        // 読めないものは無視する
      }
    }
  }

  send(message) {
    const packet = mqttPacket(0x30, [...mqttText(this.topic), ...encoder.encode(JSON.stringify(message))]);
    for (const link of this.links) {
      if (link.ready && link.socket.readyState === 1) {
        link.socket.send(packet);
      }
    }
  }

  close() {
    this.closed = true;
    for (const link of this.links) {
      clearInterval(link.ping);
      link.ready = false;
      link.socket.close();
    }
  }
}

if (typeof module !== "undefined") {
  module.exports = { Channel, mqttPacket, mqttSplit, BROKERS };
}
