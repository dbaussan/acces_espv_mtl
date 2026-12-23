'use strict';

/* 1. PERSONNALISATION
 * Les chemins sont relatifs à index.html et respectent la casse sur GitHub.
 * Chaque liste accepte deux noms. Si vos fichiers sont dans data/, ajoutez
 * data/ devant les noms. Le premier fichier disponible est utilisé.
 * La symbologie de la carte se règle ici, la mise en page dans style.css.
 */
const CONFIG = {
  files: {
    districts: ['data/Quartiers_mtl.geojson'],
    parks: ['data/espv_1ha_mtl.geojson'],
    grid: ['data/hex_bin_acces.geojson'],
  },
  legendPosition: 'topright', // Autres coins : topleft, bottomleft, bottomright.
  threshold: 400, // Seuil des résultats fournis, à garder cohérent avec les données et les textes.
  basemap: 'https://basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}.png?key=cb1_5rzg_1_fde53b6fad4d53907229b54e',
  districtColors: ['#ffffcc','#c2e699','#78c679','#31a354','#006837'],
  gridColors: { served: '#4bc015', unserved: '#ff6f4f', empty: '#bbbbbb', missing: '#f6f0d9' },
  districtOutline: '#121212',
  selectionOutline: '#ff0000',
  gridOutline: '#ffffff',
  parkFill: '#d6a750',
  parkOutline: '#ffffff',
  missingColor: '#e5e5e5',
  fillOpacity: 0.75,
  parkOpacity: 1, // 1 = remplissage opaque.
};

const INDICATORS = {
  access: {
    label: 'Jeunes desservis',
    note: 'Part des 15–24 ans ayant accès à un espace vert à 400 m de marche ou moins. Clasification seuils naturels (Jenks)',
    field: 'pr_j_ac_espv',
    multiplier: 100,
  },
  servedQ45: {
    label: 'Jeunes desservis en secteurs Q4–Q5',
    note: "Part des 15–24 ans ayant accès à un espace vert à 400 m de marche ou moins vivant dans un secteur appartenant au 4e ou 5e quintile de l'indice de défavorisation matérielle. Clasification seuils naturels (Jenks)",
    field: 'pr_espv_Q4-5',
    multiplier: 1,
  },
  unservedQ45: {
    label: 'Jeunes non desservis en secteurs Q4–Q5',
    note: "Part des 15–24 ans n'ayant <b>pas</b> accès à un espace vert à 400 m de marche ou moins vivant dans un secteur appartenant au 4e ou 5e quintile de l'indice de défavorisation matérielle. Clasification seuils naturels (Jenks)",
    field: 'pr_s_espv_Q4-5',
    multiplier: 1,
  },
  grid: {
    label: 'Secteurs desservis · grille hexagonale',
    note: "Grille d'accès en fonction de la présence d'un espace vert à moins de 400m de marche.",
  },
};

const element = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('fr-CA');
const decimal = new Intl.NumberFormat('fr-CA', { maximumFractionDigits: 2 });
const percent = (value) => value === null ? 'Donnée indisponible' : `${decimal.format(value)} %`;

function numeric(value) {
  if (value === null || value === undefined || value === '') return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}

function alpha(hex, opacity) {
  return hex + Math.round(opacity * 255).toString(16).padStart(2, '0');
}

