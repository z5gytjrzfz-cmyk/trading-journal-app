// Investieren: drei Depots (Wachstum/Langzeit, Cashflow, Turnaround), Positionen mit Käufen/Verkäufen/Dividenden,
// Live-Kurse und Gewinn/Verlust, TradingView-Chart je Position.
// Kurse kommen von TradingView (dieselben Symbole wie im Chart, z.B. NASDAQ:AAPL, XETR:SAP) – direkt aus dem Browser,
// funktioniert daher am Laptop und in der Handy-Version gleich. Kurse können je nach Börse ~15 min verzögert sein.
(function (J) {
  const h = J.h;
  const SCAN_URL = 'https://scanner.tradingview.com/global/scan';
  const PX_KEY = 'px-cache';
  const MAX_AGE = 60 * 1000;

  // ---------- Kurse ----------
  const ls = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) || d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* egal */ } },
  };
  const cache = ls.get(PX_KEY, { q: {}, fx: {} }); // q: Symbol -> {price, currency, name, change, at} · fx: Währung -> {rate, at}
  const baseCur = c => (c === 'USDT' || c === 'USDC' ? 'USD' : c === 'GBX' || c === 'GBp' ? 'GBP' : c);

  async function scan(tickers) {
    if (!tickers.length) return [];
    const res = await fetch(SCAN_URL, {
      // text/plain statt application/json: sonst fragt der Browser vorab um Erlaubnis, und TradingView lehnt das ab
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ symbols: { tickers }, columns: ['close', 'currency', 'description', 'change', 'exchange', 'type'] }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error('Kurse nicht erreichbar (' + res.status + ')');
    const r = await res.json();
    return (r.data || []).map(x => ({ symbol: x.s, price: x.d[0], currency: x.d[1], name: x.d[2], change: x.d[3], exchange: x.d[4], type: x.d[5] }));
  }

  J.prices = {
    quote: sym => cache.q[sym] || null,
    // Kurs in EUR umrechnen: Faktor je Währung (null = unbekannt)
    fxToEur(cur) {
      if (!cur || cur === 'EUR') return 1;
      const f = cache.fx[baseCur(cur)];
      if (!f) return null;
      return (cur === 'GBX' || cur === 'GBp') ? f.rate / 100 : f.rate;
    },
    lastUpdate() { return Math.max(0, ...Object.values(cache.q).map(q => q.at || 0)); },
    async load(symbols, force) {
      symbols = [...new Set(symbols.filter(Boolean))];
      const now = Date.now();
      const need = symbols.filter(s => force || !cache.q[s] || now - cache.q[s].at > MAX_AGE);
      if (need.length) {
        for (const q of await scan(need)) cache.q[q.symbol] = { ...q, at: now };
      }
      const curs = [...new Set(symbols.map(s => cache.q[s] && baseCur(cache.q[s].currency)).filter(c => c && c !== 'EUR'))];
      const needFx = curs.filter(c => force || !cache.fx[c] || now - cache.fx[c].at > 10 * MAX_AGE);
      if (needFx.length) {
        for (const q of await scan(needFx.map(c => `FX_IDC:${c}EUR`))) cache.fx[q.symbol.slice(7, 10)] = { rate: q.price, at: now };
      }
      ls.set(PX_KEY, cache);
    },
    // Symbol ohne Börse (z.B. "AAPL", "SAP", "BTC") an den üblichen Börsen suchen
    async lookup(text) {
      const t = text.trim().toUpperCase().replace(/\s+/g, '');
      if (!t) return [];
      let tickers;
      if (t.includes(':')) tickers = [t];
      else {
        const ex = ['NASDAQ', 'NYSE', 'AMEX', 'XETR', 'TRADEGATE', 'GETTEX', 'LSE', 'EURONEXT', 'SIX', 'MIL', 'BME', 'TSX', 'HKEX', 'TSE'];
        tickers = ex.map(e => `${e}:${t}`);
        const coin = t.replace(/(USDT|USD|EUR)$/, '');
        tickers.push(`BINANCE:${coin}USDT`, `COINBASE:${coin}USD`, `COINBASE:${coin}EUR`, `KRAKEN:${coin}EUR`);
      }
      const found = await scan([...new Set(tickers)]);
      for (const q of found) cache.q[q.symbol] = { ...q, at: Date.now() };
      ls.set(PX_KEY, cache);
      return found;
    },
  };

  // ---------- Berechnung (Durchschnittskosten) ----------
  J.TX_LABEL = { buy: 'Kauf', sell: 'Verkauf', div: 'Dividende' };
  // Alle Beträge in EURO: Kauf-/Verkaufskurse trägt der Nutzer in € ein (was er bezahlt hat).
  // Der aktuelle Kurs wird aus der Chart-Währung (z.B. USD) zum aktuellen Wechselkurs in € umgerechnet.
  // Zielbereich und Stop beziehen sich auf den Chart (also in Chart-Währung).
  J.investCalc = inv => {
    const q = J.prices.quote(inv.symbol);
    let qty = 0, cost = 0, realized = 0, dividends = 0, invested = 0, fees = 0;
    const lots = {}; // je Zeile: Stand im Vergleich zu heute
    const tx = (inv.tx || []).filter(t => t.type && (t.price !== '' || t.qty !== '')).slice()
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    for (const t of tx) {
      const p = Number(t.price) || 0, n = Number(t.qty) || 0, f = Number(t.fees) || 0;
      fees += f;
      if (t.type === 'buy') { qty += n; cost += n * p + f; invested += n * p + f; }
      else if (t.type === 'sell') {
        const avg = qty ? cost / qty : 0;
        const sold = Math.min(n, qty);
        const r = sold * (p - avg) - f;
        lots[t.id] = { realized: r, pct: avg ? (p / avg - 1) * 100 : null };
        realized += r; cost -= avg * sold; qty -= sold;
      } else if (t.type === 'div') dividends += p - f;
    }
    if (qty < 1e-9) { qty = 0; cost = 0; }
    const chartCur = (q && q.currency) || inv.currency || 'EUR';
    const fx = J.prices.fxToEur(chartCur);
    const chartPrice = q ? q.price : null;
    const price = chartPrice != null && fx != null ? chartPrice * fx : null; // aktueller Kurs in €
    for (const t of tx) {
      if (t.type !== 'buy' || price == null) continue;
      const p = Number(t.price) || 0, n = Number(t.qty) || 0, f = Number(t.fees) || 0;
      const now = n * price - (n * p + f);
      lots[t.id] = { now, pct: n * p + f ? now / (n * p + f) * 100 : null };
    }
    const avg = qty ? cost / qty : null;
    const value = price != null ? qty * price : null;
    const unreal = value != null ? value - cost : null;
    const unrealPct = unreal != null && cost ? unreal / cost * 100 : null;
    const total = (unreal || 0) + realized + dividends;
    const totalPct = invested ? total / invested * 100 : null;
    let target = null;
    const tf = Number(inv.targetFrom) || null, tt = Number(inv.targetTo) || null, stop = Number(inv.stop) || null;
    const cp = chartPrice;
    if (cp != null) {
      if (stop && cp <= stop) target = { cls: 'neg', text: '⚠ Stop erreicht' };
      else if (tf && tt && cp >= tf && cp <= tt) target = { cls: 'pos', text: '🎯 im Zielbereich' };
      else if (tt && cp > tt) target = { cls: 'pos', text: '🎯 über Zielbereich' };
      else if (tf && cp < tf) target = { cls: 'neu', text: `noch ${J.num((tf / cp - 1) * 100, 1)}% bis Ziel` };
      else if (!tf && tt && cp < tt) target = { cls: 'neu', text: `noch ${J.num((tt / cp - 1) * 100, 1)}% bis Ziel` };
    }
    return {
      q, qty, cost, avg, price, value, unreal, unrealPct, realized, dividends, total, totalPct, invested, fees, fx, target, lots,
      chartPrice, chartCur, change: q ? q.change : null, currency: 'EUR',
      eur: { cost, value, unreal, realized, dividends, total, invested },
    };
  };

  // ---------- Format ----------
  const CUR = { EUR: '€', USD: '$', USDT: '$', USDC: '$', GBP: '£', GBX: 'p', CHF: 'CHF', JPY: '¥' };
  const dec = v => { const a = Math.abs(v); return a >= 100 ? 2 : a >= 1 ? 2 : a >= 0.01 ? 4 : 6; };
  J.fmtPrice = (v, cur) => (v == null || v === '' || isNaN(v) ? '–' : `${J.num(v, dec(Number(v)))} ${CUR[cur] || cur || ''}`.trim());
  J.fmtMoney = (v, cur, sign) => (v == null || isNaN(v) ? '–' : `${sign && v > 0 ? '+' : ''}${J.num(v, 2)} ${CUR[cur] || cur || ''}`.trim());
  const fmtQty = v => (v == null ? '–' : J.num(v, Number.isInteger(Math.round(v * 1e6) / 1e6) ? 0 : 4));
  J.depot = id => (J.store.settings.depots || []).find(d => d.id === id) || { id, name: id, color: '#888' };
  const depotDot = id => h('span.mdot', { style: { background: J.depot(id).color } });

  // ---------- TradingView-Chart ----------
  J.tvChart = (symbol, height) => {
    const box = h('div.tv', { style: { height: (height || 520) + 'px' } });
    if (!symbol) { box.append(h('div.empty', 'Symbol eintragen und prüfen – dann erscheint hier der Chart.')); return box; }
    const dark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const wrap = h('div.tradingview-widget-container', { style: { height: '100%', width: '100%' } },
      h('div.tradingview-widget-container__widget', { style: { height: '100%', width: '100%' } }));
    const s = document.createElement('script');
    s.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    s.async = true;
    s.textContent = JSON.stringify({
      autosize: true, symbol, interval: 'D', timezone: 'Europe/Berlin', theme: dark ? 'dark' : 'light', style: '1',
      locale: 'de_DE', allow_symbol_change: false, hide_side_toolbar: false, calendar: false, details: false,
      withdateranges: true, support_host: 'https://www.tradingview.com',
    });
    wrap.append(s);
    box.append(wrap);
    return box;
  };

  // ---------- Listen ----------
  const openOf = list => list.filter(i => i.status !== 'closed');
  const sumEur = (rows, key) => {
    const vals = rows.map(r => r.c.eur[key]);
    if (vals.some(v => v == null)) return null;
    return vals.reduce((a, b) => a + b, 0);
  };
  function depotKpis(items, compact) {
    const rows = items.map(i => ({ i, c: J.investCalc(i) }));
    const open = rows.filter(r => r.i.status !== 'closed');
    const cost = sumEur(open, 'cost'), value = sumEur(open, 'value'), unreal = sumEur(open, 'unreal');
    const realized = sumEur(rows, 'realized'), divs = sumEur(rows, 'dividends'), total = sumEur(rows, 'total');
    const pct = cost && unreal != null ? unreal / cost * 100 : null;
    return h('div', { class: 'kpis' + (compact ? ' compact' : '') },
      J.kpi('Positionen', open.length, '', `${rows.length - open.length} verkauft`),
      J.kpi('Eingesetzt (offen)', J.fmtMoney(cost, 'EUR')),
      J.kpi('Aktueller Wert', J.fmtMoney(value, 'EUR')),
      J.kpi('Gewinn/Verlust offen', J.fmtMoney(unreal, 'EUR', true), J.signClass(unreal), pct == null ? '' : J.fmtPct(pct)),
      J.kpi('Realisiert + Dividenden', J.fmtMoney(realized == null || divs == null ? null : realized + divs, 'EUR', true), J.signClass((realized || 0) + (divs || 0))),
      J.kpi('Gesamt', J.fmtMoney(total, 'EUR', true), J.signClass(total)));
  }

  function investTable(items, showDepot) {
    if (!items.length) return h('div.empty', 'Noch keine Positionen.');
    const heads = ['Name', 'Symbol', ...(showDepot ? ['Depot'] : []), 'Stück', 'Ø Kaufkurs', 'Kurs', 'Heute', 'Wert', 'G/V', 'G/V %', 'Ziel'];
    return h('div.scroll', h('table.list', h('thead', h('tr', heads.map(x => h('th', x)))),
      h('tbody', items.map(i => {
        const c = J.investCalc(i);
        const closed = i.status === 'closed';
        const gv = closed ? c.total : c.unreal, gvPct = closed ? c.totalPct : c.unrealPct;
        return h('tr', { class: 'click', onclick: () => J.go('#/invest/' + i.id) },
          h('td', h('b', i.name || i.symbol || '–'), closed ? [' ', J.badge('verkauft')] : null),
          h('td.small.muted', i.symbol || '–'),
          showDepot ? h('td', depotDot(i.depot), J.depot(i.depot).name) : null,
          h('td', fmtQty(c.qty)), h('td', J.fmtPrice(c.avg, c.currency)), h('td', J.fmtPrice(c.price, c.currency)),
          h('td', { class: J.signClass(c.change) }, c.change == null ? '–' : J.fmtPct(c.change)),
          h('td', J.fmtMoney(c.value, c.currency)),
          h('td', { class: J.signClass(gv) }, J.fmtMoney(gv, c.currency, true)),
          h('td', { class: J.signClass(gvPct) }, J.fmtPct(gvPct)),
          h('td.small', i.targetFrom || i.targetTo ? `${i.targetFrom ? J.fmtPrice(i.targetFrom, '') : '…'} – ${i.targetTo ? J.fmtPrice(i.targetTo, '') : '…'} ` : '', c.target ? h('span', { class: c.target.cls }, c.target.text) : ''));
      }))));
  }

  // Kurse laden und Seite neu zeichnen; alle 60 s automatisch, solange die Seite offen ist
  function withPrices(root, symbols, draw) {
    const status = h('span.small.muted');
    const showStatus = (err) => {
      const t = J.prices.lastUpdate();
      status.textContent = err ? `⚠ ${err}` + (t ? ` · letzter Stand ${new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}` : '')
        : t ? `Kurse von ${new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr (TradingView, evtl. verzögert)` : '';
    };
    const run = async force => {
      try { await J.prices.load(symbols(), force); showStatus(); } catch (e) { showStatus(e.message); }
      if (document.body.contains(root)) draw();
    };
    const timer = setInterval(() => { if (!document.body.contains(root)) clearInterval(timer); else run(false); }, MAX_AGE);
    showStatus();
    run(false);
    return h('div.toolbar', status, J.btn('↻ Kurse', () => run(true), 'small'));
  }

  J.renderInvestOverview = (main) => {
    const S = J.store.settings;
    const body = h('div');
    const draw = () => {
      const all = J.store.investments;
      J.clear(body).append(depotKpis(all), ...(S.depots || []).map(d => {
        const items = all.filter(i => i.depot === d.id);
        return J.card(null,
          h('div.dep-head', h('h2', h('a', { href: '#/depot/' + d.id }, depotDot(d.id), d.name)),
            J.btn('+ Neues Invest', () => J.go('#/invest/neu?depot=' + d.id), 'small')),
          depotKpis(items, true), investTable(openOf(items)));
      }));
    };
    const bar = withPrices(body, () => J.store.investments.map(i => i.symbol), draw);
    J.clear(main).append(J.page('Investieren', [bar, J.btn('+ Neues Invest', () => J.go('#/invest/neu'), 'primary')], body));
    draw();
  };

  J.renderDepot = (main, id) => {
    const d = J.depot(id);
    const body = h('div');
    const items = () => J.store.investments.filter(i => i.depot === id);
    const draw = () => {
      const all = items();
      const closed = all.filter(i => i.status === 'closed');
      J.clear(body).append(depotKpis(all),
        J.card('Offene Positionen', investTable(openOf(all))),
        ...(closed.length ? [J.card('Verkaufte Positionen', investTable(closed))] : []));
    };
    const bar = withPrices(body, () => items().map(i => i.symbol), draw);
    J.clear(main).append(J.page(h('span', depotDot(id), d.name), [bar, J.btn('+ Neues Invest', () => J.go('#/invest/neu?depot=' + id), 'primary')], body));
    draw();
  };

  // ---------- Erfassen / Bearbeiten ----------
  J.renderInvest = (main, id, params) => {
    const S = J.store.settings;
    let inv = id === 'neu' ? null : J.byId(J.store.investments, id);
    if (id !== 'neu' && !inv) { J.clear(main).append(h('div.empty', 'Invest nicht gefunden.')); return; }
    const isNew = !inv;
    const newTx = type => ({ id: J.uid('tx'), type, date: J.today(), price: '', qty: '', fees: '', note: '' });
    if (isNew) {
      const depot = (S.depots || []).some(d => d.id === params.get('depot')) ? params.get('depot') : (S.depots[0] || {}).id;
      inv = { id: J.uid('inv'), depot, symbol: '', name: '', currency: '', status: 'open', tx: [newTx('buy')],
        targetFrom: '', targetTo: '', stop: '', horizon: '', thesis: '', exitPlan: '', notes: '', images: [], createdAt: new Date().toISOString() };
    } else inv = JSON.parse(JSON.stringify(inv));
    const m = inv;

    const resultBox = h('div');
    const chartBox = h('div');
    const symInfo = h('div.small.sym-info');
    const txBox = h('div');
    const nameIn = J.inp(m, 'name', { placeholder: 'z.B. Apple' });

    const lotCells = new Map(); // tx-id -> Zelle "Stand jetzt"
    const update = () => {
      const c = J.investCalc(m);
      const ccy = c.chartCur;
      const inChart = ccy !== 'EUR' && c.chartPrice != null ? `Chart: ${J.fmtPrice(c.chartPrice, ccy)} · 1 ${ccy === 'GBX' ? 'GBP' : ccy} = ${J.num(ccy === 'GBX' ? c.fx * 100 : c.fx, 4)} €` : '';
      J.clear(resultBox).append(h('div.kpis.compact',
        J.kpi('Aktueller Kurs', J.fmtPrice(c.price, 'EUR'), '', [c.change == null ? '' : h('span', { class: J.signClass(c.change) }, 'heute ' + J.fmtPct(c.change)), inChart ? h('div', inChart) : '']),
        J.kpi('Stück', fmtQty(c.qty)),
        J.kpi('Ø Einstieg', J.fmtPrice(c.avg, 'EUR'), '', 'pro Stück inkl. Gebühren'),
        J.kpi('Eingesetzt', J.fmtMoney(c.cost, 'EUR')),
        J.kpi('Wert jetzt', J.fmtMoney(c.value, 'EUR')),
        J.kpi('Gewinn/Verlust jetzt', J.fmtMoney(c.unreal, 'EUR', true), J.signClass(c.unreal), J.fmtPct(c.unrealPct)),
        c.realized || c.dividends ? J.kpi('Schon realisiert', J.fmtMoney(c.realized, 'EUR', true), J.signClass(c.realized), c.dividends ? `+ Dividenden ${J.fmtMoney(c.dividends, 'EUR')}` : 'aus Verkäufen') : null,
        c.realized || c.dividends ? J.kpi('Gesamt', J.fmtMoney(c.total, 'EUR', true), J.signClass(c.total), J.fmtPct(c.totalPct)) : null,
        J.kpi('Zielbereich', m.targetFrom || m.targetTo ? `${m.targetFrom ? J.fmtPrice(m.targetFrom, '') : '…'} – ${m.targetTo ? J.fmtPrice(m.targetTo, '') : '…'} ${CUR[ccy] || ccy}` : '–', '', c.target ? h('span', { class: c.target.cls }, c.target.text) : ''),
      ));
      for (const [id, cell] of lotCells) {
        const l = c.lots[id];
        J.clear(cell);
        if (!l) { cell.append(h('span.muted', '–')); continue; }
        if (l.now != null) cell.append(h('span', { class: J.signClass(l.now) }, J.fmtMoney(l.now, 'EUR', true), h('small', ' ' + J.fmtPct(l.pct))));
        else if (l.realized != null) cell.append(h('span', { class: J.signClass(l.realized) }, J.fmtMoney(l.realized, 'EUR', true), h('small', ' realisiert')));
      }
    };
    const drawChart = () => J.clear(chartBox).append(J.tvChart(m.symbol));
    const refreshPrice = async force => {
      if (!m.symbol) return update();
      try { await J.prices.load([m.symbol], force); } catch (e) { J.toast(e.message, 'err'); }
      const q = J.prices.quote(m.symbol);
      if (q) { m.currency = q.currency; showSym(q); }
      update();
    };
    const showSym = q => J.clear(symInfo).append(q
      ? h('span', h('span.pos', `✓ ${q.name} · ${q.exchange} · ${J.fmtPrice(q.price, q.currency)}`),
        q.currency !== 'EUR' ? h('span.muted', ' – Chart nicht in Euro: der Kurs wird für dich in € umgerechnet.') : null)
      : h('span.muted', 'Börsenkürzel aus TradingView, z.B. NASDAQ:AAPL, XETR:SAP, BINANCE:BTCUSDT – oder nur AAPL eingeben und „Suchen“.'));

    async function lookup() {
      if (!m.symbol.trim()) return J.toast('Bitte erst ein Kürzel eingeben, z.B. AAPL', 'err');
      J.clear(symInfo).append(h('span.muted', 'Suche …'));
      let found;
      try { found = await J.prices.lookup(m.symbol); } catch (e) { J.clear(symInfo).append(h('span.neg', e.message)); return; }
      if (!found.length) { J.clear(symInfo).append(h('span.neg', 'Nichts gefunden. Tipp: In TradingView suchen und das Kürzel mit Börse übernehmen (z.B. XETR:SAP).')); return; }
      const pick = q => {
        const old = J.prices.quote(m.symbol);
        if (!m.name || (old && m.name === old.name) || m.name === m.autoName) { m.name = q.name; nameIn.value = q.name; m.autoName = q.name; }
        m.symbol = q.symbol; symIn.value = q.symbol; m.currency = q.currency;
        showSym(q); drawChart(); drawTx(); update();
      };
      if (found.length === 1) return pick(found[0]);
      found.sort((x, y) => (y.currency === 'EUR') - (x.currency === 'EUR')); // Euro-Kurse zuerst
      J.clear(symInfo).append(h('div.muted', 'Mehrere Treffer – bitte wählen (Euro-Kurse stehen oben):'),
        h('div.picks', found.map(q => J.btn(`${q.symbol} · ${q.name} · ${J.fmtPrice(q.price, q.currency)}`, () => pick(q), 'small'))));
    }
    const symIn = J.inp(m, 'symbol', { placeholder: 'z.B. NASDAQ:AAPL', autocapitalize: 'characters', autocomplete: 'off',
      onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } } });

    // Stück, Kurs und Betrag hängen zusammen: zwei davon eintragen, das dritte rechnet die App aus
    const r8 = x => Math.round(x * 1e8) / 1e8, r2 = x => Math.round(x * 100) / 100;
    const drawTx = () => {
      m.tx = m.tx || [];
      lotCells.clear();
      const cell = (label, ...kids) => h('td', { 'data-label': label }, kids);
      J.clear(txBox).append(h('div.scroll', h('table.edit.tx',
        h('thead', h('tr', ['Art', 'Datum', 'Kurs in €', 'Stück', 'Betrag in €', 'Gebühren in €', 'Stand jetzt', 'Notiz', ''].map(x => h('th', x)))),
        h('tbody', m.tx.map((t, i) => {
          const isDiv = t.type === 'div';
          if (t.amount == null || t.amount === '') t.amount = !isDiv && t.price !== '' && t.qty !== '' && t.price != null && t.qty != null ? r2(Number(t.price) * Number(t.qty)) : '';
          let priceIn, qtyIn, amountIn;
          const setQty = v => { t.qty = v; qtyIn.value = v; };
          const setAmount = v => { t.amount = v; amountIn.value = v; };
          const onPrice = () => {
            const p = Number(t.price);
            if (!isDiv && p) {
              if (t.qty !== '' && t.qty != null) setAmount(r2(p * Number(t.qty)));
              else if (t.amount !== '' && t.amount != null) setQty(r8(Number(t.amount) / p));
            }
            update();
          };
          const onQty = () => { if (t.price !== '' && t.qty !== '') setAmount(r2(Number(t.price) * Number(t.qty))); update(); };
          const onAmount = () => { if (Number(t.price) && t.amount !== '') setQty(r8(Number(t.amount) / Number(t.price))); update(); };
          priceIn = J.inp(t, 'price', { type: 'number', step: 'any', min: 0, inputmode: 'decimal', placeholder: isDiv ? 'Betrag gesamt' : 'pro Stück' }, onPrice);
          qtyIn = J.inp(t, 'qty', { type: 'number', step: 'any', min: 0, inputmode: 'decimal', placeholder: 'Anzahl' }, onQty);
          amountIn = J.inp(t, 'amount', { type: 'number', step: 'any', min: 0, inputmode: 'decimal', placeholder: 'oder Betrag' }, onAmount);
          const status = h('div.lot');
          lotCells.set(t.id, status);
          return h('tr', { class: 'tx-' + t.type },
            cell('Art', J.sel(t, 'type', Object.entries(J.TX_LABEL), () => { drawTx(); update(); })),
            cell('Datum', J.inp(t, 'date', { type: 'date' }, update)),
            cell(isDiv ? 'Dividende in €' : 'Kurs in € (pro Stück)', priceIn),
            cell('Stück', isDiv ? h('span.muted.small', '–') : qtyIn),
            cell('Betrag in €', isDiv ? h('span.muted.small', '–') : amountIn),
            cell('Gebühren in €', J.inp(t, 'fees', { type: 'number', step: 'any', min: 0, inputmode: 'decimal', placeholder: '0' }, update)),
            cell('Stand jetzt', status),
            cell('Notiz', J.inp(t, 'note', { placeholder: 'optional' })),
            h('td.del', h('button.x', { type: 'button', title: 'Zeile entfernen', onclick: () => { m.tx.splice(i, 1); drawTx(); update(); } }, '×')));
        })))),
      h('div.toolbar.tx-add',
        J.btn('+ Kauf', () => { m.tx.push(newTx('buy')); drawTx(); update(); }, 'small'),
        J.btn('+ Verkauf', () => { m.tx.push(newTx('sell')); drawTx(); update(); }, 'small'),
        J.btn('+ Dividende', () => { m.tx.push(newTx('div')); drawTx(); update(); }, 'small')),
      h('p.small.muted', 'Alles in Euro – so wie du es bezahlt hast. Trag Kurs pro Stück und entweder die Stückzahl oder den Betrag ein, das andere rechnet die App aus. „Stand jetzt“ zeigt, wo dieser Kauf zum aktuellen Kurs steht.'));
    };

    const form = J.lockable(
      J.card('Invest', h('div.grid4',
        J.field('Depot', J.sel(m, 'depot', (S.depots || []).map(d => [d.id, d.name]))),
        J.field('Symbol (TradingView)', h('div.sym-row', symIn, J.btn('Suchen', lookup, 'small'))),
        J.field('Name', nameIn),
        J.field('Status', J.seg(m, 'status', [['open', 'Im Depot', 'y'], ['closed', 'Komplett verkauft', 'x']])),
      ), symInfo, resultBox),
      J.card('Käufe, Verkäufe & Dividenden', txBox),
      J.card('Chart', chartBox),
      J.card('Ziel & Plan',
        h('div.grid4',
          J.field('Zielbereich von', J.inp(m, 'targetFrom', { type: 'number', step: 'any', inputmode: 'decimal' }, update), 'Kurs wie im Chart'),
          J.field('Zielbereich bis', J.inp(m, 'targetTo', { type: 'number', step: 'any', inputmode: 'decimal' }, update), 'Kurs wie im Chart'),
          J.field('Stop / Ausstiegsmarke', J.inp(m, 'stop', { type: 'number', step: 'any', inputmode: 'decimal', placeholder: 'optional' }, update), 'Kurs wie im Chart'),
          J.field('Anlagehorizont', J.inp(m, 'horizon', { placeholder: 'z.B. 3–5 Jahre' }))),
        h('div.grid2',
          J.field('Warum investiere ich? (These)', J.txt(m, 'thesis')),
          J.field('Wann steige ich aus? (Ausstiegsplan)', J.txt(m, 'exitPlan')))),
      J.card('Screenshots', J.imagesField(m)),
      J.card('Notizen', J.txt(m, 'notes', { rows: 3, placeholder: 'Freie Notizen …' })),
    );

    async function save() {
      m.symbol = (m.symbol || '').trim().toUpperCase();
      if (!m.symbol && !m.name) return J.toast('Bitte Symbol oder Name eintragen', 'err');
      m.tx = (m.tx || []).filter(t => t.price !== '' || t.qty !== '' || t.note);
      await J.api.save('investments', m);
      J.toast('Invest gespeichert ✓');
      if (isNew) J.go('#/invest/' + m.id); else J.render();
    }
    async function del() {
      if (!J.confirm('Invest wirklich löschen? (Es wird in den Papierkorb-Ordner verschoben.)')) return;
      await J.api.remove('investments', m.id);
      J.go('#/depot/' + m.depot);
    }
    const title = isNew ? 'Neues Invest' : h('span', depotDot(m.depot), m.name || m.symbol);
    J.clear(main).append(J.page(title, [J.link('← ' + J.depot(m.depot).name, '#/depot/' + m.depot, 'btn ghost')], form, J.saveBar(save, isNew ? null : del)));
    showSym(J.prices.quote(m.symbol));
    drawTx();
    drawChart();
    update();
    refreshPrice(false);
    const timer = setInterval(() => { if (!document.body.contains(resultBox)) clearInterval(timer); else refreshPrice(false); }, MAX_AGE);
  };
})(window.J);
