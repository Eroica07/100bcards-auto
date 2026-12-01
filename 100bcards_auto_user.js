// ==UserScript==
// @name         100 Billion Cards 自动抽卡与领奖助手
// @namespace    https://100bcards.com/
// @version      1.4.0
// @description  手机端 100bcards.com 自动抽卡、翻牌、领等级宝箱与市场奖励
// @match        https://100bcards.com/*
// @match        https://www.100bcards.com/*
// @grant        none
// @run-at       document-end
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = '__100bcards_auto_cfg_v1__';
  const PANEL_ID = 'auto100b-root';

  const DEFAULT_CFG = {
    running: false,
    autoDraw: true,
    autoLevelReward: true,
    autoMarket: true,
    intervalMs: 650,
    collapsed: true,
  };

  function loadConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? { ...DEFAULT_CFG, ...JSON.parse(raw), running: false } : { ...DEFAULT_CFG };
    } catch {
      return { ...DEFAULT_CFG };
    }
  }

  function saveConfig(cfg) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...cfg, running: false }));
    } catch {}
  }

  const state = {
    cfg: loadConfig(),
    timer: null,
    status: '已就绪',
    packsOpened: 0,
    rewardsClaimed: 0,
    lastChestClick: 0,
    lastMarketCheck: 0,
    lastPackClick: 0,
    packAttempt: 0,
    marketScrollStep: 0,
    waitingOnMarket: false,
    busyGesture: false,
  };

  // ==================== DOM & 事件工具 ====================

  const isOwnUi = (el) => !el || Boolean(el.closest && el.closest(`#${PANEL_ID}`));

  function isVisible(el, inView = false) {
    if (!el || !el.isConnected || isOwnUi(el)) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity || '1') < 0.08) {
      return false;
    }
    const r = el.getBoundingClientRect();
    if (r.width <= 4 || r.height <= 4) return false;
    if (inView && (r.right <= 2 || r.left >= innerWidth - 2 || r.bottom <= 2 || r.top >= innerHeight - 2)) {
      return false;
    }
    return true;
  }

  function isDisabled(el) {
    if (!el || el.disabled || (el.getAttribute && el.getAttribute('aria-disabled') === 'true')) return true;
    const s = getComputedStyle(el);
    if (s.pointerEvents === 'none' || parseFloat(s.opacity || '1') < 0.65) return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    return /\b(disabled|cursor-not-allowed|opacity-40|opacity-50)\b/i.test(cls);
  }

  const cleanText = (el) =>
    el ? String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '';

  function hasVisibleText(regex) {
    for (const el of document.querySelectorAll('h1,h2,h3,p,span,div,button')) {
      if (!isVisible(el, true) || el.children.length > 3) continue;
      if (regex.test(cleanText(el))) return true;
    }
    return false;
  }

  function fireTouch(target, type, x, y) {
    if (typeof TouchEvent === 'undefined' || typeof Touch === 'undefined') return;
    try {
      const t = new Touch({
        identifier: 1,
        target,
        clientX: x,
        clientY: y,
        pageX: x + scrollX,
        pageY: y + scrollY,
        screenX: x,
        screenY: y,
        radiusX: 12,
        radiusY: 12,
        force: type === 'touchend' ? 0 : 0.8,
      });
      const list = type === 'touchend' ? [] : [t];
      target.dispatchEvent(
        new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: list, targetTouches: list, changedTouches: [t] })
      );
    } catch {}
  }

  function firePointer(target, type, x, y, buttons) {
    if (typeof PointerEvent === 'undefined') return;
    const isTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: x,
        clientY: y,
        button: 0,
        buttons,
        pointerId: 1,
        pointerType: isTouch ? 'touch' : 'mouse',
        isPrimary: true,
        pressure: buttons > 0 ? 0.5 : 0,
      })
    );
  }

  function fireMouse(target, type, x, y, buttons) {
    target.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, button: 0, buttons })
    );
  }

  function smartClick(el, pt) {
    if (!el || !el.isConnected) return false;
    try {
      const r0 = el.getBoundingClientRect();
      if (r0.top < 0 || r0.bottom > innerHeight) el.scrollIntoView({ block: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = pt ? pt.x : r.left + r.width / 2;
      const y = pt ? pt.y : r.top + r.height / 2;
      firePointer(el, 'pointerdown', x, y, 1);
      fireTouch(el, 'touchstart', x, y);
      fireMouse(el, 'mousedown', x, y, 1);
      firePointer(el, 'pointerup', x, y, 0);
      fireTouch(el, 'touchend', x, y);
      fireMouse(el, 'mouseup', x, y, 0);
      if (typeof el.click === 'function') el.click();
      else fireMouse(el, 'click', x, y, 0);
      return true;
    } catch {
      return false;
    }
  }

  function simulateSwipe(el, yRatio = 0.25) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    const x1 = r.left + r.width * 0.14;
    const x2 = r.left + r.width * 0.88;
    const y = r.top + r.height * yRatio;
    state.busyGesture = true;
    firePointer(el, 'pointerdown', x1, y, 1);
    fireTouch(el, 'touchstart', x1, y);
    fireMouse(el, 'mousedown', x1, y, 1);
    let step = 1;
    const steps = 6;
    const t = setInterval(() => {
      if (step <= steps) {
        const cx = x1 + ((x2 - x1) * step) / steps;
        firePointer(el, 'pointermove', cx, y, 1);
        fireTouch(el, 'touchmove', cx, y);
        fireMouse(el, 'mousemove', cx, y, 1);
        step += 1;
      } else {
        clearInterval(t);
        firePointer(el, 'pointerup', x2, y, 0);
        fireTouch(el, 'touchend', x2, y);
        fireMouse(el, 'mouseup', x2, y, 0);
        state.busyGesture = false;
      }
    }, 30);
    return true;
  }

  function findBtn(regex, opts = {}) {
    const { allowDisabled = false, exclude = null, filter = null, maxLen = 24 } = opts;
    for (const el of document.querySelectorAll('button, [role="button"], a')) {
      if (!isVisible(el, true) || (!allowDisabled && isDisabled(el))) continue;
      const txt = cleanText(el);
      if (!txt || txt.length > maxLen || (exclude && exclude.test(txt))) continue;
      if (regex.test(txt) && (!filter || filter(el, txt))) return el;
    }
    for (const el of document.querySelectorAll('div, span')) {
      if (!isVisible(el, true) || el.children.length > 3 || (!allowDisabled && isDisabled(el))) continue;
      const cur = getComputedStyle(el).cursor;
      if (cur !== 'pointer' && cur !== 'grab') continue;
      const txt = cleanText(el);
      if (!txt || txt.length > maxLen || (exclude && exclude.test(txt))) continue;
      if (regex.test(txt) && (!filter || filter(el, txt))) return el;
    }
    return null;
  }

  function getBottomTab(regex) {
    for (const el of document.querySelectorAll('nav button, nav a, footer button, button, [role="tab"], [role="button"], nav div')) {
      if (!isVisible(el, true)) continue;
      const r = el.getBoundingClientRect();
      if (r.top < innerHeight * 0.72 || r.height > 110) continue;
      const txt = cleanText(el);
      if (txt.length <= 16 && regex.test(txt)) return el;
    }
    return null;
  }

  function getBadgeCount(box) {
    if (!box) return 0;
    for (const ch of box.querySelectorAll('span, div')) {
      if (!isVisible(ch, true)) continue;
      const t = cleanText(ch);
      if (/^[1-9]\d{0,2}$/.test(t)) return parseInt(t, 10);
    }
    const full = cleanText(box);
    const m = full.match(/(?:^|\s)([1-9]\d{0,2})(?:\s|$)/) || full.match(/^([1-9]\d{0,2})[A-Za-z\u4e00-\u9fa5]/);
    return m ? parseInt(m[1], 10) : 0;
  }

  // ==================== 状态检测与核心动作 ====================

  const isOnMarket = () => hasVisibleText(/Shelf resets|货架重置|Golden Legends Pack|黄金名人包|Free at level|级可免费领取/i);

  function isInReveal() {
    if (findBtn(/(next\s*pack|下一包|next\s*card|下一张)/i, { allowDisabled: true, maxLen: 20 })) return true;
    if (findBtn(/^(share|分享)$/i, { allowDisabled: true }) && findBtn(/^(back|返回)$/i, { allowDisabled: true })) return true;
    for (const el of document.querySelectorAll('div, span, p')) {
      if (!isVisible(el, true) || el.children.length > 0) continue;
      if (/^\d+\s*\/\s*\d+$/.test(cleanText(el)) && el.getBoundingClientRect().top < innerHeight * 0.35) return true;
    }
    return false;
  }

  function handlePopups() {
    if (hasVisibleText(/Drop rates|掉率|概率说明/i)) {
      const c = findBtn(/^(close|关闭|×|✕)$/i);
      if (c) {
        smartClick(c);
        state.status = '关闭概率弹窗';
        return true;
      }
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return false;
    }
    const ok = findBtn(/(awesome!?|太棒了!?|太好了!?|太赞了!?|继续|continue|收下|知道了|确定|好的|^ok$)/i, { maxLen: 16 });
    if (ok) {
      smartClick(ok);
      state.status = '关闭升级/提示弹窗';
      return true;
    }
    return false;
  }

  function handleCardReveal() {
    const nextPack = findBtn(/(next\s*pack|下一包)/i, { maxLen: 20 });
    if (nextPack) {
      state.packAttempt = 0;
      smartClick(nextPack);
      state.packsOpened += 1;
      state.status = `已开包 (${state.packsOpened})，准备下一包`;
      return true;
    }
    const nextCard = findBtn(/(next\s*card|下一张)/i, { maxLen: 20 });
    if (nextCard) {
      state.packAttempt = 0;
      smartClick(nextCard);
      state.status = '查看卡包下一张';
      return true;
    }
    if (isInReveal()) {
      state.packAttempt = 0;
      const cx = innerWidth / 2;
      const cy = innerHeight * 0.45;
      const stack = (document.elementsFromPoint ? document.elementsFromPoint(cx, cy) : []).filter(
        (n) => !isOwnUi(n) && n !== document.body && n !== document.documentElement && n.tagName !== 'CANVAS'
      );
      if (stack[0]) {
        smartClick(stack[0], { x: cx, y: cy });
        state.status = '点击翻开卡牌';
        return true;
      }
    }
    return false;
  }

  function handleLevelChest() {
    if (!state.cfg.autoLevelReward || Date.now() - state.lastChestClick < 2500 || isOnMarket() || isInReveal()) return false;
    let lvEl = null;
    for (const el of document.querySelectorAll('span, div, p, strong')) {
      if (!isVisible(el, true) || el.children.length > 2) continue;
      if (el.getBoundingClientRect().top > innerHeight * 0.35) continue;
      if (/^(Lv\.?\s*\d+|\d+\s*级)$/i.test(cleanText(el))) {
        lvEl = el;
        break;
      }
    }
    if (!lvEl) return false;
    let row = lvEl.parentElement;
    for (let d = 0; d < 4 && row; d++) {
      const rr = row.getBoundingClientRect();
      if (rr.width > innerWidth * 0.45 && rr.height < 140) {
        let best = null;
        let bestBadge = 0;
        let bestRight = -1;
        for (const c of row.querySelectorAll('button, [role="button"], div, span')) {
          if (!isVisible(c, true) || isDisabled(c)) continue;
          const r = c.getBoundingClientRect();
          if (r.left <= lvEl.getBoundingClientRect().right + 20 || r.width > 120 || r.height > 120) continue;
          if (/^i$/i.test(cleanText(c))) continue;
          const b = getBadgeCount(c);
          if (b > 0 && (b > bestBadge || r.right > bestRight)) {
            bestBadge = b;
            bestRight = r.right;
            best = c;
          }
        }
        if (best && bestBadge > 0) {
          state.lastChestClick = Date.now();
          state.rewardsClaimed += 1;
          smartClick(best);
          state.status = `领取等级宝箱 (+${bestBadge})`;
          return true;
        }
      }
      row = row.parentElement;
    }
    return false;
  }

  function handleMarket() {
    if (!state.cfg.autoMarket || isInReveal()) return false;
    const marketTab = getBottomTab(/^(?:\d+\s*)?(market|市场)(?:\s*\d+)?$/i);
    const homeTab = getBottomTab(/^(home|主页|首页)$/i);

    if (isOnMarket()) {
      const btn = findBtn(/^(free|免费领取|claim|领取)(\s*\d+)?$/i, {
        exclude: /(claimed|已领取|free at level|级可免费)/i,
        filter: (el) => el.getBoundingClientRect().bottom < innerHeight * 0.88,
      });
      if (btn) {
        smartClick(btn);
        state.rewardsClaimed += 1;
        state.marketScrollStep = 0;
        state.status = `领取市场奖励 (${state.rewardsClaimed})`;
        return true;
      }
      if (state.marketScrollStep < 3) {
        const scroller = findScroller();
        const prev = scroller.scrollTop;
        scroller.scrollTop += Math.floor(innerHeight * 0.45);
        state.marketScrollStep += 1;
        if (scroller.scrollTop > prev + 5) {
          state.status = '扫描市场货架...';
          return true;
        }
      }
      state.marketScrollStep = 0;
      state.lastMarketCheck = Date.now();
      state.waitingOnMarket = false;
      if (homeTab) {
        smartClick(homeTab);
        state.status = '市场领取完毕，返回主页';
        return true;
      }
      return false;
    }

    if (marketTab && !isDisabled(marketTab)) {
      const badge = getBadgeCount(marketTab);
      const due = state.waitingOnMarket && Date.now() - state.lastMarketCheck > 30000;
      if (badge > 0 || due) {
        state.marketScrollStep = 0;
        smartClick(marketTab);
        state.status = badge > 0 ? `前往市场领奖 (${badge})` : '巡检市场奖励';
        return true;
      }
    }
    return false;
  }

  function findScroller() {
    let best = null;
    let maxDiff = 0;
    for (const el of document.querySelectorAll('main, section, div')) {
      if (!isVisible(el, true)) continue;
      const diff = el.scrollHeight - el.clientHeight;
      if (diff > 40 && el.clientHeight > 200 && /(auto|scroll)/.test(getComputedStyle(el).overflowY) && diff > maxDiff) {
        maxDiff = diff;
        best = el;
      }
    }
    return best || document.scrollingElement || document.documentElement;
  }

  function readCountNear(el) {
    let cur = el;
    for (let i = 0; i < 4 && cur && cur !== document.body; i++) {
      const m = cleanText(cur).match(/[×xX]\s*(\d+)/);
      if (m) return parseInt(m[1], 10);
      cur = cur.parentElement;
    }
    return null;
  }

  function findMainPack() {
    const pouch = document.querySelector('button.pouch, .pack-wrap button, .stage button.pouch');
    if (pouch && isVisible(pouch, true) && !isDisabled(pouch)) {
      return { el: pouch, count: readCountNear(pouch) };
    }
    const stageBtn = document.querySelector('.stage button, .pack-wrap [role="button"]');
    if (stageBtn && isVisible(stageBtn, true) && !isDisabled(stageBtn)) {
      const r = stageBtn.getBoundingClientRect();
      if (r.width >= 80 && r.height >= 100) return { el: stageBtn, count: readCountNear(stageBtn) };
    }
    return null;
  }

  function findAltPack(mainEl) {
    const mr = mainEl.getBoundingClientRect();
    for (const el of document.querySelectorAll('button, [role="button"], div')) {
      if (!isVisible(el, true) || isDisabled(el) || el === mainEl || mainEl.contains(el) || el.contains(mainEl)) continue;
      const r = el.getBoundingClientRect();
      if (r.top < mr.bottom - 10 || r.bottom > innerHeight * 0.85) continue;
      if (r.width >= 36 && r.width <= 180 && r.height >= 36 && r.height <= 180 && /[×xX]\s*[1-9]\d*/.test(cleanText(el))) {
        return el;
      }
    }
    return null;
  }

  function handleHomeDraw() {
    if (!state.cfg.autoDraw || isOnMarket() || isInReveal()) return false;
    const homeTab = getBottomTab(/^(home|主页|首页)$/i);
    if (hasVisibleText(/^(All|全部)$/) && hasVisibleText(/^(Favorites|收藏)$/) && homeTab) {
      smartClick(homeTab);
      state.status = '切换回主页';
      return true;
    }
    if (Date.now() - state.lastPackClick < Math.max(550, state.cfg.intervalMs)) return false;

    const pack = findMainPack();
    if (!pack) {
      state.waitingOnMarket = true;
      state.status = '未检测到卡包，等待刷新...';
      return false;
    }
    if (pack.count === 0) {
      const alt = findAltPack(pack.el);
      if (alt) {
        smartClick(alt);
        state.status = '切换其他卡包';
        return true;
      }
      state.waitingOnMarket = true;
      state.status = '卡包已用完，等待市场刷新...';
      return false;
    }

    state.waitingOnMarket = false;
    state.lastPackClick = Date.now();
    state.packAttempt += 1;
    const r = pack.el.getBoundingClientRect();
    const tip = pack.count !== null ? `×${pack.count}` : '';
    const mode = state.packAttempt % 3;
    if (mode === 1) {
      smartClick(pack.el, { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 });
      state.status = `点击开包 ${tip}`;
    } else if (mode === 2) {
      simulateSwipe(pack.el, 0.22);
      state.status = `滑动撕包(顶) ${tip}`;
    } else {
      simulateSwipe(pack.el, 0.48);
      state.status = `滑动撕包(中) ${tip}`;
    }
    return true;
  }

  function buildDebug() {
    const pack = findMainPack();
    const p = pack ? `${pack.el.tagName}.${pack.el.className} count=${pack.count}` : 'null';
    return `VP=${innerWidth}x${innerHeight} market=${isOnMarket()} reveal=${isInReveal()} PACK=${p} status=${state.status}`;
  }

  // ==================== 主循环 ====================

  function tick() {
    if (!state.cfg.running) return;
    if (!state.busyGesture) {
      try {
        const acted = handlePopups() || handleCardReveal() || handleLevelChest() || handleMarket() || handleHomeDraw();
        if (!acted && !state.waitingOnMarket) state.status = '运行中 · 检测界面...';
      } catch (e) {
        state.status = `异常: ${e && e.message ? e.message : '未知'}`;
      }
    }
    updateUi();
    state.timer = setTimeout(tick, state.cfg.intervalMs);
  }

  function toggleRun() {
    if (state.cfg.running) {
      state.cfg.running = false;
      state.busyGesture = false;
      if (state.timer) clearTimeout(state.timer);
      state.timer = null;
      state.status = '已暂停';
      updateUi();
    } else {
      state.cfg.running = true;
      state.packAttempt = 0;
      state.status = '启动中...';
      updateUi();
      tick();
    }
  }

  // ==================== 自恢复悬浮控制面板 ====================

  let ui = {};

  function ensureUi() {
    const existing = document.getElementById(PANEL_ID);
    if (existing && existing.isConnected) return;
    const host = document.body || document.documentElement;
    if (!host) return;

    const root = document.createElement('div');
    root.id = PANEL_ID;
    root.style.cssText =
      'position:fixed !important;top:12px !important;right:10px !important;z-index:2147483647 !important;' +
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:13px;color:#f8fafc;' +
      'user-select:none;-webkit-user-select:none;touch-action:none;display:block !important;visibility:visible !important;opacity:1 !important;';

    root.innerHTML = `
      <div id="a100-pill" style="display:flex;align-items:center;gap:6px;background:rgba(15,23,42,0.92);border:1.5px solid #fbbf24;border-radius:999px;padding:7px 12px;box-shadow:0 6px 20px rgba(0,0,0,0.4);cursor:pointer;">
        <span id="a100-dot" style="width:8px;height:8px;border-radius:50%;background:#94a3b8;display:inline-block;"></span>
        <span id="a100-ptxt" style="font-weight:700;">抽卡助手</span>
      </div>
      <div id="a100-card" style="display:none;margin-top:8px;width:236px;background:rgba(15,23,42,0.96);border:1px solid rgba(148,163,184,0.4);border-radius:14px;padding:12px;box-shadow:0 10px 30px rgba(0,0,0,0.5);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <b style="color:#fbbf24;">100B 抽卡助手 v1.4</b>
          <button id="a100-x" type="button" style="background:none;border:none;color:#94a3b8;font-size:16px;padding:2px 6px;">✕</button>
        </div>
        <div id="a100-st" style="font-size:12px;color:#cbd5e1;background:#1e293b;border-radius:8px;padding:6px 8px;margin-bottom:8px;word-break:break-all;">已就绪</div>
        <div style="display:flex;justify-content:space-between;font-size:11px;color:#94a3b8;margin-bottom:10px;">
          <span>已开包: <b id="a100-pk" style="color:#fff;">0</b></span>
          <span>已领奖: <b id="a100-rw" style="color:#fff;">0</b></span>
        </div>
        <button id="a100-go" type="button" style="width:100%;padding:9px 0;border:none;border-radius:10px;font-weight:700;font-size:14px;margin-bottom:10px;background:#f59e0b;color:#0f172a;">开始自动运行</button>
        <label style="display:flex;justify-content:space-between;padding:4px 0;"><span>自动抽卡与翻牌</span><input id="a100-d" type="checkbox"/></label>
        <label style="display:flex;justify-content:space-between;padding:4px 0;"><span>自动领等级宝箱</span><input id="a100-l" type="checkbox"/></label>
        <label style="display:flex;justify-content:space-between;padding:4px 0;"><span>自动领市场奖励</span><input id="a100-m" type="checkbox"/></label>
        <div style="display:flex;justify-content:space-between;align-items:center;padding-top:6px;margin-top:4px;border-top:1px solid rgba(148,163,184,0.2);">
          <span>操作节奏</span>
          <select id="a100-sp" style="background:#1e293b;color:#fff;border:1px solid #475569;border-radius:6px;padding:3px 6px;font-size:12px;">
            <option value="450">较快 (0.45s)</option>
            <option value="650">正常 (0.65s)</option>
            <option value="1000">稳健 (1.0s)</option>
          </select>
        </div>
        <button id="a100-dbg" type="button" style="width:100%;margin-top:8px;padding:6px 0;border:1px solid #475569;border-radius:8px;background:#1e293b;color:#cbd5e1;font-size:12px;">复制页面诊断信息</button>
      </div>`;

    host.appendChild(root);

    ui = {
      root,
      pill: root.querySelector('#a100-pill'),
      dot: root.querySelector('#a100-dot'),
      ptxt: root.querySelector('#a100-ptxt'),
      card: root.querySelector('#a100-card'),
      st: root.querySelector('#a100-st'),
      pk: root.querySelector('#a100-pk'),
      rw: root.querySelector('#a100-rw'),
      go: root.querySelector('#a100-go'),
      d: root.querySelector('#a100-d'),
      l: root.querySelector('#a100-l'),
      m: root.querySelector('#a100-m'),
      sp: root.querySelector('#a100-sp'),
    };

    ui.pill.addEventListener('click', () => {
      state.cfg.collapsed = !state.cfg.collapsed;
      saveConfig(state.cfg);
      updateUi();
    });
    root.querySelector('#a100-x').addEventListener('click', () => {
      state.cfg.collapsed = true;
      saveConfig(state.cfg);
      updateUi();
    });
    ui.go.addEventListener('click', toggleRun);
    ui.d.addEventListener('change', () => { state.cfg.autoDraw = ui.d.checked; saveConfig(state.cfg); });
    ui.l.addEventListener('change', () => { state.cfg.autoLevelReward = ui.l.checked; saveConfig(state.cfg); });
    ui.m.addEventListener('change', () => { state.cfg.autoMarket = ui.m.checked; saveConfig(state.cfg); });
    ui.sp.addEventListener('change', () => { state.cfg.intervalMs = parseInt(ui.sp.value, 10) || 650; saveConfig(state.cfg); });
    root.querySelector('#a100-dbg').addEventListener('click', async () => {
      const info = buildDebug();
      try {
        await navigator.clipboard.writeText(info);
        state.status = '诊断信息已复制';
      } catch {
        window.prompt('复制诊断信息：', info);
      }
      updateUi();
    });

    updateUi();
  }

  function updateUi() {
    if (!ui.root || !ui.root.isConnected) return;
    ui.card.style.display = state.cfg.collapsed ? 'none' : 'block';
    ui.dot.style.background = state.cfg.running ? '#22c55e' : '#94a3b8';
    ui.ptxt.textContent = state.cfg.running ? '运行中' : '抽卡助手';
    ui.st.textContent = state.status;
    ui.pk.textContent = String(state.packsOpened);
    ui.rw.textContent = String(state.rewardsClaimed);
    ui.go.textContent = state.cfg.running ? '暂停运行' : '开始自动运行';
    ui.go.style.background = state.cfg.running ? '#ef4444' : '#f59e0b';
    ui.go.style.color = state.cfg.running ? '#ffffff' : '#0f172a';
    ui.d.checked = state.cfg.autoDraw;
    ui.l.checked = state.cfg.autoLevelReward;
    ui.m.checked = state.cfg.autoMarket;
    ui.sp.value = String(state.cfg.intervalMs);
  }

  // 立即挂载 + 页面加载/重绘自恢复守护
  ensureUi();
  document.addEventListener('DOMContentLoaded', ensureUi);
  window.addEventListener('load', ensureUi);
  setInterval(ensureUi, 1500);
})();
