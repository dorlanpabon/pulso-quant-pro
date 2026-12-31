/**
 * PULSO QUANT PRO v3.0 — Cliente Tiempo Real (EventSource SSE)
 * Matriz 5m/15m/30m/1h · Consejo 8 Leyendas · IA Dual · PIN Remoto · Canvas HD.
 */

const state = {
  dashboard: null,
  tournament: null,
  prodInfo: null,
  cloudEngine: null,
  selectedSymbol: 'BTCUSDT',
  councilSymbol: 'BTCUSDT',
  lastPrices: {},
  pin: sessionStorage.getItem('pulso_pin') || ''
};

const fmtCop = (v) => `${Number(v) < 0 ? '-' : ''}$${Math.round(Math.abs(Number(v) || 0)).toLocaleString('es-CO')} COP`;
const fmtSignedCop = (v) => `${Number(v) >= 0 ? '+' : ''}${fmtCop(v)}`;
const fmtPct = (v) => `${Number(v) >= 0 ? '+' : ''}${(Number(v) || 0).toFixed(2)}%`;
const fmtUsd = (v) => `$${Math.round(Number(v) || 0).toLocaleString('es-CO')}`;
const fmtLevel = (v) => (v == null ? '—' : `$${Number(Number(v).toPrecision(8))}`);

async function api(path, options = {}) {
  const relPath = path.startsWith('/') ? `.${path}` : path;
  if (state.cloudEngine) {
    return handleCloudApi(path, options);
  }
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.pin) headers['x-pulso-pin'] = state.pin;
  const res = await fetch(relPath, { ...options, headers });
  const json = await res.json();
  if (res.status === 401 && json.requiresPin) {
    document.getElementById('pin-dialog').showModal();
    throw new Error(json.error || 'Ingresa tu PIN de Producción.');
  }
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || `Error HTTP ${res.status}`);
  }
  return json.data;
}

async function handleCloudApi(path, options = {}) {
  const body = options.body ? JSON.parse(options.body) : {};
  const eng = state.cloudEngine;
  if (path === '/api/dashboard') return eng.getDashboard();
  if (path === '/api/scan') return eng.scanAll();
  if (path === '/api/tournament') return eng.runTournament(body);
  if (path === '/api/production-readiness') return eng.getProductionReadiness();
  if (path === '/api/forward-test') return eng.runForwardSuite(body);
  if (path === '/api/omega/audit-125d') return eng.runOmegaMultiMonthAudit(body);
  if (path === '/api/arbitrage') return eng.runArbitrage();
  if (path === '/api/flash/stress-fear100') return eng.runFear100Stress();
  if (path === '/api/fees/calculate') return eng.calculateFees(body);
  if (path === '/api/ai/analyze') return eng.analyzeAi(body.symbol || 'BTCUSDT');
  if (path === '/api/trade/open') return eng.openPosition(body);
  if (path === '/api/trade/close') return eng.closePosition(body.positionId);
  if (path === '/api/trade/panic-close') return eng.panicCloseAll();
  if (path === '/api/portfolio/reset') return eng.resetPortfolio(body.capitalCop);
  if (path === '/api/settings') return eng.updateSettings(body);
  if (path === '/api/production-info') {
    return {
      isRemote: false,
      publicUrl: window.location.href,
      localUrl: window.location.href,
      productionPin: null
    };
  }
  throw new Error('Para Binance API con dinero real o Telegram, usa la instancia conectada al servidor Node.');
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 4500);
}

// ============================================================================
// TABS ACCESIBLES (modern-web-guidance: tabs + beforematch)
// ============================================================================
function initTabs() {
  const tabs = [...document.querySelectorAll('.tablist [role="tab"]')];
  const panels = [...document.querySelectorAll('[role="tabpanel"]')];

  function selectTab(targetTab, shouldFocus = false) {
    for (const tab of tabs) {
      const sel = tab === targetTab;
      tab.setAttribute('aria-selected', String(sel));
      tab.toggleAttribute('focusgroupstart', sel);
    }
    for (const panel of panels) {
      const matches = panel.getAttribute('aria-labelledby') === targetTab.id;
      if (matches) {
        panel.hidden = false;
        panel.setAttribute('tabindex', '0');
      } else {
        panel.hidden = 'until-found';
        panel.removeAttribute('tabindex');
      }
    }
    targetTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (shouldFocus) targetTab.focus();
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', (e) => {
      const idx = tabs.indexOf(tab);
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        selectTab(tabs[(idx + 1) % tabs.length], true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        selectTab(tabs[(idx - 1 + tabs.length) % tabs.length], true);
      }
    });
  }

  for (const panel of panels) {
    panel.addEventListener('beforematch', () => {
      const owner = tabs.find((t) => t.id === panel.getAttribute('aria-labelledby'));
      if (owner) selectTab(owner);
    });
  }
}

// ============================================================================
// DIALOGS NATIVOS + FALLBACK LIGHT-DISMISS (modern-web-guidance: dialog)
// ============================================================================
function initDialogs() {
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = outside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && outside(e, dialog)) dialog.close();
      });
    }
  }

  const panicDialog = document.getElementById('panic-dialog');
  document.getElementById('btn-panic-open').addEventListener('click', () => panicDialog.showModal());
  panicDialog.addEventListener('close', async () => {
    const val = panicDialog.returnValue;
    panicDialog.returnValue = '';
    if (val === 'confirm') {
      try {
        const res = await api('/api/trade/panic-close', { method: 'POST', body: '{}' });
        state.dashboard = res.dashboard;
        renderDashboard();
        showToast(`Liquidación completada: ${res.closedCount} posición(es) cerradas.`);
      } catch (err) {
        showToast(err.message);
      }
    }
  });

  const resetDialog = document.getElementById('reset-dialog');
  document.getElementById('btn-reset-open').addEventListener('click', () => {
    document.getElementById('reset-capital-input').value = Math.round(state.dashboard?.portfolio?.initialCapitalCop || 150000);
    resetDialog.showModal();
  });
  resetDialog.addEventListener('close', async () => {
    const val = resetDialog.returnValue;
    resetDialog.returnValue = '';
    if (val === 'confirm') {
      const cap = Number(document.getElementById('reset-capital-input').value) || 150000;
      try {
        state.dashboard = await api('/api/portfolio/reset', { method: 'POST', body: JSON.stringify({ capitalCop: cap }) });
        renderDashboard();
        showToast(`Cartera reiniciada con ${fmtCop(cap)}.`);
      } catch (err) {
        showToast(err.message);
      }
    }
  });

  const pinDialog = document.getElementById('pin-dialog');
  document.getElementById('btn-pin-open').addEventListener('click', () => pinDialog.showModal());
  pinDialog.addEventListener('close', async () => {
    const val = pinDialog.returnValue;
    pinDialog.returnValue = '';
    if (val === 'confirm') {
      const candidate = document.getElementById('pin-input').value.trim().toUpperCase();
      try {
        await api('/api/auth/verify-pin', { method: 'POST', body: JSON.stringify({ pin: candidate }) });
        state.pin = candidate;
        sessionStorage.setItem('pulso_pin', candidate);
        location.reload(); // la cartera y el tiempo real se piden de nuevo, ya con el PIN
      } catch (err) {
        showToast(err.message);
      }
    }
  });
}

// ============================================================================
// STREAMING EN TIEMPO REAL (EventSource SSE)
// ============================================================================
function connectRealtimeStream() {
  const es = new EventSource('./api/stream');

  es.addEventListener('tick', (ev) => {
    const data = JSON.parse(ev.data);
    updateWsBadge(data.realtime);
    if (!state.dashboard) return;

    if (data.usdtCopRate) {
      state.dashboard.colombia.usdtCopRate = data.usdtCopRate;
      document.getElementById('kpi-usdtcop').textContent = `$${Math.round(data.usdtCopRate).toLocaleString('es-CO')} COP`;
    }

    if (data.portfolio) {
      state.dashboard.portfolio = { ...state.dashboard.portfolio, ...data.portfolio };
      renderPortfolioKpis(state.dashboard.portfolio);
      renderOpenPositions(data.portfolio.openPositions || []);
    }

    // Actualizar celdas Ask/Bid en vivo con flash verde/rojo
    if (data.prices) {
      for (const [sym, p] of Object.entries(data.prices)) {
        const cell = document.querySelector(`[data-price-cell="${sym}"]`);
        const prevAsk = state.lastPrices[sym];
        state.lastPrices[sym] = p.askPrice;
        if (cell) {
          cell.textContent = `$${p.askPrice} / $${p.bidPrice}`;
          if (prevAsk != null && p.askPrice !== prevAsk) {
            cell.classList.remove('flash-up', 'flash-down');
            cell.classList.add(p.askPrice > prevAsk ? 'flash-up' : 'flash-down');
          }
        }
      }
    }

    // Actualizar la última vela en formación del gráfico Canvas en tiempo real
    const liveCandle = data.latestCandles?.[state.selectedSymbol];
    const arr = state.dashboard.candlesBySymbol?.[state.selectedSymbol];
    if (liveCandle && arr && arr.length) {
      const last = arr[arr.length - 1];
      if (liveCandle.openTime === last.openTime) arr[arr.length - 1] = liveCandle;
      else if (liveCandle.openTime > last.openTime) {
        arr.push(liveCandle);
        if (arr.length > 110) arr.shift();
      }
      drawCandleChart();
    }
  });

  es.addEventListener('matrix', (ev) => {
    const data = JSON.parse(ev.data);
    if (!state.dashboard || !data.mtfMatrix) return;
    state.dashboard.mtfMatrix = data.mtfMatrix;
    if (data.omegaStatus) {
      state.dashboard.omegaStatus = data.omegaStatus;
      renderOmegaAutopilot(data.omegaStatus);
    }
    if (data.trend) {
      state.dashboard.trend = data.trend;
      renderTrend(data.trend);
    }
    renderMtfTable(data.mtfMatrix);
    renderLegendsCouncil();
  });

  es.addEventListener('rebound', (ev) => {
    if (!state.dashboard) return;
    state.dashboard.rebound = JSON.parse(ev.data);
    renderRebound(state.dashboard.rebound);
  });

  es.addEventListener('flash', (ev) => {
    if (!state.dashboard) return;
    state.dashboard.flash = JSON.parse(ev.data);
    renderFlash(state.dashboard.flash);
  });

  es.addEventListener('trade', (ev) => {
    const data = JSON.parse(ev.data);
    if (data.type === 'TP1_LOCK') {
      showToast(`TP1 asegurado en ${data.symbol}: 60% cerrado y Stop movido a Break-Even.`);
    } else if (data.type === 'OPEN') {
      showToast(`Posición ${data.position.side} abierta en ${data.symbol}.`);
    } else if (data.type === 'CLOSE') {
      showToast(`Cierre ${data.trade.symbol}: ${fmtSignedCop(data.trade.netPnlCop)} (${fmtPct(data.trade.pnlPct)})`);
    } else if (data.type === 'STRATEGY') {
      showToast(data.message);
    }
    api('/api/dashboard').then((d) => {
      state.dashboard = d;
      renderDashboard();
    }).catch(() => {});
  });

  es.onerror = () => {
    const pill = document.getElementById('ws-live-pill');
    pill.innerHTML = '<span class="pulse-dot" aria-hidden="true"></span> RECONECTANDO STREAM...';
    // Si el servidor se reinicia, el navegador puede dar la conexión por cerrada y no volver a intentarlo
    if (es.readyState === EventSource.CLOSED) setTimeout(connectRealtimeStream, 5000);
  };
}

