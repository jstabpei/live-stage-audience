/*
 * deck-runtime.js — live-stage のデッキに読み込ませるランタイム。デッキの末尾で <script src="../deck-runtime.js"></script>。
 *
 * デッキの書き方:
 *   <section class="slide" data-title="課題">…</section>   1280×720 のキャンバスに1枚ずつ
 *   data-step="1"            送るごとに1つずつ出る要素（数字の順。無ければ書いた順）
 *   <div data-poll="ai-tools" data-view="bars">  投票の結果。deck.json の設問の id。ランタイムが棒グラフを描く
 *   <iframe data-src="…">    埋め込み。表示の前後1枚だけ読み込み、2枚離れたら外す。参加者のスマホでは読み込まない
 *   <aside class="notes">    発表者メモ（操作画面にだけ出る。公開するときは消す）
 *
 * 開き方（URL の ?embed=）:
 *   なし      単独で開く。キー操作（→ ← スペース Home End）とURLの#番号で動く。印刷でPDFにできる
 *   stage     ステージのiframe。キーは親へ渡し、親からの goto で動く
 *   thumb     操作画面の小窓。親からの goto で動くだけ
 *   audience  参加者のスマホ。親からの goto で動き、埋め込みは読み込まない
 * 親とのやりとりは postMessage だけ。受けるのは ?parent= のオリジンの、親のウィンドウからのものだけ。
 *   親→デッキ: live-stage:goto {index, step}、live-stage:polls {polls: [{id, question, options, status, counts, total}]}
 *   デッキ→親: live-stage:ready {slides}、live-stage:key {key}
 */
