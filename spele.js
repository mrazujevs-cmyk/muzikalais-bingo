// Muzikālais bingo – spēlētāja lapa telefonam.
// Savienojas ar vadītāja datoru (savienojums.js). Šeit nav dziesmu saraksta:
// kartiņu atsūta vadītāja dators.
(function () {
const PREFIX = "muzbingo-lv-";
const $ = id => document.getElementById(id);
const qs = new URLSearchParams(location.search);
const TEST = qs.has("test");                    // izmēģinājums uz datora: katra cilne = cits spēlētājs
const store = TEST ? sessionStorage : localStorage;

let pin = (qs.get("pin") || "").replace(/\D/g, "");
let me = null;          // { token, name, marks, gen, card }
let S = null;           // pēdējais stāvoklis no vadītāja
let peer = null, conn = null, retryT = null, openT = null;
const pend = new Set();   // pieskārieni, kas vēl gaida vadītāja atbildi
let everJoined = false, stopped = false, peekCard = 0, changing = false;

const key = () => "obingo-tel-" + pin;
const loadMe = () => { try { return JSON.parse(store.getItem(key())); } catch (e) { return null; } };
const saveMe = () => { try { store.setItem(key(), JSON.stringify(me)); } catch (e) {} };
const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, "0")).join("");

function show(id) {
  document.querySelectorAll(".scr").forEach(s => s.classList.toggle("on", s.id === id));
  $("top").hidden = id === "sJoin";
  window.scrollTo(0, 0);
}
function status(kind, text) { $("dot").className = "dot " + kind; $("stat").textContent = text; }
function overlay(big, small, btn, cb, pat, gold) {
  $("oPat").innerHTML = pat || "";
  $("oBig").textContent = big; $("oSmall").textContent = small || "";
  $("oSmall").className = gold ? "small need" : "small";
  $("oBtn").textContent = btn || "Labi";
  $("oBtn").onclick = () => { $("over").classList.remove("on"); cb && cb(); };
  $("over").classList.add("on");
}

// ---------- savienojums ----------
function send(m) { try { if (conn && conn.open) conn.send(m); } catch (e) {} }
function lost(why) {
  if (stopped) return;
  if (conn && conn.open) return;
  clearTimeout(retryT);
  if (!everJoined && why === "nohost") {
    // nepareizs PIN vai vadītāja dators vēl nav gatavs
    cleanup();
    show("sJoin"); $("join").disabled = false;
    $("jerr").textContent = "Spēle ar šo PIN nav atrasta. Pārbaudi PIN un vai vadītāja dators ir ieslēgts.";
    return;
  }
  status("wait", "Nav savienojuma, mēģinu vēlreiz…");
  retryT = setTimeout(connect, 3000);
}
function cleanup() {
  clearTimeout(openT); clearTimeout(retryT);
  const c = conn, p = peer; conn = null; peer = null;
  if (c) { try { c.close(); } catch (e) {} }
  if (p) { try { p.destroy(); } catch (e) {} }
}
function connect() {
  cleanup();
  status("wait", "Savienojas…");
  const p = peer = new Peer({ debug: 1 });
  p.on("open", () => {
    if (p !== peer) return;
    const c = conn = p.connect(PREFIX + pin, { serialization: "json", reliable: true });
    c.on("open", () => {
      if (c !== conn) return;
      clearTimeout(openT);
      status("ok", "Savienots");
      send({ t: "hello", token: me.token, name: me.name });
    });
    c.on("data", onData);
    c.on("close", () => { if (c === conn) lost(); });
    c.on("error", () => { if (c === conn) lost(); });
  });
  p.on("error", e => {
    if (p !== peer) return;
    if (e.type === "peer-unavailable") lost("nohost");
    else if (e.type === "browser-incompatible") { stopped = true; status("bad", "Šis pārlūks neder. Atver ar Chrome vai Safari."); }
    else if (e.type === "server-error") lost();
    else lost();
  });
  // ja 15 sekundēs nesavienojas, mēģina no jauna
  clearTimeout(openT);
  openT = setTimeout(() => { if (!(conn && conn.open)) lost(); }, 15000);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !me || stopped) return;
  if (!(conn && conn.open)) connect();
  keepAwake();
});

// ekrāns neaizmieg spēles laikā (ja telefons to atbalsta)
let lock = null;
async function keepAwake() {
  try { if ("wakeLock" in navigator && !lock && document.visibilityState === "visible") { lock = await navigator.wakeLock.request("screen"); lock.addEventListener("release", () => lock = null); } } catch (e) {}
}

