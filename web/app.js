const CONFLICT_DATA_URL = "/api/conflicts";
const COUNTRY_DATA_URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/ca96624a56bd078437bca8184e78163e5039ad19/geojson/ne_110m_admin_0_countries.geojson";

const blocMembership = {
  NATO: {
    color: "#91b9c8",
    countries: new Set("ALB BEL BGR CAN HRV CZE DNK EST FIN FRA DEU GRC HUN ISL ITA LVA LTU LUX MNE NLD MKD NOR POL PRT ROU SVK SVN ESP SWE TUR GBR USA".split(" ")),
  },
  "African Union": {
    color: "#ddbd86",
    countries: new Set("DZA AGO BEN BWA BFA BDI CPV CMR CAF TCD COM COG COD CIV DJI EGY GNQ ERI SWZ ETH GAB GMB GHA GIN GNB KEN LSO LBR LBY MDG MWI MLI MRT MUS MAR MOZ NAM NER NGA RWA STP SEN SYC SLE SOM ZAF SSD SDN TZA TGO TUN UGA ZMB ZWE".split(" ")),
  },
  ASEAN: {
    color: "#91c6ae",
    countries: new Set("BRN KHM IDN LAO MYS MMR PHL SGP THA TLS VNM".split(" ")),
  },
  Mercosur: {
    color: "#b6a0c6",
    countries: new Set("ARG BOL BRA PRY URY".split(" ")),
  },
};

const ALLOWED_SOURCE_HOSTS = [
  "bbc.co.uk", "bbc.com", "bbci.co.uk",
  "unocha.org",
  "crisisgroup.org",
  "reuters.com", "reutersagency.com",
  "apnews.com", "ap.org",
  "cfr.org", "consilium.europa.eu", "undocs.org",
  "un.org", "ohchr.org", "amnesty.org", "ochaopt.org",
  "gov.uk", "state.gov", "crsreports.congress.gov", "dni.gov",
  "github.com", "openstreetmap.org",
];

const elements = {
  globe: document.getElementById("globe"),
  sky: document.getElementById("sky-canvas"),
  mapStatus: document.getElementById("map-status"),
  conflictList: document.getElementById("conflict-list"),
  conflictSearch: document.getElementById("conflict-search"),
  catalogNote: document.getElementById("catalog-note"),
  feedSummary: document.getElementById("feed-summary"),
  directory: document.getElementById("directory-panel"),
  dossier: document.getElementById("dossier-panel"),
  toast: document.getElementById("toast"),
  blocToggle: document.getElementById("bloc-toggle"),
};

let globe;
let conflicts = [];
let feeds = [];
let selectedConflictId = null;
let selectedBloc = "NATO";
let globeReady = false;
let toastTimer;
const countryCapMaterials = new Map();

function setStatus(message, visible = true) {
  elements.mapStatus.textContent = message;
  elements.mapStatus.hidden = !visible;
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("visible");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => elements.toast.classList.remove("visible"), 2600);
}

function safeSourceUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const trusted = ALLOWED_SOURCE_HOSTS.some((domain) => host === domain || host.endsWith(`.${domain}`));
    return url.protocol === "https:" && trusted ? url.href : null;
  } catch {
    return null;
  }
}

function formatDate(value) {
  if (!value) return "Date not supplied";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date not supplied";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(date) + " UTC";
}

function appendSourceLinks(container, sources) {
  container.replaceChildren();
  const links = Array.isArray(sources) ? sources : [];
  for (const source of links) {
    const href = safeSourceUrl(source.url);
    if (!href || !source.name) continue;
    const link = document.createElement("a");
    link.className = "source-link";
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = source.name;
    container.append(link);
  }
  if (!container.childElementCount) {
    const note = document.createElement("span");
    note.className = "headline-meta";
    note.textContent = "No cited record available.";
    container.append(note);
  }
}

function renderBackers(list, backers) {
  list.replaceChildren();
  if (!Array.isArray(backers) || backers.length === 0) {
    const item = document.createElement("li");
    item.textContent = "No state backers documented in the cited sources.";
    list.append(item);
    return;
  }
  for (const backer of backers) {
    const item = document.createElement("li");
    const country = document.createElement("strong");
    country.className = "backer-country";
    country.textContent = backer.country || "Unspecified";
    const detail = document.createElement("span");
    detail.className = "backer-detail";
    detail.textContent = backer.detail || "";
    item.append(country, detail);
    list.append(item);
  }
}