(() => {
  'use strict';
  const W = 1280;
  const H = 720;
  const params = new URLSearchParams(location.search);
  const embed = ['stage', 'thumb', 'audience'].includes(params.get('embed')) ? params.get('embed') : null;
  const parentOrigin = params.get('parent') || '';
  const inFrame = window.parent !== window;
  const controlled = Boolean(embed && inFrame);

  const style = document.createElement('style');
  style.textContent = `
    html, body { margin: 0; height: 100%; background: var(--deck-bg, #FFFFFF); overflow: hidden; }
    .ls-canvas { position: absolute; left: 50%; top: 50%; width: ${W}px; height: ${H}px; transform-origin: 0 0; }
    .ls-canvas > section.slide { position: absolute; inset: 0; box-sizing: border-box; visibility: hidden; opacity: 0;
      transition: opacity 280ms cubic-bezier(.2,.7,.2,1), visibility 0s linear 280ms; }
    .ls-canvas > section.slide.is-active { visibility: visible; opacity: 1; transition: opacity 280ms cubic-bezier(.2,.7,.2,1); }
    [data-step] { opacity: 0; transform: translateY(14px); transition: opacity 320ms ease, transform 320ms cubic-bezier(.2,.7,.2,1); }
    [data-step].is-shown { opacity: 1; transform: none; }
    aside.notes { display: none !important; }
    .ls-embed-placeholder { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%;
      background: repeating-linear-gradient(135deg, #F5F8F9 0 12px, #EDF2F4 12px 24px); color: #1A3039;
      font: 600 28px/1.4 "Noto Sans JP", "Hiragino Sans", sans-serif; letter-spacing: .04em; }
    .ls-poll { --ls-fill: #1A3039; --ls-lead: #FBD31C; --ls-track: #EDF2F4; --ls-text: #1A3039; --ls-dim: #4F636B;
      display: flex; flex-direction: column; justify-content: center; gap: 18px; height: 100%; padding: 28px 36px; box-sizing: border-box;
      color: var(--ls-text); font-family: inherit; }
    .ls-poll-head { display: flex; justify-content: space-between; align-items: baseline; font-weight: 700; font-size: 22px; color: var(--ls-dim); }
    .ls-poll-status { font-size: 16px; letter-spacing: .14em; font-weight: 800; padding: 6px 10px 5px; border: 2px solid currentColor; }
    .ls-poll[data-status="open"] .ls-poll-status { background: var(--ls-lead); border-color: var(--ls-lead); color: var(--ls-text); }
    .ls-poll-total b { font-size: 40px; color: var(--ls-text); font-variant-numeric: tabular-nums; margin-right: 4px; }
    .ls-poll-row { display: grid; grid-template-columns: minmax(120px, 28%) 1fr 116px; gap: 18px; align-items: center; }
    .ls-poll-label { font-weight: 700; font-size: 26px; line-height: 1.3; }
    .ls-poll-track { position: relative; height: 44px; background: var(--ls-track); overflow: hidden; }
    .ls-poll-fill { position: absolute; inset: 0; background: var(--ls-fill); transform-origin: left; transform: scaleX(0);
      transition: transform 700ms cubic-bezier(.16,1,.3,1), background 300ms; }
    .ls-poll-row.is-lead .ls-poll-fill { background: var(--ls-lead); }
    .ls-poll-count { text-align: right; font-weight: 800; font-size: 34px; font-variant-numeric: tabular-nums; line-height: 1; }
    .ls-poll-count small { display: block; margin-top: 4px; font-size: 16px; font-weight: 600; color: var(--ls-dim); }
    .ls-poll-idle { display: flex; align-items: center; justify-content: center; height: 100%; font-size: 26px; font-weight: 600; color: var(--ls-dim); }
    @media (prefers-reduced-motion: reduce) {
      .ls-canvas > section.slide, [data-step], .ls-poll-fill { transition: none !important; }
      [data-step] { transform: none !important; }
    }
    @media print {
      @page { size: ${W}px ${H}px; margin: 0; }
      html, body { overflow: visible; height: auto; background: none; }
      .ls-canvas { position: static; transform: none !important; height: auto; }
      .ls-canvas > section.slide { position: relative; visibility: visible; opacity: 1; width: ${W}px; height: ${H}px;
        page-break-after: always; break-after: page; }
      [data-step] { opacity: 1; transform: none; }
    }`;
  document.head.appendChild(style);

  // 参加者のスマホ（iPhone には Noto Sans JP が無い）では Google Fonts から読み込む。
  // ステージでは読み込まない（Mac に入っているものを使い、会場の回線待ちで止まらないように）
  if (embed === 'audience') {
    const font = document.createElement('link');
    font.rel = 'stylesheet';
    font.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;500;700;800;900&display=swap';
    document.head.appendChild(font);
  }

  const slides = Array.from(document.querySelectorAll('section.slide'));
  const canvas = document.createElement('div');
  canvas.className = 'ls-canvas';
  if (slides.length) slides[0].before(canvas);
  slides.forEach((s, i) => {
    canvas.appendChild(s);
    if (!s.id) s.id = `s${i + 1}`;
  });

  // 段階表示: data-step の数字の順。数字でなければ書いた順
  const stepGroups = slides.map((s) => {
    const els = Array.from(s.querySelectorAll('[data-step]'));
    let auto = 0;
    const withOrder = els.map((el) => {
      const n = Number(el.getAttribute('data-step'));
      auto = Number.isInteger(n) && n > 0 ? Math.max(auto, n) : auto + 1;
      return { el, order: Number.isInteger(n) && n > 0 ? n : auto };
    });
    return withOrder;
  });
  const stepsOf = (i) => stepGroups[i].reduce((m, x) => Math.max(m, x.order), 0);
  const notesOf = (s) => {
    const n = s.querySelector('aside.notes');
    return n ? n.textContent.trim() : '';
  };
  const titleOf = (s, i) => s.getAttribute('data-title') || (s.querySelector('h1,h2,h3') || {}).textContent || `スライド ${i + 1}`;

  let index = 0;
  let step = 0;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function placeEmbeds() {
    slides.forEach((s, i) => {
      s.querySelectorAll('iframe[data-src]').forEach((f) => {
        if (embed === 'audience' || embed === 'thumb') {
          if (!f.dataset.lsPlaceholder) {
            f.dataset.lsPlaceholder = '1';
            const ph = document.createElement('div');
            ph.className = 'ls-embed-placeholder';
            ph.style.cssText = f.style.cssText;
            ph.textContent = embed === 'audience' ? 'スクリーンで表示中' : '埋め込み';
            f.replaceWith(ph);
          }
          return;
        }
        const near = Math.abs(i - index) <= 1;
        if (near && !f.getAttribute('src')) f.setAttribute('src', f.dataset.src);
        if (!near && f.getAttribute('src')) f.removeAttribute('src');
      });
    });
  }

  function render() {
    slides.forEach((s, i) => {
      const active = i === index;
      s.classList.toggle('is-active', active);
      s.setAttribute('aria-hidden', active ? 'false' : 'true');
      stepGroups[i].forEach(({ el, order }) => el.classList.toggle('is-shown', i < index || (active && order <= step)));
    });
    placeEmbeds();
    if (!controlled) history.replaceState(null, '', `#${index + 1}${step ? `.${step}` : ''}`);
  }

  function goto(i, st) {
    if (!slides.length) return;
    index = clamp(Number(i) || 0, 0, slides.length - 1);
    step = clamp(Number(st) || 0, 0, stepsOf(index));
    render();
  }
  function next() {
    if (step < stepsOf(index)) goto(index, step + 1);
    else if (index < slides.length - 1) goto(index + 1, 0);
  }
  function prev() {
    if (step > 0) goto(index, step - 1);
    else if (index > 0) goto(index - 1, stepsOf(index - 1));
  }

  // ---- 投票の結果（data-poll）を棒グラフで描く ----
  const pollEls = Array.from(document.querySelectorAll('[data-poll]'));
  const pollBuilt = new Map(); // id -> { root, rows, key }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function buildPoll(host, poll) {
    const root = el('div', 'ls-poll');
    const head = el('div', 'ls-poll-head');
    const status = el('span', 'ls-poll-status');
    const total = el('span', 'ls-poll-total');
    head.append(status, total);
    root.append(head);
    const rows = poll.options.map((text) => {
      const row = el('div', 'ls-poll-row');
      const track = el('span', 'ls-poll-track');
      const fill = el('span', 'ls-poll-fill');
      track.append(fill);
      const count = el('span', 'ls-poll-count');
      row.append(el('span', 'ls-poll-label', text), track, count);
      root.append(row);
      return { row, fill, count };
    });
    host.replaceChildren(root);
    return { root, rows, status, total, key: JSON.stringify(poll.options) };
  }

  function renderPolls(polls) {
    const byId = new Map((Array.isArray(polls) ? polls : []).map((p) => [p.id, p]));
    for (const host of pollEls) {
      const id = host.getAttribute('data-poll');
      const poll = byId.get(id);
      if (!poll || poll.status === 'idle' || !Array.isArray(poll.options)) {
        if (pollBuilt.has(id) || !host.dataset.lsIdle) {
          host.replaceChildren(el('div', 'ls-poll-idle', '投票はまだ始まっていません'));
          host.dataset.lsIdle = '1';
          pollBuilt.delete(id);
        }
        continue;
      }
      let b = pollBuilt.get(id);
      if (!b || b.key !== JSON.stringify(poll.options)) {
        b = buildPoll(host, poll);
        pollBuilt.set(id, b);
        delete host.dataset.lsIdle;
      }
      const counts = poll.options.map((_, i) => Number(poll.counts && poll.counts[i]) || 0);
      const max = Math.max(0, ...counts);
      const sum = counts.reduce((a, c) => a + c, 0);
      b.root.dataset.status = poll.status;
      b.status.textContent = poll.status === 'open' ? '受付中' : '締め切り';
      b.total.replaceChildren(el('b', '', String(Number(poll.total) || 0)), document.createTextNode('人が回答'));
      b.rows.forEach((r, i) => {
        r.fill.style.transform = `scaleX(${max ? counts[i] / max : 0})`;
        r.row.classList.toggle('is-lead', poll.status !== 'open' && max > 0 && counts[i] === max);
        r.count.replaceChildren(document.createTextNode(String(counts[i])), el('small', '', sum ? `${Math.round((counts[i] / sum) * 100)}%` : '0%'));
      });
    }
  }
  if (pollEls.length) renderPolls([]);

  function fit() {
    const scale = Math.min(window.innerWidth / W, window.innerHeight / H) || 1;
    canvas.style.transform = `scale(${scale}) translate(-50%, -50%)`;
  }

  const post = (msg) => {
    if (controlled && parentOrigin) window.parent.postMessage(msg, parentOrigin);
  };

  window.addEventListener('message', (e) => {
    if (!controlled || e.source !== window.parent || e.origin !== parentOrigin) return;
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    if (d.type === 'live-stage:goto') goto(d.index, d.step);
    else if (d.type === 'live-stage:polls') renderPolls(d.polls);
  });

  const KEYS = {
    ArrowRight: 'next', ArrowDown: 'next', PageDown: 'next', ' ': 'next', Enter: 'next',
    ArrowLeft: 'prev', ArrowUp: 'prev', PageUp: 'prev', Home: 'first', End: 'last',
  };
  window.addEventListener('keydown', (e) => {
    const k = KEYS[e.key];
    if (!k || e.metaKey || e.ctrlKey || e.altKey) return;
    if (controlled) {
      if (embed === 'stage') { e.preventDefault(); post({ type: 'live-stage:key', key: k }); }
      return;
    }
    e.preventDefault();
    if (k === 'next') next();
    else if (k === 'prev') prev();
    else if (k === 'first') goto(0, 0);
    else goto(slides.length - 1, 0);
  });

  window.addEventListener('resize', fit);
  fit();

  if (!controlled) {
    const m = /^#(\d+)(?:\.(\d+))?$/.exec(location.hash);
    goto(m ? Number(m[1]) - 1 : 0, m && m[2] ? Number(m[2]) : 0);
  } else {
    goto(0, 0);
    post({
      type: 'live-stage:ready',
      slides: slides.map((s, i) => ({ id: s.id, title: titleOf(s, i).trim(), steps: stepsOf(i), notes: embed === 'stage' ? notesOf(s) : '' })),
    });
  }
  window.liveStageDeck = { goto, next, prev, count: slides.length };
})();