function updateWsBadge(rt) {
  const pill = document.getElementById('ws-live-pill');
  if (!rt) return;
  if (rt.connected) {
    pill.innerHTML = `<span class="pulse-dot" aria-hidden="true"></span> TIEMPO REAL WSS (${rt.ticksPerSecond} ticks/s)`;
    document.getElementById('kpi-fng-label').textContent =
      `${state.dashboard?.colombia?.fearGreed?.spanishLabel || 'Vivo'} · ${rt.ticksReceived.toLocaleString('es-CO')} ticks`;
  } else {
    pill.innerHTML = '<span class="pulse-dot" aria-hidden="true"></span> SINCRONIZANDO WSS...';
  }
}

// ============================================================================
// RENDER PRINCIPAL
// ============================================================================
function renderDashboard() {
  const d = state.dashboard;
  if (!d) return;

  updateWsBadge(d.realtime);
  renderPortfolioKpis(d.portfolio);
  renderFlash(d.flash);
  renderTrend(d.trend);
  renderRebound(d.rebound);

  const c = d.colombia;
  document.getElementById('kpi-usdtcop').textContent = `$${Math.round(c.usdtCopRate).toLocaleString('es-CO')} COP`;
  document.getElementById('kpi-fx-advice').textContent = `TRM $${Math.round(c.trmUsdCop).toLocaleString('es-CO')} (${fmtPct(c.usdtPremiumPct)})`;
  document.getElementById('kpi-fng').textContent = `${c.fearGreed.value} / 100`;

  document.getElementById('live-tf-select').value = d.settings.interval;
  document.getElementById('live-direction-select').value = String(Boolean(d.settings.allowShort));

  const modeSelect = document.getElementById('set-mode');
  if (![...modeSelect.options].some((o) => o.value === d.settings.mode)) {
    modeSelect.add(new Option(`${d.settings.mode} — Conectado a Binance`, d.settings.mode));
  }
  modeSelect.value = d.settings.mode;
  document.getElementById('strategy-engine-group').hidden = !d.settings.strategyEngine;
  if (d.settings.strategyEngine) document.getElementById('set-strategy-engine').value = d.settings.strategyEngine;
  document.getElementById('set-auto-paper').checked = Boolean(d.settings.autoPaperExecute);
  document.getElementById('set-partial-tp1').checked = Boolean(d.settings.enablePartialTp1);
  if (document.getElementById('set-hard-stop')) {
    document.getElementById('set-hard-stop').checked = d.settings.enableExchangeHardStop !== false;
  }
  if (document.getElementById('set-pilot-cap') && d.settings.pilotCapitalCapCop) {
    document.getElementById('set-pilot-cap').value = d.settings.pilotCapitalCapCop;
  }
  if (document.getElementById('set-max-order') && d.settings.maxOrderCop) {
    document.getElementById('set-max-order').value = d.settings.maxOrderCop;
  }
  document.getElementById('set-max-daily').value = d.settings.riskGuards.maxDailyLossPct;
  document.getElementById('set-max-dd').value = d.settings.riskGuards.maxDrawdownPct;
  if (document.getElementById('set-flash-dd')) {
    document.getElementById('set-flash-dd').value = d.settings.riskGuards.flashMaxDrawdownPct || 18;
  }
  document.getElementById('set-trend-dd').value = d.settings.riskGuards.trendMaxDrawdownPct || 35;
  document.getElementById('set-rebound-dd').value = d.settings.riskGuards.reboundMaxDrawdownPct || 50;
  document.getElementById('masked-key-hint').textContent = d.settings.hasBinanceKeys
    ? `(Guardada: ${d.settings.binanceApiKeyMasked})`
    : '(Sin configurar)';
  document.getElementById('gemini-hint').textContent = d.settings.hasGeminiKey
    ? '(Gemini 3.8 Flash ACTIVO)'
    : '(Opcional — ML local activo)';
  if (d.settings.telegramChatId) document.getElementById('set-tg-chat').value = d.settings.telegramChatId;

  renderMtfTable(d.mtfMatrix || []);
  if (d.omegaStatus) renderOmegaAutopilot(d.omegaStatus);
  if (d.omega125dAudit) renderOmega125dAudit(d.omega125dAudit);
  renderOpenPositions(d.portfolio.openPositions || []);
  renderClosedTrades(d.portfolio.closedTrades || []);
  renderEvents(d.events || []);
  renderLegendsCouncil();
  if (d.productionReadiness) renderProductionReadiness(d.productionReadiness);
  drawCandleChart();
}

const STRATEGY_MODES = {
  PAPER_PRO: 'SIMULACIÓN EN VIVO',
  TESTNET_SPOT: 'BINANCE SPOT TESTNET',
  TESTNET_FUTURES: 'BINANCE FUTURES 1X TESTNET',
  LIVE_SPOT: 'DINERO REAL SPOT'
};
const strategyMode = ({ canTrade }) => (canTrade ? STRATEGY_MODES[state.dashboard.settings.mode] || state.dashboard.settings.mode : 'SOLO SEÑAL: NO OPERA EN ESTE MODO');
const inBogota = (time, format) => new Date(time).toLocaleString('es-CO', { timeZone: 'America/Bogota', ...format });
const fmtHour = (time) => inBogota(time, { hour: 'numeric', minute: '2-digit' });

/** Aviso y botón de reanudar, iguales en la tarjeta de cada estrategia. */
function renderStrategyAlert(prefix, { paused, problem }) {
  const alertEl = document.getElementById(`${prefix}-alert`);
  const warnings = [paused && `En pausa: ${paused.reason}.`, problem].filter(Boolean);
  alertEl.textContent = warnings.join(' ');
  alertEl.hidden = !warnings.length;
  document.getElementById(`btn-${prefix}-resume`).hidden = !paused;
}

function renderFlash(flash) {
  const card = document.getElementById('flash-card');
  if (!card) return;
  card.hidden = !flash?.enabled;
  if (card.hidden) return;

  const profId = flash.profile || state.dashboard?.settings?.flashProfile || 'balanced';
  const profShort = flash.profileShortLabel || 'TURBO EQUILIBRADO';
  const dirLabel = flash.allowShort ? 'COMPRA LONG + VENTA SHORT 1X + ARBITRAJE' : 'COMPRA RÁPIDA SPOT + ARBITRAJE';
  document.getElementById('flash-eyebrow').textContent = `TURBO FLASH v8.1 · MODO ${profShort} · ${dirLabel} · ${strategyMode(flash)}`;
  renderStrategyAlert('flash', flash);

  const fearlessInput = document.getElementById('flash-prof-fearless100');
  if (fearlessInput) {
    const isReal = String(state.dashboard?.settings?.mode || '').startsWith('LIVE');
    fearlessInput.disabled = isReal;
  }
  const radio = document.querySelector(`#flash-profile-form input[name="flashProfile"][value="${profId}"]`);
  if (radio) radio.checked = true;
  const activeNote = document.getElementById('flash-profile-active-note');
  if (activeNote) {
    activeNote.textContent = `Activo: ${flash.profileLabel || profShort} · Asigna hasta ${flash.slotSharePct || 33}% del capital por señal A+ (freno -${flash.maxDrawdownPct}%).`;
  }
  document.querySelectorAll('[data-flash-row]').forEach((tr) => {
    tr.classList.toggle('flash-row-active', tr.getAttribute('data-flash-row') === profId);
  });

  const held = (state.dashboard?.portfolio?.openPositions || []).filter((p) => p.strategyId === 'turbo_flash');
  const g1 = flash.reboundGear;
  const g2 = flash.sniperGear;
  const g3 = flash.arbGear;

  if (flash.paused) {
    document.getElementById('flash-headline').textContent = 'Turbo Flash en pausa: capital protegido en USDT';
  } else if (held.length) {
    const syms = held.map((p) => `${p.symbol.replace('USDT', '')} (${p.side})`).join(', ');
    document.getElementById('flash-headline').textContent = `${held.length} operación(es) activa(s) vigiladas cada 200 ms por WebSocket: ${syms}`;
  } else if (g1?.triggered || (g2?.activeSignals || 0) > 0) {
    document.getElementById('flash-headline').textContent = 'Señal rápida detectada: ejecutando orden y activando cosecha por tick';
  } else {
    document.getElementById('flash-headline').textContent = `Vigilando ${flash.coins || 24} monedas líquidas y 20 rutas triangulares en tiempo real`;
  }

  const lastSig = flash.lastSignalAt
    ? `Última ejecución rápida: ${inBogota(flash.lastSignalAt, { day: 'numeric', month: 'short' })} ${fmtHour(flash.lastSignalAt)}.`
    : 'Listo para disparar en cuanto aparezca una dislocación limpia.';
  const arbSummary = flash.arbCapturesCount > 0 ? ` Arbitrajes capturados: ${flash.arbCapturesCount} (+$${flash.arbNetUsdt} USDT).` : '';
  document.getElementById('flash-next').textContent = `${lastSig}${arbSummary} Freno automático de cartera en -${flash.maxDrawdownPct}%.`;

  if (g1?.windows?.length) {
    document.getElementById('flash-windows').innerHTML = g1.windows
      .map((w) => {
        const chg = w.marketPct === null ? 'sincronizando' : fmtPct(w.marketPct);
        return `<span class="tag ${w.triggered ? 'tag-buy' : 'tag-hold'}">Mercado ${w.minutes}m: ${chg} (gatillo -${w.dropPct}%)</span>`;
      })
      .join(' ');
    const nearest = (g1.nearestCoins || [])
      .slice(0, 3)
      .map((c) => `${c.symbol.replace('USDT', '')} (${fmtPct(c.worstDropPct)})`)
      .join(' · ');
    const g1Badge = document.getElementById('flash-g1-badge');
    g1Badge.textContent = g1.triggered ? 'DISPARO COMPRA' : `${g1.coinsEvaluated || flash.coins} MONEDAS`;
    g1Badge.className = `tag ${g1.triggered ? 'tag-buy' : 'tag-ok'}`;
    document.getElementById('flash-g1-detail').textContent = nearest
      ? `Más cercanas al rebote rápido: ${nearest}. Cosecha 85% al recuperar 44% de la caída.`
      : 'Midiendo retrocesos rápidos de 15m, 30m y 60m...';
  }

  if (g2?.ready) {
    const g2Badge = document.getElementById('flash-g2-badge');
    const isShortReg = g2.regime === 'CASCADA_BAJISTA_SHORT';
    const isLongReg = g2.regime === 'IMPULSO_ALCISTA_LONG';
    g2Badge.textContent = g2.activeSignals > 0 ? `${g2.activeSignals} SEÑAL(ES)` : g2.regime.replaceAll('_', ' ');
    g2Badge.className = `tag ${isLongReg ? 'tag-buy' : isShortReg ? 'tag-sell' : 'tag-hold'}`;
    const leads = (g2.leaders || []).map((s) => s.replace('USDT', '')).join(', ') || '--';
    const lags = (g2.laggards || []).map((s) => s.replace('USDT', '')).join(', ') || '--';
    document.getElementById('flash-g2-detail').textContent =
      `BTC CHOP ${g2.btcChop14} · Top-2 COMPRA: ${leads} · Top-2 VENTA 1x: ${lags} (${g2.bullCount}/${g2.totalCoins} alcistas, ${g2.bearCount}/${g2.totalCoins} bajistas).`;
  }

  if (g3) {
    const g3Badge = document.getElementById('flash-g3-badge');
    g3Badge.textContent = g3.actionableCount > 0 ? `${g3.actionableCount} ACCIONABLE` : `${g3.totalScanned} RUTAS`;
    g3Badge.className = `tag ${g3.actionableCount > 0 ? 'tag-buy' : 'tag-ok'}`;
    const best = g3.bestRoute;
    document.getElementById('flash-g3-detail').textContent = best
      ? `Mejor ruta ahora: ${best.route} → Neto ${fmtPct(best.netProfitPct)} tras 3 comisiones (gatillo ≥ +0.06%).`
      : 'Escaneando libros de órdenes cruzados BTC, ETH y BNB...';
  }
}

