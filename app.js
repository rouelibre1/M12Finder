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
function facingOf(p, field = $("angleField").value) {
  const f = field;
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
  const field = $("angleField").value;
  const sample = [], facings = [];
  for (const p of points) {
    if (sample.length >= 3000) break;
    const f = facingOf(p, field);
    if (f !== null) { sample.push(p); facings.push(f); }
  }
  // Grille de cases d'au moins 50 m : seuls les points des 9 cases autour sont comparés
  const cellLat = 50 / 111000;
  const maxLat = Math.min(85, Math.max(0, ...sample.map((p) => Math.abs(p.lat))));
  const cellLon = cellLat / Math.cos(toRad(maxLat));
  const cellOf = (p) => [Math.floor(p.lon / cellLon), Math.floor(p.lat / cellLat)];
  const grid = new Map();
  sample.forEach((p, j) => {
    const key = cellOf(p).join(",");
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(j);
  });
  let toward = 0, away = 0;
  sample.forEach((p, j) => {
    const [cx, cy] = cellOf(p);
    const near = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) near.push(...(grid.get(`${cx + dx},${cy + dy}`) || []));
    }
    near.sort((a, b) => a - b); // même ordre de sommation que le parcours complet
    let n = 0, sLon = 0, sLat = 0;
    near.forEach((k) => {
      const q = sample[k];
      if (k !== j && distanceM(p.lon, p.lat, q.lon, q.lat) < 50) { n++; sLon += q.lon; sLat += q.lat; }
    });
    if (n < 2) return;
    const cLon = sLon / n, cLat = sLat / n;
    if (distanceM(p.lon, p.lat, cLon, cLat) < 5) return;
    const d = angleDiff(facings[j], bearing(p.lon, p.lat, cLon, cLat));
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

// Message lisible pour une réponse en erreur de l'instance Panoramax
function httpMessage(status) {
  if (status === 429) return `Trop de requêtes : baissez « Requêtes simultanées » puis réessayez (HTTP ${status})`;
  if (status === 404) return `Adresse de l'API introuvable : vérifiez « API Panoramax » (HTTP ${status})`;
  if (status >= 500) return `Instance Panoramax indisponible pour l'instant (HTTP ${status})`;
  return `Requête refusée par l'instance Panoramax (HTTP ${status})`;
}

async function fetchJSON(url, signal) {
  let r;
  try {
    r = await fetch(url, { signal, headers: { Accept: "application/geo+json, application/json" } });
  } catch (e) {
    if (signal && signal.aborted) throw e;
    throw new Error("Instance injoignable : vérifiez la connexion et l'adresse « API Panoramax »");
  }
  if (!r.ok) {
    const err = new Error(httpMessage(r.status));
    err.status = r.status;
    throw err;
  }
  try {
    return await r.json();
  } catch (e) {
    throw new Error("Réponse illisible : l'adresse « API Panoramax » ne semble pas être une API Panoramax");
  }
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

// Icônes SVG (trait de 2 px, couleur du texte)
const ICONS = {
  prev: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  check: "M5 12.5l4.5 4.5L19 7.5",
};
function icon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", ICONS[name]);
  svg.appendChild(path);
  return svg;
}

// Cellule de données : data-label sert d'intitulé en affichage carte (mobile)
const cell = (label, attrs, ...children) => el("td", { "data-label": label, ...attrs }, ...children);

function renderRowBody(i) {
  const p = state.points[i];
  const r = state.results[i];
  const tr = el("tr", { id: `row-${i}` });

  const idxCell = el("td", { class: "idx" }, String(p.idx));
  const pointCell = el("td", { class: "point", "data-idx": String(p.idx) },
    el("strong", {}, labelOf(p)), el("br"),
    el("a", { href: osmUrl(p), target: "_blank", rel: "noopener", class: "muted" },
      `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`));

  if (!r || r.status === "pending") {
    tr.className = "pending";
    tr.append(idxCell, pointCell, el("td", { colspan: 5, class: "wide" }, "En attente…"));
    return tr;
  }
  if (r.status === "loading") {
    tr.className = "pending";
    tr.append(idxCell, pointCell, el("td", { colspan: 5, class: "wide" }, "Recherche des vues…"));
    return tr;
  }
  if (r.status === "error") {
    tr.append(idxCell, pointCell,
      el("td", { colspan: 5, class: "wide" },
        el("div", { class: "error" }, r.error),
        el("button", { class: "small", "data-action": "retry", onclick: () => retryPoint(i) },
          "Réessayer ce point")));
    return tr;
  }
  if (!r.candidates.length) {
    tr.append(idxCell, pointCell,
      el("td", { colspan: 5, class: "wide muted" },
        "Aucune vue Panoramax ne regarde ce point. Essayez d'augmenter la distance max ou la tolérance de cadrage."));
    return tr;
  }

  const c = r.candidates[r.choice];
  const url = viewerUrl(c);
  const is360 = c.fov === 360;
  const thumbCell = cell("Vue", { class: "thumb" },
    // Le lien de l'image double « Ouvrir » : retiré de l'ordre de tabulation
    el("a", { href: url, target: "_blank", rel: "noopener", tabindex: "-1", title: "Ouvrir dans Panoramax, orientée vers le point" },
      is360 && c.pano ? panoThumb(c)
        : c.thumb ? el("img", { src: c.thumb, loading: "lazy", alt: `Vue ${c.id}`, width: "240", height: "160" }) : "Aperçu indisponible"),
    el("span", { class: "muted" }, is360 ? "360° · " : "",
      el("a", { href: url, target: "_blank", rel: "noopener", "aria-label": `Ouvrir la vue ${r.choice + 1} dans Panoramax (nouvel onglet)` }, "Ouvrir ↗")),
    c.tagged ? el("div", {}, el("span", { class: "tag" }, "Tag prioritaire")) : null);

  const warn = [];
  if (r.facingFallback) warn.push(el("div", { class: "warn" }, "Aucune vue de face : vue la moins de biais affichée."));
  else if (!c.inFront) warn.push(el("div", { class: "warn" }, "Vue de biais, de profil ou de dos."));

  const n = r.candidates.length;
  const nav = cell("Candidates", {}, el("div", { class: "nav" },
    el("button", {
      class: "small icon-btn", "data-action": "prev", "aria-label": "Vue précédente",
      onclick: () => choose(i, -1), ...(r.choice === 0 ? { disabled: "" } : {}),
    }, icon("prev")),
    el("span", { class: "count" }, `${r.choice + 1} / ${n}`),
    el("button", {
      class: "small icon-btn", "data-action": "next", "aria-label": "Vue suivante",
      onclick: () => choose(i, +1), ...(r.choice >= n - 1 ? { disabled: "" } : {}),
    }, icon("next"))),
    warn);

  tr.append(
    idxCell,
    pointCell,
    thumbCell,
    cell("Prise de vue", { class: "stat" }, formatDate(c.datetime)),
    cell("Distance", { class: "stat" }, `${c.distance.toFixed(1)} m`),
    cell("Cap vers le point", { class: "stat" }, `${Math.round(c.camToPoint) % 360}°`,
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
  tr.appendChild(el("td", { class: "done-cell" },
    el("button", {
      class: done ? "small done-btn on" : "small done-btn",
      "data-action": "done",
      "aria-pressed": String(done),
      onclick: () => toggleDone(i),
    }, done ? [icon("check"), "Traité"] : "Marquer traité")));
  return tr;
}

// Remplace la ligne en gardant le focus clavier sur le bouton équivalent
function updateRow(i) {
  const old = document.getElementById(`row-${i}`);
  const active = old && old.contains(document.activeElement) ? document.activeElement : null;
  const action = active && active.dataset.action;
  const row = renderRow(i);
  if (old) old.replaceWith(row);
  else $("results").tBodies[0].appendChild(row);
  if (!active) return;
  // Bouton désactivé (bout de liste) : on bascule sur l'autre flèche
  const order = action === "prev" ? ["prev", "next"] : action === "next" ? ["next", "prev"] : [action];
  const target = order.map((a) => row.querySelector(`[data-action="${a}"]:not(:disabled)`)).find(Boolean) ||
    row.querySelector("button:not(:disabled)");
  if (target) target.focus();
}

function choose(i, delta) {
  const r = state.results[i];
  r.choice = Math.min(r.candidates.length - 1, Math.max(0, r.choice + delta));
  updateRow(i);
  announce(`Vue ${r.choice + 1} sur ${r.candidates.length}`);
}

function renderAll() {
  const tbody = $("results").tBodies[0];
  tbody.innerHTML = "";
  state.points.forEach((_, i) => updateRow(i));
  $("results").hidden = state.points.length === 0;
}

// Annonces pour lecteurs d'écran (zone live invisible)
let announceTimer = null;
function announce(t) {
  const a = $("announcer");
  a.textContent = "";
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => { a.textContent = t; }, 50);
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
  announce(`${labelOf(state.points[i])} : ${state.done.has(k) ? "marqué traité" : "marque retirée"}. ${$("doneCount").textContent}`);
}

// Relance la recherche pour un seul point (après une erreur)
async function retryPoint(i) {
  const signal = (state.abort && !state.abort.signal.aborted) ? state.abort.signal : new AbortController().signal;
  state.results[i] = { status: "loading" };
  updateRow(i);
  try {
    const { candidates, facingFallback } = await searchPoint(state.points[i], signal);
    state.results[i] = { status: "done", candidates, choice: 0, facingFallback };
    announce(`${labelOf(state.points[i])} : ${candidates.length ? `${candidates.length} vue(s) trouvée(s)` : "aucune vue"}`);
  } catch (e) {
    state.results[i] = { status: "error", error: e.message || String(e) };
    announce(`${labelOf(state.points[i])} : ${state.results[i].error}`);
  }
  updateRow(i);
  $("export").disabled = false;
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
  announce(`Recherche lancée pour ${state.points.length} points`);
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

  const errors = state.results.filter((r) => r.status === "error").length;
  const summary = `${signal.aborted ? "Arrêté – " : "Terminé – "}${done} / ${total} points analysés, ${found} avec une vue` +
    (errors ? `, ${errors} en erreur (bouton « Réessayer ce point » sur chaque ligne)` : "");
  setStatus(summary);
  announce(summary);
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
    const msg = points.length === 0
      ? `${name} : aucun point trouvé. Seules les géométries Point et MultiPoint sont lues` +
        (skipped ? ` (${skipped} entités ignorées).` : ".")
      : `${name} : ${points.length} points chargés` + (skipped ? ` (${skipped} entités ignorées, non ponctuelles)` : "");
    setStatus(msg);
    announce(msg);
  } catch (e) {
    const msg = `${name} n'est pas un GeoJSON lisible (${e.message}). Choisissez un fichier .geojson ou .json valide.`;
    setStatus(msg);
    announce(msg);
  }
}

function loadFile(file) {
  if (!file) return;
  file.text()
    .then((t) => loadText(t, file.name))
    .catch(() => {
      const msg = `Impossible de lire ${file.name} : le fichier est peut-être déplacé ou trop volumineux.`;
      setStatus(msg);
      announce(msg);
    });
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
