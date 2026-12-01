"use strict";

// ---------------------------------------------------------------------------
// État
// ---------------------------------------------------------------------------
const state = {
  points: [],      // { idx, lon, lat, props }
  results: [],     // par point : { status, candidates, choice, error, facingFallback }
  detectedMode: null, // convention d'angle déduite du fichier ("facing" | "opposite" | null)
  fileName: "",
  done: new Set(), // clés des points marqués « traité » (mémorisées par fichier)
  abort: null,
};

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Géométrie
// ---------------------------------------------------------------------------
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

function distanceM(lon1, lat1, lon2, lat2) {
  const R = 6371008.8;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Cap (0 = nord, 90 = est) pour aller de (lon1, lat1) vers (lon2, lat2)
function bearing(lon1, lat1, lon2, lat2) {
  const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
  const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

const angleDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

// ---------------------------------------------------------------------------
// Lecture du GeoJSON
// ---------------------------------------------------------------------------
function parseGeoJSON(text) {
  const data = JSON.parse(text);
  const features = data.type === "FeatureCollection" ? data.features
    : data.type === "Feature" ? [data] : [];
  const points = [];
  let skipped = 0;
  features.forEach((f, i) => {
    const g = f && f.geometry;
    const coordsList = !g ? [] : g.type === "Point" ? [g.coordinates]
      : g.type === "MultiPoint" ? g.coordinates : null;
    if (!coordsList) { skipped++; return; }
    coordsList.forEach((c) => {
      const [lon, lat] = c.map(Number);
      if (!isFinite(lon) || !isFinite(lat)) { skipped++; return; }
      points.push({ idx: points.length + 1, featureIndex: i, lon, lat, props: f.properties || {} });
    });
  });
  return { points, skipped };
}

function fillFieldSelects(points) {
  const keys = new Set();
  points.slice(0, 200).forEach((p) => Object.keys(p.props).forEach((k) => keys.add(k)));
  const fill = (sel, preferred) => {
    const keep = sel.options[0];
    sel.innerHTML = "";
    sel.appendChild(keep);
    [...keys].forEach((k) => {
      const o = document.createElement("option");
      o.value = o.textContent = k;
      sel.appendChild(o);
    });
    const hit = preferred.find((k) => keys.has(k));
    sel.value = hit || "";
  };
  fill($("labelField"), ["id_support", "id", "name", "nom"]);
  fill($("angleField"), ["angles_nord_panneaux", "angle", "orientation", "direction"]);
}

function labelOf(p) {
  const f = $("labelField").value;
  const v = f ? p.props[f] : null;
  return v === undefined || v === null || v === "" ? `Point ${p.idx}` : String(v);
}

// Première valeur numérique du champ d'orientation (« 202, 202 » -> 202)
function facingOf(p) {
  const f = $("angleField").value;
  if (!f) return null;
  let v = p.props[f];
  if (Array.isArray(v)) v = v[0];
  if (v === undefined || v === null) return null;
  const m = String(v).match(/-?\d+(\.\d+)?/);
  return m ? ((Number(m[0]) % 360) + 360) % 360 : null;
}

// Déduit le sens de l'angle à partir du fichier : un panonceau sur un feu fait face
// aux véhicules qui arrivent, donc sa face regarde à l'opposé du carrefour.
// On compare l'angle de chaque point au cap vers le centre des points voisins (< 50 m) :
// angle ≈ cap vers le carrefour  -> l'angle est le sens de circulation ("opposite") ;
// angle ≈ cap opposé             -> l'angle est la direction de la face ("facing").
function detectConvention(points) {
  const sample = points.filter((p) => facingOf(p) !== null).slice(0, 3000);
  let toward = 0, away = 0;
  sample.forEach((p) => {
    let n = 0, sLon = 0, sLat = 0;
    sample.forEach((q) => {
      if (q !== p && distanceM(p.lon, p.lat, q.lon, q.lat) < 50) { n++; sLon += q.lon; sLat += q.lat; }
    });
    if (n < 2) return;
    const cLon = sLon / n, cLat = sLat / n;
    if (distanceM(p.lon, p.lat, cLon, cLat) < 5) return;
    const d = angleDiff(facingOf(p), bearing(p.lon, p.lat, cLon, cLat));
    if (d <= 60) toward++;
    else if (d >= 120) away++;
  });
  const n = toward + away;
  if (n < 10) return { mode: null, n };
  if (toward / n >= 0.7) return { mode: "opposite", n, ratio: toward / n };
  if (away / n >= 0.7) return { mode: "facing", n, ratio: away / n };
  return { mode: null, n };
}

function refreshConvention() {
  const det = state.points.length && $("angleField").value ? detectConvention(state.points) : { mode: null, n: 0 };
  state.detectedMode = det.mode;
  $("angleHint").textContent = !state.points.length || !$("angleField").value ? ""
    : det.mode === "opposite" ? `Détecté : sens de circulation (${Math.round(det.ratio * 100)} % de ${det.n} points)`
    : det.mode === "facing" ? `Détecté : direction de la face (${Math.round(det.ratio * 100)} % de ${det.n} points)`
    : "Sens non déterminé : orientation ignorée en mode automatique";
}

function angleMode() {
  const m = $("angleMode").value;
  return m === "auto" ? (state.detectedMode || "off") : m;
}

// ---------------------------------------------------------------------------
// API Panoramax
// ---------------------------------------------------------------------------
function searchUrl(p, withSort) {
  const base = $("endpoint").value.replace(/\/+$/, "");
  const dMin = Math.max(0, Math.round(Number($("distMin").value) || 0));
  const dMax = Math.max(dMin + 1, Math.round(Number($("distMax").value) || 20));
  const fov = Math.min(180, Math.max(2, Math.round(Number($("fov").value) || 30)));
  const params = new URLSearchParams({
    place_position: `${p.lon.toFixed(7)},${p.lat.toFixed(7)}`,
    place_distance: `${dMin}-${dMax}`,
    place_fov_tolerance: String(fov),
    limit: "100",
  });
  const minDate = $("minDate").value;
  if (minDate) params.set("datetime", `${minDate}T00:00:00Z/..`);
  if (withSort) params.set("sortby", "-ts");
  return `${base}/search?${params}`;
}

async function fetchJSON(url, signal) {
  const r = await fetch(url, { signal, headers: { Accept: "application/geo+json, application/json" } });
  if (!r.ok) {
    const err = new Error(`HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

let sortSupported = true;

async function searchPoint(p, signal) {
  let data;
  try {
    data = await fetchJSON(searchUrl(p, sortSupported), signal);
  } catch (e) {
    // Si l'instance refuse le tri, on réessaie sans (tri fait côté client)
    if (sortSupported && e.status >= 400 && e.status < 500) {
      sortSupported = false;
      data = await fetchJSON(searchUrl(p, false), signal);
    } else throw e;
  }

  const mode = angleMode();
  const facing = mode === "off" ? null : facingOf(p);
  const faceDir = facing === null ? null : mode === "opposite" ? (facing + 180) % 360 : facing;
  const faceMax = Math.min(90, Math.max(5, Number($("faceMax").value) || 45));
  const tagPattern = $("priorityTag").value.trim().toLowerCase();

  const candidates = (data.features || []).map((f) => {
    const [clon, clat] = f.geometry.coordinates;
    const props = f.properties || {};
    const camToPoint = bearing(clon, clat, p.lon, p.lat);
    const pointToCam = (camToPoint + 180) % 360;
    // Écart entre l'axe de la face et la direction panneau -> photo (0 = pile en face)
    const faceOffset = faceDir === null ? null : angleDiff(pointToCam, faceDir);
    return {
      id: f.id,
      collection: f.collection,
      datetime: props.datetime || null,
      thumb: f.assets?.thumb?.href || f.assets?.sd?.href || props["geovisio:thumbnail"] || null,
      // Image équirectangulaire complète (360°), utilisée pour recadrer la miniature
      pano: f.assets?.sd?.href ||
        Object.values(f.assets || {}).find((a) => a?.roles?.includes("visual"))?.href || null,
      azimuth: props["view:azimuth"],
      fov: props["pers:interior_orientation"]?.field_of_view,
      distance: distanceM(clon, clat, p.lon, p.lat),
      camToPoint,
      faceOffset,
      inFront: faceOffset === null ? true : faceOffset <= faceMax,
      tagged: tagPattern !== "" && hasTag(props, tagPattern),
    };
  });

  // Les vues portant le tag prioritaire passent devant, en gardant l'ordre ci-dessous
  const taggedFirst = (list) => [...list.filter((c) => c.tagged), ...list.filter((c) => !c.tagged)];

  const byDay = (a, b) => (b.datetime || "").slice(0, 10).localeCompare((a.datetime || "").slice(0, 10));

  if (faceDir === null) {
    // Plus récente d'abord ; à jour égal, la plus proche
    candidates.sort((a, b) => byDay(a, b) || a.distance - b.distance);
    return { candidates: taggedFirst(candidates), facingFallback: false };
  }

  // Vues de face : la plus récente d'abord ; pour un même jour (même passage),
  // la plus en face, en pénalisant un peu l'éloignement (1° ≈ 1 m)
  const front = candidates.filter((c) => c.inFront)
    .sort((a, b) => byDay(a, b) || (a.faceOffset + a.distance) - (b.faceOffset + b.distance));
  // Autres vues : la moins de biais d'abord
  const others = candidates.filter((c) => !c.inFront)
    .sort((a, b) => a.faceOffset - b.faceOffset || byDay(a, b));
  const facingFallback = front.length === 0 && others.length > 0;
  return { candidates: taggedFirst([...front, ...others]), facingFallback };
}

// Vrai si un tag sémantique de la photo, ou d'une de ses annotations, correspond au motif
// « clé=valeur » : la clé contient la partie avant « = » et la valeur contient la partie après
// (ex. osm|traffic_sign=FR:AB3;FR:M12b correspond à osm|traffic_sign=FR:M12).
// Sans « = », le motif est cherché dans « clé=valeur ». Casse ignorée.
function hasTag(props, pattern) {
  const tags = [
    ...(props.semantics || []),
    ...(props.annotations || []).flatMap((a) => a?.semantics || []),
  ];
  const eq = pattern.indexOf("=");
  const keyPat = eq >= 0 ? pattern.slice(0, eq).trim() : null;
  const valPat = eq >= 0 ? pattern.slice(eq + 1).trim() : null;
  return tags.some((t) => {
    if (!t) return false;
    const key = String(t.key ?? "").toLowerCase();
    const value = String(t.value ?? "").toLowerCase();
    return keyPat === null ? `${key}=${value}`.includes(pattern) : key.includes(keyPat) && value.includes(valPat);
  });
}

// ---------------------------------------------------------------------------
// Liens visionneuse
// ---------------------------------------------------------------------------
function viewerUrl(c) {
  const base = $("viewer").value;
  // xyz = cap / inclinaison / zoom (0-100) : on oriente la vue vers le point
  const zoom = Math.min(60, Math.max(0, Math.round(c.distance * 3)));
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}focus=pic&pic=${encodeURIComponent(c.id)}&xyz=${c.camToPoint.toFixed(2)}/0/${zoom}`;
}

function osmUrl(p) {
  return `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=19/${p.lat}/${p.lon}`;
}

function formatDate(dt) {
  if (!dt) return "?";
  const d = new Date(dt);
  return isNaN(d) ? dt : d.toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" });
}

// ---------------------------------------------------------------------------
// Miniatures 360° recadrées vers le point
// ---------------------------------------------------------------------------
const PANO_CROP_FOV = 60; // champ horizontal de la miniature recadrée (°)

// Dessine dans le canvas la partie de l'image équirectangulaire située au cap `heading`.
// Le centre de l'image correspond au cap de la photo (`view:azimuth`).
function drawPanoCrop(canvas, img, heading, azimuth) {
  const W = img.naturalWidth, H = img.naturalHeight;
  const cw = canvas.width, ch = canvas.height;
  const sw = (W * PANO_CROP_FOV) / 360;
  const sh = (sw * ch) / cw;
  const rel = (((heading - (azimuth || 0)) % 360) + 360) % 360; // 0..360, 0 = centre de l'image
  let sx = ((0.5 + rel / 360) * W - sw / 2) % W;
  if (sx < 0) sx += W;
  const sy = Math.max(0, H / 2 - sh / 2);
  const ctx = canvas.getContext("2d");
  const scale = cw / sw;
  const w1 = Math.min(sw, W - sx);
  ctx.drawImage(img, sx, sy, w1, sh, 0, 0, w1 * scale, ch);
  if (w1 < sw) ctx.drawImage(img, 0, sy, sw - w1, sh, w1 * scale, 0, (sw - w1) * scale, ch); // raccord 360°
}

function loadPanoCrop(canvas) {
  const { src, heading, azimuth, fallback } = canvas.dataset;
  const img = new Image();
  img.onload = () => drawPanoCrop(canvas, img, Number(heading), Number(azimuth));
  img.onerror = () => {
    if (fallback) canvas.replaceWith(el("img", { src: fallback, alt: canvas.getAttribute("aria-label") }));
  };
  img.src = src;
}

// Ne charge l'image qu'à l'approche de la ligne (les images 360° sont lourdes)
const panoObserver = "IntersectionObserver" in window
  ? new IntersectionObserver((entries) => entries.forEach((e) => {
    if (e.isIntersecting) { panoObserver.unobserve(e.target); loadPanoCrop(e.target); }
  }), { rootMargin: "400px" })
  : null;

function panoThumb(c) {
  const canvas = el("canvas", {
    width: 480, height: 320, role: "img", "aria-label": `Vue ${c.id}, orientée vers le point`,
    "data-src": c.pano, "data-heading": String(c.camToPoint), "data-azimuth": String(c.azimuth || 0),
    "data-fallback": c.thumb || "",
  });
  if (panoObserver) panoObserver.observe(canvas);
  else loadPanoCrop(canvas);
  return canvas;
}

// ---------------------------------------------------------------------------
// Rendu
// ---------------------------------------------------------------------------
function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  });
  children.flat().forEach((c) => c !== null && c !== undefined &&
    e.appendChild(typeof c === "string" ? document.createTextNode(c) : c));
  return e;
}

function renderRowBody(i) {
  const p = state.points[i];
  const r = state.results[i];
  const tr = el("tr", { id: `row-${i}` });

  const pointCell = el("td", {},
    el("strong", {}, labelOf(p)), el("br"),
    el("a", { href: osmUrl(p), target: "_blank", rel: "noopener", class: "muted" },
      `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`));

  if (!r || r.status === "pending") {
    tr.className = "pending";
    tr.append(el("td", {}, String(p.idx)), pointCell, el("td", { colspan: 5 }, "En attente…"));
    return tr;
  }
  if (r.status === "loading") {
    tr.className = "pending";
    tr.append(el("td", {}, String(p.idx)), pointCell, el("td", { colspan: 5 }, "Recherche…"));
    return tr;
  }
  if (r.status === "error") {
    tr.append(el("td", {}, String(p.idx)), pointCell,
      el("td", { colspan: 5, class: "error" }, `Erreur : ${r.error}`));
    return tr;
  }
  if (!r.candidates.length) {
    tr.append(el("td", {}, String(p.idx)), pointCell,
      el("td", { colspan: 5, class: "muted" }, "Aucune vue Panoramax ne regarde ce point."));
    return tr;
  }

  const c = r.candidates[r.choice];
  const url = viewerUrl(c);
  const is360 = c.fov === 360;
  const thumbCell = el("td", { class: "thumb" },
    el("a", { href: url, target: "_blank", rel: "noopener", title: "Ouvrir dans Panoramax, orientée vers le point" },
      is360 && c.pano ? panoThumb(c)
        : c.thumb ? el("img", { src: c.thumb, loading: "lazy", alt: `Vue ${c.id}` }) : "Ouvrir la vue"),
    el("span", { class: "muted" }, is360 ? "360° " : "", el("a", { href: url, target: "_blank", rel: "noopener" }, "Ouvrir ↗")),
    c.tagged ? el("div", {}, el("span", { class: "tag", title: `Tag contenant « ${$("priorityTag").value.trim()} »` }, "🏷 tag prioritaire")) : null);

  const warn = [];
  if (r.facingFallback) warn.push(el("div", { class: "warn" }, "Aucune vue de face : vue la moins de biais affichée."));
  else if (!c.inFront) warn.push(el("div", { class: "warn" }, "Vue de biais, de profil ou de dos."));

  const nav = el("td", {}, el("div", { class: "nav" },
    el("button", { class: "small", onclick: () => choose(i, -1), ...(r.choice === 0 ? { disabled: "" } : {}) }, "◀"),
    `${r.choice + 1} / ${r.candidates.length}`,
    el("button", { class: "small", onclick: () => choose(i, +1), ...(r.choice >= r.candidates.length - 1 ? { disabled: "" } : {}) }, "▶")),
    warn);

  tr.append(
    el("td", {}, String(p.idx)),
    pointCell,
    thumbCell,
    el("td", {}, formatDate(c.datetime)),
    el("td", {}, `${c.distance.toFixed(1)} m`),
    el("td", {}, `${Math.round(c.camToPoint) % 360}°`,
      c.faceOffset === null ? null : el("div", { class: c.inFront ? "muted" : "warn" },
        `écart / face : ${Math.round(c.faceOffset)}°`)),
    nav,
  );
  return tr;
}

function renderRow(i) {
  const tr = renderRowBody(i);
  const done = isDone(state.points[i]);
  if (done) tr.classList.add("done");
  tr.appendChild(el("td", {},
    el("button", {
      class: done ? "small done-btn on" : "small done-btn",
      "aria-pressed": String(done),
      title: done ? "Cliquer pour retirer la marque" : "Marquer ce point comme traité",
      onclick: () => toggleDone(i),
    }, done ? "✔ Traité" : "Marquer traité")));
  return tr;
}

function updateRow(i) {
  const old = document.getElementById(`row-${i}`);
  const row = renderRow(i);
  if (old) old.replaceWith(row);
  else $("results").tBodies[0].appendChild(row);
}

function choose(i, delta) {
  const r = state.results[i];
  r.choice = Math.min(r.candidates.length - 1, Math.max(0, r.choice + delta));
  updateRow(i);
}

function renderAll() {
  const tbody = $("results").tBodies[0];
  tbody.innerHTML = "";
  state.points.forEach((_, i) => updateRow(i));
  $("results").hidden = state.points.length === 0;
}

function setStatus(t) { $("status").textContent = t; }

// ---------------------------------------------------------------------------
// Points traités (mémorisés dans le navigateur, par nom de fichier)
// ---------------------------------------------------------------------------
const doneStoreKey = () => `m12finder:traites:${state.fileName}`;
const pointKey = (p) => `${p.lon.toFixed(7)},${p.lat.toFixed(7)}`;
const isDone = (p) => state.done.has(pointKey(p));

function loadDone() {
  try {
    state.done = new Set(JSON.parse(localStorage.getItem(doneStoreKey()) || "[]"));
  } catch (e) {
    state.done = new Set();
  }
}

function saveDone() {
  try {
    localStorage.setItem(doneStoreKey(), JSON.stringify([...state.done]));
  } catch (e) {
    setStatus("Impossible d'enregistrer les points traités dans ce navigateur.");
  }
}

function updateDoneCount() {
  const n = state.points.filter(isDone).length;
  $("doneCount").textContent = state.points.length ? `${n} / ${state.points.length} traités` : "";
}

function toggleDone(i) {
  const k = pointKey(state.points[i]);
  if (state.done.has(k)) state.done.delete(k);
  else state.done.add(k);
  saveDone();
  updateRow(i);
  updateDoneCount();
}

// ---------------------------------------------------------------------------
// Traitement
// ---------------------------------------------------------------------------
async function run() {
  if (!state.points.length) return;
  state.abort = new AbortController();
  const signal = state.abort.signal;
  sortSupported = true;
  state.results = state.points.map(() => ({ status: "pending" }));
  renderAll();
  $("run").disabled = true;
  $("stop").disabled = false;
  $("export").disabled = true;

  let next = 0, done = 0, found = 0;
  const total = state.points.length;
  const worker = async () => {
    while (next < total && !signal.aborted) {
      const i = next++;
      state.results[i] = { status: "loading" };
      updateRow(i);
      try {
        const { candidates, facingFallback } = await searchPoint(state.points[i], signal);
        state.results[i] = { status: "done", candidates, choice: 0, facingFallback };
        if (candidates.length) found++;
      } catch (e) {
        if (signal.aborted) { state.results[i] = { status: "pending" }; updateRow(i); return; }
        state.results[i] = { status: "error", error: e.message || String(e) };
      }
      done++;
      updateRow(i);
      setStatus(`${done} / ${total} points analysés – ${found} avec une vue`);
    }
  };
  const n = Math.min(10, Math.max(1, Number($("concurrency").value) || 4));
  await Promise.all(Array.from({ length: n }, worker));

  setStatus(`${signal.aborted ? "Arrêté – " : "Terminé – "}${done} / ${total} points analysés, ${found} avec une vue`);
  $("run").disabled = false;
  $("stop").disabled = true;
  $("export").disabled = done === 0;
}

function exportCSV() {
  const header = ["n", "libelle", "lon", "lat", "picture_id", "collection_id", "date_prise_de_vue",
    "distance_m", "cap_vers_point", "face_visible", "ecart_face_deg", "tag_prioritaire", "nb_candidates", "url_panoramax", "url_miniature", "traite"];
  const rows = [header];
  state.points.forEach((p, i) => {
    const r = state.results[i] || {};
    const c = r.status === "done" && r.candidates.length ? r.candidates[r.choice] : null;
    rows.push([
      p.idx, labelOf(p), p.lon, p.lat,
      c ? c.id : "", c ? c.collection : "", c ? c.datetime : "",
      c ? c.distance.toFixed(1) : "", c ? Math.round(c.camToPoint) % 360 : "",
      c ? (c.faceOffset === null ? "" : c.inFront ? "oui" : "non") : "",
      c && c.faceOffset !== null ? Math.round(c.faceOffset) : "",
      c ? (c.tagged ? "oui" : "non") : "",
      r.status === "done" ? r.candidates.length : (r.status === "error" ? "erreur" : ""),
      c ? viewerUrl(c) : "", c && c.thumb ? c.thumb : "",
      isDone(p) ? "oui" : "non",
    ]);
  });
  const csv = rows.map((row) => row.map((v) => {
    const s = String(v ?? "");
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(";")).join("\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "vues_panoramax.csv" });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---------------------------------------------------------------------------
// Chargement du fichier
// ---------------------------------------------------------------------------
function loadText(text, name) {
  try {
    const { points, skipped } = parseGeoJSON(text);
    state.points = points;
    state.results = [];
    state.fileName = name;
    loadDone();
    fillFieldSelects(points);
    refreshConvention();
    renderAll();
    updateDoneCount();
    $("run").disabled = points.length === 0;
    $("export").disabled = true;
    setStatus(`${name} : ${points.length} points chargés` + (skipped ? ` (${skipped} entités ignorées, non ponctuelles)` : ""));
  } catch (e) {
    setStatus(`Fichier illisible : ${e.message}`);
  }
}

function loadFile(file) {
  if (!file) return;
  file.text().then((t) => loadText(t, file.name));
}

$("file").addEventListener("change", (e) => loadFile(e.target.files[0]));
const dz = $("dropzone");
dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
dz.addEventListener("dragleave", () => dz.classList.remove("over"));
dz.addEventListener("drop", (e) => {
  e.preventDefault();
  dz.classList.remove("over");
  loadFile(e.dataTransfer.files[0]);
});
$("run").addEventListener("click", run);
$("stop").addEventListener("click", () => state.abort && state.abort.abort());
$("export").addEventListener("click", exportCSV);
$("labelField").addEventListener("change", () => state.points.length && renderAll());
$("angleField").addEventListener("change", refreshConvention);

// ---------------------------------------------------------------------------
// Thème de couleur (mémorisé dans le navigateur ; appliqué dès le <head>)
// ---------------------------------------------------------------------------
const THEME_KEY = "m12finder:theme";
const themeSelect = $("theme");
themeSelect.value = document.documentElement.getAttribute("data-theme") || "bleu";
themeSelect.addEventListener("change", () => {
  document.documentElement.setAttribute("data-theme", themeSelect.value);
  try {
    localStorage.setItem(THEME_KEY, themeSelect.value);
  } catch (e) {
    // Stockage indisponible : le thème s'applique pour cette visite seulement
  }
});
