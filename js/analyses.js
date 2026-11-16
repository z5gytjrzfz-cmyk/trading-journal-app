// Märkte & Analysen (Daily / 4h / 1h / 15min / 5min / 1min) inkl. Archiv
(function (J) {
  const h = J.h;
  const LEVEL_KINDS = ['Schwelle', 'Support', 'Resistance', 'FVG', 'Liquidität', 'Fib-Zone', 'POC / Volumen', 'Trendline', 'Ziel'];
  const LEVEL_STATUS = ['intakt', 'angelaufen', 'gebrochen', 'zu Gunsten gebrochen'];
  const SITUATIONS = ['', 'Läuft ein Ziel an', 'Zwischen zwei Zielen', 'In wichtigem Bereich', 'Ziel erreicht', 'Schwellenbruch'];

  J.isExpired = a => a.validUntil && a.validUntil < J.today();

  // Neueste Analyse je Markt + Zeiteinheit
  J.currentAnalyses = (market) => {
    const best = {};
    for (const a of J.store.analyses) {
      if (market && a.market !== market) continue;
      const k = a.market + '|' + a.timeframe;
      if (!best[k] || (a.date || '') > (best[k].date || '')) best[k] = a;
    }
    return Object.values(best).map(a => ({ ...a, expired: J.isExpired(a) }));
  };
  J.latestAnalysis = (market, tf) => J.currentAnalyses(market).find(a => a.timeframe === tf);

  // Archiv: jede Analyse, die durch eine neuere (gleicher Markt + Zeiteinheit) ersetzt wurde. Es wird nichts gelöscht.
  const byDateDesc = (a, b) => (b.date || '').localeCompare(a.date || '');
  J.isCurrentAnalysis = a => { const l = J.latestAnalysis(a.market, a.timeframe); return !!l && l.id === a.id; };
  J.successorOf = a => J.store.analyses
    .filter(x => x.market === a.market && x.timeframe === a.timeframe && (x.date || '') > (a.date || ''))
    .sort((x, y) => (x.date || '').localeCompare(y.date || ''))[0];
  J.archivedAnalyses = market => {
    const cur = new Set(J.currentAnalyses(market).map(a => a.id));
    return J.store.analyses.filter(a => (!market || a.market === market) && !cur.has(a.id)).sort(byDateDesc);
  };
  const renewLink = a => `#/analyse/neu?market=${a.market}&tf=${a.timeframe}`;

  function cell(a, market, tf) {
    if (!a) return h('td.mx-empty', J.link('+ anlegen', `#/analyse/neu?market=${market}&tf=${tf}`, 'muted'));
    return h('td', { class: a.expired ? 'expired' : '' }, h('a.mx', { href: '#/analyse/' + a.id },
      J.biasBadge(a.bias),
      a.targetNext ? h('div.small', '🎯 ', a.targetNext) : null,
      a.situation ? h('div.small.muted', a.situation) : null,
      h('div.small', { class: a.expired ? 'neg' : 'muted' }, a.expired ? `abgelaufen ${J.fmtShort(a.validUntil)}` : `gültig bis ${J.fmtShort(a.validUntil)}`)),
      a.expired ? J.link('↻ erneuern', renewLink(a), 'small renew') : null);
  }

  J.renderAnalysesOverview = (main) => {
    const S = J.store.settings;
    const cur = J.currentAnalyses();
    const archived = J.archivedAnalyses();
    J.clear(main).append(J.page('Märkte & Analysen', [
      J.btn(`📦 Archiv (${archived.length})`, () => J.go('#/archiv'), 'ghost'),
      J.btn('+ Neue Analyse', () => J.go('#/analyse/neu'), 'primary')],
      J.card('Aktuelle Lage je Markt',
        h('div.scroll', h('table.matrix',
          h('thead', h('tr', h('th', 'Markt'), S.timeframes.map(tf => h('th', tf.name)))),
          h('tbody', S.markets.map(m => h('tr',
            h('th', h('a', { href: '#/markt/' + m.id }, J.marketDot(m.id), m.name)),
            S.timeframes.map(tf => cell(cur.find(a => a.market === m.id && a.timeframe === tf.id), m.id, tf.id)))))))),
      h('p.muted.small', 'Wird eine Analyse erneuert, wandert die alte automatisch ins Archiv – es wird nichts gelöscht.'),
      J.card('Zuletzt archiviert', analysisTable(archived.slice(0, 10), true),
        archived.length > 10 ? h('div.center', J.link(`Ganzes Archiv ansehen (${archived.length}) →`, '#/archiv')) : null),
    ));
  };

  // Archiv aller ersetzten Analysen, filterbar nach Markt und Zeiteinheit
  const AP = { market: 'all', tf: 'all' };
  J.renderArchive = (main) => {
    const S = J.store.settings;
    const body = h('div');
    const draw = () => {
      const list = J.archivedAnalyses(AP.market === 'all' ? null : AP.market).filter(a => AP.tf === 'all' || a.timeframe === AP.tf);
      J.clear(body).append(J.card(`${list.length} archivierte Analyse(n)`, analysisTable(list, true)));
    };
    J.clear(main).append(J.page('📦 Analysen-Archiv', [
      h('div.toolbar',
        J.sel(AP, 'market', [['all', 'Alle Märkte'], ...S.markets.map(m => [m.id, m.name])], draw),
        J.sel(AP, 'tf', [['all', 'Alle Zeiteinheiten'], ...S.timeframes.map(t => [t.id, t.name])], draw)),
      J.link('← Aktuelle Analysen', '#/analysen', 'btn ghost')],
      h('p.muted', 'Hier liegen alle Analysen, die durch eine neuere Analyse desselben Markts und derselben Zeiteinheit ersetzt wurden. Du kannst sie jederzeit öffnen und nachlesen.'),
      body));
    draw();
  };

  function analysisTable(list, archive) {
    if (!list.length) return h('div.empty', archive ? 'Noch nichts im Archiv.' : 'Noch keine Analysen.');
    const cols = ['Datum', 'Markt', 'TF', 'Bias', 'Lage', 'Nächstes Ziel', 'Gültig bis', ...(archive ? ['Ersetzt am'] : [])];
    return h('div.scroll', h('table.list', h('thead', h('tr', cols.map(x => h('th', x)))),
      h('tbody', list.map(a => {
        const succ = archive ? J.successorOf(a) : null;
        return h('tr', { class: 'click', onclick: () => J.go('#/analyse/' + a.id) },
          h('td', J.fmtDate(a.date)), h('td', J.marketDot(a.market), a.market), h('td', J.tf(a.timeframe).name),
          h('td', J.biasBadge(a.bias)), h('td', a.situation || ''), h('td.wrap', a.targetNext || ''),
          h('td', J.fmtShort(a.validUntil)),
          archive ? h('td', succ ? J.fmtShort(succ.date) : '') : null);
      }))));
  }

  J.renderMarket = (main, id) => {
    const m = J.market(id), S = J.store.settings;
    const cur = J.currentAnalyses(id);
    const archived = J.archivedAnalyses(id);
    const trades = J.filterTrades({ market: id });
    const st = J.stats(trades);
    J.clear(main).append(J.page([J.marketDot(id), ' ', m.name], [
      J.btn('+ Analyse', () => J.go('#/analyse/neu?market=' + id), 'primary'),
      J.btn('+ Trade', () => J.go('#/trade/neu?market=' + id), 'ghost')],
      h('div.kpis', J.kpi('Trades gesamt', st.closed), J.kpi('Winrate', st.winrate == null ? '–' : Math.round(st.winrate) + '%'),
        J.kpi('Summe R', J.fmtR(st.sumR), J.signClass(st.sumR)), J.kpi('Ø R', J.fmtR(st.avgR), J.signClass(st.avgR))),
      h('div.tf-cards', S.timeframes.map(tf => {
        const a = cur.find(x => x.timeframe === tf.id);
        return h('section.card.tfc', h('h2', tf.name, a ? h('span', ' ', J.biasBadge(a.bias)) : null),
          a ? [
            h('div.small', { class: a.expired ? 'neg' : 'muted' }, `${J.fmtDate(a.date)} · gültig bis ${J.fmtShort(a.validUntil)}${a.expired ? ' (abgelaufen)' : ''}`),
            a.relation ? h('div', a.relation === 'with' ? '↗ in übergeordneter Richtung' : '↘ gegen übergeordnete Richtung') : null,
            a.situation ? h('div', h('b', 'Lage: '), a.situation) : null,
            a.targetNext ? h('div', h('b', '🎯 Ziel: '), a.targetNext, a.targetNextNote ? ` (${a.targetNextNote})` : '') : null,
            a.targetInter ? h('div', h('b', 'Zwischenziel: '), a.targetInter) : null,
            (a.levels || []).length ? h('ul.levels', a.levels.slice(0, 8).map(l => h('li', h('b', l.price || ''), ` ${l.kind}`, l.status && l.status !== 'intakt' ? h('span.muted', ` · ${l.status}`) : null))) : null,
            (a.images || [])[0] ? h('img.preview', { src: J.api.imgUrl(a.images[0].file), 'data-file': a.images[0].file, onclick: () => J.lightbox(J.api.imgUrl(a.images[0].file)) }) : null,
            J.link('Öffnen →', '#/analyse/' + a.id),
            a.expired ? J.link('↻ Erneuern (alte kommt ins Archiv)', renewLink(a), 'small renew') : null,
          ] : h('div.muted', 'Noch keine Analyse. ', J.link('Jetzt anlegen', `#/analyse/neu?market=${id}&tf=${tf.id}`)));
      })),
      J.card(`📦 Archiv dieses Markts (${archived.length})`, analysisTable(archived, true)),
      J.card('Trades in diesem Markt', J.tradeTable(trades.slice().reverse().slice(0, 30))),
    ));
  };

  J.renderAnalysis = (main, id, params) => {
    const S = J.store.settings;
    let a = id === 'neu' ? null : J.byId(J.store.analyses, id);
    if (id !== 'neu' && !a) { J.clear(main).append(h('div.empty', 'Analyse nicht gefunden.')); return; }
    const isNew = !a;
    if (isNew) {
      const market = params.get('market') || S.markets[0].id;
      const tf = params.get('tf') || 'D';
      const day = params.get('day');
      a = {
        // neue Analysen starten immer leer – nichts aus der letzten Analyse wird übernommen
        id: J.uid('ana'), market, timeframe: tf, date: day ? `${day}T08:00` : J.nowLocal(), bias: '',
        levels: [], targetNext: '', targetInter: '', qa: {}, elements: {}, images: [],
      };
      a.validUntil = J.addDays(a.date.slice(0, 10), J.tf(tf).validDays);
    } else a = JSON.parse(JSON.stringify(a));

    const m = a;
    // Fragen aus dem Dokument einzeln abfragen (aus den Einstellungen der Zeiteinheit)
    function questionCards(tf, levelsBox) {
      const bias = () => J.field('Bias / Trend', J.seg(m, 'bias', [['bullish', '▲ Bullish', 'y'], ['neutral', '◆ Neutral', 'x'], ['bearish', '▼ Bearish', 'n']]));
      const isTop = S.timeframes[0] && S.timeframes[0].id === m.timeframe;
      const relation = () => !isTop ? J.field('Zur übergeordneten Zeiteinheit', J.seg(m, 'relation', [['with', 'in Richtung', 'y'], ['against', 'gegen', 'n']])) : null;
      const targets = () => h('div.grid2',
        J.field('Nächstes Ziel', J.txt(m, 'targetNext', { rows: 5, placeholder: 'Preis / Zone und kurze Beschreibung' })),
        J.field('Warum dieses Ziel?', J.txt(m, 'targetNextNote', { rows: 5, placeholder: 'z.B. Daily-FVG, Equal Highs, POC …' })),
        J.field('Zwischenziel', J.txt(m, 'targetInter', { rows: 5, placeholder: 'Preis / Zone und kurze Beschreibung' })),
        J.field('Welches Ziel wird angelaufen?', J.txt(m, 'runningTarget', { rows: 5, placeholder: 'z.B. oberes Ziel – oder liegen wir zwischen zwei Zielen?' })));
      const situation = () => h('div.grid2',
        J.field('Lage', J.sel(m, 'situation', SITUATIONS.map(x => [x, x || '–']))),
        J.field('Aktueller Preis', J.inp(m, 'price', { placeholder: 'optional' })));
      const legacy = m.guideAnswer ? J.field('Notizen zur Leitfrage (frühere Eingabe)', J.txt(m, 'guideAnswer', { rows: 5 })) : null;
      const qs = tf.questions || [];
      m.qa = m.qa || {};
      if (!qs.length) {
        // ohne hinterlegte Einzelfragen: bisherige Darstellung
        return [J.card('Richtung & Ziele', tf.guide ? h('p.guide', '❓ ', tf.guide) : null,
          h('div.grid2', bias(), relation() || h('div')), situation(), targets(),
          J.field('Antwort auf die Leitfrage', J.txt(m, 'guideAnswer', { rows: 6 })),
          !isTop ? J.field('Werden schon theoretische Trades sichtbar?', J.txt(m, 'theoretical', { rows: 5 })) : null),
        J.card('Schwellen, Zonen & Schwellenbrüche', levelsBox)];
      }
      const blocks = qs.map((q, i) => {
        const body = q.kind === 'direction' ? [h('div.grid2', bias(), relation() || h('div')), J.txt(m.qa, q.id, { rows: 5, placeholder: 'Begründung: Trend, Struktur, Schwellen …' })]
          : q.kind === 'targets' ? [targets()]
          : q.kind === 'levels' ? [levelsBox]
          : q.kind === 'area' ? [situation(), J.txt(m.qa, q.id, { rows: 5, placeholder: 'Welcher Bereich? Laufen wir ihn an oder sind wir schon drin?' })]
          : q.kind === 'theoretical' ? [J.txt(m, 'theoretical', { rows: 5 })]
          : [J.txt(m.qa, q.id, { rows: 5 })];
        return h('div.tq', h('h3.tq-q', h('span.tq-n', i + 1), q.text), body);
      });
      return [J.card(`Top-Down-Analyse ${tf.name}-Chart`, tf.guide ? h('p.guide', '❓ ', tf.guide) : null, blocks, legacy)];
    }
    function archivedInfo() {
      if (isNew) return null;
      const orig = J.byId(J.store.analyses, m.id);
      if (!orig) return null;
      if (!J.isCurrentAnalysis(orig)) {
        const succ = J.successorOf(orig);
        return h('div.note.archived', '📦 Diese Analyse ist archiviert.',
          succ ? h('span', ' Ersetzt durch die Analyse vom ', J.link(J.fmtDate(succ.date), '#/analyse/' + succ.id), '.') : null);
      }
      if (J.isExpired(orig)) {
        return h('div.note.expiredinfo', `⏰ Diese Analyse ist seit ${J.fmtDate(orig.validUntil)} abgelaufen.`,
          J.readOnly ? null : J.btn('↻ Neue Analyse erstellen (diese kommt ins Archiv)', () => J.go(renewLink(orig)), 'small primary'));
      }
      return null;
    }
    const form = h('div');
    const draw = () => {
      const tf = J.tf(m.timeframe);
      const levelsBox = h('div');
      const drawLevels = () => {
        J.clear(levelsBox).append(
          h('div.levels-list', (m.levels || []).map((l, i) => h('div.level-row',
            h('div.level-top',
              J.field('Preis / Zone', J.inp(l, 'price', { placeholder: 'z.B. 2650–2660' })),
              J.field('Art', J.sel(l, 'kind', LEVEL_KINDS)),
              J.field('Status', J.sel(l, 'status', LEVEL_STATUS)),
              J.readOnly ? h('span') : h('button.x', { type: 'button', title: 'Entfernen', onclick: () => { m.levels.splice(i, 1); drawLevels(); } }, '×')),
            J.field('Notiz', J.txt(l, 'note', { rows: 4, placeholder: 'Warum ist diese Schwelle wichtig? Wurde sie gebrochen, wie reagiert der Preis?' }))))),
          J.btn('+ Schwelle / Zone', () => { m.levels.push({ price: '', kind: 'Schwelle', status: 'intakt', note: '' }); drawLevels(); }, 'small ghost'));
      };
      drawLevels();
      J.clear(form).append(J.lockable(
        (() => {
          const before = isNew ? J.latestAnalysis(m.market, m.timeframe) : null;
          return before ? h('div.note', 'ℹ️ Die bisherige Analyse (', J.link(J.fmtDate(before.date), '#/analyse/' + before.id), ') wandert beim Speichern ins Archiv. Du kannst sie dort jederzeit nachlesen.') : null;
        })(),
        archivedInfo(),
        J.card('Grunddaten', h('div.grid4',
          J.field('Markt', J.sel(m, 'market', S.markets.map(x => [x.id, x.name]), () => isNew && draw())),
          J.field('Zeiteinheit', J.sel(m, 'timeframe', S.timeframes.map(x => [x.id, x.name]), () => {
            m.validUntil = J.addDays(m.date.slice(0, 10), J.tf(m.timeframe).validDays); draw();
          })),
          J.field('Datum', J.inp(m, 'date', { type: 'datetime-local' })),
          J.field('Gültig bis', J.inp(m, 'validUntil', { type: 'date' }), `Standard: ${tf.validDays} Tag(e)`),
        )),
        ...questionCards(tf, levelsBox),
        J.card(`Checkliste ${tf.name}-Chart`, h('div.checks', tf.elements.map((e, i) => {
          m.elements = m.elements || {};
          return J.chk(m.elements, String(i), e);
        }))),
        J.card('Screenshots', J.imagesField(m)),
        J.card('Fazit / Notizen', J.txt(m, 'summary', { rows: 6 })),
      ), J.saveBar(save, isNew ? null : del));
    };
    async function save() {
      delete m.expired;
      await J.api.save('analyses', m);
      J.toast('Analyse gespeichert ✓');
      if (isNew) J.go('#/analyse/' + m.id); else J.render();
    }
    async function del() {
      if (!J.confirm('Analyse wirklich löschen? (Sie wird in den Papierkorb-Ordner verschoben.)')) return;
      await J.api.remove('analyses', m.id);
      J.go('#/analysen');
    }
    draw();
    const title = isNew ? 'Neue Analyse' : `Analyse ${m.market} · ${J.tf(m.timeframe).name}`;
    J.clear(main).append(J.page(title, [J.link('← Markt', '#/markt/' + m.market, 'btn ghost')], form));
  };
})(window.J);