function renderHeadlines(conflict) {
  const list = document.getElementById("headline-list");
  list.replaceChildren();
  const headlines = Array.isArray(conflict.headlines) ? conflict.headlines.slice(0, 3) : [];
  if (headlines.length === 0) {
    const item = document.createElement("li");
    item.className = "headline-item";
    const note = document.createElement("span");
    note.className = "headline-meta";
    const anyLiveFeed = feeds.some((feed) => feed.status === "live");
    note.textContent = anyLiveFeed
      ? "No matching headlines in the available approved feeds."
      : "No matching headlines; approved feeds are unavailable or not configured.";
    item.append(note);
    list.append(item);
    return;
  }

  for (const headline of headlines) {
    const href = safeSourceUrl(headline.url);
    if (!href) continue;
    const item = document.createElement("li");
    item.className = "headline-item";
    const link = document.createElement("a");
    link.className = "headline-link";
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = headline.title;
    const meta = document.createElement("span");
    meta.className = "headline-meta";
    meta.textContent = `${headline.source} · ${formatDate(headline.publishedAt)}`;
    item.append(link, meta);
    list.append(item);
  }
}

function selectConflict(id, focus = true) {
  const conflict = conflicts.find((item) => item.id === id);
  if (!conflict) return;
  selectedConflictId = conflict.id;
  elements.dossier.hidden = false;
  if (focus && window.innerWidth <= 900) {
    elements.directory.hidden = true;
    document.getElementById("directory-toggle").setAttribute("aria-expanded", "false");
  }

  document.getElementById("dossier-title").textContent = conflict.name;
  document.getElementById("dossier-region").textContent = conflict.region || "Region not supplied";

  document.getElementById("side-a-title").textContent = conflict.sideA?.primary || "Not yet source-reviewed";
  document.getElementById("side-b-title").textContent = conflict.sideB?.primary || "Not yet source-reviewed";
  renderBackers(document.getElementById("side-a-backers"), conflict.sideA?.backers);
  renderBackers(document.getElementById("side-b-backers"), conflict.sideB?.backers);
  appendSourceLinks(document.getElementById("side-a-sources"), conflict.sideA?.sources);
  appendSourceLinks(document.getElementById("side-b-sources"), conflict.sideB?.sources);

  document.getElementById("background-copy").textContent =
    conflict.background || "Historical context has not been added to this source-reviewed record.";
  appendSourceLinks(document.getElementById("background-sources"), conflict.backgroundSources);
  document.getElementById("status-copy").textContent =
    conflict.currentStatus || "A reviewed status summary is not available.";
  appendSourceLinks(document.getElementById("status-sources"), conflict.statusSources);
  renderHeadlines(conflict);

  const freshness = document.getElementById("record-freshness");
  freshness.className = `record-freshness${conflict.recordStatus !== "source-reviewed" ? " needs-review" : ""}`;
  freshness.textContent = conflict.recordStatus === "needs_review"
    ? "Conflict record needs source review. Latest headlines are drawn separately from approved live feeds."
    : `Brief last reviewed ${formatDate(conflict.reviewedAt)}. Headlines update from the live feeds above.`;

  for (const button of elements.conflictList.querySelectorAll(".conflict-row")) {
    button.setAttribute("aria-pressed", String(button.dataset.id === conflict.id));
  }
  for (const marker of document.querySelectorAll(".globe-marker")) {
    marker.classList.toggle("selected", marker.dataset.id === conflict.id);
  }

  if (focus && globe) globe.pointOfView({ lat: conflict.lat, lng: conflict.lng, altitude: 0.85 }, 1100);
}

function createConflictRow(conflict) {
  const button = document.createElement("button");
  button.className = "conflict-row";
  button.type = "button";
  button.dataset.id = conflict.id;
  button.setAttribute("aria-pressed", String(conflict.id === selectedConflictId));

  const marker = document.createElement("span");
  marker.className = "row-marker";
  const copy = document.createElement("span");
  copy.className = "row-copy";
  const title = document.createElement("strong");
  title.textContent = conflict.name;
  const region = document.createElement("small");
  region.textContent = conflict.region || "Region not supplied";
  copy.append(title, region);
  const state = document.createElement("span");
  state.className = "row-state";
  state.textContent = conflict.recordStatus === "needs_review" ? "REVIEW" : "TRACKED";
  button.append(marker, copy, state);
  button.addEventListener("click", () => selectConflict(conflict.id));
  return button;
}