function renderRebound(rebound) {
  const card = document.getElementById('rebound-card');
  card.hidden = !rebound?.enabled;
  if (card.hidden) return;

  const { windows, panic, paused, coins, closedAt, lastPanicAt } = rebound;
  document.getElementById('rebound-eyebrow').textContent = `REBOTE DE PÁNICO · CORTO PLAZO · ${strategyMode(rebound)}`;
  renderStrategyAlert('rebound', rebound);
  const held = state.dashboard.portfolio.openPositions.filter((p) => p.strategyId === 'panic_rebound').length;
  if (paused) document.getElementById('rebound-headline').textContent = 'En pausa: todo en USDT';
  if (!windows) return;

  if (!paused) {
    document.getElementById('rebound-headline').textContent = panic
      ? 'Cayó más de la mitad de las monedas: hay señal de compra'
      : held
        ? `${held} ${held === 1 ? 'compra abierta' : 'compras abiertas'}: esperando el rebote`
        : 'Mercado en calma: esperando una caída para comprar';
  }
  const lastPanic = lastPanicAt ? `La última señal de compra fue el ${inBogota(lastPanicAt, { day: 'numeric', month: 'long' })} a las ${fmtHour(lastPanicAt)}` : 'Todavía no ha visto una señal de compra.';
  document.getElementById('rebound-next').textContent = `Revisó ${coins} monedas a las ${fmtHour(closedAt)} (hora de Colombia) y lo repite cada 5 minutos. ${lastPanic}`;
  document.getElementById('rebound-windows').innerHTML = windows
    .map((w) => {
      const change = w.marketPct === null ? 'sin datos' : fmtPct(w.marketPct);
      const rule = w.active ? `compra si cae ${w.dropPct}%` : `si cae ${w.dropPct}%, solo con BTC al alza`;
      return `<span class="tag ${w.panic ? 'tag-danger' : 'tag-ok'}">En ${w.minutes} min: ${change} (${rule})</span>`;
    })
    .join(' ');
}

