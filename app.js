(() => {
  'use strict';

  const STORAGE_KEY = 'money_manage.settings.v3';
  const ACCOUNTS = { yucho: 'ゆうちょ', mufg: '三菱' };
  const MONTHS = 3; // 今月を含めて表示する月数

  const $ = (id) => document.getElementById(id);
  const comma = (n) => (n < 0 ? '-' : '') + Math.abs(n).toLocaleString('ja-JP');
  const pad = (n) => String(n).padStart(2, '0');
  const monthKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
  const dateStr = (d) => `${monthKey(d)}-${pad(d.getDate())}`;
  const parseDate = (s) => new Date(s + 'T00:00:00');
  const num = (v) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) ? n : 0;
  };

  // accounts: { yucho, mufg } … 口座ごとの今の残高（合計が今の残高）
  // salaryAccount / cardAccount / fixedCosts[].account … 入金・引き落としされる口座
  // withdrawals: { 'YYYY-MM': 金額 } … その月の引き落とし額
  // fixedCosts: [{ id, name, day, amount, paid: ['YYYY-MM', ...], credit }]
  //   paid は支払済みの月。credit = クレジットで払う（その月の締めの分として引き落とし日に引かれる）
  const state = load();
  let viewMonth = 0; // 0 = 今月、-1 = 前の月
  let instMonth = monthKey(new Date()); // 分割払いの記録のポップアップで表示する月（カレンダーで見ている月）

  // 初めて開いた人のデフォルト（ログインすると、その人の Google アカウントごとにデータベースに保存される）
  function defaults() {
    return {
      accounts: { yucho: '', mufg: '' },
      balanceDate: dateStr(today()), // 今の残高を入力した日。この日より後の給料・引き落とし・固定費を反映する
      payday: 25,
      salary: '',
      salaryByMonth: {}, // { 'YYYY-MM': 金額 } … 欠勤などでいつもと違う月だけの給料（空ならいつもの金額）
      salaryAccount: 'mufg',
      closingDay: 31,
      withdrawDay: 27,
      confirmDay: 12, // クレジットの支払い金額が確定する日（これより後は分割にできない）
      cardAccount: 'mufg',
      withdrawals: {},
      fixedCosts: [
        { id: 'rent', name: '家賃', day: 27, amount: '', paid: [], credit: false, account: 'mufg' },
        { id: 'utility', name: '光熱費', day: 27, amount: '', paid: [], credit: false, account: 'mufg' },
      ],
      // 分割払いの記録（計算には使わない。引き落とし額は分割後の金額を入力する）
      installments: [],
      // サブスクの記録（すべてカードの引き落とし額に含まれているので計算には使わない）
      subscriptions: [],
      // 欲しいもの（name, price, image: 縮めた画像の data URL, link）と、残しておきたい余裕の金額
      wishes: [],
      wishBuffer: '',
      migrations: ['nov-withdrawal', 'scholarship', 'installments', 'prev-month-paid', 'scheduled'],
      statements: { current: null, history: {} }, // 財務諸表の記録（確定した月を残す）
    };
  }

  function load() {
    try {
      return normalize(JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'));
    } catch {
      return defaults();
    }
  }

  // 保存されていたデータ（ブラウザ・データベース）を今の形にそろえる
  function normalize(stored) {
    if (!stored) return defaults();
    const data = { ...defaults(), ...stored };
    // 交通費はクレジット払い
    for (const fc of data.fixedCosts) {
      if (fc.credit === undefined) fc.credit = fc.id === 'transport';
    }
    // 後から追加したデフォルト値を、保存済みのデータにも一度だけ入れる
    data.migrations = stored.migrations || [];
    if (!data.balanceDate) data.balanceDate = dateStr(today());
    data.statements = { current: null, history: {}, ...stored.statements };
    // 残高を口座ごとに分けた。これまでの残高は三菱に入れ、奨学金はゆうちょから引く
    if (!stored.accounts) data.accounts = { yucho: '', mufg: stored.balance ?? '' };
    for (const fc of data.fixedCosts) {
      if (!fc.account) fc.account = fc.id === 'scholarship' ? 'yucho' : 'mufg';
    }
    if (!data.migrations.includes('nov-withdrawal')) {
      if (data.withdrawals['2026-11'] === undefined) data.withdrawals['2026-11'] = 68943;
      data.migrations.push('nov-withdrawal');
    }
    if (!data.migrations.includes('installments')) {
      if (!stored.installments) data.installments = [{ id: 'transport-2026-09', month: '2026-09', name: '交通費', times: 3, amount: 39000 }];
      data.migrations.push('installments');
    }
    if (!data.migrations.includes('scholarship')) {
      if (!data.fixedCosts.some((fc) => fc.id === 'scholarship')) {
        data.fixedCosts.push({ id: 'scholarship', name: '奨学金返済', day: 27, amount: 7500, paid: [], credit: false });
      }
      data.migrations.push('scholarship');
    }
    // 前の月の分も未払いなら払う扱いにしたので、これまでの前の月の分は払った扱いにしておく
    if (!data.migrations.includes('prev-month-paid')) {
      const t = today();
      const prev = monthKey(new Date(t.getFullYear(), t.getMonth() - 1, 1));
      for (const fc of data.fixedCosts) {
        if (!fc.paid.includes(prev)) fc.paid.push(prev);
      }
      data.migrations.push('prev-month-paid');
    }
    // 奨学金は引き落とし日が決まっているので、カレンダーの未払いに出さない
    if (!data.migrations.includes('scheduled')) {
      for (const fc of data.fixedCosts) if (fc.id === 'scholarship') fc.scheduled = true;
      data.migrations.push('scheduled');
    }
    return data;
  }

  const changeListeners = [];

  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // 保存できなくても表示は続ける
    }
  }

  // auto = true は自動の記録（財務諸表）で、最後に更新した日時は変えない
  function save(auto = false) {
    if (!auto) state.updatedAt = Date.now();
    saveLocal();
    for (const fn of changeListeners) fn();
  }

  function today() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function addDays(d, n) {
    const x = new Date(d);
    x.setDate(x.getDate() + n);
    return x;
  }

  // 月末より大きい日は、その月の末日として扱う（例: 31日 → 2月は28日）
  function dayIn(year, month, day) {
    const last = new Date(year, month + 1, 0).getDate();
    return new Date(year, month, Math.min(day, last));
  }

  function hits(d, day) {
    return d.getTime() === dayIn(d.getFullYear(), d.getMonth(), day).getTime();
  }

  const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;

  // 日本の祝日（振替休日・国民の休日を含む）。春分・秋分は計算式（2099年まで）
  const holidayCache = {};
  function holidaysOf(year) {
    if (holidayCache[year]) return holidayCache[year];
    const nthMonday = (m, n) => {
      const first = new Date(year, m, 1).getDay();
      return 1 + ((8 - first) % 7) + (n - 1) * 7;
    };
    const k = year - 1980;
    const base = [
      [0, 1], [0, nthMonday(0, 2)], [1, 11], [1, 23],
      [2, Math.floor(20.8431 + 0.242194 * k - Math.floor(k / 4))],
      [3, 29], [4, 3], [4, 4], [4, 5], [6, nthMonday(6, 3)], [7, 11],
      [8, nthMonday(8, 3)], [8, Math.floor(23.2488 + 0.242194 * k - Math.floor(k / 4))],
      [9, nthMonday(9, 2)], [10, 3], [10, 23],
    ].map(([m, d]) => new Date(year, m, d).getTime());
    const set = new Set(base);
    // 国民の休日: 祝日に挟まれた平日
    for (const t of base) {
      const mid = addDays(new Date(t), 1);
      if (!set.has(mid.getTime()) && set.has(addDays(mid, 1).getTime()) && mid.getDay() !== 0) set.add(mid.getTime());
    }
    // 振替休日: 日曜の祝日の後の最初の祝日でない日
    for (const t of base) {
      let d = new Date(t);
      if (d.getDay() !== 0) continue;
      do d = addDays(d, 1); while (set.has(d.getTime()));
      set.add(d.getTime());
    }
    return (holidayCache[year] = set);
  }
  const isHoliday = (d) => holidaysOf(d.getFullYear()).has(d.getTime());
  // 給料が振り込まれない日（土日祝と、会社の年末年始休み 12/29〜1/3）。月末払いの12月分は 12/28 に入る
  const isNoSalaryDay = (d) => isWeekend(d) || isHoliday(d)
    || (d.getMonth() === 11 && d.getDate() >= 29) || (d.getMonth() === 0 && d.getDate() <= 3);

  // その月の引き落としが実際にある日（土日なら次の平日）
  function withdrawOn(year, month) {
    let d = dayIn(year, month, state.withdrawDay);
    while (isWeekend(d)) d = addDays(d, 1);
    return d;
  }

  // その月の給料が実際に入る日（土日祝・年末年始なら前の平日）
  function paydayOn(year, month) {
    let d = dayIn(year, month, state.payday);
    while (isNoSalaryDay(d)) d = addDays(d, -1);
    return d;
  }

  // その月の分の給料の金額
  const salaryOf = (key) => num((state.salaryByMonth[key] ?? '') === '' ? state.salary : state.salaryByMonth[key]);

  // 今月と来月の 'YYYY-MM'（i = 0: 今月、1: 来月）と、その月の給料日
  const salaryMonth = (i) => {
    const t = today();
    return { key: monthKey(new Date(t.getFullYear(), t.getMonth() + i, 1)), date: paydayOn(t.getFullYear(), t.getMonth() + i) };
  };

  // t より後で最初に on（withdrawOn / paydayOn）の日が来る月の番号（t の月 = 0）
  function nextIndex(on, t) {
    for (let i = -1; ; i++) if (on(t.getFullYear(), t.getMonth() + i) > t) return i;
  }

  // d に on の日が来る月の 'YYYY-MM'（なければ null）。土日でずれて前後の月の分が来ることもある
  function monthOn(on, d) {
    for (const i of [-1, 0, 1]) {
      if (on(d.getFullYear(), d.getMonth() + i).getTime() === d.getTime()) {
        return monthKey(new Date(d.getFullYear(), d.getMonth() + i, 1));
      }
    }
    return null;
  }

  // 明日以降で最初の引き落としから3回分: [{ date: 実際の引き落とし日, key: その月の 'YYYY-MM' }]
  function nextWithdrawDates() {
    const t = today();
    const first = nextIndex(withdrawOn, t);
    return [0, 1, 2].map((i) => ({
      date: withdrawOn(t.getFullYear(), t.getMonth() + first + i),
      key: monthKey(new Date(t.getFullYear(), t.getMonth() + first + i, 1)),
    }));
  }

  // t より後で最初の引き落とし日
  function nextWithdraw(t) {
    return withdrawOn(t.getFullYear(), t.getMonth() + nextIndex(withdrawOn, t));
  }

  // t より後で最初の給料日
  function nextPayday(t) {
    return paydayOn(t.getFullYear(), t.getMonth() + nextIndex(paydayOn, t));
  }

  // その日にカードで使った分が引き落とされる日（締日の翌月の引き落とし日）
  function billedOn(d) {
    let close = dayIn(d.getFullYear(), d.getMonth(), state.closingDay);
    if (d > close) close = dayIn(d.getFullYear(), d.getMonth() + 1, state.closingDay);
    return withdrawOn(close.getFullYear(), close.getMonth() + 1);
  }

  // 固定費を払う日。口座からの引き落としは土日なら次の平日（カード払いはその日のまま）
  function fixedDueOn(fc, year, month) {
    let d = dayIn(year, month, fc.day);
    if (!fc.credit) while (isWeekend(d)) d = addDays(d, 1);
    return d;
  }

  // 口座から自動で引き落とされる固定費か
  const isAutoDebit = (fc) => !!fc.scheduled && !fc.credit;

  // 固定費をその日に払う（カードなら使う）か。t = 残高を入力した日
  // 残高を入力した時点でその月の分が未払いのまま支払日を過ぎていたら、入力した日に払う扱いにする
  // 前の月の分が未払いのまま（家賃を月末に受け取って次の月に払うときなど）も、入力した日に払う扱いにする
  // 土日でずれて前の月の分がこの月に来ることもある
  // 引き落とし日が決まっているもの（奨学金など）はカードの引き落としと同じで、支払済みのチェックを見ずに日付だけで決める
  // （残高を入力した日までの分は、入力した残高に含まれている前提）
  function fixedCostDue(fc, d, t) {
    if (isAutoDebit(fc)) {
      return d > t && [-1, 0].some((i) => fixedDueOn(fc, d.getFullYear(), d.getMonth() + i).getTime() === d.getTime());
    }
    for (const i of [-1, 0]) {
      if (fc.paid.includes(monthKey(new Date(d.getFullYear(), d.getMonth() + i, 1)))) continue;
      const due = fixedDueOn(fc, d.getFullYear(), d.getMonth() + i);
      if (due.getTime() === d.getTime()) return d >= t;
      if (d.getTime() === t.getTime() && due < t) return true;
    }
    return false;
  }

  // 残高を入力した日 t から end までの毎日の残高（t までの給料・引き落としは入力した残高に含まれている前提）
  // transfer = true のときは、ゆうちょで足りない分を三菱から送金した場合として計算する
  function simulate(t, end, transfer = false) {
    let period = nextPayday(t) <= nextWithdraw(t) ? 'low' : 'high';
    // 口座ごとの残高。total はその合計
    const bal = { yucho: num(state.accounts.yucho), mufg: num(state.accounts.mufg) };
    let total = bal.yucho + bal.mufg;
    const move = (account, amt) => { bal[account] += amt; total += amt; };
    // 支払う。ゆうちょで足りなければ（transfer のとき）三菱から足りない分を送金する
    const payFrom = (pays, account, amt, info) => {
      move(account, -amt);
      let sent = 0;
      if (transfer && account === 'yucho' && bal.yucho < 0 && bal.mufg > 0) {
        sent = Math.min(-bal.yucho, bal.mufg);
        bal.mufg -= sent;
        bal.yucho += sent;
      }
      if (amt) pays.push({ ...info, amt, account, after: bal[account], sent });
    };
    const days = [];
    // カード払いの固定費: 引き落とし日（時刻）→ 追加で引き落とされる金額
    // 残高を入力した日より前に使った分は、入力した引き落とし額に含まれている前提
    const cardExtra = new Map();
    for (let d = new Date(t); d <= end; d = addDays(d, 1)) {
      const events = [];
      // 財務諸表用: その日の給料・カード引き落とし・口座払いの固定費、カードで使った固定費
      const flow = { salary: 0, card: 0, fixed: 0, cardUse: 0, billed: null };
      // その日の支払い（払った直後のその口座の残高 after がマイナスなら払えない）
      const pays = [];
      if (d > t) {
        const withdrawMonth = monthOn(withdrawOn, d);
        if (withdrawMonth) {
          const amt = num(state.withdrawals[withdrawMonth]) + (cardExtra.get(d.getTime()) || 0);
          payFrom(pays, state.cardAccount, amt, { name: 'カードの引き落とし', card: true });
          flow.card = amt;
          events.push({ type: 'out', label: '引落' });
          period = 'low';
        }
        const salaryKey = monthOn(paydayOn, d);
        if (salaryKey) {
          flow.salary = salaryOf(salaryKey);
          move(state.salaryAccount, flow.salary);
          events.push({ type: 'in', label: '給料' });
          period = 'high';
        }
      }
      const due = state.fixedCosts.filter((fc) => fixedCostDue(fc, d, t));
      const cash = due.filter((fc) => !fc.credit);
      const card = due.filter((fc) => fc.credit);
      if (cash.length) {
        for (const fc of cash) {
          payFrom(pays, fc.account, num(fc.amount), { name: fc.name || '固定費' });
          flow.fixed += num(fc.amount);
        }
        events.push({ type: 'fix', label: cash.length === 1 ? cash[0].name || '固定費' : '固定費' });
      }
      if (card.length) {
        const billed = billedOn(d).getTime();
        for (const fc of card) cardExtra.set(billed, (cardExtra.get(billed) || 0) + num(fc.amount));
        flow.cardUse = card.reduce((sum, fc) => sum + num(fc.amount), 0);
        flow.billed = billed;
        events.push({ type: 'card', label: `💳${card.length === 1 ? card[0].name || '固定費' : '固定費'}` });
      }
      if (hits(d, state.closingDay)) events.push({ type: 'close', label: '締日' });
      days.push({ date: new Date(d), total, bal: { ...bal }, period, events, pays, flow });
    }
    return days;
  }

  // 今日から3ヶ月目の月末までの毎日の残高と使っていい金額
  function buildDays(transfer = false) {
    const now = today();
    const end = new Date(now.getFullYear(), now.getMonth() + MONTHS, 0);
    // 残高を入力した日から計算する（日付が変わっても、次に残高を変えるまで入力した値を元に進める）
    let t = parseDate(state.balanceDate);
    if (!(t <= now)) t = now;

    // 使っていい金額の計算用に、最後の引き落としの後の給料日まで先まで計算する
    const horizon = addDays(billedOn(end), 40);
    const all = simulate(t, horizon, transfer);

    const index = (d) => Math.round((d - t) / 86400000);

    // その日に使った分が引き落とされた後〜次の給料日の前日（本当の貯金の期間）でいちばん少ない残高
    // それより先の引き落とし（分割の先の分など）は含めない
    const lowestAfter = (w) => {
      const from = index(w);
      const to = index(nextPayday(w));
      let m = Infinity;
      for (let i = from; i < Math.max(to, from + 1); i++) m = Math.min(m, all[i].total);
      return m;
    };

    const days = all.filter((d) => d.date >= now && d.date <= end).map((d) => ({
      ...d,
      canUse: lowestAfter(billedOn(d.date)),
    }));
    // 現時点の本当の貯金: 今が引き落とし後〜給料日なら今から、そうでなければ次の引き落とし日から、次の給料日の前日までの最小残高
    let from = now;
    if (days[0].period !== 'low') {
      from = nextWithdraw(now);
    }
    days.trueSavings = { amount: lowestAfter(from) };
    return days;
  }

  // 今日より前の日の予定（simulate と同じ表示）
  function pastEvents(d) {
    const events = [];
    if (monthOn(withdrawOn, d)) events.push({ type: 'out', label: '引落' });
    if (monthOn(paydayOn, d)) events.push({ type: 'in', label: '給料' });
    const due = state.fixedCosts.filter((fc) => [-1, 0].some((i) => fixedDueOn(fc, d.getFullYear(), d.getMonth() + i).getTime() === d.getTime()));
    const label = (list) => (list.length === 1 ? list[0].name || '固定費' : '固定費');
    const cash = due.filter((fc) => !fc.credit);
    const card = due.filter((fc) => fc.credit);
    if (cash.length) events.push({ type: 'fix', label: label(cash) });
    if (card.length) events.push({ type: 'card', label: `💳${label(card)}` });
    if (hits(d, state.closingDay)) events.push({ type: 'close', label: '締日' });
    return events;
  }

  function renderCalendar(days) {
    const t = today();
    const first = new Date(t.getFullYear(), t.getMonth() + viewMonth, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    $('monthTitle').textContent = `${first.getFullYear()}年${first.getMonth() + 1}月`;
    // その月に分割払いにしたもの（分割払いの記録から）
    const inst = state.installments.filter((it) => it.month === monthKey(first));
    // 分割払いを使った月はマークをオン（押すと記録のポップアップ）
    instMonth = monthKey(first);
    $('instMark').classList.toggle('on', inst.length > 0);
    $('instMark').innerHTML = `<span class="dot"></span>${inst.length ? `分割 ${inst.length}件` : '分割なし'}`;
    // その月の分の固定費（口座払い）を払ったか。払っていない分だけ名前を出す
    // 引き落とし日が決まっているもの（奨学金など）は自動で払われるので出さない
    const manual = state.fixedCosts.filter((fc) => !fc.credit && !fc.scheduled);
    const unpaid = manual.filter((fc) => !fc.paid.includes(monthKey(first)));
    const paidMark = $('paidMark');
    paidMark.hidden = !manual.length;
    paidMark.classList.toggle('unpaid', unpaid.length > 0);
    paidMark.innerHTML = unpaid.length
      ? `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 8v4.5M12 15.8h.01"/></svg><span class="paid-text">未払い ${unpaid.map((fc) => fc.name || '固定費').join('・')}</span>`
      : '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.4 2.4 4.6-4.8"/></svg><span class="paid-text">固定費 支払済み</span>';

    const byTime = new Map(days.map((d, i) => [d.date.getTime(), i]));

    const cal = $('calendar');
    cal.innerHTML = '';
    for (const w of '日月火水木金土') {
      const h = document.createElement('div');
      h.className = w === '土' ? 'wd sat' : w === '日' ? 'wd sun' : 'wd';
      h.textContent = w;
      cal.appendChild(h);
    }
    for (let i = 0; i < first.getDay(); i++) {
      cal.appendChild(document.createElement('div'));
    }
    for (let date = new Date(first); date <= last; date = addDays(date, 1)) {
      const cell = document.createElement('div');
      const dateEl = document.createElement('div');
      dateEl.className = date.getDay() === 0 || isHoliday(date) ? 'date sun' : date.getDay() === 6 ? 'date sat' : 'date';
      dateEl.textContent = date.getDate();
      cell.appendChild(dateEl);

      const i = byTime.get(date.getTime());
      if (i === undefined) {
        // 今日より前の日（残高は分からないので、給料・引き落とし・固定費などの予定だけ出す）
        cell.className = 'day past';
        for (const e of pastEvents(date)) {
          const ev = document.createElement('div');
          ev.className = `ev ${e.type}`;
          ev.textContent = e.label;
          cell.appendChild(ev);
        }
        cal.appendChild(cell);
        continue;
      }
      const d = days[i];
      // 月の1日は必ず金額を出す。同じ金額が続くときは変わった日だけ表示する
      const prev = date.getDate() === 1 ? null : days[i - 1];
      cell.className = `day ${d.period}`;
      if (i === 0) cell.classList.add('today');

      if (!prev || prev.total !== d.total) {
        const amt = document.createElement('div');
        amt.className = 'amt';
        if (d.total < 0) amt.classList.add('neg');
        amt.textContent = comma(d.total);
        cell.appendChild(amt);
      }
      if (!prev || prev.canUse !== d.canUse) {
        const use = document.createElement('div');
        use.className = 'use';
        if (d.canUse < 0) use.classList.add('neg');
        use.append('使える', document.createElement('br'), comma(d.canUse));
        cell.appendChild(use);
      }

      for (const e of d.events) {
        const ev = document.createElement('div');
        ev.className = `ev ${e.type}`;
        ev.textContent = e.label;
        cell.appendChild(ev);
      }
      cal.appendChild(cell);
    }
  }

  function renderLabels() {
    const ws = nextWithdrawDates();
    const [w1, w2, w3] = ws.map((w) => w.date);
    // 支払い金額確定日が過ぎていたら「確定済み」を付ける
    const label = (id, w) => {
      const el = $(id);
      el.textContent = `${md(w)}の引き落とし額`;
      if (confirmDateFor(w) < today()) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = '確定済み';
        el.append(badge);
      }
    };
    label('nextText', w1);
    label('afterText', w2);
    label('thirdText', w3);
    // 今月・来月の給料（いつもと違うときだけ入力）
    ['thisSalary', 'nextSalary'].forEach((id, i) => {
      const { key, date } = salaryMonth(i);
      $(`${id}Text`).textContent = `${['今月', '来月'][i]}（${md(date)}）の給料`;
      $(id).value = state.salaryByMonth[key] ?? '';
    });
    $('nextAmount').value = state.withdrawals[ws[0].key] ?? '';
    $('afterAmount').value = state.withdrawals[ws[1].key] ?? '';
    $('thirdAmount').value = state.withdrawals[ws[2].key] ?? '';
  }

  function renderFixedCosts() {
    const t = today();
    const ul = $('fixedList');
    ul.innerHTML = '';
    state.fixedCosts.forEach((fc, idx) => {
      const li = document.createElement('li');
      li.className = 'fixed';

      const name = document.createElement('input');
      name.type = 'text';
      name.placeholder = '名前';
      name.value = fc.name;
      name.oninput = () => { fc.name = name.value; save(); render(); };

      const day = document.createElement('select');
      dayOptions(day, fc.day);
      day.onchange = () => { fc.day = Number(day.value); save(); render(); };

      const amount = document.createElement('input');
      amount.type = 'number';
      amount.inputMode = 'numeric';
      amount.min = '0';
      amount.step = '1';
      amount.placeholder = '金額';
      amount.value = fc.amount;
      amount.oninput = () => { fc.amount = amount.value; save(); render(); };

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>削除';
      del.onclick = () => {
        state.fixedCosts.splice(idx, 1);
        save();
        renderFixedCosts();
        render();
      };

      // 前の月の分と今月の分の支払済み（前の月の分を今月に払うこともあるので）
      const paidCheck = (m) => {
        const k = monthKey(m);
        const label = document.createElement('label');
        label.className = 'paid';
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = fc.paid.includes(k);
        check.onchange = () => {
          fc.paid = fc.paid.filter((p) => p !== k);
          if (check.checked) fc.paid.push(k);
          save();
          render();
        };
        label.append(check, `${m.getMonth() + 1}月分 支払済み`);
        return label;
      };
      const prevPaid = paidCheck(new Date(t.getFullYear(), t.getMonth() - 1, 1));
      const paid = paidCheck(t);

      const credit = document.createElement('label');
      credit.className = 'paid';
      const creditCheck = document.createElement('input');
      creditCheck.type = 'checkbox';
      creditCheck.checked = !!fc.credit;
      creditCheck.onchange = () => {
        fc.credit = creditCheck.checked;
        accountLabel.hidden = fc.credit;
        scheduled.hidden = fc.credit;
        prevPaid.hidden = paid.hidden = isAutoDebit(fc);
        save();
        render();
      };
      credit.append(creditCheck, 'クレジットで払う');

      const account = document.createElement('select');
      accountOptions(account, fc.account);
      account.onchange = () => { fc.account = account.value; save(); render(); };
      const accountLabel = document.createElement('label');
      accountLabel.className = 'fc-account';
      accountLabel.append('引き落とし口座', account);
      accountLabel.hidden = !!fc.credit;

      const dayLabel = document.createElement('label');
      dayLabel.className = 'fc-day';
      dayLabel.append('支払日（毎月）', day);
      const amountLabel = document.createElement('label');
      amountLabel.className = 'fc-amount';
      amountLabel.append('金額（円）', amount);

      const checks = document.createElement('div');
      checks.className = 'checks';
      // 引き落とし日が決まっているもの（奨学金など）は、カレンダーの未払いに出さない
      const scheduled = document.createElement('label');
      scheduled.className = 'paid';
      const scheduledCheck = document.createElement('input');
      scheduledCheck.type = 'checkbox';
      scheduledCheck.checked = !!fc.scheduled;
      scheduledCheck.onchange = () => {
        fc.scheduled = scheduledCheck.checked;
        prevPaid.hidden = paid.hidden = isAutoDebit(fc);
        save();
        render();
      };
      scheduled.append(scheduledCheck, '引き落とし日が決まっている');
      scheduled.hidden = !!fc.credit;
      // 自動で引き落とされるものは支払済みのチェックがいらない
      prevPaid.hidden = paid.hidden = isAutoDebit(fc);
      checks.append(credit, scheduled, prevPaid, paid);

      li.append(name, del, dayLabel, amountLabel, accountLabel, checks);
      ul.appendChild(li);
    });
  }

  // 引き落とし日 w の支払い金額が確定する日（確定日が引き落とし日より後なら前の月）
  function confirmDateFor(w) {
    let c = dayIn(w.getFullYear(), w.getMonth(), state.confirmDay);
    if (c >= w) c = dayIn(w.getFullYear(), w.getMonth() - 1, state.confirmDay);
    return c;
  }

  // マイナスになるとき、いつ・何が・いくら足りなくて払えないか（今月中のものと来月以降のものに分ける）
  function renderShortage(days, transferDays) {
    const list = $('shortageList');
    const laterList = $('shortageLaterList');
    list.innerHTML = '';
    laterList.innerHTML = '';
    const t = today();
    // 三菱からゆうちょへ送金した場合の支払い（日付・名前・口座で対応させる）
    const key = (d, p) => `${d.date.getTime()}|${p.name}|${p.account}`;
    const withTransfer = new Map();
    const baseShort = new Set();
    for (const d of days) for (const p of d.pays) if (p.after < 0) baseShort.add(key(d, p));
    // 送金したことで新しく三菱で足りなくなる支払い
    const newMufgShort = [];
    for (const d of transferDays) {
      for (const p of d.pays) {
        withTransfer.set(key(d, p), p);
        if (p.account === 'mufg' && p.after < 0 && !baseShort.has(key(d, p))) newMufgShort.push({ date: d.date, p });
      }
    }
    for (const d of days) {
      // 同じ日・同じ口座の支払いはどれが先に引き落とされるか分からないので、
      // その日の終わりに口座がマイナスなら、その口座のその日の支払いをまとめて払えない扱いにする
      // 合計の残高もマイナスになる日は、残高が足りている口座の支払いも、足りない口座へ送金すると払えなくなるので一緒に出す
      const groups = Object.keys(ACCOUNTS).map((account) => ({ account, ps: d.pays.filter((p) => p.account === account) }))
        .map((g) => ({ ...g, short: g.ps.some((p) => p.after < 0) }));
      const anyShort = groups.some((g) => g.short);
      for (const { account, ps, short: accountShort } of groups) {
        if (!ps.length || !(accountShort || (anyShort && d.total < 0))) continue;
        const last = ps[ps.length - 1];
        const total = ps.reduce((sum, p) => sum + p.amt, 0);
        const short = Math.min(total, -(accountShort ? last.after : d.total));
        const li = document.createElement('li');
        const when = document.createElement('b');
        when.textContent = `${md(d.date)}（${'日月火水木金土'[d.date.getDay()]}）`;
        const what = document.createElement('span');
        what.textContent = ps.map((p) => `${p.name} ${comma(p.amt)}円`).join('・');
        const lack = document.createElement('span');
        lack.className = 'lack';
        if (accountShort) {
          lack.textContent = `${ACCOUNTS[account]}の残高が` + (ps.length > 1 ? '合わせて' : '') +
            (short === total ? `足りず全額 ${comma(short)}円 払えない` : `${comma(short)}円 足りない`);
        } else {
          const others = groups.filter((g) => g.short).map((g) => ACCOUNTS[g.account]).join('・');
          lack.textContent = `${ACCOUNTS[account]}では払えるが、${others}へ送金すると ${comma(short)}円 足りない`;
        }
        li.append(when, what, lack);
        if (accountShort && account === 'yucho') {
          const tps = ps.map((p) => withTransfer.get(key(d, p))).filter(Boolean);
          const tp = tps[tps.length - 1];
          const sent = tps.reduce((sum, x) => sum + x.sent, 0);
          const note = document.createElement('div');
          note.className = 'transfer';
          if (tp && tp.after >= 0) {
            const later = newMufgShort.filter((x) => x.date >= d.date);
            note.textContent = `→ 三菱から ${comma(sent)}円 送金すれば払えます` + (sent > total ? '（それまでの不足分を含む）' : '');
            if (later.length) {
              note.classList.add('warn');
              note.textContent += `。ただし送金すると ${later.map((x) => `${md(x.date)}の${x.p.name}`).join('、')} が三菱で足りなくなります`;
            }
          } else {
            note.classList.add('warn');
            note.textContent = `→ 三菱から送金しても ${comma(tp ? -tp.after : short)}円 足りません（三菱の残高も足りないため）`;
          }
          li.appendChild(note);
        }
        if (ps.some((p) => p.card)) {
          // 支払い金額が確定する日までに分割にしないと払えない
          const deadline = confirmDateFor(d.date);
          const note = document.createElement('div');
          note.className = 'deadline';
          note.textContent = deadline >= today()
            ? `→ ${md(deadline)}（${'日月火水木金土'[deadline.getDay()]}）の支払い金額確定までに分割しないと払えません`
            : `→ ${md(deadline)} に支払い金額が確定済みのため、分割にはできません`;
          li.appendChild(note);
        }
        const thisMonth = d.date.getFullYear() === t.getFullYear() && d.date.getMonth() === t.getMonth();
        (thisMonth ? list : laterList).appendChild(li);
      }
    }
    $('shortage').hidden = !list.children.length;
    $('shortageCount').textContent = `${list.children.length}件`;
    $('shortageLater').hidden = !laterList.children.length;
    $('shortageLaterCount').textContent = `${laterList.children.length}件`;
  }

  // 表に1行追加する。cls: 'head' 見出し / 'sum' 合計 / 'sub' 内訳
  function addRow(table, cells, cls = '') {
    const tr = table.insertRow();
    if (cls) tr.className = cls;
    cells.forEach((c, i) => {
      const td = tr.insertCell();
      if (typeof c === 'number') {
        td.textContent = comma(c);
        td.className = 'num' + (c < 0 ? ' neg' : '');
      } else {
        td.textContent = c;
        if (i > 0) td.className = 'num';
      }
    });
    return tr;
  }

  // 財務諸表（おまけ）: 貸借対照表・損益計算書・キャッシュフロー計算書
  // statements.current … 今月の記録（毎回の計算で更新）。月が終わると statements.history[月] に確定として残す

  // date 時点のカードの未払い分: [['YYYY-MM-DD'（引き落とし日）, 金額], ...]
  // 入力済みの引き落とし額 + date までにカードで払った固定費（まだ引き落とされていない分）
  function debtsAt(date) {
    const debts = new Map();
    for (const [key, v] of Object.entries(state.withdrawals)) {
      const [y, m] = key.split('-').map(Number);
      const w = withdrawOn(y, m - 1);
      if (w > date && num(v)) debts.set(w.getTime(), (debts.get(w.getTime()) || 0) + num(v));
    }
    let t = parseDate(state.balanceDate);
    if (!(t <= today())) t = today();
    if (t <= date) {
      for (const d of simulate(t, date)) {
        if (d.flow.cardUse && d.flow.billed > date.getTime()) {
          debts.set(d.flow.billed, (debts.get(d.flow.billed) || 0) + d.flow.cardUse);
        }
      }
    }
    return [...debts].sort((a, b) => a[0] - b[0]).map(([time, amt]) => [dateStr(new Date(time)), amt]);
  }

  const bsOf = (day) => ({
    date: dateStr(day.date), bal: { ...day.bal }, total: day.total, debts: debtsAt(day.date),
  });
  const plOf = () => ({
    salary: salaryOf(monthKey(today())),
    costs: state.fixedCosts.map((fc) => ({ name: fc.name || '固定費', amount: num(fc.amount), credit: !!fc.credit })),
  });
  // 参考（B/S の外）: 今日時点の純資産と本当の貯金
  const refOf = (days) => {
    const bs = bsOf(days[0]);
    return {
      date: bs.date,
      equity: bs.total - bs.debts.reduce((a, [, amt]) => a + amt, 0),
      trueSavings: days.trueSavings.amount,
    };
  };
  // その日の出入りの前の残高
  const before = (d) => d.total - d.flow.salary + d.flow.card + d.flow.fixed;

  // 今月の記録を更新し、終わった月は確定として残す。変わったら保存する
  function recordStatements(days) {
    const prev = JSON.stringify(state.statements);
    const st = state.statements;
    const key = monthKey(today());
    if (st.current && st.current.key < key) {
      const c = st.current;
      if (!st.history[c.key]) {
        const flows = Object.values(c.days).reduce((a, f) => a.map((x, i) => x + f[i]), [0, 0, 0]);
        const [salary, card, fixed] = flows;
        st.history[c.key] = {
          bs: c.bs,
          pl: c.pl,
          ref: c.ref, // その月に最後に計算した日の純資産と本当の貯金
          cf: {
            start: c.start, startDate: c.startDate, salary, card, fixed,
            other: c.bs.total - c.start - salary + card + fixed, end: c.bs.total,
          },
        };
      }
      st.current = null;
    }
    const month = days.filter((d) => monthKey(d.date) === key);
    const c = st.current || { key, days: {} };
    // 月の最初に記録した日の、その日の出入りの前の残高（その日のうちは入力の修正に合わせて更新）
    if (!c.startDate || c.startDate === dateStr(month[0].date)) {
      c.start = before(month[0]);
      c.startDate = dateStr(month[0].date);
    }
    // 今日以降の出入りは今の入力で更新し、過ぎた日は記録したまま残す
    for (const d of month) c.days[pad(d.date.getDate())] = [d.flow.salary, d.flow.card, d.flow.fixed];
    c.bs = bsOf(month[month.length - 1]); // 月末時点（見込み）
    c.pl = plOf();
    // 参考: 今日時点の純資産と本当の貯金（その月に最後に計算した日の値が確定として残る）
    c.ref = refOf(days);
    st.current = c;
    if (JSON.stringify(st) !== prev) save(true);
  }

  function renderBS(bs) {
    const date = parseDate(bs.date);
    $('bsDate').textContent = `${date.getMonth() + 1}/${date.getDate()} 時点`;
    const assets = $('bsAssets');
    assets.innerHTML = '';
    addRow(assets, ['資産の部', ''], 'head');
    for (const [key, label] of Object.entries(ACCOUNTS)) addRow(assets, [`現金預金（${label}）`, bs.bal[key]], 'sub');
    addRow(assets, ['資産合計', bs.total], 'sum');

    const liab = $('bsLiabilities');
    liab.innerHTML = '';
    addRow(liab, ['負債の部', ''], 'head');
    let debtTotal = 0;
    for (const [w, amt] of bs.debts) {
      addRow(liab, [`未払金（カード ${md(parseDate(w))}引落）`, amt], 'sub');
      debtTotal += amt;
    }
    if (!bs.debts.length) addRow(liab, ['未払金（カード）', 0], 'sub');
    addRow(liab, ['負債合計', debtTotal], 'sum');
    const equity = bs.total - debtTotal;
    addRow(liab, ['純資産の部', ''], 'head');
    addRow(liab, [equity < 0 ? '純資産（債務超過）' : '純資産', equity], 'sub');
    addRow(liab, ['負債・純資産合計', bs.total], 'sum');
  }

  function renderPL(pl, title) {
    $('plTitle').textContent = title;
    const table = $('plTable');
    table.innerHTML = '';
    addRow(table, ['収益', ''], 'head');
    addRow(table, ['給料', pl.salary], 'sub');
    addRow(table, ['費用', ''], 'head');
    let cost = 0;
    for (const fc of pl.costs) {
      addRow(table, [`${fc.name}${fc.credit ? '（カード）' : ''}`, fc.amount], 'sub');
      cost += fc.amount;
    }
    addRow(table, ['費用合計', cost], 'sum');
    addRow(table, ['純利益', pl.salary - cost], 'sum grand');
  }

  // cols: [{ label, start, salary, card, fixed, other?, end }]
  function renderCF(cols, title) {
    $('cfTitle').textContent = title;
    const cf = $('cfTable');
    cf.innerHTML = '';
    const hasOther = cols.some((m) => m.other !== undefined);
    addRow(cf, ['', ...cols.map((m) => m.label)], 'head');
    addRow(cf, ['期首残高', ...cols.map((m) => m.start)]);
    addRow(cf, ['給料', ...cols.map((m) => m.salary)], 'sub');
    addRow(cf, ['カード引落', ...cols.map((m) => -m.card)], 'sub');
    addRow(cf, ['固定費（口座）', ...cols.map((m) => -m.fixed)], 'sub');
    if (hasOther) addRow(cf, ['その他（残高の修正）', ...cols.map((m) => m.other)], 'sub');
    addRow(cf, ['増減', ...cols.map((m) => m.end - m.start)], 'sum');
    addRow(cf, ['期末残高', ...cols.map((m) => m.end)], 'sum grand');
  }

  // 表示する月の選択肢: 今（見込み）と確定した過去の月
  function renderStatementMonths() {
    const select = $('stMonth');
    const keys = Object.keys(state.statements.history).sort().reverse();
    const selected = keys.includes(select.value) ? select.value : 'now';
    select.innerHTML = '';
    const now = document.createElement('option');
    now.value = 'now';
    now.textContent = '今（今日時点・今後の予定）';
    select.appendChild(now);
    for (const key of keys) {
      const opt = document.createElement('option');
      const [y, m] = key.split('-').map(Number);
      opt.value = key;
      opt.textContent = `${y}年${m}月（確定）`;
      select.appendChild(opt);
    }
    select.value = selected;
    return selected;
  }

  // 参考（B/S の外）: 純資産と本当の貯金。B/S の本体には入れない
  function renderRef(ref) {
    $('bsTrueBox').hidden = !ref;
    if (!ref) return;
    $('bsTrueDate').textContent = ` ${md(parseDate(ref.date))} 時点`;
    const table = $('bsTrue');
    table.innerHTML = '';
    addRow(table, ['純資産（B/S）', ref.equity]);
    addRow(table, ['給料日までの差', ref.trueSavings - ref.equity], 'sub');
    addRow(table, ['本当の貯金', ref.trueSavings], 'sum grand');
  }

  // 月ごとの本当の貯金の見比べ（確定した月と今）
  function renderTrueTrend(days) {
    const rows = Object.keys(state.statements.history).sort()
      .filter((key) => state.statements.history[key].ref)
      .map((key) => {
        const [y, m] = key.split('-').map(Number);
        return { label: `${y === today().getFullYear() ? '' : `${y}年`}${m}月`, ref: state.statements.history[key].ref };
      });
    rows.push({ label: '今', ref: refOf(days) });
    const table = $('trueTrend');
    table.innerHTML = '';
    addRow(table, ['', '本当の貯金', '前月比'], 'head');
    rows.forEach((r, i) => {
      const prev = rows[i - 1];
      addRow(table, [
        `${r.label}（${md(parseDate(r.ref.date))}）`,
        r.ref.trueSavings,
        prev ? r.ref.trueSavings - prev.ref.trueSavings : '',
      ], i === rows.length - 1 ? 'sum' : '');
    });
  }

  function renderStatements(days) {
    renderTrueTrend(days);
    const selected = renderStatementMonths();
    if (selected !== 'now') {
      // 確定した過去の月
      const h = state.statements.history[selected];
      const m = Number(selected.split('-')[1]);
      const from = parseDate(h.cf.startDate);
      renderBS(h.bs);
      renderRef(h.ref);
      renderPL(h.pl, `${m}月`);
      renderCF([{ label: `${m}月`, ...h.cf }], `${m}月（${md(from)}からの記録）`);
      return;
    }
    renderBS(bsOf(days[0]));
    renderRef(refOf(days));
    renderPL(plOf(), '1ヶ月あたり');
    // 月ごとの口座のお金の出入り
    const months = [];
    for (const d of days) {
      const key = monthKey(d.date);
      let m = months.find((x) => x.key === key);
      if (!m) {
        m = { key, label: `${d.date.getMonth() + 1}月`, start: before(d), salary: 0, card: 0, fixed: 0, end: 0 };
        months.push(m);
      }
      m.salary += d.flow.salary;
      m.card += d.flow.card;
      m.fixed += d.flow.fixed;
      m.end = d.total;
    }
    renderCF(months, '今月から3ヶ月');
  }

  let view = 'main';

  // 閉じた入力項目の見出しに出す値
  function renderSummaries() {
    $('balanceSum').textContent = `${comma(num(state.accounts.yucho) + num(state.accounts.mufg))}円`;
    $('salarySum').textContent = `${comma(num(state.salary))}円`;
    const { date: w, key } = nextWithdrawDates()[0];
    $('cardSum').textContent = `${md(w)} ${comma(num(state.withdrawals[key]))}円`;
    // 支払いフォルダ: 次のカード引き落とし額＋口座から払う固定費（1ヶ月分）
    const accountFixed = state.fixedCosts.filter((fc) => !fc.credit).reduce((a, fc) => a + num(fc.amount), 0);
    $('paySum').textContent = `${comma(num(state.withdrawals[key]) + accountFixed)}円`;
    // サブスクの合計（カードの引き落とし額に含まれるので、支払いの合計には足さない）
    const subTotal = `${comma(state.subscriptions.reduce((a, it) => a + num(it.amount), 0))}円`;
    $('subSum').textContent = `月 ${subTotal}`;
    $('subTotal').textContent = subTotal;
    $('fixedSum').textContent = `月 ${comma(state.fixedCosts.reduce((a, fc) => a + num(fc.amount), 0))}円`;
  }

  function renderTrueSavings(days) {
    const show = (id, n) => {
      $(id).textContent = `${comma(n)}円`;
      $(id).classList.toggle('neg', n < 0);
    };
    show('trueSavings', days.trueSavings.amount);
    show('canUseToday', days[0].canUse);
    // 今日から締日までにカードで使った分はまとめて引き落とされるので、締日までの合計の上限
    const now = today();
    let close = dayIn(now.getFullYear(), now.getMonth(), state.closingDay);
    if (now > close) close = dayIn(now.getFullYear(), now.getMonth() + 1, state.closingDay);
    $('canUseLabel').textContent = `${md(close)}締めまでにカードで使える額`;
  }

  function renderUpdatedAt() {
    const el = $('updatedAt');
    el.hidden = !state.updatedAt;
    if (!state.updatedAt) return;
    const d = new Date(state.updatedAt);
    el.textContent = `最終更新 ${d.getFullYear()}/${md(d)}（${'日月火水木金土'[d.getDay()]}）${d.getHours()}:${pad(d.getMinutes())}`;
  }

  function render() {
    renderUpdatedAt();
    renderSummaries();
    const days = buildDays();
    renderTrueSavings(days);
    renderShortage(days, buildDays(true));
    renderCalendar(days);
    recordStatements(days);
    if (view === 'statements') renderStatements(days);
    if (view === 'wish') renderWishStatus(days);
  }

  // 欲しいもの: カレンダーの「使える」から余裕を残した分で、上から順に買える日を出す
  function renderWishStatus(days) {
    const buffer = num(state.wishBuffer);
    const show = (id, n) => {
      $(id).textContent = `${comma(n)}円`;
      $(id).classList.toggle('neg', n < 0);
    };
    show('wishCanUse', days[0].canUse);
    show('wishFree', days[0].canUse - buffer);
    show('wishTotal', state.wishes.reduce((a, w) => a + num(w.price), 0));
    const best = Math.max(...days.map((d) => d.canUse));
    let sum = 0;
    for (const w of state.wishes) {
      const el = document.querySelector(`[data-wish="${w.id}"]`);
      if (!el) continue;
      sum += num(w.price);
      const need = sum + buffer;
      const d = days.find((x) => x.canUse >= need);
      el.classList.toggle('ok', !!d && d === days[0]);
      el.classList.toggle('ng', !d);
      if (!num(w.price)) el.textContent = '';
      else if (d === days[0]) el.textContent = `今すぐ買える（あと ${comma(d.canUse - need)}円 使える）`;
      else if (d) el.textContent = `${md(d.date)}から買える（あと${Math.round((d.date - days[0].date) / 86400000)}日）`;
      else el.textContent = `3ヶ月以内は難しい（${comma(need - best)}円 足りない）`;
    }
  }

  // 画像を長い辺 320px の JPEG にする（データベースの1件の大きさの上限に収めるため）
  function shrinkImage(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 320 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.75));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(); };
      img.src = url;
    });
  }

  // 欲しいものをドラッグで並べ替える（指を離した位置に入れる）
  function dragWish(e, li, handle) {
    if (e.button > 0) return;
    e.preventDefault();
    const items = [...$('wishList').children];
    const from = items.indexOf(li);
    const startScroll = window.scrollY;
    const rects = items.map((x) => {
      const r = x.getBoundingClientRect();
      return { mid: r.top + startScroll + r.height / 2 };
    });
    const gap = li.offsetHeight + parseFloat(getComputedStyle(li).marginBottom);
    const startY = e.clientY;
    let lastY = e.clientY;
    let to = from;
    li.classList.add('dragging');
    document.body.classList.add('wish-dragging');
    handle.setPointerCapture(e.pointerId);
    const update = () => {
      const dy = lastY - startY + (window.scrollY - startScroll);
      li.style.transform = `translateY(${dy}px)`;
      const center = rects[from].mid + dy;
      to = from;
      rects.forEach((r, i) => {
        if (i < from && center < r.mid) to = Math.min(to, i);
        if (i > from && center > r.mid) to = Math.max(to, i);
      });
      items.forEach((x, i) => {
        if (x === li) return;
        let shift = 0;
        if (from < to && i > from && i <= to) shift = -gap;
        if (to < from && i >= to && i < from) shift = gap;
        x.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    // 画面の上下の端に近づけたら自動でスクロールする
    let raf = requestAnimationFrame(function tick() {
      const edge = 80;
      const moved = Math.abs(lastY - startY) > 12;
      const v = !moved ? 0 : lastY < edge ? -(edge - lastY) / 6 : lastY > window.innerHeight - edge ? (lastY - window.innerHeight + edge) / 6 : 0;
      if (v) {
        window.scrollBy(0, v);
        update();
      }
      raf = requestAnimationFrame(tick);
    });
    const move = (ev) => {
      lastY = ev.clientY;
      update();
    };
    const end = () => {
      cancelAnimationFrame(raf);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      document.body.classList.remove('wish-dragging');
      if (to === from) {
        li.classList.remove('dragging');
        items.forEach((x) => { x.style.transform = ''; });
        return;
      }
      const [moved] = state.wishes.splice(from, 1);
      state.wishes.splice(to, 0, moved);
      save();
      renderWishes();
      render();
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  function renderWishes() {
    $('wishBuffer').value = state.wishBuffer;
    const ul = $('wishList');
    ul.innerHTML = '';
    const changed = () => { save(); render(); };
    state.wishes.forEach((it) => {
      const li = document.createElement('li');
      li.className = 'fixed wish';

      const name = document.createElement('input');
      name.type = 'text';
      name.placeholder = '欲しいもの';
      name.value = it.name;
      name.oninput = () => { it.name = name.value; changed(); };

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>削除';
      del.onclick = () => {
        state.wishes = state.wishes.filter((x) => x !== it);
        save();
        renderWishes();
        render();
      };

      const price = document.createElement('input');
      price.type = 'number';
      price.inputMode = 'numeric';
      price.min = '0';
      price.step = '1';
      price.placeholder = '金額';
      price.value = it.price;
      price.oninput = () => { it.price = price.value; changed(); };
      const priceLabel = document.createElement('label');
      priceLabel.className = 'fc-amount';
      const priceText = document.createElement('span');
      priceText.className = 'sr-only';
      priceText.textContent = '金額（円）';
      priceLabel.append(priceText, price);

      // 画像（写真から選ぶ。データベースに入るよう小さく縮めて保存する）
      const thumb = document.createElement('label');
      thumb.className = 'wish-thumb';
      thumb.setAttribute('aria-label', '画像を選ぶ');
      const file = document.createElement('input');
      file.type = 'file';
      file.accept = 'image/*';
      file.hidden = true;
      file.onchange = async () => {
        if (!file.files[0]) return;
        try {
          it.image = await shrinkImage(file.files[0]);
          changed();
          renderWishes();
        } catch {
          // 読めない画像は何もしない
        }
      };
      if (it.image) {
        const img = document.createElement('img');
        img.src = it.image;
        img.alt = '';
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'wish-thumb-rm';
        rm.setAttribute('aria-label', '画像を外す');
        rm.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        rm.onclick = (e) => {
          e.preventDefault();
          delete it.image;
          changed();
          renderWishes();
        };
        thumb.append(img, rm);
      } else {
        thumb.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 16l-5-5-8 8"/></svg><span>画像</span>';
      }
      thumb.appendChild(file);

      // リンク
      const linkRow = document.createElement('div');
      linkRow.className = 'wish-link';
      const link = document.createElement('input');
      link.type = 'url';
      link.inputMode = 'url';
      link.placeholder = 'リンク（URL）';
      link.value = it.link || '';
      const open = document.createElement('a');
      open.className = 'wish-open';
      open.target = '_blank';
      open.rel = 'noopener';
      open.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>開く';
      const setOpen = () => {
        const url = /^https?:\/\//i.test(link.value.trim()) ? link.value.trim() : '';
        open.hidden = !url;
        open.href = url || '#';
      };
      link.oninput = () => { it.link = link.value.trim(); setOpen(); changed(); };
      setOpen();
      linkRow.append(link, open);

      const status = document.createElement('div');
      status.className = 'wish-status';
      status.dataset.wish = it.id;

      // 優先順位（上ほど先に買う）。つまみをドラッグして並べ替える
      const rank = document.createElement('span');
      rank.className = 'wish-rank';
      rank.textContent = state.wishes.indexOf(it) + 1;
      thumb.appendChild(rank);
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'wish-handle';
      handle.setAttribute('aria-label', 'ドラッグして順番を変える');
      handle.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" stroke-width="3.2"/></svg>並べ替え';
      handle.addEventListener('pointerdown', (e) => dragWish(e, li, handle));
      const actions = document.createElement('div');
      actions.className = 'wish-actions';
      actions.append(handle, del);

      li.append(thumb, name, priceLabel, linkRow, status, actions);
      ul.appendChild(li);
    });
  }

  $('wishBuffer').addEventListener('input', () => {
    state.wishBuffer = $('wishBuffer').value;
    save();
    render();
  });
  $('addWish').addEventListener('click', () => {
    state.wishes.push({ id: Date.now().toString(36), name: '', price: '' });
    save();
    renderWishes();
    render();
  });

  // ハンバーガーメニューで画面を切り替える（メインはカレンダー）
  const menu = $('menu');
  const toggleMenu = (open) => {
    menu.hidden = !open;
    $('menuButton').setAttribute('aria-expanded', String(open));
  };
  $('menuButton').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMenu(menu.hidden);
  });
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target)) toggleMenu(false);
  });
  for (const b of menu.querySelectorAll('button')) {
    b.addEventListener('click', () => {
      view = b.dataset.view;
      $('mainView').hidden = view !== 'main';
      $('statementsView').hidden = view !== 'statements';
      $('wishView').hidden = view !== 'wish';
      for (const x of menu.querySelectorAll('button')) x.classList.toggle('active', x === b);
      toggleMenu(false);
      window.scrollTo(0, 0);
      render();
    });
  }
  menu.querySelector('[data-view="main"]').classList.add('active');
  $('stMonth').addEventListener('change', () => renderStatements(buildDays()));

  function accountOptions(select, selected) {
    for (const [key, label] of Object.entries(ACCOUNTS)) {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = label;
      select.appendChild(opt);
    }
    select.value = selected;
  }

  function renderTotal() {
    $('balanceTotal').textContent = `${comma(num(state.accounts.yucho) + num(state.accounts.mufg))}円`;
  }

  function dayOptions(select, selected) {
    for (let i = 1; i <= 31; i++) {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = i === 31 ? '末日' : `${i}日`;
      select.appendChild(opt);
    }
    select.value = selected;
  }

  // 入力欄に今のデータを入れる
  function fillInputs() {
    $('yucho').value = state.accounts.yucho;
    $('mufg').value = state.accounts.mufg;
    renderTotal();
    $('salary').value = state.salary;
    $('salaryAccount').value = state.salaryAccount;
    $('cardAccount').value = state.cardAccount;
    $('payday').value = state.payday;
    $('closingDay').value = state.closingDay;
    $('withdrawDay').value = state.withdrawDay;
    $('confirmDay').value = state.confirmDay;
  }

  // 初期表示
  accountOptions($('salaryAccount'), state.salaryAccount);
  accountOptions($('cardAccount'), state.cardAccount);
  dayOptions($('payday'), state.payday);
  dayOptions($('closingDay'), state.closingDay);
  dayOptions($('withdrawDay'), state.withdrawDay);
  dayOptions($('confirmDay'), state.confirmDay);
  fillInputs();

  const bind = (id, ev, fn) => $(id).addEventListener(ev, (e) => { fn(e.target.value); save(); render(); });
  for (const key of Object.keys(ACCOUNTS)) {
    bind(key, 'input', (v) => { state.accounts[key] = v; state.balanceDate = dateStr(today()); renderTotal(); });
  }
  bind('salaryAccount', 'change', (v) => { state.salaryAccount = v; });
  bind('cardAccount', 'change', (v) => { state.cardAccount = v; });
  bind('confirmDay', 'change', (v) => { state.confirmDay = Number(v); renderLabels(); });
  bind('salary', 'input', (v) => { state.salary = v; });
  bind('payday', 'change', (v) => { state.payday = Number(v); renderLabels(); });
  ['thisSalary', 'nextSalary'].forEach((id, i) => bind(id, 'input', (v) => {
    const { key } = salaryMonth(i);
    if (v === '') delete state.salaryByMonth[key];
    else state.salaryByMonth[key] = v;
  }));
  bind('closingDay', 'change', (v) => { state.closingDay = Number(v); });
  bind('withdrawDay', 'change', (v) => { state.withdrawDay = Number(v); renderLabels(); });
  bind('nextAmount', 'input', (v) => { state.withdrawals[nextWithdrawDates()[0].key] = v; });
  bind('afterAmount', 'input', (v) => { state.withdrawals[nextWithdrawDates()[1].key] = v; });
  bind('thirdAmount', 'input', (v) => { state.withdrawals[nextWithdrawDates()[2].key] = v; });

  // カレンダーの見方（ヘルプ）は見たいときだけ開く
  $('helpButton').addEventListener('click', () => {
    const open = $('help').hidden;
    $('help').hidden = !open;
    $('helpButton').setAttribute('aria-expanded', String(open));
    $('helpButton').classList.toggle('active', open);
  });

  const changeMonth = (delta) => {
    const next = Math.min(MONTHS - 1, Math.max(-1, viewMonth + delta)); // 前の月（-1）も見られる
    if (next === viewMonth) return;
    viewMonth = next;
    render();
  };
  // カレンダーの左右の端（それぞれ幅の1/4）をタップして月を切り替える
  $('calendar').addEventListener('click', (e) => {
    const rect = $('calendar').getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    if (x < 0.25) changeMonth(-1);
    else if (x > 0.75) changeMonth(1);
  });

  // カレンダーを左右にスワイプして月を切り替える
  let touchStart = null;
  $('calendar').addEventListener('touchstart', (e) => {
    touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, { passive: true });
  $('calendar').addEventListener('touchend', (e) => {
    if (!touchStart) return;
    const dx = e.changedTouches[0].clientX - touchStart.x;
    const dy = e.changedTouches[0].clientY - touchStart.y;
    touchStart = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) changeMonth(dx < 0 ? 1 : -1);
  });
  // 分割払いの記録
  function renderInstallments() {
    const ul = $('instList');
    ul.innerHTML = '';
    const changed = () => { save(); render(); };
    $('instSheetMonth').textContent = `${Number(instMonth.split('-')[1])}月`;
    state.installments.filter((it) => it.month === instMonth).forEach((it) => {
      const li = document.createElement('li');
      li.className = 'fixed inst';

      const name = document.createElement('input');
      name.type = 'text';
      name.placeholder = '項目';
      name.value = it.name;
      name.oninput = () => { it.name = name.value; changed(); };

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>削除';
      del.onclick = () => {
        state.installments = state.installments.filter((x) => x !== it);
        save();
        renderInstallments();
        render();
      };

      const times = document.createElement('select');
      for (let n = 2; n <= 24; n++) {
        const opt = document.createElement('option');
        opt.value = n;
        opt.textContent = `${n}回払い`;
        times.appendChild(opt);
      }
      times.value = it.times;
      const timesLabel = document.createElement('label');
      timesLabel.className = 'inst-times';
      timesLabel.append('回数', times);

      const amount = document.createElement('input');
      amount.type = 'number';
      amount.inputMode = 'numeric';
      amount.min = '0';
      amount.step = '1';
      amount.placeholder = '金額';
      amount.value = it.amount;
      const amountLabel = document.createElement('label');
      amountLabel.className = 'fc-amount';
      amountLabel.append('分割した金額（円）', amount);

      const per = document.createElement('div');
      per.className = 'inst-per';
      const showPer = () => {
        per.textContent = num(it.amount) ? `1回あたり 約${comma(Math.round(num(it.amount) / it.times))}円` : '';
      };
      times.onchange = () => { it.times = Number(times.value); showPer(); changed(); };
      amount.oninput = () => { it.amount = amount.value; showPer(); changed(); };
      showPer();

      li.append(name, del, timesLabel, amountLabel, per);
      ul.appendChild(li);
    });
  }

  // サブスクの記録
  function renderSubscriptions() {
    const ul = $('subList');
    ul.innerHTML = '';
    const changed = () => { save(); render(); };
    state.subscriptions.forEach((it) => {
      const li = document.createElement('li');
      li.className = 'fixed sub';

      const name = document.createElement('input');
      name.type = 'text';
      name.placeholder = 'サービス名';
      name.value = it.name;
      name.oninput = () => { it.name = name.value; changed(); };

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>削除';
      del.onclick = () => {
        state.subscriptions = state.subscriptions.filter((x) => x !== it);
        save();
        renderSubscriptions();
        render();
      };

      const amount = document.createElement('input');
      amount.type = 'number';
      amount.inputMode = 'numeric';
      amount.min = '0';
      amount.step = '1';
      amount.placeholder = '金額';
      amount.value = it.amount;
      amount.oninput = () => { it.amount = amount.value; changed(); };
      const amountLabel = document.createElement('label');
      amountLabel.className = 'fc-amount';
      amountLabel.append('月額（円）', amount);

      li.append(name, del, amountLabel);
      ul.appendChild(li);
    });
  }

  $('addSub').addEventListener('click', () => {
    state.subscriptions.push({ id: Date.now().toString(36), name: '', amount: '' });
    save();
    renderSubscriptions();
    render();
  });

  $('addInst').addEventListener('click', () => {
    state.installments.push({ id: Date.now().toString(36), month: instMonth, name: '', times: 3, amount: '' });
    save();
    renderInstallments();
    render();
  });

  $('addFixed').addEventListener('click', () => {
    state.fixedCosts.push({ id: Date.now().toString(36), name: '', day: 31, amount: '', paid: [], credit: false, account: 'mufg' });
    save();
    renderFixedCosts();
    render();
  });

  // ローカルで直接開いた場合（未デプロイ）はプレースホルダーを置き換える
  const ver = $('versionInfo');
  if (ver.textContent.includes('__VERSION__')) ver.textContent = 'ローカル（未デプロイ）';

  // 日付が変わったら（開いたままでも）表示を今日基準に更新する。月が変わると表示する3ヶ月も進む
  let shownDay = dateStr(today());
  const refreshIfDayChanged = () => {
    if (dateStr(today()) === shownDay) return;
    shownDay = dateStr(today());
    viewMonth = 0;
    renderLabels();
    renderFixedCosts();
    render();
  };
  setInterval(refreshIfDayChanged, 60 * 1000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshIfDayChanged(); });
  window.addEventListener('pageshow', refreshIfDayChanged);

  // 入力内容がブラウザに消されにくいよう、永続保存をお願いする
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  // データベース同期（sync.js）から使う
  window.moneyApp = {
    getData: () => JSON.parse(JSON.stringify(state)),
    // データベースのデータで置き換える（置き換えたことは同期に通知しない）
    applyData(data) {
      const next = normalize(data);
      // 財務諸表の記録は、この端末にしかない月も残す
      const mine = state.statements;
      next.statements.history = { ...mine.history, ...next.statements.history };
      const c = next.statements.current;
      if (mine.current && (!c || c.key < mine.current.key
        || (c.key === mine.current.key && mine.current.startDate < c.startDate))) {
        next.statements.current = mine.current;
      }
      for (const key of Object.keys(state)) delete state[key];
      Object.assign(state, next);
      saveLocal();
      fillInputs();
      renderLabels();
      renderFixedCosts();
      renderInstallments();
      renderSubscriptions();
      renderWishes();
      render();
    },
    onChange: (fn) => changeListeners.push(fn),
  };

  // 入力項目はタイルで並べ、押したときだけ下から開くシートで編集する
  const TILE_ICONS = {
    balanceSum: '<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10h18M16 14.5h2"/>',
    salarySum: '<path d="M12 3v18M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 2.6 4.5 3 4.5 1.3 4.5 3-2 3-4.5 3-4.5-1.3-4.5-3"/>',
    cardSum: '<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 9.5h19M6 15h4"/>',
    subSum: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v4h-4"/>',
    fixedSum: '<path d="M4 20V10l8-6 8 6v10zM9.5 20v-6h5v6"/>',
  };
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  document.body.appendChild(backdrop);
  const accs = [...document.querySelectorAll('.acc-group > details.acc')];
  // 支払いの項目はフォルダにまとめ、押したときだけツリーで開く
  // 高さは実際の中身の高さ(px)との間で動かす（Safari でも閉じたあと元の大きさに戻るように）
  const setPayFolder = (open) => {
    const folder = $('payFolder');
    const body = folder.querySelector('.collapse');
    if (folder.classList.contains('open') === open) return;
    body.style.height = `${open ? 0 : body.scrollHeight}px`;
    body.getBoundingClientRect(); // 開始の高さを確定させる
    folder.classList.toggle('open', open);
    body.style.height = `${open ? body.scrollHeight : 0}px`;
    $('payFolderHead').setAttribute('aria-expanded', open);
  };
  $('payFolder').querySelector('.collapse').addEventListener('transitionend', (e) => {
    if (e.target !== e.currentTarget || e.propertyName !== 'height') return;
    // 開き終わったら中身に合わせて伸び縮みできるようにする
    if ($('payFolder').classList.contains('open')) e.currentTarget.style.height = 'auto';
  });
  $('payFolderHead').addEventListener('click', () => setPayFolder(!$('payFolder').classList.contains('open')));
  const closeSheets = () => {
    accs.forEach((d) => { d.open = false; });
    $('instSheet').hidden = true;
    document.body.classList.toggle('sheet-open', false);
  };
  // 分割払いの記録のポップアップ（カレンダーのマークから開く）
  $('instMark').addEventListener('click', () => {
    renderInstallments();
    $('instSheet').hidden = false;
    document.body.classList.add('sheet-open');
  });
  $('instClose').addEventListener('click', closeSheets);
  for (const d of accs) {
    const summary = d.querySelector('summary');
    const sumVal = summary.querySelector('.sum-val');
    const icon = document.createElement('span');
    icon.className = 'tile-icon';
    icon.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${TILE_ICONS[sumVal.id] || ''}</svg>`;
    summary.prepend(icon);
    // シートは body 直下に置く（裏返すカードの中だと画面に固定できないため）
    const sheet = document.createElement('div');
    sheet.className = `sheet ${[...d.classList].find((c) => c.startsWith('kind-')) || ''}`;
    const head = document.createElement('div');
    head.className = 'sheet-head';
    const title = summary.querySelector('h2').cloneNode(true);
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'sheet-close';
    close.setAttribute('aria-label', '閉じる');
    close.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    close.onclick = () => { d.open = false; };
    head.append(title, close);
    sheet.appendChild(head);
    while (summary.nextSibling) sheet.appendChild(summary.nextSibling);
    document.body.appendChild(sheet);
    d.addEventListener('toggle', () => {
      if (d.open) accs.forEach((o) => { if (o !== d) o.open = false; });
      sheet.classList.toggle('show', d.open);
      const any = accs.some((o) => o.open);
      document.body.classList.toggle('sheet-open', any);
    });
  }
  backdrop.addEventListener('click', closeSheets);

  // 本当の貯金のカードを裏返すと入力の3つが見える
  const flipInner = document.querySelector('.flip-inner');
  const flipBackFace = document.querySelector('.flip-back');
  // カードの高さは見えている面の高さにする（支払いを閉じたり表に戻したりすると元の高さに戻る）
  const fitFlip = () => {
    // 表は、支払いを閉じた状態の裏と同じ高さにそろえる（裏返しても大きさが変わらない）
    const payBody = $('payFolder').querySelector('.collapse');
    $('flipFront').style.minHeight = `${flipBackFace.offsetHeight - payBody.offsetHeight}px`;
    const face = $('flip').classList.contains('flipped') ? flipBackFace : $('flipFront');
    flipInner.style.height = `${face.offsetHeight}px`;
  };
  const flip = (on) => {
    $('flip').classList.toggle('flipped', on);
    $('flipFront').setAttribute('aria-hidden', on);
    fitFlip();
  };
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(fitFlip);
    ro.observe($('flipFront'));
    ro.observe(flipBackFace);
  }
  window.addEventListener('resize', fitFlip);
  fitFlip();
  // 最初の表示では高さを動かさない
  requestAnimationFrame(() => requestAnimationFrame(() => $('flip').classList.add('ready')));
  $('flipFront').addEventListener('click', () => flip(true));
  $('flipFront').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(true); } });
  $('flipBack').addEventListener('click', () => {
    // 表に戻すときは支払いのツリーも閉じて、カードの大きさを元に戻す
    setPayFolder(false);
    flip(false);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheets(); });

  // 金額の入力: 入力欄の代わりに「196,099 円」の表示を出し、押すと下から自作のテンキーが開く
  // 元の入力欄は隠して値の置き場に使う（決定したら input イベントを送るので、今までの処理はそのまま動く）
  const valueProp = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  const pad$ = document.createElement('div');
  pad$.className = 'keypad-wrap';
  pad$.hidden = true;
  pad$.innerHTML = `<div class="keypad-backdrop"></div>
    <div class="keypad" role="dialog" aria-label="金額の入力">
      <div class="sheet-head"><h2 class="keypad-title"></h2><button type="button" class="sheet-close" data-k="cancel" aria-label="閉じる"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
      <div class="keypad-display"><span class="keypad-yen">¥</span><span class="keypad-num"></span></div>
      <div class="keypad-keys">
        ${['1', '2', '3', '4', '5', '6', '7', '8', '9', '00', '0'].map((k) => `<button type="button" data-k="${k}">${k}</button>`).join('')}
        <button type="button" data-k="back" aria-label="1文字消す"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5h11v14H9l-6-7z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/></svg></button>
      </div>
      <div class="keypad-actions">
        <button type="button" data-k="clear" class="keypad-clear">クリア</button>
        <button type="button" data-k="ok" class="keypad-ok">決定</button>
      </div>
    </div>`;
  document.body.appendChild(pad$);
  let padTarget = null;
  let padValue = '';
  let padFresh = true; // 開いて最初に押した数字は、前の値を置き換える
  const padShow = () => {
    const el = pad$.querySelector('.keypad-num');
    el.textContent = padValue === '' ? '0' : comma(Number(padValue));
    el.classList.toggle('empty', padValue === '');
  };
  const closePad = () => {
    pad$.hidden = true;
    padTarget = null;
  };
  const openPad = (input) => {
    padTarget = input;
    padValue = input.value === '' ? '' : String(Math.abs(num(input.value)));
    padFresh = true;
    // 見出し: ラベルの文字（固定費などは項目名も）
    const label = input.closest('label');
    const copy = label?.cloneNode(true);
    copy?.querySelectorAll('.amount-field').forEach((x) => x.remove());
    let title = copy ? copy.textContent.trim() : '金額';
    const item = input.closest('.fixed')?.querySelector('input[type="text"]')?.value.trim();
    if (item) title = `${item} ${title}`;
    pad$.querySelector('.keypad-title').textContent = title;
    const kind = input.closest('[class*="kind-"]');
    pad$.querySelector('.keypad').className = `keypad ${kind ? [...kind.classList].find((c) => c.startsWith('kind-')) : 'kind-balance'}`;
    padShow();
    pad$.hidden = false;
  };
  const padKey = (k) => {
    if (k === 'cancel') return closePad();
    if (k === 'ok') {
      const input = padTarget;
      closePad();
      if (input && input.value !== padValue) {
        input.value = padValue;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    if (k === 'clear') padValue = '';
    else if (k === 'back') padValue = padValue.slice(0, -1);
    else padValue = ((padFresh ? '' : padValue) + k).replace(/^0+(?=\d)/, '').slice(0, 10);
    padFresh = false;
    padShow();
  };
  pad$.addEventListener('click', (e) => {
    if (e.target.classList.contains('keypad-backdrop')) return closePad();
    const b = e.target.closest('[data-k]');
    if (b) padKey(b.dataset.k);
  });
  // パソコンではキーボードでも打てる
  document.addEventListener('keydown', (e) => {
    if (pad$.hidden) return;
    const map = { Backspace: 'back', Enter: 'ok', Escape: 'cancel', Delete: 'clear' };
    const k = /^[0-9]$/.test(e.key) ? e.key : map[e.key];
    if (!k) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    padKey(k);
  }, true);

  const enhanceAmount = (input) => {
    if (input.dataset.pad) return;
    input.dataset.pad = '1';
    const field = document.createElement('button');
    field.type = 'button';
    field.className = 'amount-field';
    const show = () => {
      const v = valueProp.get.call(input);
      field.classList.toggle('empty', v === '');
      field.classList.toggle('neg', v !== '' && num(v) < 0);
      field.innerHTML = '';
      const n = document.createElement('span');
      n.className = 'amount-num';
      n.textContent = v === '' ? (input.placeholder || '未入力') : comma(num(v));
      field.appendChild(n);
      if (v !== '') {
        const yen = document.createElement('span');
        yen.className = 'amount-yen';
        yen.textContent = '円';
        field.appendChild(yen);
      }
    };
    // プログラムから値を入れたときも表示を合わせる
    Object.defineProperty(input, 'value', {
      configurable: true,
      get() { return valueProp.get.call(this); },
      set(v) { valueProp.set.call(this, v); show(); },
    });
    field.addEventListener('click', (e) => {
      e.preventDefault();
      openPad(input);
    });
    input.hidden = true;
    input.tabIndex = -1;
    input.before(field);
    show();
  };
  const enhanceAll = (root) => {
    if (root.matches?.('input[type="number"]')) enhanceAmount(root);
    root.querySelectorAll?.('input[type="number"]').forEach(enhanceAmount);
  };
  new MutationObserver((list) => {
    for (const m of list) m.addedNodes.forEach(enhanceAll);
  }).observe(document.body, { childList: true, subtree: true });
  enhanceAll(document.body);

  renderLabels();
  renderFixedCosts();
  renderInstallments();
  renderSubscriptions();
  renderWishes();
  render();
})();
