// ==UserScript==
// @name         Сборщик Город
// @namespace    gorod-collector
// @version      1.8
// @updateURL    https://dispdash.kyransyncro.asia/gorod_collector.user.js
// @downloadURL  https://dispdash.kyransyncro.asia/gorod_collector.user.js
// @description  Фоновый сборщик городского монитора: раз в минуту тихо обновляет данные, работает на любой открытой странице системы.
// @match        https://hub.zammler.kz/ords/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(async function () {
  'use strict';
  if (window.top !== window.self) return;                 // не запускаться во фреймах/модалках

  // ===== НАСТРОЙКИ =====
  const RELAY_URL = 'https://script.google.com/macros/s/AKfycbwQ5L-KaRgs4NGxzjuUKydye-n4PdzJcunz_yFl5l7Nvta5LIA6GHTxZcA_8IbKTEqWTg/exec';
  const RELAY_TOKEN = 'aV4$rUd8';
  const APP = '600', PAGE = '148', REGION_STATIC = 'rep_plan2';
  const VER = '1.8';
  const INTERVAL_MS = 60000;
  const STALE_MIN = 720;      // отметка без выезда старше 12 ч не показывается совсем
  const STALE_MARK_MIN = 240; // старше 4 ч без выезда (или рейс уже завершён) — показываем как «зависшую»
  const ARR_TOL_MIN = 5;      // опоздание на постановку считается, если больше N мин
  const DEP_ALERT_MIN = 10;   // уведомлять о задержке выезда от N мин
  const TG_TOKEN = '';        // токен Telegram-бота для уведомлений (пусто — без уведомлений)
  const TG_CHAT = '';         // id группы, напр. '-1001234567890'
  // =====================

  const K_TPL = 'zcity_tpl_v1', K_LEADER = 'zcity_leader', K_LAST = 'zcity_last', K_STATE = 'zcity_state';
  const ME = Math.random().toString(36).slice(2);
  // постоянный id этого браузера — чтобы несколько компьютеров не затирали друг друга
  let SRC = null; try { SRC = localStorage.getItem('zcity_src'); if (!SRC) { SRC = 'pc-' + Math.random().toString(36).slice(2, 8); localStorage.setItem('zcity_src', SRC); } } catch (e) { SRC = 'pc-' + ME.slice(0, 6); }
  const TAKEOVER_MS = 150000;   // если основной ПК молчит дольше 2,5 мин — резервный подхватывает
  const ls = { get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
               set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };

  // ---------- разбор рейсов (из рабочего сборщика, без изменений) ----------
  const t = {
      ID: 0,
      ROUTE: 2,
      CAR: 4,
      DRV: 8,
      ST: 11,
      ORD: 17,
      PL: [19, 25, 31, 37],
      FA: [20, 26, 32, 38],
      PD: [21, 27, 33, 39],
      FD: [22, 28, 34, 40],
      PT: 55,
      CITY: 57,
    },
    e = ["Завершен", "Отменен", "повтор", "Создан"],
    n = "Z_CITY_DATA";
  window[n] = window[n] || { raw: new Map(), lastTotal: 0 };
  let s = 1,
    o = 0,
    r = null;
  const a = (t) =>
      t && "object" == typeof t ? t.d || t.v || "" : null == t ? "" : String(t),
    i = (t) => new Promise((e) => setTimeout(e, t)),
    c = (t) => {
      const e = (t = (t || "").trim()).match(
        /^(\d\d)\.(\d\d)\.(\d{4})(?:\s+(\d\d):(\d\d)(?::(\d\d))?)?$/,
      );
      return e
        ? new Date(
            +e[3],
            +e[2] - 1,
            +e[1],
            +(e[4] || 0),
            +(e[5] || 0),
            +(e[6] || 0),
          )
        : null;
    },
    l = (t) => String(t).padStart(2, "0"),
    u = (t) => `${l(t.getDate())}.${l(t.getMonth() + 1)}.${t.getFullYear()}`,
    d = (t) => `${l(t.getHours())}:${l(t.getMinutes())}`;
  window.exitGorod = () => {
    ((s = 0), clearTimeout(r), console.log("[город] остановлен"));
  };
  const p = (t) => /\bPP\s*\d*|PickUp|Pick-Up|^ПП/i.test(t),
    w = (t) =>
      t
        .replace(/^\s*(\d+\s*[.,]?\s*)+/, "")
        .replace(/\s+/g, " ")
        .replace(/[\s-]+$/, "")
        .trim();
  function y(t) {
    const e = String(t || "")
      .split(/\s*-\s*/)
      .map(w)
      .filter(Boolean);
    let n = -1;
    return (
      e.forEach((t, e) => {
        p(t) || (n = e);
      }),
      { segs: e, hub: n }
    );
  }
  function f(t) {
    return /return|\bret\b|\bhr\b/i.test(t)
      ? "Возвраты"
      : /depo|\bD\s+AST\b|^D\b/i.test(t)
        ? /parcel|parsel|\bHP\b/i.test(t)
          ? "Депо П"                       // Depo Almaty Parcel 2 (Суюнбая)
          : /\bH[CС]\b|cargo/i.test(t)
            ? "Депо К"                     // Depo Almaty Cargo
            : "Депо"
        : /parcel|parsel|\bHP\b/i.test(t)
          ? "Parcel"
          : /\bH[CС]\b|cargo/i.test(t)
            ? "Cargo"
            : "Хаб";
  }
  const g = (t) => {
    const e = String(t || "").toUpperCase(),
      n =
        e.match(/\b\d{3}[A-Z]{2,3}\d{2}\b/) ||
        e.match(/\b[A-Z]?\d{3}[A-Z]{3}\b/);
    return n ? n[0] : e.trim().split(/\s+/).pop() || "";
  };
  function h(t) {
    const e = String(t || "")
      .replace(/\s+/g, " ")
      .trim();
    if (p(e)) {
      const t = e.match(/([A-Za-zА-Яа-я]*\s*)?PP\s*(\d+)/i) || e.match(/(\d+)/),
        n = t ? parseInt(t[t.length - 1], 10) : 0;
      return {
        key: "pp:" + (n || e.toUpperCase()),
        l: n ? "PP" + n : e.slice(0, 12),
        k: "pp",
        num: n,
      };
    }
    const n = f(e);
    return { key: "hub:" + n, l: n, k: "hub", num: 0 };
  }
  function m(n, s) {
    const o = [];
    n.forEach((n) => {
      const s = a(n[t.ST]).trim(),
        r = y(a(n[t.ROUTE])),
        i = {
          id: a(n[t.ID]),
          st: s,
          city: a(n[t.CITY]).trim() || "—",
          car: a(n[t.CAR]).trim(),
          plate: g(a(n[t.CAR])),
          drv: a(n[t.DRV])
            .replace(/\s*\(\d+\)\s*$/, "")
            .trim(),
          orders:
            parseFloat(a(n[t.ORD]).replace(/\s/g, "").replace(",", ".")) || 0,
          segs: r.segs,
          hub: r.hub,
          pl: t.PL.map((t) => c(a(n[t]))),
          fa: t.FA.map((t) => c(a(n[t]))),
          pd: t.PD.map((t) => c(a(n[t]))),
          fd: t.FD.map((t) => c(a(n[t]))),
        };
      ((i.cancelled = /отмен/i.test(s)), (i.done = e.includes(s)), o.push(i));
    });
    const r = {},
      i = {},
      l = (t) =>
        (i[t] = i[t] || {
          st: {},
          tiles: new Map(),
          cars: new Map(),
          route: [],
          dep: [],
        });
    o.forEach((t) => {
      if (t.cancelled) return;
      const e = l(t.city);
      if (
        (t.segs.slice(0, 4).forEach((t) => {
          const n = h(t);
          e.tiles.has(n.key) ||
            e.tiles.set(n.key, {
              key: n.key,
              l: n.l,
              k: n.k,
              num: n.num,
              c: [],
            });
        }),
        t.done || !t.st)
      )
        return;
      r[t.st] = (r[t.st] || 0) + 1;
      const n = (e.st[t.st] = e.st[t.st] || { v: 0, orders: 0 });
      (n.v++, (n.orders += t.orders));
    });
    const u = [];
    (o.forEach((t) => {
      if (t.done || !t.st) return;
      const e = Math.max(t.segs.length, 1);
      for (let n = 0; n < Math.min(e, 4); n++) {
        const e = t.pl[n];
        if (!e || t.fa[n]) continue;
        const o = Math.round((e - s) / 6e4);
        o > 20 ||
          o < -30 ||
          t.fd[n] ||
          u.push({
            to: t.segs[n] || "—",
            city: t.city,
            car: t.plate || t.car || "—",
            drv: t.drv,
            plan: d(e),
            ts: e.getTime(),
            orders: t.orders,
            st: t.st,
            o: t.id,
            leg: n + 1,
          });
      }
    }),
      u.sort((t, e) => t.ts - e.ts));
    const p = new Map();
    (o.forEach((t) => {
      // завершённые рейсы учитываем, но такую машину помечаем как «зависшую» (см. sl ниже)
      if (t.cancelled || !t.plate || "Создан" === t.st) return;
      const e = Math.min(Math.max(t.segs.length, 1), 4);
      let n = null;
      for (let s = 0; s < e; s++)
        (t.fa[s] && (n = { ord: 2 * s, k: s, type: "A", ts: t.fa[s] }),
          t.fd[s] && (n = { ord: 2 * s + 1, k: s, type: "D", ts: t.fd[s] }));
      if (!n) return;
      if ("D" === n.type && n.k === e - 1) return;
      const s = p.get(t.plate);
      (s && s.ts >= n.ts.getTime()) ||
        p.set(t.plate, { t: t, k: n.k, type: n.type, ts: n.ts.getTime() });
    }),
      p.forEach((t, e) => {
        const n = t.t,
          o = l(n.city);
        if ("A" === t.type) {
          if ((s.getTime() - t.ts) / 6e4 > STALE_MIN) return;
          const r = h(n.segs[t.k] || ""),
            a = n.pd[t.k],
            i = a && a < s ? "red" : /погрузк/i.test(n.st) ? "orange" : "blue";
          // опоздание на постановку и задержка выезда — разные события
          const pa = n.pl[t.k],
            arrLate = pa ? Math.round((t.ts - pa.getTime()) / 6e4) : 0,
            al = arrLate > ARR_TOL_MIN ? arrLate : 0,
            // зависшая: рейс уже завершён, а выезда с точки нет, или стоит без выезда дольше STALE_MARK_MIN
            sl = n.done || (s.getTime() - t.ts) / 6e4 > STALE_MARK_MIN ? 1 : 0,
            dl = !n.done && a && a < s ? Math.round((s - a) / 6e4) : 0,
            // критично: машина на складе/хабе (тормозит все точки) или рейс точка PP → склад
            cr = "hub" === r.k || n.segs.some((x) => /\bPP\s*\d*|PickUp|Pick-Up|^ПП/i.test(x)) ? 1 : 0;
          dl > 0 &&
            o.dep.push({
              pt: r.l, car: e, drv: n.drv, plan: d(a), over: dl, arrLate: al,
              onTime: !al, crit: cr, hub: "hub" === r.k ? 1 : 0,
              to: h(n.segs[t.k + 1] || "").l, orders: n.orders, trip: n.id,
            });
          (o.tiles.has(r.key) ||
            o.tiles.set(r.key, {
              key: r.key,
              l: r.l,
              k: r.k,
              num: r.num,
              c: [],
            }),
            o.tiles.get(r.key).c.push({ n: e, cl: sl ? "stale" : i, ts: t.ts, al: al, dl: dl, cr: cr, sl: sl,
              rt: n.segs.join(" - "), fa: d(new Date(t.ts)), pa: pa ? d(pa) : "", pd: a ? d(a) : "", drv: n.drv, st: n.st, id: n.id }),
            o.cars.set(e, 1));
        } else {
          if (n.done) return;
          const r = h(n.segs[t.k + 1] || ""),
            a = n.pl[t.k + 1];
          if ((s.getTime() - t.ts) / 6e4 > STALE_MIN) return;
          o.route.push({
            n: e,
            cl: a && a < s ? "red" : "blue",
            to: r.l,
            ts: t.ts,
            rt: n.segs.join(" - "), fd: d(new Date(t.ts)), pa: a ? d(a) : "", drv: n.drv, st: n.st,
          });
        }
      }));
    const w = Array.from(i.keys ? i.keys() : Object.keys(i))
      .map((t) => {
        const e = i[t],
          n = Array.from(e.tiles.values()).sort((t, e) =>
            t.k === e.k
              ? t.num - e.num || t.l.localeCompare(e.l)
              : "hub" === t.k
                ? -1
                : 1,
          );
        return (
          n.forEach((t) => t.c.sort((t, e) => t.ts - e.ts)),
          {
            n: t,
            onSite: e.cars.size,
            inRoute: e.route.length,
            rows: Object.keys(e.st).map((t) => ({
              s: t,
              v: e.st[t].v,
              orders: e.st[t].orders,
            })),
            tiles: n,
            route: e.route.sort((t, e) => t.ts - e.ts),
            dep: e.dep.sort((t, e) => e.crit - t.crit || (e.onTime ? 1 : 0) - (t.onTime ? 1 : 0) || e.over - t.over),
          }
        );
      })
      .sort(
        (t, e) =>
          e.rows.reduce((t, e) => t + e.v, 0) -
            t.rows.reduce((t, e) => t + e.v, 0) ||
          e.tiles.length - t.tiles.length,
      );
    return { stats: r, cities: w, lates: u };
  }


  // ---------- 1. Перехват шаблона запроса ----------
  // Один раз, когда кто-то на стр. 148 нажмёт «Поиск», запоминаем точный формат запроса таблицы.
  // Дальше он хранится в браузере и переживает перезагрузки и смену сессии.
  (function hookXHR() {
    if (window.__zcityHook) return; window.__zcityHook = 1;
    const open = XMLHttpRequest.prototype.open, send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, url) { this._zUrl = url; return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      try {
        const b = typeof body === 'string' ? body : (body && body.toString ? body.toString() : '');
        if (this._zUrl && String(this._zUrl).includes('wwv_flow.ajax') && b.includes('fetchData') &&
            new URLSearchParams(b).get('p_flow_step_id') === PAGE) {
          ls.set(K_TPL, { url: String(this._zUrl), body: b, at: Date.now() });
          badge('шаблон запроса сохранён ✓');
        }
      } catch (e) {}
      return send.apply(this, arguments);
    };
  })();

  // ---------- 2. Свежие ключи сессии со стр. 148 (тихий GET, страница не открывается) ----------
  const sessionId = () => {
    try { if (window.apex && apex.env && apex.env.APP_SESSION) return String(apex.env.APP_SESSION); } catch (e) {}
    const el = document.getElementById('pInstance'); if (el && el.value) return el.value;
    const m = location.href.match(/[?&]p=\d+:\d+:(\d+)/); return m ? m[1] : '';
  };
  let keys = null;    // { sess, at, instance, submission, salt, protected, ajaxId }
  async function refreshKeys(tpl) {
    const sess = sessionId();
    if (!sess) throw new Error('нет сессии (не авторизованы?)');
    const base = location.origin + location.pathname.replace(/[^/]*$/, '');
    const html = await (await fetch(`${base}f?p=${APP}:${PAGE}:${sess}:::::`, { credentials: 'same-origin' })).text();
    if (!/pInstance/.test(html)) throw new Error('стр. 148 не открылась — сессия истекла, войдите заново');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const v = id => (doc.getElementById(id) || {}).value || '';

    // идентификатор таблицы: если тот, что в шаблоне, ещё есть на странице — он действителен
    const j = JSON.parse(new URLSearchParams(tpl.body).get('p_json'));
    const reg = j.regions && j.regions[0] || {};
    let ajaxId = '';
    if (reg.ajaxIdentifier && html.includes(reg.ajaxIdentifier)) ajaxId = reg.ajaxIdentifier;
    else {
      // иначе — тот, рядом с которым стоит id именно этой таблицы
      const rid = String(reg.id || '');
      let best = null;
      for (const m of html.matchAll(/"ajaxIdentifier"\s*:\s*"([^"]+)"/g)) {
        const win = html.slice(Math.max(0, m.index - 3000), m.index + 3000);
        let score = 0;
        if (rid && win.includes(rid)) score += 10;
        if (win.includes(REGION_STATIC)) score += 3;
        if (/interactiveGrid|"grid"/.test(win)) score += 1;
        if (score && (!best || score > best.score)) best = { v: m[1], score };
      }
      if (best && best.score >= 10) ajaxId = best.v;
    }
    keys = { sess, at: Date.now(), instance: v('pInstance'), submission: v('pPageSubmissionId'), salt: v('pSalt'),
             protected: v('pPageItemsProtected'), ajaxId };
    return keys;
  }

  // ---------- 3. Тихий запрос строк таблицы ----------
  const dayStr = (d) => { const p = x => String(x).padStart(2, '0'); return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()}`; };
  const today = () => dayStr(new Date());
  function buildBody(tpl, firstRow, useKeys, day) {
    const q = new URLSearchParams(tpl.body);
    const j = JSON.parse(q.get('p_json'));
    if (useKeys && keys) {
      if (keys.instance) q.set('p_instance', keys.instance);
      if (keys.submission && q.has('p_page_submission_id')) q.set('p_page_submission_id', keys.submission);
      if (keys.salt && 'salt' in j) j.salt = keys.salt;
      if (keys.protected && j.pageItems && 'protected' in j.pageItems) j.pageItems.protected = keys.protected;
      if (keys.ajaxId && j.regions && j.regions[0] && j.regions[0].ajaxIdentifier) j.regions[0].ajaxIdentifier = keys.ajaxId;
    }
    // всегда «сегодня» и «показать данные»
    const D = day ? dayStr(day) : today();
    const want = { P148_DATE_FROM_FACT: D, P148_DATE_TO_FACT: D, P148_SHOW_DATA: '1' };
    const items = j.pageItems && j.pageItems.itemsToSubmit;
    if (Array.isArray(items)) items.forEach(it => { if (it && it.n in want) it.v = want[it.n]; });
    j.regions[0].fetchData = { version: 1, firstRow, maxRows: 100 };
    q.set('p_json', JSON.stringify(j));
    return q.toString();
  }
  async function fetchPage(tpl, firstRow, useKeys, day) {
    const res = await fetch(tpl.url, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
      body: buildBody(tpl, firstRow, useKeys, day)
    });
    const txt = await res.text();
    let o; try { o = JSON.parse(txt); } catch (e) { throw new Error('ответ не JSON (сессия?)'); }
    if (o.error || o.errMsg) throw new Error('APEX: ' + (o.error || o.errMsg));
    const vals = o && o.regions && o.regions[0] && o.regions[0].fetchedData && o.regions[0].fetchedData.values;
    if (!Array.isArray(vals)) throw new Error('в ответе нет строк таблицы');
    return vals;
  }
  async function fetchAll(tpl, useKeys, day) {
    const rows = new Map();
    for (let first = 1, n = 0; n < 40; n++, first += 100) {
      const vals = await fetchPage(tpl, first, useKeys, day);
      vals.forEach(r => rows.set(a(r[0]), r));
      if (vals.length < 100) break;
    }
    return [...rows.values()];
  }

  // ---------- Проверка плана: рейсы по плану на день против рейсов с фактом приезда в этот день ----------
  const PLAN_YDAY_EVERY_MS = 60 * 60000;   // вчерашний день пересчитываем раз в час (факты иногда вносят позже)
  function planStats(list, day) {
    const same = (x) => x && x.toDateString() === day.toDateString();
    const cities = {};
    list.forEach((r) => {
      const st = a(r[t.ST]).trim();
      if (/отмен/i.test(st)) return;
      const pl = t.PL.map((i) => c(a(r[i]))), fa = t.FA.map((i) => c(a(r[i])));
      const planned = same(pl.find(Boolean)), fact = fa.some(same);
      if (!planned && !fact) return;
      const city = a(r[t.CITY]).trim() || '—', car = a(r[t.CAR]).trim(), plate = g(car) || car || '—';
      const C = cities[city] = cities[city] || {};
      const x = C[plate] = C[plate] || { n: plate, car, drv: a(r[t.DRV]).replace(/\s*\(\d+\)\s*$/, '').trim(), plan: 0, fact: 0, trips: [] };
      if (planned) x.plan++;
      if (fact) x.fact++;
      const firstFact = fa.find(same);
      x.trips.push({ id: a(r[t.ID]), rt: y(a(r[t.ROUTE])).segs.join(' - '), st, p: planned ? 1 : 0, f: fact ? 1 : 0,
                     pt: pl.find(Boolean) ? d(pl.find(Boolean)) : '', ft: firstFact ? d(firstFact) : '' });
    });
    const out = {};
    Object.keys(cities).forEach((city) => {
      const all = Object.values(cities[city]);
      out[city] = {
        cars: all.length, plan: all.reduce((s, x) => s + x.plan, 0), fact: all.reduce((s, x) => s + x.fact, 0),
        bad: all.filter((x) => x.plan !== x.fact).sort((a, b) => Math.abs(b.fact - b.plan) - Math.abs(a.fact - a.plan) || a.n.localeCompare(b.n))
      };
    });
    return { date: dayStr(day), at: new Date().toISOString(), cities: out };
  }
  async function planYesterday(tpl) {
    const cached = ls.get('zcity_plan_yday');
    const yd = new Date(); yd.setDate(yd.getDate() - 1);
    if (cached && cached.date === dayStr(yd) && Date.now() - new Date(cached.at).getTime() < PLAN_YDAY_EVERY_MS) return cached;
    try {
      const rows = await fetchAll(tpl, usedKeys, yd);
      const st = planStats(rows, yd);
      ls.set('zcity_plan_yday', st);
      return st;
    } catch (e) { console.warn('[город] план за вчера', e); return cached && cached.date === dayStr(yd) ? cached : null; }
  }

  // ---------- Уведомления о задержке выезда (шлёт только тот ПК, что отправляет снимок) ----------
  async function notifyDep(cities) {
    if (!TG_TOKEN || !TG_CHAT) return;
    const day = new Date().toDateString();
    let sent = ls.get('zcity_dep_sent') || {};
    if (sent.day !== day) sent = { day, keys: {} };
    const fresh = [];
    cities.forEach((c) => (c.dep || []).forEach((x) => {
      if (x.over < DEP_ALERT_MIN) return;
      const k = `${x.trip}|${x.pt}|${x.plan}`;
      if (sent.keys[k]) return;
      sent.keys[k] = 1; fresh.push({ city: c.n, ...x });
    }));
    if (!fresh.length) return;
    const esc = (t) => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const lines = fresh.map((x) =>
      `${x.crit ? '🚨' : '⚠️'} <b>${esc(x.city)} · ${esc(x.pt)}</b> — задержка выезда <b>+${x.over} мин</b>\n` +
      `${esc(x.car)} · ${esc(x.drv)} · план выезда ${esc(x.plan)}${x.to ? ' → ' + esc(x.to) : ''}\n` +
      (x.onTime ? '❗ на точку приехал вовремя — задержка возникла на точке' : `приехал с опозданием +${x.arrLate} мин`) +
      (x.hub ? '\n⛔ склад: может задержать все точки маршрута' : ''));
    for (let i = 0; i < lines.length; i += 10) {
      await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: TG_CHAT, text: lines.slice(i, i + 10).join('\n\n'), parse_mode: 'HTML' })
      });
    }
    ls.set('zcity_dep_sent', sent);
  }

  // ---------- 4. Цикл: только одна вкладка-«ведущая» ----------
  let busy = false, usedKeys = false;
  async function cycle(force) {
    if (busy) return;
    const last = ls.get(K_LAST) || 0;
    if (!force && Date.now() - last < INTERVAL_MS - 2000) return;
    const tpl = ls.get(K_TPL);
    if (!tpl) { badge('нужен шаблон: откройте один раз стр. 148 и нажмите «Поиск»', 'warn'); return; }
    busy = true; ls.set(K_LAST, Date.now());
    try {
      let list;
      try {
        list = await fetchAll(tpl, false);                       // 1) запрос ровно как сохранён со стр. 148
        usedKeys = false;
      } catch (e1) {
        try {
          await refreshKeys(tpl);                                // 2) обновить ключи сессии и повторить
          list = await fetchAll(tpl, true);
          usedKeys = true;
        } catch (e2) {
          if (/checksum|ORA-209|сессия|session/i.test(e2.message)) {
            localStorage.removeItem(K_TPL);                      // 3) шаблон устарел — попросить сохранить заново
            badge('нужно обновить шаблон: откройте стр. 148 и нажмите «Поиск»', 'warn');
            return;
          }
          throw e2;
        }
      }

      const st = ls.get(K_STATE) || {};
      const dayKey = new Date().toDateString();
      if (!list.length || (st.total > 0 && st.day === dayKey && list.length < st.total * 0.5 && (st.bad || 0) < 3)) {
        ls.set(K_STATE, Object.assign(st, { bad: (st.bad || 0) + 1 }));
        badge(`подозрительно мало строк (${list.length} против ${st.total}) — снимок не отправлен`, 'warn');
        return;
      }
      // что сейчас на мониторе: если там свежие и не меньшие данные другого ПК — остаёмся в резерве
      try {
        const cur = await (await fetch(`${RELAY_URL}?token=${encodeURIComponent(RELAY_TOKEN)}`)).json();
        if (cur && !cur.empty && cur.ok !== false && cur.updatedAt) {
          const age = Date.now() - new Date(cur.updatedAt).getTime();
          const theirs = +cur.total || 0;
          // если реле не хранит src — узнаём свой снимок по времени последней своей отправки
          const other = cur.src ? cur.src !== SRC : cur.updatedAt !== (ls.get(K_STATE) || {}).sentAt;
          if (other && age < TAKEOVER_MS && list.length < theirs) {
            ls.set(K_STATE, Object.assign(ls.get(K_STATE) || {}, { total: list.length, day: dayKey, bad: 0 }));
            badge(`резерв: данные шлёт другой ПК (${theirs} строк, у этого ${list.length})`, 'ok');
            return;
          }
        }
      } catch (e) { /* монитор недоступен для чтения — просто отправляем */ }

      const r = m(list, new Date());
      const plan = { today: planStats(list, new Date()), yday: await planYesterday(tpl) };
      const sentAt = new Date().toISOString();
      await fetch(RELAY_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token: RELAY_TOKEN, src: SRC, ver: VER, updatedAt: sentAt, total: list.length, stats: r.stats, cities: r.cities, lates: r.lates, plan }) });
      ls.set(K_STATE, { total: list.length, day: dayKey, bad: 0, ok: Date.now(), sentAt });
      badge(`отправлено ${new Date().toLocaleTimeString('ru-RU').slice(0, 5)} · строк ${list.length} · ${SRC}`, 'ok');
      notifyDep(r.cities).catch((e) => console.warn('[город] telegram', e));
    } catch (e) {
      badge('ошибка: ' + e.message, 'err');
      console.warn('[город]', e);
    } finally { busy = false; }
  }

  function leaderTick() {
    const L = ls.get(K_LEADER);
    const now = Date.now();
    if (!L || L.id === ME || now - L.ts > 25000) {
      ls.set(K_LEADER, { id: ME, ts: now });
      isLeader = true;
      cycle(false);
    } else isLeader = false;
    paint();
  }
  let isLeader = false;
  window.addEventListener('beforeunload', () => { const L = ls.get(K_LEADER); if (L && L.id === ME) localStorage.removeItem(K_LEADER); });

  // ---------- 5. Маленький значок в углу ----------
  let msg = 'запуск…', kind = '';
  function badge(t, k) { msg = t; kind = k || kind; paint(); }
  function paint() {
    let el = document.getElementById('zcity-badge');
    if (!el) {
      el = document.createElement('div'); el.id = 'zcity-badge';
      el.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;font:11px/1.3 sans-serif;padding:3px 8px;border-radius:10px;cursor:pointer;opacity:.85;max-width:60vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
      el.title = 'Сборщик Город. Клик — обновить сейчас';
      el.onclick = () => { if (isLeader) cycle(true); };
      (document.body || document.documentElement).appendChild(el);
    }
    const bg = !isLeader ? '#64748b' : kind === 'ok' ? '#059669' : kind === 'err' ? '#dc2626' : kind === 'warn' ? '#d97706' : '#334155';
    el.style.background = bg; el.style.color = '#fff';
    el.textContent = '🛰 Город ' + (isLeader ? msg : '· работает в другой вкладке');
  }

  // ---------- 6. Тест на живой сессии из консоли: zcityTest() ----------
  window.zcityTest = async () => { const tpl = ls.get(K_TPL); console.log('шаблон', !!tpl); if (!tpl) return; try { console.log('как сохранён, строк:', (await fetchAll(tpl, false)).length); } catch (e) { console.warn('как сохранён:', e.message); await refreshKeys(tpl); console.log('ключи', keys); try { console.log('с новыми ключами, строк:', (await fetchAll(tpl, true)).length); } catch (e2) { console.warn('с новыми ключами:', e2.message); } } };

  leaderTick();
  setInterval(leaderTick, 10000);
})();
