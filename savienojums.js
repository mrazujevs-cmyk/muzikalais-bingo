// Savienojums starp vadītāja datoru un telefoniem.
// Ziņas iet caur bezmaksas publisku MQTT serveri (bez konta), tāpēc strādā
// jebkurā tīklā: WiFi, mobilajā internetā, iPhone un Android.
// Fails atdarina to PeerJS daļu, ko izmanto spēle (new Peer, connect, send, ...).
(function () {
  const SERVERI = [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt"
  ];
  const BASE = "muzbingo-lv/v1/";
  const rid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
  function serveris() {
    if (window.BINGO_BROKER_URL) return window.BINGO_BROKER_URL;
    const q = new URLSearchParams(location.search).get("s");
    const n = q != null ? +q : (+window.BINGO_SERVERIS || 0);
    return SERVERI[n] || SERVERI[0];
  }

  class Emitter {
    constructor() { this._h = {}; }
    on(e, f) { (this._h[e] = this._h[e] || []).push(f); return this; }
    emit(e, ...a) { (this._h[e] || []).slice().forEach(f => { try { f(...a); } catch (x) { console.error(x); } }); }
  }

  class Conn extends Emitter {
    constructor(peer, remote, out) {
      super(); this.peer = peer; this.peerId = remote; this.out = out;
      this.open = false; this._closed = false; this.last = Date.now();
    }
    send(d) { if (this.open) this.peer._pub(this.out, { from: this.peer.id, d }); }
    close() {
      if (this._closed) return;
      if (this.open) this.peer._pub(this.out, { from: this.peer.id, c: "close" });
      this._end();
    }
    _end() {
      if (this._closed) return;
      this._closed = true; this.open = false;
      this.peer._drop(this);
      this.emit("close");
    }
  }

  class Peer extends Emitter {
    constructor(id, opts) {
      super();
      if (id && typeof id === "object") { opts = id; id = null; }
      this.isHost = !!id;
      this.id = id || "p-" + rid();
      this.destroyed = false; this.disconnected = true; this.open = false;
      this.conns = new Map(); this._alive = {};
      if (typeof mqtt === "undefined" || !window.WebSocket) {
        setTimeout(() => this.emit("error", { type: "browser-incompatible" })); return;
      }
      const will = this.isHost ? { topic: BASE + this.id + "/alive", payload: "", retain: true, qos: 1 } : undefined;
      const cl = this.cl = mqtt.connect(serveris(), {
        clientId: "mb-" + rid(), clean: true, keepalive: 20,
        reconnectPeriod: 3000, connectTimeout: 10000, will
      });
      cl.on("connect", () => {
        if (this.destroyed) return;
        const inbox = this.isHost ? BASE + this.id + "/h" : BASE + "p/" + this.id;
        cl.subscribe(inbox, { qos: 1 }, err => {
          if (this.destroyed) return;
          if (err) { this.emit("error", { type: "server-error" }); return; }
          this.disconnected = false;
          if (this.isHost) cl.publish(BASE + this.id + "/alive", "1", { retain: true, qos: 1 });
          const first = !this.open; this.open = true;
          if (first || this.isHost) this.emit("open", this.id);
        });
      });
      cl.on("message", (t, buf) => this._msg(t, buf));
      cl.on("offline", () => {
        if (this.destroyed || this.disconnected) return;
        this.disconnected = true; this.emit("disconnected");
      });
      cl.on("error", e => console.warn("MQTT:", e && e.message));
      this._tick = setInterval(() => this._check(), 5000);
    }

    _pub(topic, obj) {
      if (!this.cl || this.destroyed) return;
      try { this.cl.publish(topic, JSON.stringify(obj), { qos: 1 }); } catch (e) {}
    }
    _drop(c) { if (this.conns.get(c.peerId) === c) this.conns.delete(c.peerId); }

    _msg(topic, buf) {
      if (this.destroyed) return;
      if (topic.endsWith("/alive")) { this._alive[topic] = buf.toString() === "1"; return; }
      let m; try { m = JSON.parse(buf.toString()); } catch (e) { return; }
      if (!m || typeof m !== "object") return;
      if (this.isHost) {
        const from = String(m.from || ""); if (!from.startsWith("p-")) return;
        const out = BASE + "p/" + from;
        let c = this.conns.get(from);
        if (m.c === "open") {
          if (c) c._end();
          c = new Conn(this, from, out); c.open = true;
          this.conns.set(from, c);
          this.emit("connection", c);
          this._pub(out, { c: "ack" });
          return;
        }
        if (!c) { if (m.c !== "close") this._pub(out, { c: "nack" }); return; }
        c.last = Date.now();
        if (m.c === "ping") this._pub(out, { c: "pong" });
        else if (m.c === "close") c._end();
        else if ("d" in m) c.emit("data", m.d);
      } else {
        // telefons: visas ziņas nāk no vadītāja
        const c = [...this.conns.values()][0];
        if (!c) return;
        c.last = Date.now();
        if (m.c === "ack") { if (!c.open && !c._closed) { c.open = true; clearTimeout(c._wait); c.emit("open"); } }
        else if (m.c === "nack" || m.c === "close") c._end();
        else if (m.c === "pong") {}
        else if ("d" in m && c.open) c.emit("data", m.d);
      }
    }

    _check() {
      const now = Date.now();
      for (const c of [...this.conns.values()]) {
        if (!c.open) continue;
        if (!this.isHost && !this.disconnected) this._pub(c.out, { from: this.id, c: "ping" });
        if (now - c.last > 40000) c._end();
      }
    }

    connect(hostId) {
      const c = new Conn(this, hostId, BASE + hostId + "/h");
      for (const o of [...this.conns.values()]) o._end();
      this.conns.set(hostId, c);
      const aliveTopic = BASE + hostId + "/alive";
      this.cl.subscribe(aliveTopic, { qos: 1 });
      this._pub(c.out, { from: this.id, c: "open" });
      // ja vadītājs neatbild 8 sekundēs
      c._wait = setTimeout(() => {
        if (c.open || c._closed || this.destroyed) return;
        if (this._alive[aliveTopic]) c._end();                         // vadītājs ir, mēģinās vēlreiz
        else { c._closed = true; this._drop(c); this.emit("error", { type: "peer-unavailable" }); }
      }, 8000);
      return c;
    }

    reconnect() { /* MQTT atjauno savienojumu pats */ }

    destroy() {
      if (this.destroyed) return;
      for (const c of [...this.conns.values()]) c.close();
      this.destroyed = true; clearInterval(this._tick);
      if (this.cl) {
        try { if (this.isHost) this.cl.publish(BASE + this.id + "/alive", "", { retain: true, qos: 1 }); } catch (e) {}
        try { this.cl.end(false); } catch (e) {}
      }
    }
  }

  window.Peer = Peer;
})();