// ---------- ziņas no vadītāja ----------
function onData(d) {
  if (!d || typeof d !== "object") return;
  if (d.t === "state") {
    everJoined = true; S = d;
    $("who").textContent = d.name;
    me.marks = d.marks.slice(); me.good = (d.good || []).slice(); pend.clear();
    me.gen = d.gen; me.card = d.card; me.name = d.name;
    saveMe(); render();
    // jaunas kārtas paziņojums: kas jāsavāc
    const key = d.gen + ":" + d.round.nr;
    if (d.phase === "game" && d.card && !d.over && !d.roundWon && me.shown !== key) {
      me.shown = key; saveMe();
      overlay(d.round.nosaukums, d.round.need, "Skaidrs!", null, patternSvg(d.round.shema), true);
    }
  } else if (d.t === "winner") {
    overlay("🏆 " + d.name + " uzvarēja!", d.round + (d.over ? ". Spēle beigusies – paldies!" : ". Drīz sāksies nākamā kārta."), "Labi");
  } else if (d.t === "peek") {
    if (d.card !== peekCard) return;
    $("peekNr").textContent = "Nr. " + d.card;
    fillGrid($("peekGrid"), d.cells, []);
    $("take").disabled = !d.free;
    $("take").textContent = d.free ? "Ņemt šo" : "Jau aizņemta";
    show("sPeek");
  } else if (d.t === "err") {
    if (!everJoined) { $("jerr").textContent = d.msg; show("sJoin"); $("join").disabled = false; }
    else { $("perr").textContent = d.msg; }
  } else if (d.t === "verdict") {
    if (d.ok) { overlay("🎉 BINGO!", "Tu uzvarēji – " + d.round + "! Apsveicam!", "Super!"); confetti(); vibrate([80, 60, 80, 60, 200]); }
    else overlay("Vēl ne…", (d.info || "") + ". Spēlē tālāk!", "Labi");
    if (S) { S.claim = null; render(); }
  } else if (d.t === "removed") {
    stopped = true; cleanup();
    try { store.removeItem(key()); } catch (e) {}
    overlay("Tu esi noņemts no spēles", "Vari pievienoties vēlreiz.", "Pievienoties vēlreiz", () => location.reload());
  }
}

// ---------- attēlošana ----------
function patternSvg(sh) {
  let g = "";
  sh.forEach((row, r) => [...row].forEach((ch, c) => {
    g += `<rect x="${c * 10 + 1}" y="${r * 10 + 1}" width="8" height="8" rx="1.6" fill="${ch === "x" ? "#ff3d7f" : "#ffffff26"}"/>`;
  }));
  return `<svg viewBox="0 0 41 41">${g}</svg>`;
}
function fillGrid(el, cells, marks, good) {
  good = good || [];
  el.innerHTML = "";
  cells.forEach((c, i) => {
    const d = document.createElement("div");
    d.className = "cell" + (good[i] ? " good" : marks[i] ? " on" : pend.has(i) ? " pend" : ""); d.dataset.i = i;
    const t = document.createElement("div"); t.className = "t"; t.textContent = c.t;
    const a = document.createElement("div"); a.className = "a"; a.textContent = c.a;
    d.append(t, a); el.appendChild(d);
  });
}
function render() {
  if (!S) return;
  const needPick = S.mode === "pick" && (!S.card || (changing && S.phase === "lobby"));
  $("keep").hidden = !S.card;
  if (needPick) {
    const nums = $("nums"); nums.innerHTML = "";
    (S.free || []).forEach(n => {
      const b = document.createElement("button"); b.textContent = n;
      b.onclick = () => { peekCard = n; $("perr").textContent = ""; send({ t: "peek", card: n }); };
      nums.appendChild(b);
    });
    if (!(S.free || []).length) nums.innerHTML = `<div class="hint">Brīvu kartiņu vairs nav. Pasaki vadītājam!</div>`;
    if (!$("sPeek").classList.contains("on")) show("sPick");
    return;
  }
  changing = false;
  if (!S.card) {
    $("round").innerHTML = ""; $("grid").innerHTML = "";
    msg("Brīvu kartiņu vairs nav. Pasaki vadītājam!");
    $("bingo").hidden = true; $("change").hidden = true;
    show("sGame"); return;
  }
  // kārta un kartiņas numurs
  $("round").innerHTML = patternSvg(S.round.shema);
  const rn = document.createElement("span"); rn.textContent = S.round.nosaukums;
  const nr = document.createElement("span"); nr.className = "nr"; nr.textContent = "Nr. " + S.card;
  $("round").append(rn, nr);
  fillGrid($("grid"), S.cells, me.marks, me.good);
  const game = S.phase === "game" && !S.over && !S.roundWon;
  $("grid").classList.toggle("locked", !game);
  $("change").hidden = !(S.mode === "pick" && !game);
  $("bingo").hidden = !game;
  const pending = S.claim === "pending";
  $("bingo").disabled = pending;
  $("bingo").classList.toggle("wait", pending);
  $("bingo").textContent = pending ? "Gaidām vadītāja lēmumu…" : "BINGO!";
  if (S.over) msg("Spēle beigusies – paldies! 🎶");
  else if (S.roundWon) msg("🏆 Kārtu uzvarēja " + S.roundWon + ". Gaidām nākamo kārtu…");
  else if (!game) msg("Gaidām, kad vadītājs sāks spēli 🎶");
  else msg((S.wins ? "🏆".repeat(Math.min(S.wins, 5)) + "  " : "") + "Pieskaries dziesmai, kad tā skan! Zaļš = pareizi, sarkans = nav šī dziesma");
  show("sGame");
}
function msg(t) { $("gmsg").hidden = !t; $("gmsg").textContent = t; }