function renderConflictList(query = "") {
  const normalized = String(query).slice(0, 80).trim().toLocaleLowerCase();
  const filtered = conflicts.filter((conflict) =>
    `${conflict.name} ${conflict.region || ""}`.toLocaleLowerCase().includes(normalized)
  );
  elements.conflictList.replaceChildren();
  if (filtered.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-list";
    empty.textContent = "No matching regions. Try a broader search.";
    elements.conflictList.append(empty);
    return;
  }
  for (const conflict of filtered) elements.conflictList.append(createConflictRow(conflict));
}

function renderFeeds() {
  elements.feedSummary.replaceChildren();
  const heading = document.createElement("div");
  heading.className = "feed-heading";
  const title = document.createElement("span");
  title.textContent = "APPROVED SOURCE FEEDS";
  const checked = document.createElement("span");
  checked.textContent = "LIVE INDEX";
  heading.append(title, checked);

  const badges = document.createElement("div");
  badges.className = "feed-state-list";
  for (const feed of feeds) {
    const badge = document.createElement("span");
    badge.className = `feed-badge ${feed.status}`;
    badge.title = feed.message || `Checked ${formatDate(feed.checkedAt)}`;
    badge.textContent = `${feed.name}: ${feed.status === "live" ? "LIVE" : feed.status.replaceAll("_", " ").toUpperCase()}`;
    badges.append(badge);
  }
  elements.feedSummary.append(heading, badges);
}

function countryCode(feature) {
  const properties = feature.properties || {};
  return properties.ADM0_A3 || properties.ISO_A3 || properties.SOV_A3 || "";
}

function polygonColor(feature) {
  if (!elements.blocToggle.checked) return "#3b5b69";
  const bloc = blocMembership[selectedBloc];
  return bloc?.countries.has(countryCode(feature)) ? bloc.color : "#304c5a";
}

function countryCapMaterial(feature) {
  const code = countryCode(feature);
  if (countryCapMaterials.has(code)) return countryCapMaterials.get(code);
  const material = globe.globeMaterial().clone();
  material.color.set(polygonColor(feature));
  material.transparent = false;
  material.opacity = 1;
  material.depthWrite = true;
  material.emissive.set("#102631");
  material.emissiveIntensity = 0.18;
  countryCapMaterials.set(code, material);
  return material;
}

function initializeStarfield() {
  const canvas = elements.sky;
  const context = canvas?.getContext("2d");
  if (!context) return;

  const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  let stars = [];
  let meteors = [];
  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let nextMeteorAt = 1600;

  function resize() {
    const bounds = canvas.getBoundingClientRect();
    pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
    width = bounds.width;
    height = bounds.height;
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    stars = Array.from({ length: Math.min(220, Math.ceil(width * height / 4300)) }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      radius: Math.random() * 1.2 + 0.25,
      phase: Math.random() * Math.PI * 2,
      speed: Math.random() * 0.0015 + 0.0004,
    }));
    if (motionPreference.matches) draw(0);
  }

  function draw(time) {
    context.clearRect(0, 0, width, height);
    for (const star of stars) {
      const pulse = 0.25 + (Math.sin(time * star.speed + star.phase) + 1) * 0.3;
      context.beginPath();
      context.fillStyle = `rgba(183, 220, 255, ${pulse})`;
      context.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
      context.fill();
    }

    if (!motionPreference.matches && time >= nextMeteorAt && meteors.length < 2) {
      meteors.push({
        x: Math.random() * width * 0.85,
        y: Math.random() * height * 0.42,
        age: 0,
        lifetime: 1600 + Math.random() * 700,
        speed: 0.14 + Math.random() * 0.2,
        angle: Math.PI * (0.13 + Math.random() * 0.12),
      });
      nextMeteorAt = time + 1800 + Math.random() * 2800;
    }

    meteors = meteors.filter((meteor) => {
      const delta = Math.min(40, Math.max(0, time - (meteor.lastTime || time)));
      meteor.lastTime = time;
      meteor.age += delta;
      meteor.x += Math.cos(meteor.angle) * meteor.speed * delta;
      meteor.y += Math.sin(meteor.angle) * meteor.speed * delta;
      const alpha = Math.max(0, 1 - meteor.age / meteor.lifetime);
      const tail = 52;
      const gradient = context.createLinearGradient(
        meteor.x - Math.cos(meteor.angle) * tail,
        meteor.y - Math.sin(meteor.angle) * tail,
        meteor.x,
        meteor.y,
      );
      gradient.addColorStop(0, "rgba(109, 174, 255, 0)");
      gradient.addColorStop(1, `rgba(219, 239, 255, ${alpha * 0.9})`);
      context.beginPath();
      context.moveTo(meteor.x - Math.cos(meteor.angle) * tail, meteor.y - Math.sin(meteor.angle) * tail);
      context.lineTo(meteor.x, meteor.y);
      context.strokeStyle = gradient;
      context.lineWidth = 1.4;
      context.stroke();
      return meteor.age < meteor.lifetime;
    });

    if (!motionPreference.matches) window.requestAnimationFrame(draw);
  }

  resize();
  window.addEventListener("resize", resize, { passive: true });
  if (motionPreference.matches) draw(0);
  else window.requestAnimationFrame(draw);
}