function renderTrend(trend) {
  const card = document.getElementById('trend-card');
  card.hidden = !trend?.enabled;
  if (card.hidden) return;

  const { signal, paused, audit } = trend;
  document.getElementById('trend-eyebrow').textContent =
    `TENDENCIA DIARIA DE BTC · ${strategyMode(trend)}`;

  if (signal?.ready) {
    const total = signal.averages.length;
    const above = signal.averages.filter((a) => a.above).length;
    const target =
      above === total
        ? `todo en BTC (supera sus ${total} promedios)`
        : above
          ? `${signal.targetFraction * 100}% en BTC y el resto en USDT (supera ${above} de sus ${total} promedios)`
          : `todo en USDT (BTC está por debajo de sus ${total} promedios)`;
    document.getElementById('trend-headline').textContent = paused
      ? 'En pausa: todo en USDT'
      : trend.stoppedOut
        ? 'Saltó el stop de emergencia: todo en USDT hasta la próxima decisión'
        : `Hoy: ${target}`;
    const when = inBogota(signal.closeTime + 1 + 86_400_000, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
    const held = trend.canTrade ? ` Ahora tienes ${trend.btcPct}% en BTC.` : '';
    document.getElementById('trend-next').textContent = `BTC cerró en ${fmtUsd(signal.close)}.${held} Próxima decisión: ${when} (hora de Colombia).`;
    document.getElementById('trend-averages').innerHTML = signal.averages
      .map((a) => `<span class="tag ${a.above ? 'tag-ok' : 'tag-danger'}">${a.above ? '▲ sobre' : '▼ bajo'} el promedio de ${a.days} días (${fmtUsd(a.value)})</span>`)
      .join(' ');
  }

  renderStrategyAlert('trend', trend);

  document.getElementById('trend-audit').hidden = !audit;
  if (!audit) return;
  const year = (time) => new Date(time).getUTCFullYear();
  const row = (label, { rule, hold }) => `
    <tr>
      <th>${label}</th>
      <td>${fmtPct(rule.annualPct)}</td>
      <td>-${rule.maxDrawdownPct}%</td>
      <td>${fmtPct(hold.annualPct)}</td>
      <td>-${hold.maxDrawdownPct}%</td>
    </tr>`;
  document.getElementById('trend-audit-tbody').innerHTML =
    row(`Todo el historial (${year(audit.from)}–${year(audit.to)})`, audit.total) +
    (audit.blind ? row(`Años que no se usaron para elegir la regla (2023–${year(audit.to)})`, audit.blind) : '');
  const badYears = audit.years.filter((y) => y.rulePct < 0).map((y) => `${y.year}: ${y.rulePct}%`).join(' · ');
  const yearsToGoal = Math.log(1.95) / Math.log(1 + audit.total.rule.annualPct / 100);
  document.getElementById('trend-note').textContent =
    `${fmtUsd(audit.capitalUsdt)} de ${year(audit.from)} serían ${fmtUsd(audit.finalUsdt)} hoy, con unas ${Math.round(audit.ordersPerYear)} órdenes al año.` +
    (badYears ? ` Años con pérdida: ${badYears}.` : '') +
    (yearsToGoal > 0 ? ` A ese ritmo, la meta de +95% tomaría unos ${yearsToGoal.toFixed(1)} años.` : '') +
    ' El pasado no asegura el futuro: se eligió BTC sabiendo que había subido.';
}

async function handleResumeStrategy() {
  const isReal = state.dashboard?.settings.mode === 'LIVE_SPOT';
  const action = state.dashboard?.flash?.enabled
    ? 'operará compras rápidas en Binance Spot con cosecha en milisegundos y stop nativo del 8.5%'
    : state.dashboard?.rebound?.enabled
      ? 'comprará en Binance con la próxima caída del mercado'
      : 'comprará o venderá BTC en Binance según la señal de hoy, en menos de dos minutos';
  if (isReal && !confirm(`¿Reanudar con dinero real? El bot ${action}.`)) return;
  try {
    state.dashboard = await api('/api/strategy/resume', { method: 'POST', body: '{}' });
    renderDashboard();
  } catch (err) {
    showToast(err.message);
  }
}

function renderPortfolioKpis(p) {
  const modePill = document.getElementById('mode-pill');
  modePill.textContent = `MODO: ${p.mode}`;
  modePill.className = `pill ${String(p.mode).startsWith('LIVE') ? 'pill-live' : 'pill-paper'}`;

  document.getElementById('kpi-equity-cop').textContent = fmtCop(p.totalEquityCop);
  document.getElementById('kpi-equity-usdt').textContent = `≈ ${p.totalEquityUsdt.toFixed(2)} USDT · Libre: ${fmtCop(p.cashCop)}`;

  const riskBadge = document.getElementById('kpi-risk-badge');
  riskBadge.textContent = p.riskStatus.tradingAllowed ? 'ACTIVOS' : 'PAUSADO';
  riskBadge.className = `value-lg ${p.riskStatus.tradingAllowed ? 'text-ok' : 'text-danger'}`;
  document.getElementById('kpi-risk-msg').textContent = p.riskStatus.message;

  document.getElementById('goal1-pct').textContent = `${p.goalWinRate.currentPct.toFixed(1)}%`;
  const g1 = Math.min(100, Math.max(0, p.goalWinRate.currentPct));
  document.getElementById('goal1-bar').style.width = `${g1}%`;
  document.getElementById('goal1-bar-wrap').setAttribute('aria-valuenow', String(Math.round(g1)));
  document.getElementById('goal1-detail').textContent =
    `${p.goalWinRate.wins} de ${p.goalWinRate.total} cerradas · Profit factor ${p.goalWinRate.profitFactor.toFixed(2)}`;

  document.getElementById('goal2-start').textContent = `$${Math.round(p.goalGrowth.initialCop).toLocaleString('es-CO')}`;
  document.getElementById('goal2-target').textContent = `$${Math.round(p.goalGrowth.targetCop).toLocaleString('es-CO')}`;
  document.getElementById('goal2-pct').textContent = fmtPct(p.goalGrowth.netGainPct);
  document.getElementById('goal2-bar').style.width = `${p.goalGrowth.progressPct}%`;
  document.getElementById('goal2-bar-wrap').setAttribute('aria-valuenow', String(Math.round(p.goalGrowth.progressPct)));
  document.getElementById('goal2-detail').textContent =
    `Neto: ${fmtSignedCop(p.goalGrowth.netGainCop)} · Comisiones: ${fmtCop(p.totalFeesPaidCop)}`;
}

function tfTag(tfObj) {
  if (!tfObj) return '<span class="tag tag-hold">--</span>';
  const cls = tfObj.action === 'BUY' ? 'tag-buy' : tfObj.action === 'SELL' ? 'tag-sell' : 'tag-hold';
  const txt = tfObj.action === 'BUY' ? 'COMPRA' : tfObj.action === 'SELL' ? 'VENTA' : 'NEUTRO';
  return `<span class="tag ${cls}" title="Score ${tfObj.councilScore} | IA Long ${tfObj.probLongPct}%">${txt}</span>`;
}

function renderMtfTable(matrix) {
  const tbody = document.getElementById('mtf-tbody');
  if (!matrix.length) {
    tbody.innerHTML = '<tr><td colspan="10" class="muted">Sincronizando 5m, 15m, 30m y 1h...</td></tr>';
    return;
  }

  tbody.innerHTML = matrix
    .map((m) => {
      const mCls = m.masterAction === 'BUY' ? 'tag-buy' : m.masterAction === 'SELL' ? 'tag-sell' : 'tag-hold';
      const tp = m.tradePlan || {};
      const cert = m.bestCertification;
      const trades = cert?.totalTrades ?? 0;
      const wins = Math.round(((cert?.historicalWinRatePct ?? 0) * trades) / 100);
      const certBadge = `<span class="tag ${cert?.certified && trades >= 30 ? 'tag-ok' : 'tag-hold'}">Ganó ${wins} de ${trades}${cert ? ` (${cert.tf})` : ''}</span>`;
      return `
        <tr>
          <th>${m.symbol}</th>
          <td data-label="Ask / Bid Vivo" data-price-cell="${m.symbol}">$${m.askPrice} / $${m.bidPrice}</td>
          <td data-label="5m">${tfTag(m.timeframes?.['5m'])}</td>
          <td data-label="15m">${tfTag(m.timeframes?.['15m'])}</td>
          <td data-label="30m">${tfTag(m.timeframes?.['30m'])}</td>
          <td data-label="1h">${tfTag(m.timeframes?.['1h'])}</td>
          <td data-label="Historial & IA">${certBadge} · IA ${m.confidencePct}%</td>
          <td data-label="Decisión Maestra"><span class="tag ${mCls}">${m.signalLabel}</span></td>
          <td data-label="TP1 / TP2 / SL">TP1 $${tp.tp1} · TP2 $${tp.tp2} · SL $${tp.stopLoss}</td>
          <td data-label="Ejecutar">
            <div class="action-pair">
              <button type="button" class="btn btn-sm btn-ok" data-open-side="LONG" data-open-sym="${m.symbol}">Long</button>
              <button type="button" class="btn btn-sm btn-danger" data-open-side="SHORT" data-open-sym="${m.symbol}">Short</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-open-sym]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const symbol = btn.getAttribute('data-open-sym');
      const side = btn.getAttribute('data-open-side');
      const row = (state.dashboard?.mtfMatrix || []).find((x) => x.symbol === symbol);
      if (state.dashboard?.settings.mode === 'LIVE_SPOT' && !confirm(`¿Enviar a Binance una orden ${side} de ${symbol} con dinero real?`)) return;
      btn.disabled = true;
      try {
        const res = await api('/api/trade/open', {
          method: 'POST',
          body: JSON.stringify({
            symbol,
            side,
            tp1: row?.tradePlan?.tp1,
            tp2: row?.tradePlan?.tp2,
            stopLoss: row?.tradePlan?.stopLoss
          })
        });
        state.dashboard = res.dashboard;
        renderDashboard();
        showToast(`${side} abierto en ${symbol} en tiempo real.`);
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

function renderLegendsCouncil() {
  const grid = document.getElementById('legends-grid');
  const row = (state.dashboard?.mtfMatrix || []).find((x) => x.symbol === state.councilSymbol);
  if (!row || !row.legendsCouncil) {
    grid.innerHTML = '<p class="muted">Sincronizando votos del Consejo...</p>';
    return;
  }

  grid.innerHTML = row.legendsCouncil.votes
    .map((v) => {
      const cls = v.vote > 0 ? 'tag-buy' : v.vote < 0 ? 'tag-sell' : 'tag-hold';
      const lbl = v.id === 'thorp_kelly' ? `1/4 KELLY (${v.score}%)` : v.vote > 0 ? 'COMPRA (+1)' : v.vote < 0 ? 'VENTA (-1)' : 'NEUTRAL';
      return `
        <article class="legend-card">
          <div class="legend-head">
            <h4>${escapeHtml(v.trader)}</h4>
            <span class="tag ${cls}">${lbl}</span>
          </div>
          <p>${escapeHtml(v.reason)}</p>
        </article>
      `;
    })
    .join('');
}

function renderOpenPositions(positions) {
  const tbody = document.getElementById('open-pos-tbody');
  if (!positions.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">Sin posiciones abiertas en este momento.</td></tr>';
    return;
  }
  tbody.innerHTML = positions
    .map((p) => {
      const cls = p.unrealizedPnlCop >= 0 ? 'text-ok' : 'text-danger';
      const sideTag = p.side === 'SHORT' ? '<span class="tag tag-sell">SHORT 1x</span>' : '<span class="tag tag-buy">LONG</span>';
      const trTag = p.tranches > 1 ? ` <span class="tag tag-warn">T${p.tranches}/3</span>` : '';
      const beTag = p.tp1Hit ? ' <span class="tag tag-ok">TP1 BE ✓</span>' : '';
      const exits = p.target
        ? `${fmtLevel(p.target)} o a las ${fmtHour(p.exitAt)} / stop ${fmtLevel(p.stopLoss)}`
        : `${fmtLevel(p.tp1)} / ${fmtLevel(p.tp2)} / ${fmtLevel(p.stopLoss)}`;
      return `
        <tr>
          <th>${p.symbol}</th>
          <td data-label="Lado">${sideTag}${trTag}${beTag}</td>
          <td data-label="Entrada → Vivo">${fmtLevel(p.avgEntryPrice)} → ${fmtLevel(p.currentPrice)}</td>
          <td data-label="PnL Neto COP" class="${cls}">${fmtSignedCop(p.unrealizedPnlCop)} (${fmtPct(p.unrealizedPnlPct)})</td>
          <td data-label="Objetivos / stop">${exits}</td>
          <td data-label="Acción"><button type="button" class="btn btn-sm btn-danger" data-close-id="${p.id}">Cerrar</button></td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-close-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (state.dashboard?.settings.mode === 'LIVE_SPOT' && !confirm('¿Vender ahora esta posición en Binance con dinero real?')) return;
      btn.disabled = true;
      try {
        const res = await api('/api/trade/close', { method: 'POST', body: JSON.stringify({ positionId: btn.getAttribute('data-close-id') }) });
        state.dashboard = res.dashboard;
        renderDashboard();
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  });
}

const EXIT_LABELS = {
  TAKE_PROFIT_1_FULL: 'Objetivo rápido TP1 (100%)',
  TAKE_PROFIT_2: 'Objetivo TP2 en vivo',
  TRAILING_BE_PROFIT: 'Candado Ratchet en ganancia',
  FLASH_TIME: 'Rotación rápida por tiempo',
  FLASH_PAUSE: 'Turbo Flash en pausa',
  TRIANGULAR_ARB_3LEG: 'Arbitraje 3 patas (<1 s)',
  REBOUND_TARGET: 'Rebotó',
  REBOUND_TIME: 'Pasaron 4 horas',
  REBOUND_PAUSE: 'Estrategia en pausa',
  TREND_EXIT: 'BTC perdió la tendencia',
  TREND_PAUSE: 'Estrategia en pausa',
  STOP_LOSS: 'Stop',
  MANUAL: 'Cerrada a mano',
  PANIC_CLOSE: 'Botón «Cerrar Todo»',
  EXTERNAL: 'Vendida fuera del bot'
};

function renderClosedTrades(trades) {
  const tbody = document.getElementById('closed-trades-tbody');
  if (!trades.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="muted">Aún no hay operaciones cerradas en vivo.</td></tr>';
    return;
  }
  tbody.innerHTML = trades
    .map((t) => {
      const cls = t.netPnlCop >= 0 ? 'text-ok' : 'text-danger';
      return `
        <tr>
          <th>${t.symbol}</th>
          <td data-label="Lado">${t.side || 'LONG'}</td>
          <td data-label="Entrada → Salida">${fmtLevel(t.entryPrice)} → ${fmtLevel(t.exitPrice)}</td>
          <td data-label="PnL Neto COP" class="${cls}">${fmtSignedCop(t.netPnlCop)}</td>
          <td data-label="%" class="${cls}">${fmtPct(t.pnlPct)}</td>
          <td data-label="Estado">${t.tp1Hit ? 'TP1 BE · ' : ''}${escapeHtml(EXIT_LABELS[t.exitType] || t.exitType || '')}</td>
        </tr>
      `;
    })
    .join('');
}

function renderEvents(events) {
  document.getElementById('events-list').innerHTML = events
    .map((ev) => `<li><strong>[${new Date(ev.time).toLocaleTimeString('es-CO')}] ${ev.level}:</strong> ${escapeHtml(ev.message)}</li>`)
    .join('');
}

// ============================================================================
// CANVAS HD EN TIEMPO REAL
// ============================================================================
function drawCandleChart() {
  const canvas = document.getElementById('live-candle-canvas');
  const ctx = canvas.getContext('2d');
  const candles = state.dashboard?.candlesBySymbol?.[state.selectedSymbol] || [];
  const row = (state.dashboard?.mtfMatrix || []).find((x) => x.symbol === state.selectedSymbol);

  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 920;
  const cssH = 280;
  canvas.width = Math.floor(cssW * dpr);
  canvas.height = Math.floor(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  if (!candles.length) return;
  const pad = { top: 18, right: 66, bottom: 20, left: 12 };
  const w = cssW - pad.left - pad.right;
  const h = cssH - pad.top - pad.bottom;

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (c.low < minP) minP = c.low;
    if (c.high > maxP) maxP = c.high;
  }
  const range = Math.max(1e-9, maxP - minP);
  const yOf = (p) => pad.top + ((maxP - p) / range) * h;

  ctx.strokeStyle = 'rgba(148,163,184,0.16)';
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--muted') || '#888';
  ctx.font = '11px system-ui';
  for (let g = 0; g <= 4; g++) {
    const y = pad.top + (g / 4) * h;
    const price = maxP - (g / 4) * range;
    ctx.beginPath();
    ctx.moveTo(pad.left, y);
    ctx.lineTo(pad.left + w, y);
    ctx.stroke();
    ctx.fillText(price >= 10 ? price.toFixed(2) : price.toFixed(4), pad.left + w + 5, y + 4);
  }

  const step = w / candles.length;
  const bodyW = Math.max(2, step * 0.62);
  candles.forEach((c, idx) => {
    const x = pad.left + idx * step + step / 2;
    const color = c.close >= c.open ? '#10b981' : '#ef4444';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, yOf(c.high));
    ctx.lineTo(x, yOf(c.low));
    ctx.stroke();
    const yO = yOf(c.open);
    const yC = yOf(c.close);
    ctx.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1.5, Math.abs(yC - yO)));
  });

  if (row?.tradePlan) {
    const tp = row.tradePlan;
    if (tp.tp1 >= minP * 0.96 && tp.tp1 <= maxP * 1.04) drawHLine(ctx, yOf(tp.tp1), pad.left, pad.left + w, '#10b981', `TP1 (60% BE) $${tp.tp1}`);
    if (tp.stopLoss >= minP * 0.96 && tp.stopLoss <= maxP * 1.04) drawHLine(ctx, yOf(tp.stopLoss), pad.left, pad.left + w, '#ef4444', `SL $${tp.stopLoss}`);
  }

  const last = candles[candles.length - 1];
  document.getElementById('chart-legend').textContent =
    `${state.selectedSymbol} (${state.dashboard.settings.interval}) · Vela en vivo: $${last.close} · ${row?.signalLabel || ''} · Confluencia ${row?.confluenceCount ?? 0}/4 · IA ${row?.confidencePct ?? 50}%`;
}