// ---------- darbības ----------
$("grid").addEventListener("click", e => {
  const c = e.target.closest(".cell");
  if (!c || !S || S.phase !== "game" || S.over || S.roundWon) return;
  const i = +c.dataset.i;
  if (me.marks[i] || pend.has(i)) return;          // atzīmētu lauciņu mainīt nevar
  if (!(conn && conn.open)) { overlay("Nav savienojuma", "Pagaidi mirkli, kamēr savienojums atjaunojas, un pieskaries vēlreiz.", "Labi"); return; }
  pend.add(i); c.classList.add("pend");
  vibrate(15);
  send({ t: "tap", i });
});
$("bingo").onclick = () => {
  if (!S || S.phase !== "game" || S.over || S.roundWon || S.claim === "pending") return;
  if (!(conn && conn.open)) { overlay("Nav savienojuma", "Pagaidi mirkli, kamēr savienojums atjaunojas, un spied vēlreiz.", "Labi"); return; }
  send({ t: "bingo" });
  $("bingo").disabled = true; $("bingo").classList.add("wait"); $("bingo").textContent = "Gaidām vadītāja lēmumu…";
  vibrate(60);
};
$("back").onclick = () => { peekCard = 0; show("sPick"); render(); };
$("take").onclick = () => { if (peekCard) send({ t: "pick", card: peekCard }); peekCard = 0; changing = false; show("sPick"); };
$("change").onclick = () => { changing = true; render(); };
$("keep").onclick = () => { changing = false; render(); };

function vibrate(p) { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} }
function confetti() {
  const em = ["🎉", "🎶", "⭐", "🎵", "✨", "💃"];
  for (let i = 0; i < 40; i++) {
    const s = document.createElement("div"); s.className = "conf";
    s.textContent = em[i % em.length];
    s.style.left = Math.random() * 100 + "vw";
    s.style.animationDuration = 2 + Math.random() * 2.5 + "s";
    s.style.animationDelay = Math.random() * 0.8 + "s";
    document.body.appendChild(s); setTimeout(() => s.remove(), 6000);
  }
}

// ---------- pievienošanās ----------
function start() {
  pin = $("pin").value.replace(/\D/g, "");
  const name = $("name").value.replace(/\s+/g, " ").trim().slice(0, 24);
  $("jerr").textContent = "";
  if (pin.length !== 6) { $("jerr").textContent = "PIN ir 6 cipari."; return; }
  if (!name) { $("jerr").textContent = "Ieraksti savu vārdu."; return; }
  if (typeof Peer === "undefined") { $("jerr").textContent = "Neizdevās ielādēt lapu līdz galam. Atsvaidzini lapu."; return; }
  const old = loadMe();
  me = old && old.token ? old : { token: newToken(), marks: new Array(16).fill(false), gen: 0, card: 0 };
  me.name = name; saveMe();
  try { localStorage.setItem("obingo-tel-vards", name); } catch (e) {}
  $("join").disabled = true;
  stopped = false; everJoined = false;
  show("sGame"); msg("Savienojas ar vadītāja datoru…");
  $("round").innerHTML = ""; $("grid").innerHTML = ""; $("bingo").hidden = true; $("change").hidden = true;
  keepAwake();
  connect();
}
$("join").onclick = start;
$("name").addEventListener("keydown", e => { if (e.key === "Enter") start(); });
$("pin").addEventListener("keydown", e => { if (e.key === "Enter") $("name").focus(); });

if (pin) $("pin").value = pin.slice(0, 3) + " " + pin.slice(3);
try { $("name").value = (pin && loadMe() && loadMe().name) || (!TEST && localStorage.getItem("obingo-tel-vards")) || ""; } catch (e) {}
// ja šis telefons jau ir šajā spēlē (piem. pēc lapas pārlādes), pievienojas uzreiz
if (pin && loadMe() && loadMe().token && $("name").value) start();
else if (pin) $("name").focus();
})();