function refreshBlocLayer() {
  if (!globe) return;
  for (const [code, material] of countryCapMaterials) {
    const feature = globe.polygonsData().find((item) => countryCode(item) === code);
    if (feature) material.color.set(polygonColor(feature));
  }
  for (const chip of document.querySelectorAll(".bloc-chip")) {
    const active = chip.dataset.bloc === selectedBloc;
    chip.classList.toggle("active", active);
    chip.setAttribute("aria-pressed", String(active));
  }
  document.getElementById("bloc-state").textContent = elements.blocToggle.checked ? "ON" : "OFF";
}

async function loadConflictData() {
  const response = await fetch(CONFLICT_DATA_URL, { cache: "no-store" });
  if (!response.ok) throw new Error(`Conflict API returned HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload.conflicts) || !Array.isArray(payload.feeds)) {
    throw new Error("Conflict API returned an invalid response.");
  }
  conflicts = payload.conflicts;
  feeds = payload.feeds;
  elements.catalogNote.textContent = payload.catalogNote || "";
  renderConflictList(elements.conflictSearch.value);
  renderFeeds();
  if (selectedConflictId) selectConflict(selectedConflictId, false);
}

async function loadCountryData() {
  const countryResponse = await fetch(COUNTRY_DATA_URL, { cache: "force-cache" });
  if (!countryResponse.ok) throw new Error(`Country boundaries returned HTTP ${countryResponse.status}`);
  const countries = await countryResponse.json();
  if (!Array.isArray(countries.features)) throw new Error("Country boundary data is invalid.");
  const kashmirClaim = {
    type: "Feature",
    properties: {
      ADMIN: "India",
      ADM0_A3: "IND",
      WARSTATUS_CLAIM_FILL: true,
    },
    geometry: {
      type: "Polygon",
      coordinates: [[
        [73.74, 34.30],
        [74.18, 34.76],
        [75.75, 34.51],
        [76.87, 34.66],
        [77.84, 35.49],
        [78.92, 34.32],
        [79.21, 32.99],
        [78.46, 32.62],
        [77.78, 32.72],
        [76.40, 32.62],
        [75.26, 32.27],
        [74.45, 32.77],
        [74.10, 33.44],
        [73.74, 34.30],
      ]],
    },
  };
  return [...countries.features, kashmirClaim];
}

function initializeGlobe(countries) {
  if (typeof window.Globe !== "function") throw new Error("The 3D globe library did not load.");

  globe = window.Globe()(elements.globe)
    .backgroundColor("rgba(0, 0, 0, 0)")
    .showAtmosphere(true)
    .atmosphereColor("#68a8ff")
    .atmosphereAltitude(0.16)
    .polygonsData(countries)
    .polygonCapMaterial(countryCapMaterial)
    .polygonSideColor(() => "#183440")
    .polygonStrokeColor((feature) => feature.properties?.WARSTATUS_CLAIM_FILL ? null : "#34515f")
    .polygonAltitude((feature) => feature.properties?.WARSTATUS_CLAIM_FILL ? 0.0024 : 0.002)
    .polygonLabel((feature) => feature.properties?.ADMIN || "Country")
    .polygonsTransitionDuration(250)
    .htmlElementsData(conflicts)
    .htmlLat((item) => item.lat)
    .htmlLng((item) => item.lng)
    .htmlAltitude(0.004)
    .htmlElement((item) => {
      const marker = document.createElement("button");
      marker.type = "button";
      marker.className = "globe-marker";
      marker.dataset.id = item.id;
      marker.title = item.name;
      marker.setAttribute("aria-label", `Open conflict: ${item.name}`);
      marker.addEventListener("click", (event) => {
        event.stopPropagation();
        selectConflict(item.id);
      });
      return marker;
    });

  const globeMaterial = globe.globeMaterial();
  globeMaterial.color.set("#0b2c43");
  globeMaterial.specular.set("#0a2230");
  globeMaterial.emissive.set("#06111c");
  globeMaterial.emissiveIntensity = 0.3;
  globeMaterial.shininess = 8;
  addOceanMotion(globeMaterial);
  globe.pointOfView({ lat: 22, lng: 74, altitude: 2.25 }, 0);
  globe.controls().autoRotate = false;
  globe.controls().enableDamping = true;
  refreshBlocLayer();
}

function addOceanMotion(material) {
  const timeUniform = { value: 0 };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.warstatusTime = timeUniform;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWarstatusOceanPosition;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWarstatusOceanPosition = normalize(position);");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float warstatusTime;\nvarying vec3 vWarstatusOceanPosition;")
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
         float waveA = sin(dot(vWarstatusOceanPosition, vec3(0.63, 0.34, 0.69)) * 1.35 + warstatusTime * 0.34);
         float waveB = cos(dot(vWarstatusOceanPosition, vec3(-0.27, 0.91, 0.31)) * 1.55 - warstatusTime * 0.24);
         diffuseColor.rgb *= 1.0 + waveA * waveB * 0.008;`,
      );
  };
  material.customProgramCacheKey = () => "warstatus-ocean-swell-v1";
  material.needsUpdate = true;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const animate = (time) => {
    timeUniform.value = time * 0.00018;
    if (!document.hidden) window.requestAnimationFrame(animate);
    else document.addEventListener("visibilitychange", () => window.requestAnimationFrame(animate), { once: true });
  };
  window.requestAnimationFrame(animate);
}