function drawHLine(ctx, y, x1, x2, color, label) {
  ctx.save();
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = 'bold 11px system-ui';
  ctx.fillText(label, x1 + 6, Math.max(14, y - 4));
  ctx.restore();
}

function drawEquityChart(winner) {
  const canvas = document.getElementById('equity-canvas');
  const ctx = canvas.getContext('2d');
  const curve = winner?.equityCurve || [];
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 920;
  const cssH = 240;
  canvas.width = Math.floor(cssW * dpr);
  canvas.height = Math.floor(cssH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  if (curve.length < 2) return;

  const pad = { top: 20, right: 76, bottom: 20, left: 14 };
  const w = cssW - pad.left - pad.right;
  const h = cssH - pad.top - pad.bottom;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const pt of curve) {
    minV = Math.min(minV, pt.equityCop, pt.benchmarkCop);
    maxV = Math.max(maxV, pt.equityCop, pt.benchmarkCop);
  }
  const range = Math.max(100, maxV - minV);
  const xOf = (idx) => pad.left + (idx / (curve.length - 1)) * w;
  const yOf = (val) => pad.top + ((maxV - val) / range) * h;

  const oosIdx = curve.findIndex((pt) => pt.phase === 'OUT_OF_SAMPLE');
  if (oosIdx > 0) {
    const xS = xOf(oosIdx);
    ctx.fillStyle = 'rgba(79,156,255,0.08)';
    ctx.fillRect(xS, pad.top, pad.left + w - xS, h);
    ctx.fillStyle = '#4f9cff';
    ctx.font = 'bold 11px system-ui';
    ctx.fillText('Prueba Ciega (Out-of-Sample 40%)', xS + 6, pad.top + 14);
  }

  ctx.strokeStyle = 'rgba(148,163,184,0.7)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  curve.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(xOf(idx), yOf(pt.benchmarkCop)) : ctx.lineTo(xOf(idx), yOf(pt.benchmarkCop))));
  ctx.stroke();

  ctx.strokeStyle = '#10b981';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  curve.forEach((pt, idx) => (idx === 0 ? ctx.moveTo(xOf(idx), yOf(pt.equityCop)) : ctx.lineTo(xOf(idx), yOf(pt.equityCop))));
  ctx.stroke();

  const last = curve[curve.length - 1];
  document.getElementById('equity-legend').textContent =
    `Verde: ${winner.symbol} (${winner.shortName} · ${winner.interval}) → ${fmtCop(last.equityCop)} (${fmtPct(winner.netReturnPct)}) | Gris: Buy & Hold (${fmtPct(winner.buyAndHoldReturnPct)})`;
}