function textNode(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

/* 2. CLASSES ET SYMBOLOGIE
 * Jenks minimise la variance à l’intérieur des classes. Les doublons
 * restent ensemble. Les bornes retournées sont des maxima inclusifs.
 */
function jenks(values, maxClasses) {
  const sorted = [...values].sort((a, b) => a - b);
  const classes = Math.min(maxClasses, new Set(sorted).size);
  if (!classes) return [];
  const count = sorted.length;
  const sums = [0];
  const squares = [0];
  sorted.forEach((value, index) => {
    sums.push(sums[index] + value);
    squares.push(squares[index] + value ** 2);
  });
  const cost = Array.from({ length: classes + 1 }, () => Array(count + 1).fill(Infinity));
  const split = Array.from({ length: classes + 1 }, () => Array(count + 1).fill(0));
  cost[0][0] = 0;
  for (let group = 1; group <= classes; group++) {
    for (let end = group; end <= count; end++) {
      for (let start = group - 1; start < end; start++) {
        if (start > 0 && sorted[start] === sorted[start - 1]) continue;
        const sum = sums[end] - sums[start];
        const variance = squares[end] - squares[start] - sum ** 2 / (end - start);
        const candidate = cost[group - 1][start] + variance;
        if (candidate < cost[group][end]) {
          cost[group][end] = candidate;
          split[group][end] = start;
        }
      }
    }
  }
  const breaks = [];
  let end = count;
  for (let group = classes; group > 0; group--) {
    breaks.unshift(sorted[end - 1]);
    end = split[group][end];
  }
  return breaks;
}

function indicatorValue(feature, key) {
  const definition = INDICATORS[key];
  if (!definition.field) return null;
  const value = numeric(feature.properties[definition.field]);
  return value === null ? null : value * definition.multiplier;
}

function gridClass(feature) {
  const buildings = String(feature.properties['immeubles']).trim().toLowerCase();
  if (buildings === 'non') return 'empty';
  const distance = numeric(feature.properties['_min']);
  if (buildings !== 'oui' || distance === null || distance < 0) return 'missing';
  return distance <= CONFIG.threshold ? 'served' : 'unserved';
}

/* 3. INITIALISATION DE LEAFLET
 * Les panneaux définissent l’ordre de dessin, même après avoir coché
 * ou décoché une couche. Modifiez leurs indices pour changer cet ordre.
 */
function start() {
  const districtById = new Map();
  const districtPathsByFeature = new Map();
  const errors = new Map();
  let selected = null;
  let gridLoading = null;
  let gridReady = false;
  let districtsReady = false;
  let initialExtent = null;
  let thematicBreaks = [];
  let thematicKey = 'access';
  const current = () => element('indicator').value;

  const map = L.map('map').setView([45.54, -73.64], 10);
  const panes = [
    ['grid', 410],
    ['districts', 420],
    ['parks', 430],
    ['districtOutlines', 440],
  ];
  for (const [name, order] of panes) {
    map.createPane(name).style.zIndex = order;
  }
  L.control.scale({ imperial: false }).addTo(map);

  // Le contrôle Leaflet garde la légende à l’intérieur de la carte.
  const legend = element('map-legend');
  const legendControl = L.control({ position: CONFIG.legendPosition });
  legendControl.onAdd = () => {
    L.DomEvent.disableClickPropagation(legend);
    L.DomEvent.disableScrollPropagation(legend);
    return legend;
  };
  legendControl.addTo(map);

  const basemap = L.tileLayer(CONFIG.basemap, {
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · © <a href="https://carto.com/attributions">CARTO</a>',
  }).addTo(map);

  // Le rendu Canvas est particulièrement utile pour les milliers d’hexagones.
  const gridLayer = L.geoJSON(null, {
    pane: 'grid',
    renderer: L.canvas({ pane: 'grid' }),
    bubblingMouseEvents: false,
    style: (feature) => ({
      color: CONFIG.gridOutline, weight: 0.6,
      fillColor: CONFIG.gridColors[gridClass(feature)], fillOpacity: CONFIG.fillOpacity,
    }),
    onEachFeature: (feature, path) => {
      path.on('click', ({ latlng }) => {
        const labels = {
          served: `Accès à ${CONFIG.threshold} m ou moins`,
          unserved: `Accès à plus de ${CONFIG.threshold} m`,
          empty: 'Secteur sans logement', missing: 'Donnée indisponible',
        };
        openPopup('Secteur de la grille', labels[gridClass(feature)], 'Accès par le réseau routier.', latlng);
      });
    },
  });

  function districtStyle(feature) {
    const value = indicatorValue(feature, thematicKey);
    const index = thematicBreaks.findIndex((limit) => value !== null && value <= limit);
    return {
      stroke: false,
      fill: current() !== 'grid',
      fillColor: CONFIG.districtColors[index] ?? CONFIG.missingColor,
      fillOpacity: CONFIG.fillOpacity,
    };
  }

  const districtLayer = L.geoJSON(null, {
    pane: 'districts',
    bubblingMouseEvents: false,
    style: districtStyle,
    onEachFeature: (feature, path) => {
      districtPathsByFeature.set(feature, path);
      path.on('click', ({ latlng }) => selectDistrict(feature, { coordinate: latlng }));
    },
  }).addTo(map);

  // Les contours sont au-dessus des parcs. Le remplissage reste sous les parcs.
  const districtOutlineLayer = L.geoJSON(null, {
    pane: 'districtOutlines',
    interactive: false,
    style: (feature) => ({
      fill: false,
      color: feature === selected ? CONFIG.selectionOutline : CONFIG.districtOutline,
      weight: feature === selected ? 3 : 1,
    }),
  }).addTo(map);

  const parkLayer = L.geoJSON(null, {
    pane: 'parks',
    bubblingMouseEvents: false,
    style: {
      color: CONFIG.parkOutline, weight: 1,
      fillColor: CONFIG.parkFill, fillOpacity: CONFIG.parkOpacity,
    },
    onEachFeature: (feature, path) => {
      path.on('click', ({ latlng }) => openPopup(
        feature.properties.Nom || 'Espace vert',
        feature.properties.TYPO2 || 'Type non renseigné',
        "Source : Grands parcs, parcs d'arrondissements et espaces publics. Ville de Montréal",
        latlng,
      ));
    },
  }).addTo(map);

  const popup = L.popup({ closeButton: false, maxWidth: 290 });
  const popupContent = element('popup');
  popupContent.remove();
  map.on('click', closePopup);

  async function readLayer(paths, layer) {
    for (const path of paths) {
      try {
        const response = await fetch(path);
        if (!response.ok) continue;
        const data = await response.json();
        if (data.type !== 'FeatureCollection' || !data.features?.length) continue;
        layer.addData(data); // Leaflet lit directement les coordonnées GeoJSON longitude, latitude.
        return data.features;
      } catch (error) {
        console.warn(`Lecture impossible : ${path}`, error);
      }
    }
    throw new Error(`Fichier introuvable ou illisible (${paths.join(' ou ')})`);
  }

  function status() {
    const loading = gridLoading ? ['Chargement de la grille…'] : [];
    element('status').textContent = [...loading, ...errors.values()].join(' ');
  }

  async function loadGrid() {
    if (gridReady || gridLoading) return;
    errors.delete('grid');
    gridLoading = readLayer(CONFIG.files.grid, gridLayer);
    status();
    try {
      await gridLoading;
      gridReady = true;
    } catch (error) {
      errors.set('grid', error.message);
    } finally {
      gridLoading = null;
      status();
    }
  }

  /* 4. LÉGENDE, PORTRAIT ET CLASSEMENT */
  function legendItem(label, color, outline = CONFIG.districtOutline) {
    const item = document.createElement('li');
    const swatch = textNode('span', '', 'swatch');
    swatch.style.background = color;
    swatch.style.borderColor = outline;
    swatch.setAttribute('aria-hidden', 'true');
    item.append(swatch, document.createTextNode(label));
    element('legend-items').append(item);
  }

  function renderLegend() {
    element('legend-items').replaceChildren();
    if (districtsReady) {
      // Les contours restent visibles lorsque le remplissage est désactivé.
      if (!element('show-districts').checked || current() === 'grid') {
        legendItem('Limites des quartiers', 'transparent');
      } else {
        const values = [...districtById.values()].map((feature) => indicatorValue(feature, thematicKey));
        const minimum = Math.min(...values.filter((value) => value !== null));
        thematicBreaks.forEach((limit, index) => {
          const lower = index === 0 ? minimum : thematicBreaks[index - 1];
          const range = index === 0 && lower === limit ? percent(limit)
            : `${index > 0 ? '> ' : ''}${decimal.format(lower)} à ${percent(limit)}`;
          legendItem(range, alpha(CONFIG.districtColors[index], CONFIG.fillOpacity));
        });
        if (values.includes(null)) legendItem('Donnée indisponible', CONFIG.missingColor);
      }
    }
    if (element('show-grid').checked) {
  legendItem(
    `Accès espaces verts · ≤ ${CONFIG.threshold} m`,
    alpha(CONFIG.gridColors.served, CONFIG.fillOpacity),
    CONFIG.gridOutline
  );

  legendItem(
    `Accès espaces verts · > ${CONFIG.threshold} m`,
    alpha(CONFIG.gridColors.unserved, CONFIG.fillOpacity),
    CONFIG.gridOutline
  );

  legendItem(
    'Secteur sans logement',
    alpha(CONFIG.gridColors.empty, CONFIG.fillOpacity),
    CONFIG.gridOutline
  );
}
    if (element('show-parks').checked) legendItem(
    'Espaces verts ≥ 1 ha',
    alpha(CONFIG.parkFill, CONFIG.parkOpacity),
    CONFIG.parkOutline);
    legend.hidden = element('legend-items').childElementCount === 0;
  }

  function renderProfile() {
    const profile = element('profile');
    profile.replaceChildren();
    element('profile-title').textContent = selected?.properties['nom_qr'] ?? 'Montréal';
    element('profile-subtitle').textContent = selected?.properties['nom_arr'] ?? 'Ensemble des quartiers de référence';
    if (!districtsReady) {
      profile.append(textNode('p', errors.has('districts') ? 'Résultats des quartiers indisponibles.' : 'Chargement des résultats…'));
      return;
    }
    const features = selected ? [selected] : [...districtById.values()];
    const total = features.reduce((sum, feature) => sum + Number(feature.properties['nb_jeune_qr']), 0);
    const served = features.reduce((sum, feature) => sum + Number(feature.properties['j_ac_espv']), 0);
    const accessRate = selected ? indicatorValue(selected, 'access') : total > 0 ? 100 * served / total : null;
    const key = current() === 'grid' ? 'access' : current();
    const value = selected && key !== 'access' ? indicatorValue(selected, key) : accessRate;
    const label = selected ? INDICATORS[key].label : INDICATORS.access.label;
    profile.append(textNode('p', label), textNode('p', percent(value), 'big-number'));
    if (value !== null) {
      const chart = textNode('div', '', 'chart');
      chart.style.setProperty('--share', `${value}%`);
      chart.setAttribute('aria-hidden', 'true');
      profile.append(chart);
    }
    profile.append(
      textNode('p', `${number.format(total)} jeunes de 15 à 24 ans`),
      textNode('p', `${number.format(served)} desservis · ${number.format(total - served)} non desservis`, 'hint'),
    );
    if (!selected && key !== 'access') {
      profile.append(textNode('p', "Sélectionnez un quartier pour consulter l’indicateur d'accès aux espaces verts.", 'hint'));
    }
  }

  function renderRanking() {
    const key = current() === 'grid' ? 'access' : current();
    const ascending = key !== 'unservedQ45';
    const rows = [...districtById.values()]
      .map((feature) => ({ feature, value: indicatorValue(feature, key) }))
      .filter(({ value }) => value !== null)
      .sort((a, b) => (ascending ? a.value - b.value : b.value - a.value)
        || a.feature.properties['nom_qr'].localeCompare(b.feature.properties['nom_qr'], 'fr-CA'));
    element('ranking-note').textContent = `${INDICATORS[key].label} · ordre ${ascending ? 'croissant' : 'décroissant'}`;
    element('ranking').replaceChildren(...rows.map(({ feature, value }) => {
      const item = document.createElement('li');
      const button = textNode('button', feature.properties['nom_qr']);
      button.type = 'button';
      button.append(textNode('strong', percent(value)));
      button.addEventListener('click', () => selectDistrict(feature, { zoom: true }));
      item.append(button);
      return item;
    }));
  }

  function refreshIndicator() {
    thematicKey = current() === 'grid' ? 'access' : current();
    const values = [...districtById.values()].map((feature) => indicatorValue(feature, thematicKey));
    thematicBreaks = jenks(values.filter((value) => value !== null), CONFIG.districtColors.length);
    element('indicator-note').innerHTML = INDICATORS[current()].note;
    districtLayer.setStyle(districtStyle);
    renderLegend();
    renderProfile();
    renderRanking();
  }

  function syncLayers() {
    const controls = [
      [districtLayer, 'show-districts'], [parkLayer, 'show-parks'],
      [basemap, 'show-basemap'], [gridLayer, 'show-grid'],
    ];
    for (const [layer, id] of controls) {
      if (element(id).checked) map.addLayer(layer);
      else map.removeLayer(layer);
    }
    const showGrid = element('show-grid').checked;
    if (showGrid) void loadGrid();
    renderLegend();
  }

  /* 5. INTERACTIONS : clic, recherche, classement et réinitialisation */
  function closePopup() {
    map.closePopup(popup);
  }

  function openPopup(title, body, note, coordinate) {
    popupContent.querySelector('#popup-title').textContent = title;
    popupContent.querySelector('#popup-body').textContent = body;
    popupContent.querySelector('#popup-note').textContent = note;
    popupContent.hidden = false;
    popup.setLatLng(coordinate).setContent(popupContent).openOn(map);
  }

  function selectDistrict(feature, { zoom = false, coordinate } = {}) {
    selected = feature;
    element('district-search').value = feature ? String(feature.properties['no_qr']) : '';
    districtOutlineLayer.resetStyle();
    renderProfile();
    closePopup();
    if (!feature) return;
    if (window.matchMedia('(max-width: 1000px)').matches) element('stats-panel').open = true;
    if (zoom) {
      map.fitBounds(districtPathsByFeature.get(feature).getBounds(), { padding: [35, 35], maxZoom: 14 });
    }
    if (!coordinate) return;
    const total = Number(feature.properties['nb_jeune_qr']);
    const served = Number(feature.properties['j_ac_espv']);
    const access = percent(indicatorValue(feature, 'access'));
    openPopup(feature.properties['nom_qr'],
      `${access} des 15–24 ans ont accès à un espace vert à moins de 400m de marche. Environ ${number.format(total - served)} jeunes n'ont pas accès à un espace vert à moins de 400m de marche.`,
      'Distance de marche de 400 m ou moins jusqu’à une entrée d’un espace vert d’au moins 1 ha.',
      coordinate);
  }

  function resetExtent() {
    if (initialExtent) map.fitBounds(initialExtent, { padding: [25, 25], maxZoom: 12 });
  }

  element('indicator').replaceChildren(...Object.entries(INDICATORS).map(([key, value]) => new Option(value.label, key)));
  element('indicator').addEventListener('change', () => {
    element('show-grid').checked = current() === 'grid';
    syncLayers();
    refreshIndicator();
  });
  ['show-districts', 'show-parks', 'show-grid', 'show-basemap'].forEach((id) => {
    element(id).addEventListener('change', syncLayers);
  });
  element('district-search').addEventListener('change', (event) => {
    selectDistrict(districtById.get(event.target.value) ?? null, { zoom: true });
    if (!selected) resetExtent();
  });
  element('reset').addEventListener('click', () => {
    element('indicator').value = 'access';
    element('show-grid').checked = false;
    for (const id of ['show-districts', 'show-parks', 'show-basemap']) element(id).checked = true;
    selectDistrict(null);
    syncLayers();
    refreshIndicator();
    resetExtent();
  });
  popupContent.querySelector('#close-popup').addEventListener('click', closePopup);
  element('map').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closePopup();
  });

  if (window.matchMedia('(max-width: 1000px)').matches) {
    element('filter-panel').open = false;
    element('stats-panel').open = false;
  }

  refreshIndicator();
  readLayer(CONFIG.files.districts, districtLayer).then((features) => {
    // Un seul téléchargement alimente le remplissage et les contours.
    districtOutlineLayer.addData(features);
    const sorted = [...features].sort((a, b) => a.properties['nom_qr'].localeCompare(b.properties['nom_qr'], 'fr-CA'));
    sorted.forEach((feature) => {
      const id = String(feature.properties['no_qr']);
      districtById.set(id, feature);
      element('district-search').append(new Option(feature.properties['nom_qr'], id));
    });
    districtsReady = true;
    initialExtent = districtLayer.getBounds();
    resetExtent();
    refreshIndicator();
  }).catch((error) => {
    errors.set('districts', error.message);
    status();
    renderProfile();
  });
  readLayer(CONFIG.files.parks, parkLayer).catch((error) => {
    errors.set('parks', error.message);
    status();
  });
}

element('open-method').addEventListener('click', () => element('method').showModal());
if (location.protocol === 'file:') {
  element('status').textContent = 'Ouvrez la carte sur GitHub Pages ou sur un serveur HTTP local pour charger les fichiers GeoJSON.';
} else if (typeof L === 'undefined') {
  element('status').textContent = 'Leaflet est indisponible. Vérifiez la connexion au CDN.';
} else {
  start();
}