function changeZoom(factor) {
  if (!globe) return;
  const current = globe.pointOfView();
  const altitude = Math.max(0.48, Math.min(3.2, current.altitude * factor));
  globe.pointOfView({ ...current, altitude }, 350);
}

function bindEvents() {
  elements.conflictSearch.addEventListener("input", (event) => {
    event.target.value = event.target.value.slice(0, 80);
    renderConflictList(event.target.value);
  });
  elements.blocToggle.addEventListener("change", refreshBlocLayer);
  document.querySelectorAll(".bloc-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      selectedBloc = chip.dataset.bloc;
      refreshBlocLayer();
      if (elements.blocToggle.checked) showToast(`${selectedBloc} membership highlighted.`);
    });
  });

  document.getElementById("directory-toggle").addEventListener("click", () => {
    elements.directory.hidden = !elements.directory.hidden;
    document.getElementById("directory-toggle").setAttribute("aria-expanded", String(!elements.directory.hidden));
  });
  document.getElementById("directory-close").addEventListener("click", () => {
    elements.directory.hidden = true;
    document.getElementById("directory-toggle").setAttribute("aria-expanded", "false");
  });
  document.getElementById("dossier-close").addEventListener("click", () => {
    elements.dossier.hidden = true;
    selectedConflictId = null;
    for (const marker of document.querySelectorAll(".globe-marker")) marker.classList.remove("selected");
  });
  document.getElementById("zoom-in").addEventListener("click", () => changeZoom(0.78));
  document.getElementById("zoom-out").addEventListener("click", () => changeZoom(1.28));
  document.getElementById("reset-view").addEventListener("click", () => {
    if (globe) globe.pointOfView({ lat: 22, lng: 74, altitude: 2.25 }, 850);
  });
}

async function start() {
  bindEvents();
  initializeStarfield();
  const conflictRequest = Promise.allSettled([loadConflictData()]);
  try {
    const countries = await loadCountryData();
    initializeGlobe(countries);
    globeReady = true;
  } catch (error) {
    setStatus(error.message || "Country boundaries or the 3D globe could not be loaded.");
    showToast(error.message || "The map could not be initialized.");
    return;
  }

  const apiResult = (await conflictRequest)[0];
  if (apiResult.status === "rejected") {
    setStatus("Conflict data unavailable. Start the local WarStatus server and retry.");
    elements.catalogNote.textContent = apiResult.reason?.message || "Conflict data could not be loaded.";
    showToast("The conflict API could not be reached.");
  } else {
    globe.htmlElementsData(conflicts);
    setStatus("", false);
  }

  window.setInterval(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      await loadConflictData();
      if (globeReady) {
        globe.htmlElementsData(conflicts);
        if (selectedConflictId) selectConflict(selectedConflictId, false);
        setStatus("", false);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown refresh error";
      setStatus(`Live update failed (${reason}); displayed headlines may be stale.`);
    }
  }, 15 * 60 * 1000);
}

start();