// ============================================================================
// ACCIONES IA, TORNEO, ARBITRAJE, COMISIONES, PRODUCCIÓN
// ============================================================================
async function handleAiThesis() {
  const btn = document.getElementById('btn-ai-thesis');
  btn.disabled = true;
  btn.textContent = 'Analizando con IA...';
  try {
    const res = await api('/api/ai/analyze', { method: 'POST', body: JSON.stringify({ symbol: state.councilSymbol }) });
    const t = res.thesis;
    document.getElementById('ai-source-badge').textContent = `CEREBRO IA · ${t.source} (${t.model || 'Quant'})`;
    document.getElementById('ai-headline').textContent = t.headline;
    document.getElementById('ai-plan-text').textContent = `${t.timeframeAlignment} — ${t.executionPlan}`;
    document.getElementById('ai-drivers-list').innerHTML = [...(t.keyDrivers || []), ...(t.riskWarnings || [])]
      .map((line) => `<li>${escapeHtml(line)}</li>`)
      .join('');
    showToast(`Tesis IA generada para ${state.councilSymbol}.`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generar Tesis Ejecutiva IA';
  }
}

async function handleRunTournament() {
  const btn = document.getElementById('btn-run-tournament');
  btn.disabled = true;
  btn.textContent = 'Auditando Binance...';
  try {
    const data = await api('/api/tournament', {
      method: 'POST',
      body: JSON.stringify({
        capitalCop: Number(document.getElementById('bt-capital').value) || 150000,
        interval: document.getElementById('bt-interval').value,
        allowShort: document.getElementById('bt-allow-short').value === 'true'
      })
    });
    state.tournament = data;
    const banner = document.getElementById('tournament-winner-banner');
    if (data.winner) {
      const w = data.winner;
      banner.hidden = false;
      document.getElementById('bt-winner-title').textContent = `${w.symbol} · ${w.strategyName} (${w.interval})`;
      document.getElementById('bt-winner-stats').textContent =
        `Final: ${fmtCop(w.finalCapitalCop)} (${fmtPct(w.netReturnPct)}) · Win Rate: ${w.winRatePct}% (${w.winningTrades}/${w.totalTrades}) · Prueba Ciega: ${fmtPct(w.outOfSample.netReturnPct)} · PF: ${w.profitFactor}`;
      drawEquityChart(w);
    }
    document.getElementById('tournament-tbody').innerHTML = data.ranking
      .map((r) => {
        const vCls = r.verdict === 'APROBADA_PARA_OPERAR' ? 'tag-ok' : r.verdict === 'PRECAUCION' ? 'tag-warn' : 'tag-danger';
        const pCls = r.netPnlCop >= 0 ? 'text-ok' : 'text-danger';
        return `
          <tr>
            <th>${r.symbol}</th>
            <td data-label="Estrategia">${escapeHtml(r.shortName)}</td>
            <td data-label="Ops">${r.totalTrades}</td>
            <td data-label="Win Rate">${r.winRatePct}%</td>
            <td data-label="Neto COP" class="${pCls}">${fmtSignedCop(r.netPnlCop)}</td>
            <td data-label="Retorno %" class="${pCls}">${fmtPct(r.netReturnPct)}</td>
            <td data-label="Prueba Ciega %">${fmtPct(r.outOfSampleReturnPct)}</td>
            <td data-label="Profit Factor">${r.profitFactor}</td>
            <td data-label="Max DD">${r.maxDrawdownPct}%</td>
            <td data-label="Veredicto"><span class="tag ${vCls}">${r.verdict}</span></td>
          </tr>
        `;
      })
      .join('');
    showToast(`Torneo (${data.interval}) finalizado: ${data.approvedCount} combinación(es) aprobadas.`);
  } catch (err) {
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ejecutar Torneo Real';
  }
}

async function handleScanArbitrage() {
  try {
    const data = await api('/api/arbitrage');
    const c = data.colombia;
    const arb = data.arbitrage;
    document.getElementById('arb-usdtcop').textContent = `$${Math.round(c.usdtCopRate).toLocaleString('es-CO')} COP`;
    document.getElementById('arb-trm-diff').textContent = c.fxAdvice;
    document.getElementById('arb-fees-3leg').textContent = `${arb.totalFees3LegsPct}%`;
    if (arb.bestRoute) {
      document.getElementById('arb-best-route').textContent = arb.bestRoute.route;
      document.getElementById('arb-best-net').textContent = `Neto: ${fmtPct(arb.bestRoute.netProfitPct)} (${fmtSignedCop(arb.bestRoute.netCopOnCapital)})`;
    }
    document.getElementById('arb-tbody').innerHTML = arb.routes
      .map((r) => `
        <tr>
          <th>${r.route}</th>
          <td data-label="Patas">${r.legs}</td>
          <td data-label="Bruto">${fmtPct(r.grossSpreadPct)}</td>
          <td data-label="3 Fees">-${r.totalFeesPct}%</td>
          <td data-label="Neto %" class="${r.netProfitPct > 0 ? 'text-ok' : 'text-danger'}">${fmtPct(r.netProfitPct)}</td>
          <td data-label="Neto COP">${fmtSignedCop(r.netCopOnCapital)}</td>
          <td data-label="Estado">${r.isActionable ? '<span class="tag tag-ok">ACCIONABLE</span>' : '<span class="tag tag-hold">NO CUBRE FEES</span>'}</td>
        </tr>
      `)
      .join('');
  } catch (err) {
    showToast(err.message);
  }
}

async function handleCalculateFees(e) {
  if (e) e.preventDefault();
  try {
    const data = await api('/api/fees/calculate', {
      method: 'POST',
      body: JSON.stringify({
        capitalCop: Number(document.getElementById('fee-capital').value) || 150000,
        movePct: Number(document.getElementById('fee-move').value) || 2.0,
        feeTier: document.getElementById('fee-tier').value,
        startsInCop: document.getElementById('fee-starts-cop').value === 'true'
      })
    });
    const s = data.summary;
    document.getElementById('fee-result-cards').innerHTML = `
      <article class="card"><span class="label">Resultado Neto</span><strong class="value-lg ${s.netPnlCop >= 0 ? 'text-ok' : 'text-danger'}">${fmtSignedCop(s.netPnlCop)}</strong><span class="sub">Final: ${fmtCop(s.finalCop)}</span></article>
      <article class="card"><span class="label">Break-Even Exacto</span><strong class="value-lg">+${s.breakEvenMovePct.toFixed(3)}%</strong><span class="sub">Costos: ${fmtCop(s.totalCostsCop)}</span></article>
      <article class="card"><span class="label">Mínimo Binance ($5 USDT)</span><strong class="value-lg ${s.meetsMinNotional ? 'text-ok' : 'text-danger'}">${s.meetsMinNotional ? 'VÁLIDO' : 'BAJO'}</strong><span class="sub">$${s.tradingCapitalUsdt.toFixed(2)} USDT · Máx ${s.maxValidTranches} tramos</span></article>
    `;
    document.getElementById('fee-tbody').innerHTML = data.table
      .map((row) => `
        <tr>
          <th>${fmtPct(row.movePct)}</th>
          <td data-label="Tu Config">${fmtSignedCop(row.selectedNetCop)}</td>
          <td data-label="USDT 0.10%">${fmtSignedCop(row.usdtStandardNetCop)}</td>
          <td data-label="USDT BNB">${fmtSignedCop(row.usdtBnbNetCop)}</td>
          <td data-label="Desde COP">${fmtSignedCop(row.copBnbNetCop)}</td>
          <td data-label="Ahorro BNB" class="text-ok">+${fmtCop(row.bnbSavingsCop)}</td>
        </tr>
      `)
      .join('');
  } catch (err) {
    showToast(err.message);
  }
}

async function loadProductionInfo() {
  try {
    const info = await api('/api/production-info');
    state.prodInfo = info;
    document.getElementById('prod-url-display').textContent = info.publicUrl
      ? `URL Pública HTTPS Activa: ${info.publicUrl}`
      : `Servidor Local Activo: ${info.localUrl}`;
    document.getElementById('prod-pin-display').textContent = info.productionPin
      ? `PIN de Producción (visible solo en localhost): ${info.productionPin}`
      : 'Acceso Remoto HTTPS: usa el botón «PIN Remoto» en la barra superior para autorizar órdenes.';
  } catch {
    // noop
  }
}

function renderOmegaAutopilot(omega) {
  const headEl = document.getElementById('omega-regime-headline');
  const lineEl = document.getElementById('omega-leaders-line');
  const radarEl = document.getElementById('omega-radar-rejection-line');
  const rejPill = document.getElementById('omega-rejection-pill');
  const ringTbody = document.getElementById('omega-ring-tbody');
  if (!headEl || !lineEl || !omega) return;

  headEl.textContent = omega.globalRegimeLabel || 'Sincronizando...';
  const leaders = (omega.leaders || []).join(', ') || '--';
  const laggards = (omega.laggards || []).join(', ') || '--';
  const activeCands = (omega.candidates || []).length;
  lineEl.textContent = `Los 2 más fuertes: ${leaders} · Los 2 más débiles: ${laggards} · Señales listas ahora: ${activeCands}`;

  const gr = omega.globalRadarSummary;
  if (radarEl && gr?.totalScanned) {
    const topSurv = (gr.topSurvivors || [])
      .slice(0, 5)
      .map((x) => `${x.symbol} (${x.priceChangePct >= 0 ? '+' : ''}${x.priceChangePct}% · $${x.quoteVolumeM}M)`)
      .join(', ');
    radarEl.textContent = `Radar de Binance: ${gr.totalScanned.toLocaleString('es-CO')} pares escaneados → ${gr.totalRejected.toLocaleString('es-CO')} rechazados (${gr.rejectionRatePct}%, por mover menos de $25M al día o tener un diferencial mayor a 0.06%) · Top aprobados: ${topSurv || '--'}`;
    if (rejPill) rejPill.textContent = `RADAR: ${gr.approvedCount ?? "--"} PARES APTOS`;
  }

  if (ringTbody && Array.isArray(omega.ringTelemetry) && omega.ringTelemetry.length) {
    ringTbody.innerHTML = omega.ringTelemetry
      .map((row) => {
        const passedRing = row.ringScore >= row.requiredScore;
        const ringCls = row.ringScore >= 78 ? 'tag-ok' : passedRing ? 'tag-buy' : 'tag-hold';
        const flowCls = row.cvd3hPct >= 52 ? 'text-ok' : row.cvd3hPct <= 48 ? 'text-danger' : 'muted';
        const spreadBadge = row.spreadPct <= 0.06 ? `${row.spreadPct}% ✓` : `${row.spreadPct}% ⚠`;
        const vCls = row.verdict.startsWith('APROBADO') ? 'tag-ok' : row.verdict.startsWith('VETO_') || row.verdict.startsWith('RECHAZADO_') ? 'tag-danger' : 'tag-hold';
        const gemBadge = row.isRadarGem ? ' <span class="tag tag-warn">RADAR</span>' : '';
        return `
          <tr>
            <th>${escapeHtml(row.symbol)}${gemBadge}</th>
            <td><span class="tag ${ringCls}">${row.ringScore} / 99</span> <small class="muted">(mín ${row.requiredScore})</small></td>
            <td class="${flowCls}">Taker ${row.takerBuyPct}% · CVD ${row.cvd3hPct}%</td>
            <td>${row.whaleTicketMult}x</td>
            <td>${spreadBadge}</td>
            <td>CHOP ${row.chop14} · 4h ${escapeHtml(row.htfBias)}</td>
            <td>${escapeHtml(row.role)}</td>
            <td><span class="tag ${vCls}">${escapeHtml(row.verdict)}</span></td>
          </tr>
        `;
      })
      .join('');
  }
}

function renderOmega125dAudit(audit) {
  const box = document.getElementById('omega-125d-box');
  const tbody = document.getElementById('omega-125d-tbody');
  if (!box || !tbody || !audit) return;

  box.hidden = false;
  const rows = [
    ['Sin comisiones (irreal: Binance siempre cobra)', audit.smartMakerZero],
    ['Con BNB: 0.075% + 0.03% de deslizamiento', audit.takerBnb],
    ['Sin BNB: 0.10% + 0.05% de deslizamiento', audit.harshStress]
  ];

  tbody.innerHTML = rows
    .filter(([, r]) => Boolean(r))
    .map(([label, r]) => {
      const cls = r.netPnlCop >= 0 ? 'text-ok' : 'text-danger';
      const oosCls = r.outOfSample?.netPnlCop >= 0 ? 'text-ok' : 'text-danger';
      const monthsStr = Object.entries(r.monthlyBreakdown || {})
        .filter(([m]) => m >= '2026-09')
        .map(([m, val]) => `${m}: ${fmtSignedCop(val)}`)
        .join(' · ');
      const recTxt = r.recentWindow?.totalTrades ? ` · Dic 19–28: ${r.recentWindow.winRatePct}% WR (${fmtSignedCop(r.recentWindow.netPnlCop)})` : '';
      return `
        <tr>
          <th>${escapeHtml(label)}</th>
          <td>${r.totalTrades}</td>
          <td><strong>${r.winRatePct}%</strong></td>
          <td><strong>${r.profitFactor}</strong></td>
          <td class="${cls}">${fmtSignedCop(r.netPnlCop)} (${fmtPct(r.netReturnPct)})</td>
          <td class="${oosCls}"><strong>${r.outOfSample?.winRatePct ?? 0}% WR</strong> (${fmtSignedCop(r.outOfSample?.netPnlCop ?? 0)})${escapeHtml(recTxt)}</td>
          <td>${r.maxDrawdownPct}%</td>
          <td>${escapeHtml(monthsStr)}</td>
        </tr>
      `;
    })
    .join('');
}

async function handleRunOmega125dAudit() {
  const btn = document.getElementById('btn-run-omega-125d');
  const prog = document.getElementById('prod-gate-progress');
  btn.disabled = true;
  btn.textContent = 'Auditando 125 días reales (24.000 velas)...';
  prog.removeAttribute('value');
  try {
    const audit = await api('/api/omega/audit-125d', {
      method: 'POST',
      body: JSON.stringify({ pages1h: 3 })
    });
    if (state.dashboard) state.dashboard.omega125dAudit = audit;
    renderOmega125dAudit(audit);
    if (state.dashboard?.productionReadiness) renderProductionReadiness(state.dashboard.productionReadiness);
    showToast(`Auditoría de 125 días con comisión BNB: ${fmtSignedCop(audit.takerBnb.netPnlCop)} (${fmtPct(audit.takerBnb.netReturnPct)}).`);
  } catch (err) {
    if (state.dashboard?.productionReadiness) renderProductionReadiness(state.dashboard.productionReadiness);
    else prog.value = 1;
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Auditar 125 días de Omega';
  }
}

function renderProductionReadiness(readiness) {
  if (!readiness) return;
  const prog = document.getElementById('prod-gate-progress');
  const progLabel = document.getElementById('prod-gate-progress-label');
  const verdictEl = document.getElementById('prod-verdict-badge');
  const explEl = document.getElementById('prod-explanation-text');
  const lessonEl = document.getElementById('prod-v4-lesson-text');
  const tbody = document.getElementById('prod-gates-tbody');

  prog.max = readiness.totalGatesCount || 5;
  prog.value = readiness.passedGatesCount || 0;
  prog.classList.toggle('progress-ready', Boolean(readiness.readyForRealMoney));
  progLabel.textContent = `Puertas superadas: ${readiness.passedGatesCount} / ${readiness.totalGatesCount}`;

  verdictEl.textContent = readiness.verdict;
  verdictEl.className = readiness.readyForRealMoney ? 'text-ok' : 'text-warn';
  explEl.textContent = readiness.explanation;

  if (readiness.historicalV4Lesson && readiness.historicalV4Lesson.totalTrades > 0) {
    const h = readiness.historicalV4Lesson;
    lessonEl.hidden = false;
    lessonEl.textContent = `Registro en simulación (v4 · Dic 15–19): ${h.totalTrades} operaciones (${h.winningTrades} ganadas = ${h.winRatePct}% WR), pero Payoff ${h.payoffRatio}x (+$${Math.round(h.avgWinCop)} vs -$${Math.round(h.avgLossCop)} COP) dejó ${fmtSignedCop(h.netPnlCop)}.`;
  } else {
    lessonEl.hidden = true;
  }

  tbody.innerHTML = (readiness.gates || [])
    .map((g) => {
      const cls = g.passed ? 'tag-ok' : 'tag-warn';
      return `
        <tr>
          <th>${escapeHtml(g.name)}</th>
          <td>${escapeHtml(g.target)}</td>
          <td>${escapeHtml(g.currentValue)}</td>
          <td><span class="tag ${cls}">${escapeHtml(g.statusLabel)}</span></td>
        </tr>
      `;
    })
    .join('');

  if (readiness.forwardSuiteSummary?.resultsByTf) {
    const box = document.getElementById('forward-suite-box');
    const stbody = document.getElementById('forward-suite-tbody');
    box.hidden = false;
    stbody.innerHTML = Object.values(readiness.forwardSuiteSummary.resultsByTf)
      .map((r) => {
        const baseCls = r.netPnlCop >= 0 ? 'text-ok' : 'text-danger';
        const oosCls = r.oosNetPnlCop >= 0 ? 'text-ok' : 'text-danger';
        const strCls = r.stressNetPnlCop >= 0 ? 'text-ok' : 'text-danger';
        return `
          <tr>
            <th>${escapeHtml(r.tf)}</th>
            <td>${r.totalTrades}</td>
            <td>${r.winRatePct}%</td>
            <td>${r.profitFactor}</td>
            <td>${r.payoffRatio}x</td>
            <td class="${baseCls}">${fmtSignedCop(r.netPnlCop)} (${fmtPct(r.netReturnPct)})</td>
            <td class="${oosCls}">${r.oosWinRatePct}% WR (${fmtSignedCop(r.oosNetPnlCop)})</td>
            <td class="${strCls}">${fmtSignedCop(r.stressNetPnlCop)}</td>
            <td>${r.monteCarlo?.probProfitPct ?? 0}% / DD P95 ${r.monteCarlo?.p95MaxDrawdownPct ?? 0}%</td>
          </tr>
        `;
      })
      .join('');
  }
}

async function handleRunForwardSuite() {
  const btn = document.getElementById('btn-run-forward-suite');
  const prog = document.getElementById('prod-gate-progress');
  const verdictEl = document.getElementById('prod-verdict-badge');
  btn.disabled = true;
  btn.textContent = 'Auditando 5m·15m·30m·1h + Estrés...';
  // Indeterminate state while fetching and simulating 40,000 candles
  prog.removeAttribute('value');
  verdictEl.textContent = 'Ejecutando simulación Rolling Walk-Forward, Prueba de Estrés y Monte Carlo 500x...';
  try {
    const res = await api('/api/forward-test', {
      method: 'POST',
      body: JSON.stringify({ limit: 720 })
    });
    if (state.dashboard) {
      state.dashboard.productionReadiness = res.productionReadiness;
    }
    renderProductionReadiness(res.productionReadiness);
    showToast(
      `Prueba Forward completada: ${res.suite.profitableTimeframesCount}/4 TFs rentables y ${res.suite.stressProfitableTimeframesCount}/4 sobreviven estrés.`
    );
  } catch (err) {
    if (state.dashboard?.productionReadiness) {
      renderProductionReadiness(state.dashboard.productionReadiness);
    } else {
      prog.value = 0;
    }
    showToast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ejecutar Prueba Forward + Estrés (5m·15m·30m·1h)';
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function boot() {
  initTabs();
  initDialogs();

  document.getElementById('theme-select').addEventListener('change', (e) => {
    document.documentElement.style.colorScheme = e.target.value;
  });
  document.getElementById('chart-symbol-select').addEventListener('change', (e) => {
    state.selectedSymbol = e.target.value;
    drawCandleChart();
  });
  document.getElementById('council-symbol-select').addEventListener('change', (e) => {
    state.councilSymbol = e.target.value;
    renderLegendsCouncil();
  });

  document.getElementById('live-tf-select').addEventListener('change', async (e) => {
    try {
      const res = await api('/api/settings', { method: 'POST', body: JSON.stringify({ interval: e.target.value }) });
      state.dashboard = res.dashboard;
      renderDashboard();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('live-direction-select').addEventListener('change', async (e) => {
    try {
      const res = await api('/api/settings', { method: 'POST', body: JSON.stringify({ allowShort: e.target.value === 'true' }) });
      state.dashboard = res.dashboard;
      renderDashboard();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-scan-now').addEventListener('click', async () => {
    try {
      state.dashboard = await api('/api/scan', { method: 'POST', body: '{}' });
      renderDashboard();
      showToast('Matriz 5m / 15m / 30m / 1h sincronizada.');
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('btn-flash-resume')?.addEventListener('click', handleResumeStrategy);
  document.getElementById('btn-flash-fear100')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Simulando Miedo 100%...';
    try {
      const report = await api('/api/flash/stress-fear100', { method: 'POST', body: '{}' });
      const box = document.getElementById('flash-fear100-box');
      const tbody = document.getElementById('flash-fear100-tbody');
      if (box && tbody && Array.isArray(report?.results)) {
        box.hidden = false;
        tbody.innerHTML = report.results
          .map((r) => {
            const cls = r.netCop >= 0 ? 'text-ok' : 'text-danger';
            const tagCls = r.netCop >= 0 ? 'tag-ok' : 'tag-danger';
            return `
              <tr>
                <th scope="row">${escapeHtml(r.shortLabel)}${r.simulationOnly ? ' <small class="muted">(Simulación)</small>' : ''}</th>
                <td>${r.totalTrades}</td>
                <td>${r.wins}G / ${r.losses}P (${r.winRatePct}%)</td>
                <td class="${cls}"><strong>${fmtSignedCop(r.netCop)} (${fmtPct(r.retPct)})</strong></td>
                <td>${fmtCop(r.feesCop)}</td>
                <td>-${r.maxDdPct}%</td>
                <td><span class="tag ${tagCls}">${escapeHtml(r.verdict)}</span></td>
              </tr>
            `;
          })
          .join('');
      }
      showToast('Simulación de Miedo al 100% completada con comisiones reales.');
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Simular Mercado en Miedo 100%';
    }
  });
  document.getElementById('flash-profile-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const chosen = document.querySelector('#flash-profile-form input[name="flashProfile"]:checked')?.value || 'apex';
    const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const res = await api('/api/settings', {
        method: 'POST',
        body: JSON.stringify({ flashProfile: chosen })
      });
      state.dashboard = res.dashboard;
      await api('/api/scan', { method: 'POST', body: '{}' }).then((d) => {
        state.dashboard = d;
      }).catch(() => {});
      renderDashboard();
      showToast(`Modo actualizado: ${state.dashboard?.flash?.profileLabel || chosen}.`);
    } catch (err) {
      showToast(err.message);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
  document.getElementById('btn-trend-resume').addEventListener('click', handleResumeStrategy);
  document.getElementById('btn-rebound-resume').addEventListener('click', handleResumeStrategy);
  document.getElementById('btn-ai-thesis').addEventListener('click', handleAiThesis);
  document.getElementById('btn-run-tournament').addEventListener('click', handleRunTournament);
  document.getElementById('btn-run-forward-suite').addEventListener('click', handleRunForwardSuite);
  document.getElementById('btn-run-omega-125d').addEventListener('click', handleRunOmega125dAudit);
  document.getElementById('btn-apply-winner').addEventListener('click', async () => {
    if (!state.tournament?.winner) return;
    const w = state.tournament.winner;
    const res = await api('/api/settings', {
      method: 'POST',
      body: JSON.stringify({ strategyId: w.strategyId, interval: w.interval, allowShort: w.allowShort })
    });
    state.dashboard = res.dashboard;
    renderDashboard();
    showToast(`Configuración ganadora (${w.shortName} · ${w.interval}) guardada para el laboratorio.`);
  });

  document.getElementById('btn-scan-arb').addEventListener('click', handleScanArbitrage);
  document.getElementById('fee-form').addEventListener('submit', handleCalculateFees);

  document.getElementById('btn-copy-url').addEventListener('click', () => {
    const url = state.prodInfo?.publicUrl || window.location.href;
    navigator.clipboard?.writeText(url);
    showToast(`URL copiada: ${url}`);
  });

  document.getElementById('settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fb = document.getElementById('settings-feedback');
    try {
      const res = await api('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          mode: document.getElementById('set-mode').value,
          strategyEngine: state.dashboard?.settings.strategyEngine && document.getElementById('set-strategy-engine').value,
          autoPaperExecute: document.getElementById('set-auto-paper').checked,
          enablePartialTp1: document.getElementById('set-partial-tp1').checked,
          enableExchangeHardStop: document.getElementById('set-hard-stop')?.checked ?? true,
          pilotCapitalCapCop: Number(document.getElementById('set-pilot-cap')?.value) || 150000,
          maxOrderCop: Number(document.getElementById('set-max-order')?.value) || 75000,
          riskGuards: {
            maxDailyLossPct: Number(document.getElementById('set-max-daily').value),
            maxDrawdownPct: Number(document.getElementById('set-max-dd').value),
            flashMaxDrawdownPct: Number(document.getElementById('set-flash-dd')?.value) || 18,
            trendMaxDrawdownPct: Number(document.getElementById('set-trend-dd').value),
            reboundMaxDrawdownPct: Number(document.getElementById('set-rebound-dd').value)
          },
          binanceApiKey: document.getElementById('set-binance-key').value,
          binanceApiSecret: document.getElementById('set-binance-secret').value,
          geminiApiKey: document.getElementById('set-gemini-key').value,
          telegramBotToken: document.getElementById('set-tg-token').value,
          telegramChatId: document.getElementById('set-tg-chat').value
        })
      });
      state.dashboard = res.dashboard;
      renderDashboard();
      document.getElementById('set-binance-secret').value = '';
      document.getElementById('set-gemini-key').value = '';
      document.getElementById('set-tg-token').value = '';
      fb.textContent = 'Configuración de producción guardada con éxito.';
      showToast('Ajustes guardados.');
    } catch (err) {
      fb.textContent = `Error: ${err.message}`;
      showToast(err.message);
    }
  });

  document.getElementById('btn-run-preflight').addEventListener('click', async () => {
    const btn = document.getElementById('btn-run-preflight');
    const fb = document.getElementById('settings-feedback');
    const box = document.getElementById('preflight-results-box');
    const badge = document.getElementById('preflight-summary-badge');
    const tbody = document.getElementById('preflight-tbody');
    btn.disabled = true;
    btn.textContent = 'Probando Binance...';
    try {
      // Si el usuario escribió llaves en el formulario pero aún no pulsó Guardar, guardarlas primero
      const typedKey = document.getElementById('set-binance-key').value.trim();
      const typedSecret = document.getElementById('set-binance-secret').value.trim();
      if (typedKey && typedSecret) {
        await api('/api/settings', {
          method: 'POST',
          body: JSON.stringify({
            binanceApiKey: typedKey,
            binanceApiSecret: typedSecret,
            pilotCapitalCapCop: Number(document.getElementById('set-pilot-cap').value) || 150000,
            maxOrderCop: Number(document.getElementById('set-max-order').value) || 75000
          })
        });
        document.getElementById('set-binance-secret').value = '';
      }

      const selectedMode = document.getElementById('set-mode').value;
      const useTestnet = selectedMode.startsWith('TESTNET');
      const marketType = selectedMode.includes('FUTURES') ? 'FUTURES' : 'SPOT';
      const pilotCapitalCop = Number(document.getElementById('set-pilot-cap').value) || 150000;

      const res = await api('/api/binance/preflight', {
        method: 'POST',
        body: JSON.stringify({ useTestnet, marketType, pilotCapitalCop })
      });

      box.hidden = false;
      badge.textContent = res.allCriticalPassed
        ? `PRE-VUELO APROBADO EN ${res.environment}: Saldo libre $${res.usdtFree} USDT · Operará máx $${res.effectiveDeployableUsdt} USDT.`
        : `PRE-VUELO CON OBSERVACIONES EN ${res.environment}: Revisa los puntos marcados antes de activar dinero real.`;
      badge.className = res.allCriticalPassed ? 'text-ok' : 'text-warn';

      tbody.innerHTML = (res.checks || [])
        .map((c) => {
          const cls = c.passed ? (c.warningOnly ? 'tag-warn' : 'tag-ok') : 'tag-danger';
          const lbl = c.passed ? (c.warningOnly ? 'AVISO' : 'OK ✓') : 'CORREGIR';
          return `
            <tr>
              <th>${escapeHtml(c.name)}</th>
              <td>${escapeHtml(c.detail)}</td>
              <td><span class="tag ${cls}">${lbl}</span></td>
            </tr>
          `;
        })
        .join('');

      fb.textContent = badge.textContent;
      showToast(res.allCriticalPassed ? 'Diagnóstico Pre-Vuelo Binance aprobado.' : 'Revisa el detalle del Diagnóstico Pre-Vuelo.');
    } catch (err) {
      fb.textContent = `Pre-Vuelo Binance: ${err.message}`;
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '2. Diagnóstico Pre-Vuelo ($0)';
    }
  });

  const livePilotDialog = document.getElementById('live-pilot-dialog');
  const livePilotForm = document.getElementById('live-pilot-form');
  const pilotAck = document.getElementById('pilot-risk-ack');
  const pilotErr = document.getElementById('pilot-dialog-error');

  pilotAck.addEventListener('input', () => {
    pilotAck.setCustomValidity('');
    pilotAck.removeAttribute('aria-invalid');
    pilotErr.hidden = true;
  });

  document.getElementById('btn-open-live-pilot').addEventListener('click', () => {
    document.getElementById('pilot-cap-input').value = document.getElementById('set-pilot-cap').value || 150000;
    document.getElementById('pilot-order-input').value = document.getElementById('set-max-order').value || 75000;
    const curMode = document.getElementById('set-mode').value;
    if (['LIVE_SPOT', 'TESTNET_SPOT', 'TESTNET_FUTURES'].includes(curMode)) {
      document.getElementById('pilot-mode-select').value = curMode;
    }
    const { flash, trend, rebound } = state.dashboard || {};
    const { audit, maxDrawdownPct } = trend || {};
    document.getElementById('pilot-strategy-text').textContent = flash?.enabled
      ? 'El bot operará por ti con Turbo Flash en Binance Spot: vigila las 24 monedas más líquidas, compra caídas rápidas o líderes en impulso con escudo 4h, cosecha el 80%–85% al instante por WebSocket y deja un stop nativo del 8.5% en Binance.'
      : rebound?.enabled
        ? 'El bot leerá tu saldo de Binance y operará por ti con el Rebote de pánico, sin pasar del tope que pongas aquí: cuando cae todo el mercado compra hasta 4 monedas, una cuarta parte del capital en cada una, y las vende a las 4 horas o antes. Con un tope por orden menor a esa cuarta parte queda dinero sin usar.'
        : 'El bot leerá tu saldo de Binance y comprará y venderá BTC por ti según su tendencia diaria, sin pasar del tope que pongas aquí.';
    if (flash?.enabled) {
      document.getElementById('pilot-risk-text').textContent =
        `Puedes perder parte de este dinero: en 90 días reales (138.240 velas con comisión BNB y deslizamiento) la cartera tuvo una peor caída de 5.74%. Si cae ${flash.maxDrawdownPct}%, el bot vende todo a USDT y se pausa hasta que lo reanudes.`;
    } else if (rebound?.enabled) {
      document.getElementById('pilot-risk-text').textContent =
        `Puedes perder parte de este dinero: en la prueba 4 de cada 10 ventas perdieron, la cartera llegó a caer 40% desde su máximo y más de la mitad de la ganancia de 2025–2026 salió de un solo día, así que pudo ser suerte. Si cae ${rebound.maxDrawdownPct}%, el bot vende todo y espera a que lo reanudes.`;
    } else if (audit) {
      const badYears = audit.years.filter((y) => y.rulePct < 0).map((y) => y.year).join(', ');
      document.getElementById('pilot-risk-text').textContent =
        `Puedes perder parte de este dinero: con estas reglas la cartera llegó a caer ${audit.total.rule.maxDrawdownPct}% desde su máximo y perdió en ${badYears}. Si cae ${maxDrawdownPct}%, el bot vende todo y espera a que lo reanudes.`;
    }
    pilotAck.checked = false;
    pilotErr.hidden = true;
    livePilotDialog.showModal();
  });

  document.getElementById('btn-pilot-cancel').addEventListener('click', () => {
    livePilotDialog.returnValue = 'cancel';
    livePilotDialog.close();
  });

  livePilotDialog.addEventListener('close', () => {
    livePilotDialog.returnValue = '';
  });

  livePilotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = document.getElementById('pilot-mode-select').value;
    const isReal = mode.startsWith('LIVE_');
    if (isReal && !pilotAck.checked) {
      pilotAck.setCustomValidity('Marca la casilla de confirmación de riesgo y Tope de Capital Piloto.');
      pilotAck.setAttribute('aria-invalid', 'true');
      pilotErr.textContent = 'Debes marcar la casilla de confirmación de riesgo antes de activar dinero real.';
      pilotErr.hidden = false;
      pilotAck.focus();
      return;
    }
    if (isReal && !state.cloudEngine && !state.dashboard?.trend) {
      pilotErr.textContent = 'Reinicia el servidor: todavía corre la versión anterior, que opera con Omega.';
      pilotErr.hidden = false;
      return;
    }

    const submitBtn = livePilotForm.querySelector('button[type="submit"]');
    submitBtn.disabled = true;
    pilotErr.hidden = true;
    try {
      const typedKey = document.getElementById('set-binance-key').value.trim();
      const typedSecret = document.getElementById('set-binance-secret').value.trim();
      if (typedKey && typedSecret) {
        await api('/api/settings', {
          method: 'POST',
          body: JSON.stringify({ binanceApiKey: typedKey, binanceApiSecret: typedSecret })
        });
        document.getElementById('set-binance-secret').value = '';
      }

      const res = await api('/api/binance/activate-live-pilot', {
        method: 'POST',
        body: JSON.stringify({
          mode,
          pilotCapitalCop: Number(document.getElementById('pilot-cap-input').value) || 150000,
          maxOrderCop: Number(document.getElementById('pilot-order-input').value) || 75000,
          confirmRiskAcknowledgement: pilotAck.checked
        })
      });

      state.dashboard = res.dashboard;
      renderDashboard();
      livePilotDialog.close();
      showToast(
        `${res.activatedMode} conectado: el bot usará hasta $${res.deployableUsdt} USDT (${fmtCop(res.deployableCop)}).`
      );
    } catch (err) {
      pilotErr.textContent = err.message;
      pilotErr.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById('btn-test-tg').addEventListener('click', async () => {
    const fb = document.getElementById('settings-feedback');
    try {
      await api('/api/telegram/test', { method: 'POST', body: '{}' });
      fb.textContent = 'Alerta de prueba enviada a Telegram.';
      showToast('Telegram verificado.');
    } catch (err) {
      fb.textContent = `Telegram: ${err.message}`;
    }
  });

  try {
    // Detectar si existe backend Node activo o activar Motor Cloud 24/7 Autónomo (GitHub Pages)
    let backendOnline = false;
    try {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 2500);
      const health = await fetch('./api/health', { signal: ac.signal });
      clearTimeout(t);
      if (health.ok && (health.headers.get('content-type') || '').includes('application/json')) {
        backendOnline = true;
      }
    } catch {
      backendOnline = false;
    }

    if (backendOnline) {
      state.dashboard = await api('/api/dashboard');
      renderDashboard();
      handleCalculateFees();
      loadProductionInfo();
      connectRealtimeStream();
    } else {
      const { BrowserCloudEngine } = await import('./cloud-runtime.js');
      state.cloudEngine = new BrowserCloudEngine({
        onTick: (data) => {
          updateWsBadge(data.realtime);
          if (!state.dashboard) return;
          if (data.portfolio) {
            state.dashboard.portfolio = { ...state.dashboard.portfolio, ...data.portfolio };
            renderPortfolioKpis(state.dashboard.portfolio);
            renderOpenPositions(data.portfolio.openPositions || []);
          }
          if (data.prices) {
            for (const [sym, p] of Object.entries(data.prices)) {
              const cell = document.querySelector(`[data-price-cell="${sym}"]`);
              const prevAsk = state.lastPrices[sym];
              state.lastPrices[sym] = p.askPrice;
              if (cell) {
                cell.textContent = `$${p.askPrice} / $${p.bidPrice}`;
                if (prevAsk != null && p.askPrice !== prevAsk) {
                  cell.classList.remove('flash-up', 'flash-down');
                  cell.classList.add(p.askPrice > prevAsk ? 'flash-up' : 'flash-down');
                }
              }
            }
          }
          const liveCandle = data.latestCandles?.[state.selectedSymbol];
          const arr = state.dashboard.candlesBySymbol?.[state.selectedSymbol];
          if (liveCandle && arr?.length) {
            if (liveCandle.openTime === arr[arr.length - 1].openTime) arr[arr.length - 1] = liveCandle;
            else if (liveCandle.openTime > arr[arr.length - 1].openTime) arr.push(liveCandle);
            drawCandleChart();
          }
        },
        onMatrix: (data) => {
          if (!state.dashboard) return;
          state.dashboard.mtfMatrix = data.mtfMatrix;
          if (data.omegaStatus) {
            state.dashboard.omegaStatus = data.omegaStatus;
            renderOmegaAutopilot(data.omegaStatus);
          }
          renderMtfTable(data.mtfMatrix);
          renderLegendsCouncil();
        },
        onTrade: () => {
          state.dashboard = state.cloudEngine.getDashboard();
          renderDashboard();
        }
      });
      state.dashboard = await state.cloudEngine.start();
      renderDashboard();
      handleCalculateFees();
      loadProductionInfo();
      showToast('Modo Cloud 24/7 conectado en tiempo real directo a Binance.');
    }
  } catch (err) {
    showToast(`Error cargando dashboard: ${err.message}`);
  }
}

boot();
