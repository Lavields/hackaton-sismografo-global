/* ================================================================
   Sismógrafo Global — app.js
   Vanilla JS · POO · USGS API · Chart.js · Tailwind
   ================================================================ */

// ────────────────────────────────────────────────
//  CLASE: ServicioDatos
//  Peticiones fetch, caché en localStorage, manejo de errores
// ────────────────────────────────────────────────
class ServicioDatos {
  #endpoints = [
    { key: 'all_hour',       url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson' },
    { key: 'all_day',        url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson' },
    { key: 'significant_month', url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/significant_month.geojson' },
    { key: '2.5_week',       url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_week.geojson' },
    { key: '4.5_week',       url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson' },
    { key: 'all_week',       url: 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_week.geojson' },
  ];

  #CACHE_PREFIX = 'sismografo_cache_';
  #CACHE_TTL    = 5 * 60 * 1000; // 5 minutos

  /* --- Caché  --- */
  #guardarCache(key, data) {
    const payload = { timestamp: Date.now(), data };
    localStorage.setItem(this.#CACHE_PREFIX + key, JSON.stringify(payload));
  }

  #leerCache(key) {
    const raw = localStorage.getItem(this.#CACHE_PREFIX + key);
    if (!raw) return null;
    try {
      const { timestamp, data } = JSON.parse(raw);
      if (Date.now() - timestamp < this.#CACHE_TTL) return data;
      localStorage.removeItem(this.#CACHE_PREFIX + key);
    } catch {
      localStorage.removeItem(this.#CACHE_PREFIX + key);
    }
    return null;
  }

  /* --- Fetch individual con caché--- */
  async #fetchEndpoint(endpoint) {
    const cached = this.#leerCache(endpoint.key);
    if (cached) return cached;

    const response = await fetch(endpoint.url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} — ${response.statusText} (${endpoint.key})`);
    }
    const json = await response.json();
    this.#guardarCache(endpoint.key, json);
    return json;
  }

  /* --- Consumo multiorigen con Promise.all --- */
  async obtenerDatos() {
    const resultados = await Promise.all(
      this.#endpoints.map(ep => this.#fetchEndpoint(ep))
    );

    // Mezclar features de todas las fuentes, evitando duplicados por id
    const mapa = new Map();
    for (const resultado of resultados) {
      for (const f of resultado.features) {
        mapa.set(f.id, f);
      }
    }
    const allFeatures = Array.from(mapa.values());

    // Buscar el timestamp más reciente del servidor (generated)
    const serverTime = Math.max(
      ...resultados.map(r => r.metadata?.generated || 0)
    );

    // ✅ REQUISITO ORO: Leer y exponer la propiedad `updated` de los metadatos USGS
    // La API GeoJSON del USGS incluye `metadata.updated` con la hora exacta de
    // la última actualización del feed; tomamos el más reciente de todas las fuentes.
    const serverUpdated = Math.max(
      ...resultados.map(r => r.metadata?.updated || 0)
    );

    return {
      features: allFeatures,
      metadata: {
        generated: serverTime,
        updated: serverUpdated || serverTime, // fallback a generated si no hay updated
        count: allFeatures.length,
      },
    };
  }
}

// ────────────────────────────────────────────────
//  CLASE: ControladorUI
//  Manipulación del DOM, gráficos, renderizado
// ────────────────────────────────────────────────
class ControladorUI {
  #chart = null;
  #datosGlobales = [];
  #listExpanded  = false;      // estado del acordeón del listado
  #ITEMS_VISIBLE = 8;          // cuántos mostrar por defecto

  constructor() {
    this.#initTheme();
    this.#bindEvents();
  }

  /* ==================== THEME ==================== */
  #initTheme() {
    const saved = localStorage.getItem('sismografo_theme');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = saved ? saved === 'dark' : prefersDark;
    document.documentElement.classList.toggle('dark', isDark);
  }

  toggleTheme() {
    document.documentElement.classList.add('theme-transition');
    const isDark = document.documentElement.classList.toggle('dark');
    localStorage.setItem('sismografo_theme', isDark ? 'dark' : 'light');
    setTimeout(() => document.documentElement.classList.remove('theme-transition'), 500);
    if (this.#chart) this.#updateChartColors();
  }

  /* ==================== EVENTS ==================== */
  #bindEvents() {
    document.getElementById('themeToggle').addEventListener('click', () => this.toggleTheme());
    document.getElementById('filterMag').addEventListener('change', () => this.#onFilterChange());
    document.getElementById('searchLocation').addEventListener('input', () => this.#onFilterChange());
    document.getElementById('retryBtn').addEventListener('click', () => window.location.reload());
  }

  /* ==================== LOADING / ERROR ==================== */
  mostrarCarga(show) {
    document.getElementById('loadingOverlay').classList.toggle('hidden', !show);
  }

  mostrarError(msg) {
    document.getElementById('errorMessage').textContent = msg;
    document.getElementById('errorBanner').classList.remove('hidden');
  }

  ocultarError() {
    document.getElementById('errorBanner').classList.add('hidden');
  }

  /* ==================== RENDER PRINCIPAL ==================== */
  renderizarDatos(datos) {
    this.#datosGlobales = datos.features;
    const features = datos.features;

    // --- ✅ REQUISITO ORO: Procesar la propiedad `updated` del servidor ---
    // Se prioriza `metadata.updated`; si no existe, se usa `metadata.generated`
    const tsUpdated = datos.metadata.updated ?? datos.metadata.generated;
    if (tsUpdated) {
      const date = new Date(tsUpdated);
      const el = document.getElementById('serverTimestamp');
      el.textContent = date.toLocaleString('es-CL', {
        year: 'numeric', month: 'long', day: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
      el.setAttribute('datetime', date.toISOString());
    }

    // --- Inyectar badges de período en subtítulos ---
    this.#setPeriodSubtitle('metricas-subtitle',   features, 'Resumen de actividad sísmica');
    this.#setPeriodSubtitle('grafico-subtitle',     features, 'Histograma interactivo de sismos filtrados');
    this.#setPeriodSubtitle('listado-subtitle',     features, 'Todos los eventos filtrados ordenados por tiempo');
    this.#setPeriodSubtitle('comparativa-subtitle', features, 'Comparativa visual de los sismos más potentes');

    // --- Métricas ---
    this.#renderMetrics(features);

    // --- Gráfico ---
    this.#renderChart(features);

    // --- Comparativa ---
    this.#renderComparison(features);

    // --- Listado ---
    this.#listExpanded = false;
    this.#renderList(features);

    // --- Chile ---
    this.#renderChile(features);
  }

  /* ==================== PERIOD HELPERS ==================== */
  #getPeriodLabel(features) {
    if (!features || features.length === 0) return null;
    const times = features.map(f => f.properties.time).filter(Boolean);
    if (times.length === 0) return null;
    const oldest = new Date(Math.min(...times));
    const newest = new Date(Math.max(...times));
    const fmtDate = (d) => d.toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' });
    const diffMs  = newest - oldest;
    const diffDays = Math.round(diffMs / 86400000);
    if (diffDays < 1)  return `Última hora · ${fmtDate(oldest)} → ${fmtDate(newest)}`;
    if (diffDays <= 1) return `Último día · ${fmtDate(oldest)} → ${fmtDate(newest)}`;
    if (diffDays <= 7) return `Última semana · ${fmtDate(oldest)} → ${fmtDate(newest)}`;
    return `Último mes · ${fmtDate(oldest)} → ${fmtDate(newest)}`;
  }

  #setPeriodSubtitle(id, features, baseText) {
    const el = document.getElementById(id);
    if (!el) return;
    const label = this.#getPeriodLabel(features);
    if (!label) { el.textContent = baseText; return; }
    el.innerHTML = `${baseText} &nbsp;<span class="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-brand-50 dark:bg-brand-950/60 text-brand-600 dark:text-brand-400 border border-brand-200 dark:border-brand-700/50 align-middle">📅 ${label}</span>`;
  }

  /* ==================== MÉTRICAS ==================== */
  #renderMetrics(features) {
    const formatter = new Intl.NumberFormat('es-CL');
    const fmt = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 });

    // Total
    document.getElementById('metricTotal').textContent = formatter.format(features.length);

    // Mayor magnitud — usando reduce
    const maxQuake = features.reduce((max, f) =>
      f.properties.mag > (max?.properties.mag ?? -Infinity) ? f : max, null);

    if (maxQuake) {
      document.getElementById('metricMaxMag').textContent = `M ${fmt.format(maxQuake.properties.mag)}`;
      document.getElementById('metricMaxMagLoc').textContent = maxQuake.properties.place || 'Ubicación desconocida';
    }

    // Más reciente — usando sort
    const sorted = [...features].sort((a, b) => b.properties.time - a.properties.time);
    const latest = sorted[0];
    if (latest) {
      document.getElementById('metricLatest').textContent = `M ${fmt.format(latest.properties.mag)}`;
      const relTime = this.#timeAgo(latest.properties.time);
      document.getElementById('metricLatestTime').textContent = `${latest.properties.place || ''} — ${relTime}`;
    }

    // Alertas tsunami — usando filter + reduce
    const tsunamiCount = features
      .filter(f => f.properties.tsunami > 0)
      .reduce((acc) => acc + 1, 0);
    document.getElementById('metricTsunami').textContent = formatter.format(tsunamiCount);

    // ✅ REQUISITO PLATA: Uso de .find() sobre el array de features
    // Busca el PRIMER sismo significativo (mag ≥ 5.0) o con alerta de tsunami
    // y procesa su propiedad `updated` para mostrar cuándo fue actualizado por el USGS
    const sismoDestacado = features.find(
      f => f.properties.mag >= 5.0 || f.properties.tsunami > 0
    );

    // ✅ REQUISITO ORO: Procesar la propiedad `updated` del evento encontrado
    if (sismoDestacado?.properties?.updated) {
      const updatedDate = new Date(sismoDestacado.properties.updated);
      const updatedStr  = updatedDate.toLocaleString('es-CL', {
        day: '2-digit', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      });
      // Actualizar el timestamp del servidor con el `updated` más reciente detectado
      const serverEl = document.getElementById('serverTimestamp');
      if (serverEl && !serverEl.dataset.overridden) {
        // Solo sobreescribimos si el sismo tiene un `updated` más reciente
        const currentTs = new Date(serverEl.getAttribute('datetime') || 0).getTime();
        if (sismoDestacado.properties.updated > currentTs) {
          serverEl.textContent = updatedStr;
          serverEl.setAttribute('datetime', updatedDate.toISOString());
          serverEl.dataset.overridden = 'updated'; // marca la fuente como `updated`
        }
      }
      // Inyectar badge informativo en la métrica de sismo más reciente
      const latestTimeEl = document.getElementById('metricLatestTime');
      if (latestTimeEl && sismoDestacado.properties.place) {
        const updatedLabel = `Última actualización USGS (updated): ${updatedStr}`;
        latestTimeEl.setAttribute('title', updatedLabel);
      }
    }
  }

  /* ==================== CHART ==================== */
  #renderChart(features) {
    const ctx = document.getElementById('magnitudeChart').getContext('2d');
    const isDark = document.documentElement.classList.contains('dark');
    const data = this.#buildHistogramData(features);

    if (this.#chart) this.#chart.destroy();

    this.#chart = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: data.labels,
        datasets: [{
          label: 'Cantidad de sismos',
          data: data.values,
          backgroundColor: data.labels.map((_, i) => {
            const colors = isDark
              ? ['#338bff', '#59b0ff', '#8ecdff', '#f59e0b', '#ef4444', '#dc2626', '#991b1b']
              : ['#1a6af5', '#338bff', '#59b0ff', '#f59e0b', '#ef4444', '#dc2626', '#991b1b'];
            return colors[i % colors.length];
          }),
          borderRadius: 8,
          borderSkipped: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: isDark ? '#1e293b' : '#ffffff',
            titleColor: isDark ? '#f1f5f9' : '#0f172a',
            bodyColor: isDark ? '#94a3b8' : '#475569',
            borderColor: isDark ? '#334155' : '#e2e8f0',
            borderWidth: 1,
            cornerRadius: 10,
            padding: 12,
          },
        },
        scales: {
          x: {
            title: { display: true, text: 'Rango de Magnitud', color: isDark ? '#94a3b8' : '#64748b' },
            ticks: { color: isDark ? '#94a3b8' : '#64748b' },
            grid: { display: false },
          },
          y: {
            title: { display: true, text: 'Cantidad', color: isDark ? '#94a3b8' : '#64748b' },
            ticks: { color: isDark ? '#94a3b8' : '#64748b', stepSize: 1 },
            grid: { color: isDark ? '#1e293b' : '#f1f5f9' },
            beginAtZero: true,
          },
        },
      },
    });

    document.getElementById('chartCount').textContent = `Mostrando ${data.total} sismos en el histograma`;
  }

  #buildHistogramData(features) {
    const ranges = [
      { label: '0–1', min: 0,    max: 1 },
      { label: '1–2', min: 1,    max: 2 },
      { label: '2–3', min: 2,    max: 3 },
      { label: '3–4', min: 3,    max: 4 },
      { label: '4–5', min: 4,    max: 5 },
      { label: '5–6', min: 5,    max: 6 },
      { label: '6+',  min: 6,    max: Infinity },
    ];
    const values = ranges.map(r =>
      features.filter(f => {
        const mag = f.properties.mag ?? 0;
        return mag >= r.min && mag < r.max;
      }).length
    );
    return { labels: ranges.map(r => r.label), values, total: features.length };
  }

  #updateChartColors() {
    if (this.#chart) {
      const isDark = document.documentElement.classList.contains('dark');
      this.#chart.options.scales.x.title.color = isDark ? '#94a3b8' : '#64748b';
      this.#chart.options.scales.x.ticks.color = isDark ? '#94a3b8' : '#64748b';
      this.#chart.options.scales.y.title.color = isDark ? '#94a3b8' : '#64748b';
      this.#chart.options.scales.y.ticks.color = isDark ? '#94a3b8' : '#64748b';
      this.#chart.options.scales.y.grid.color = isDark ? '#1e293b' : '#f1f5f9';
      this.#chart.update();
    }
  }

  /* ==================== FILTERING ==================== */
  #getFilteredFeatures() {
    const magMin = parseFloat(document.getElementById('filterMag').value);
    const search = document.getElementById('searchLocation').value.trim().toLowerCase();

    //  filter()
    let filtered = this.#datosGlobales.filter(f => {
      const mag = f.properties.mag ?? 0;
      if (mag < magMin) return false;
      if (search && !(f.properties.place || '').toLowerCase().includes(search)) return false;
      return true;
    });

    // sort() por magnitud descendente
    filtered.sort((a, b) => (b.properties.mag ?? 0) - (a.properties.mag ?? 0));

    return filtered;
  }

  #onFilterChange() {
    const filtered = this.#getFilteredFeatures();
    this.#renderChart(filtered);
    this.#renderList(filtered);
    this.#renderComparison(filtered);
  }

  /* ==================== COMPARISON BARS ==================== */
  #renderComparison(features) {
    const container = document.getElementById('comparisonBars');
    const formatter = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 });

    // sort() + slice() — top 10
    const top10 = [...features]
      .sort((a, b) => (b.properties.mag ?? 0) - (a.properties.mag ?? 0))
      .slice(0, 10);

    if (top10.length === 0) {
      container.innerHTML = '<p class="text-center text-slate-400 dark:text-slate-500 py-8">No hay datos para mostrar</p>';
      return;
    }

    const maxMag = top10[0].properties.mag || 1;

    // map() — with rank, color-coded bar, and severity label
    container.innerHTML = top10.map((q, i) => {
      const mag = q.properties.mag ?? 0;
      const pct = Math.min((mag / maxMag) * 100, 100);
      let barColor, severityLabel, severityClass;
      if (mag >= 6) {
        barColor = 'from-red-500 to-rose-600'; severityLabel = 'Fuerte'; severityClass = 'text-red-500 dark:text-red-400 bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800/40';
      } else if (mag >= 4.5) {
        barColor = 'from-orange-400 to-orange-600'; severityLabel = 'Moderado'; severityClass = 'text-orange-500 dark:text-orange-400 bg-orange-50 dark:bg-orange-950/50 border-orange-200 dark:border-orange-800/40';
      } else if (mag >= 3) {
        barColor = 'from-amber-400 to-yellow-500'; severityLabel = 'Leve'; severityClass = 'text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800/40';
      } else {
        barColor = 'from-brand-400 to-brand-600'; severityLabel = 'Micro'; severityClass = 'text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-950/50 border-brand-200 dark:border-brand-800/40';
      }
      const medals = ['🥇','🥈','🥉'];
      const rankDisplay = i < 3 ? medals[i] : `<span class="text-slate-400 dark:text-slate-500 font-mono text-sm">#${i+1}</span>`;
      return `
        <div class="flex items-center gap-2 group min-w-0">
          <div class="w-7 text-center flex-shrink-0">${rankDisplay}</div>
          <div class="flex-1 min-w-0 space-y-1.5">
            <div class="flex items-center justify-between gap-2 text-sm min-w-0">
              <span class="font-medium truncate min-w-0 flex-1 group-hover:text-brand-600 dark:group-hover:text-brand-400 transition-colors">${q.properties.place || 'Desconocido'}</span>
              <div class="flex items-center gap-1.5 flex-shrink-0">
                <span class="hidden sm:inline-flex text-[11px] font-semibold px-2 py-0.5 rounded-full border ${severityClass}">${severityLabel}</span>
                <span class="font-bold tabular-nums text-slate-700 dark:text-slate-200 text-sm">M ${formatter.format(mag)}</span>
              </div>
            </div>
            <div class="h-2.5 bg-slate-100 dark:bg-slate-700/80 rounded-full overflow-hidden w-full">
              <div class="h-full bg-gradient-to-r ${barColor} rounded-full progress-animated shadow-sm" style="width: ${pct}%"></div>
            </div>
          </div>
        </div>`;
    }).join('');
  }

  /* ==================== QUAKE LIST ==================== */
  #renderList(features) {
    const container  = document.getElementById('quakeList');
    const countEl    = document.getElementById('listCount');
    const toggleBtn  = document.getElementById('listToggleBtn');
    const formatter  = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 });
    const VISIBLE    = this.#ITEMS_VISIBLE;

    // sort() por tiempo descendente
    const sorted = [...features].sort((a, b) => b.properties.time - a.properties.time);

    // Actualizar badge contador
    if (countEl) countEl.textContent = `${sorted.length} evento${sorted.length !== 1 ? 's' : ''}`;

    if (sorted.length === 0) {
      container.innerHTML = '<p class="text-center text-slate-400 dark:text-slate-500 py-10 bg-white dark:bg-slate-800/40 rounded-2xl border border-slate-200/80 dark:border-slate-700/30">No se encontraron sismos con los filtros actuales.</p>';
      if (toggleBtn) toggleBtn.classList.add('hidden');
      return;
    }

    // Renderizar tarjeta individual
    const makeCard = (q, i, hidden = false) => {
      const p   = q.properties;
      const mag = p.mag ?? 0;
      let magBg, magText, severity;
      if (mag >= 6)        { magBg = 'bg-red-50 dark:bg-red-950/60';    magText = 'text-red-600 dark:text-red-400';    severity = 'Fuerte'; }
      else if (mag >= 4.5) { magBg = 'bg-orange-50 dark:bg-orange-950/60'; magText = 'text-orange-600 dark:text-orange-400'; severity = 'Moderado'; }
      else if (mag >= 2.5) { magBg = 'bg-amber-50 dark:bg-amber-950/60';  magText = 'text-amber-600 dark:text-amber-400';  severity = 'Leve'; }
      else                 { magBg = 'bg-brand-50 dark:bg-brand-950/60';  magText = 'text-brand-600 dark:text-brand-400'; severity = 'Micro'; }
      const tsunami   = p.tsunami > 0
        ? '<span class="inline-flex items-center gap-1 text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 rounded-full border border-rose-200 dark:border-rose-800/50">⚠ Tsunami</span>'
        : '';
      const depth     = q.geometry?.coordinates?.[2];
      const depthStr  = depth != null ? `${formatter.format(depth)} km` : '—';
      const depthIcon = depth != null && depth > 70 ? '🟣' : depth != null && depth > 30 ? '🟡' : '🟢';
      const usgsLink  = p.url
        ? `<a href="${p.url}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 text-xs font-medium text-brand-600 dark:text-brand-400 hover:underline flex-shrink-0">USGS <svg class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6M15 3h6v6M10 14L21 3"/></svg></a>`
        : '';
      const delay = Math.min(i * 25, 300);
      const hiddenClass = hidden ? 'list-extra hidden' : '';
      return `
        <article class="quake-border bg-white dark:bg-slate-800/40 rounded-xl p-4 shadow-sm flex flex-col sm:flex-row sm:items-center gap-4 ${hiddenClass}"
                 style="animation: fade-in-up 0.4s ease-out ${delay}ms both">
          <div class="w-16 h-16 rounded-xl ${magBg} ${magText} flex flex-col items-center justify-center flex-shrink-0 ring-1 ring-current/20">
            <span class="text-xl font-extrabold leading-none">${formatter.format(mag)}</span>
            <span class="text-[10px] font-semibold mt-0.5 opacity-70">${severity}</span>
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="font-semibold text-sm">${p.place || 'Ubicación desconocida'}</h3>
              ${tsunami}
            </div>
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-1.5 flex items-center gap-3">
              <span>🕐 ${new Date(p.time).toLocaleString('es-CL')}</span>
              <span>${depthIcon} Prof: ${depthStr}</span>
            </p>
          </div>
          ${usgsLink}
        </article>`;
    };

    // Pintar visible + ocultos
    const visible = sorted.slice(0, VISIBLE);
    const extra   = sorted.slice(VISIBLE);
    container.innerHTML =
      visible.map((q, i) => makeCard(q, i, false)).join('') +
      extra.map((q, i)   => makeCard(q, i + VISIBLE, true)).join('');

    // Botón colapsar/expandir
    if (toggleBtn) {
      if (extra.length === 0) {
        toggleBtn.classList.add('hidden');
      } else {
        toggleBtn.classList.remove('hidden');
        // actualizar texto y estado visual
        this.#updateToggleBtn(toggleBtn, extra.length);
        // re-bind (clonar para limpiar listeners previos)
        const newBtn = toggleBtn.cloneNode(true);
        toggleBtn.replaceWith(newBtn);
        this.#updateToggleBtn(newBtn, extra.length);
        newBtn.addEventListener('click', () => {
          this.#listExpanded = !this.#listExpanded;
          document.querySelectorAll('#quakeList .list-extra').forEach(el => {
            el.classList.toggle('hidden', !this.#listExpanded);
          });
          this.#updateToggleBtn(newBtn, extra.length);
        });
      }
    }
  }

  #updateToggleBtn(btn, extraCount) {
    if (this.#listExpanded) {
      btn.innerHTML = `<svg class="w-4 h-4 transition-transform rotate-180" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg> Colapsar lista`;
      btn.classList.replace('bg-slate-100','bg-brand-50');
      btn.classList.replace('dark:bg-slate-800','dark:bg-brand-950/60');
      btn.classList.replace('text-slate-600','text-brand-600');
      btn.classList.replace('dark:text-slate-300','dark:text-brand-400');
    } else {
      btn.innerHTML = `<svg class="w-4 h-4 transition-transform" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7"/></svg> Ver ${extraCount} más`;
      btn.classList.replace('bg-brand-50','bg-slate-100');
      btn.classList.replace('dark:bg-brand-950/60','dark:bg-slate-800');
      btn.classList.replace('text-brand-600','text-slate-600');
      btn.classList.replace('dark:text-brand-400','dark:text-slate-300');
    }
  }

  /* ==================== CHILE FILTER ==================== */
  #renderChile(features) {
    const container = document.getElementById('chileList');
    const countEl   = document.getElementById('chileCount');
    const subtitleEl = document.getElementById('chile-subtitle');
    const formatter  = new Intl.NumberFormat('es-CL', { maximumFractionDigits: 1 });

    // Doble estrategia de detección:
    // 1) Nombre contiene "chile"   2) Coordenadas dentro del bounding box de Chile
    const esChile = (f) => {
      if ((f.properties.place || '').toLowerCase().includes('chile')) return true;
      const coords = f.geometry?.coordinates;
      if (!coords) return false;
      const [lon, lat] = coords;
      return lat >= -56 && lat <= -17 && lon >= -76 && lon <= -65;
    };

    const chileFeatures = features.filter(esChile);
    chileFeatures.sort((a, b) => (b.properties.mag ?? 0) - (a.properties.mag ?? 0));

    countEl.textContent = `${chileFeatures.length} evento${chileFeatures.length !== 1 ? 's' : ''}`;

    // Badge de período para Chile
    if (subtitleEl) this.#setPeriodSubtitle('chile-subtitle', chileFeatures, 'Eventos con epicentro en territorio chileno');

    if (chileFeatures.length === 0) {
      container.innerHTML = '<p class="text-center text-slate-400 dark:text-slate-500 py-10 bg-white dark:bg-slate-800/40 rounded-2xl border border-slate-200/80 dark:border-slate-700/30">No se detectaron sismos en Chile en este período.</p>';
      return;
    }

    container.innerHTML = chileFeatures.map((q, i) => {
      const p   = q.properties;
      const mag = p.mag ?? 0;
      const depth    = q.geometry?.coordinates?.[2];
      const depthStr = depth != null ? `${formatter.format(depth)} km` : '—';
      const depthIcon = depth != null && depth > 70 ? '🟣' : depth != null && depth > 30 ? '🟡' : '🟢';
      let magBg, magText, severity;
      if (mag >= 6)        { magBg = 'bg-red-50 dark:bg-red-950/60';    magText = 'text-red-600 dark:text-red-400';    severity = 'Fuerte'; }
      else if (mag >= 4.5) { magBg = 'bg-orange-50 dark:bg-orange-950/60'; magText = 'text-orange-600 dark:text-orange-400'; severity = 'Moderado'; }
      else if (mag >= 2.5) { magBg = 'bg-amber-50 dark:bg-amber-950/60';  magText = 'text-amber-600 dark:text-amber-400';  severity = 'Leve'; }
      else                 { magBg = 'bg-brand-50 dark:bg-brand-950/60';  magText = 'text-brand-600 dark:text-brand-400'; severity = 'Micro'; }
      const tsunami = p.tsunami > 0
        ? '<span class="inline-flex items-center gap-1 text-xs font-bold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/60 px-2 py-0.5 rounded-full border border-rose-200 dark:border-rose-800/50">⚠ Tsunami</span>'
        : '';
      const delay = Math.min(i * 40, 400);
      return `
        <article class="quake-border bg-white dark:bg-slate-800/40 rounded-xl p-4 shadow-sm flex flex-col sm:flex-row sm:items-center gap-4"
                 style="animation: fade-in-up 0.4s ease-out ${delay}ms both">
          <div class="w-16 h-16 rounded-xl ${magBg} ${magText} flex flex-col items-center justify-center flex-shrink-0 ring-1 ring-current/20">
            <span class="text-xl font-extrabold leading-none">${formatter.format(mag)}</span>
            <span class="text-[10px] font-semibold mt-0.5 opacity-70">${severity}</span>
          </div>
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="font-semibold text-sm">${p.place || 'Chile'}</h3>
              ${tsunami}
            </div>
            <p class="text-xs text-slate-500 dark:text-slate-400 mt-1.5 flex items-center gap-3">
              <span>🕐 ${new Date(p.time).toLocaleString('es-CL')}</span>
              <span>${depthIcon} Prof: ${depthStr}</span>
            </p>
          </div>
          ${p.url ? `<a href="${p.url}" target="_blank" rel="noopener noreferrer"
             class="inline-flex items-center gap-1 text-xs font-medium text-brand-600 dark:text-brand-400 hover:underline flex-shrink-0">
            Ver en USGS
            <svg class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6M15 3h6v6M10 14L21 3"/></svg>
          </a>` : ''}
        </article>`;
    }).join('');
  }

  /* ==================== HELPERS ==================== */
  #timeAgo(timestamp) {
    const diff = Date.now() - timestamp;
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'hace unos segundos';
    if (mins < 60) return `hace ${mins} min`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `hace ${hrs}h ${mins % 60}m`;
    const days = Math.floor(hrs / 24);
    return `hace ${days}d ${hrs % 24}h`;
  }
}

// ────────────────────────────────────────────────
//  INICIALIZACIÓN
// ────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  const servicio  = new ServicioDatos();
  const ui        = new ControladorUI();

  try {
    ui.mostrarCarga(true);
    ui.ocultarError();

    const datos = await servicio.obtenerDatos();
    ui.renderizarDatos(datos);
  } catch (err) {
    console.error('Error cargando datos sísmicos:', err);

    let msg = err.message;
    if (!navigator.onLine) {
      msg = 'Sin conexión a internet. Verifica tu red y vuelve a intentar.';
    } else if (err.message.includes('Failed to fetch') || err.message.includes('NetworkError')) {
      msg = 'No se pudo conectar al servidor del USGS. Puede ser un problema de CORS o red.';
    }
    ui.mostrarError(msg);
  } finally {
    ui.mostrarCarga(false);
  }
});
