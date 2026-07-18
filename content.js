// content.js — 由 popup 通过 chrome.scripting.executeScript 动态注入。
// 职责：扫描页面可填充字段、把值注入到指定/聚焦输入框、绿色高亮反馈、追踪最近聚焦的输入框。
// 该脚本常驻当前页面（注入一次后不会重复注册监听器），从而支持「先聚焦、再开弹窗插入」的手动流程。

(function () {
  if (window.__offerAcceleratorInjected) return;
  window.__offerAcceleratorInjected = true;

  // 注入高亮动画样式
  const style = document.createElement('style');
  style.textContent =
    '@keyframes offerGreenFlash{' +
    '0%{box-shadow:0 0 0 2px rgba(34,197,94,.9);background-color:rgba(34,197,94,.28);}' +
    '100%{box-shadow:0 0 0 10px rgba(34,197,94,0);background-color:transparent;}' +
    '}' +
    '.offer-green-flash{animation:offerGreenFlash 1s ease-out;outline:none;}';
  document.documentElement.appendChild(style);

  // 追踪最近聚焦的可填充元素（即使弹窗打开导致页面 blur，本监听器已存活）
  let lastFocused = null;
  document.addEventListener(
    'focusin',
    function (e) {
      if (isFillable(e.target)) lastFocused = e.target;
    },
    true
  );

  function isFillable(el) {
    if (!el) return false;
    const t = el.tagName;
    if (t === 'INPUT') {
      const ty = (el.type || '').toLowerCase();
      return !['hidden', 'submit', 'button', 'checkbox', 'radio', 'file', 'image', 'reset'].includes(ty);
    }
    if (t === 'TEXTAREA') return true;
    if (t === 'SELECT') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  // 获取字段的人可读标签（兼容 label[for] / 包裹 label / aria-label / placeholder / 相邻文本）
  function getLabel(el, index) {
    let label = '';
    if (el.id) {
      try {
        const l = document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]');
        if (l) label = l.textContent;
      } catch (e) {
        /* ignore */
      }
    }
    if (!label) {
      const wrap = el.closest && el.closest('label');
      if (wrap) label = wrap.textContent;
    }
    if (!label) label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.getAttribute('title') || '';
    if (!label) {
      const prev = el.previousElementSibling;
      if (prev && !isFillable(prev)) label = prev.textContent;
    }
    if (!label) label = '(字段' + (index + 1) + ')';
    // 去掉标签内部可能混入的输入框文本
    label = label.replace(/\s+/g, ' ').trim();
    return label;
  }

  function collectElements() {
    const els = [];
    document.querySelectorAll('input, textarea, select').forEach(function (el) {
      if (isFillable(el)) els.push(el);
    });
    return els;
  }

  function collectFields() {
    return collectElements().map(function (el, i) {
      return { index: i, label: getLabel(el, i), tag: el.tagName, type: el.type || '' };
    });
  }

  // 兼容 React 等受控组件：使用原生 setter 再派发 input/change 事件
  function setNativeValue(element, value) {
    if (element.tagName === 'SELECT') {
      element.value = value;
      element.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    if (element.isContentEditable) {
      element.textContent = value;
      element.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const proto = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function highlight(el) {
    if (!el) return;
    el.classList.remove('offer-green-flash');
    // 触发重排以重启动画
    void el.offsetWidth;
    el.classList.add('offer-green-flash');
    setTimeout(function () {
      el.classList.remove('offer-green-flash');
    }, 1100);
  }

  function fillField(el, value) {
    if (!el) return;
    if (Array.isArray(value)) value = value.join('\n');
    setNativeValue(el, value == null ? '' : String(value));
    highlight(el);
  }

  function normalize(s) {
    return (s || '').toLowerCase().replace(/\s+/g, '');
  }

  // 根据标签查找页面中的输入框（SCAN 与 FILL 复用同一扫描顺序，索引对齐）
  function findFieldByLabel(label) {
    const els = collectElements();
    const fields = collectFields();
    const norm = normalize(label);
    let i;
    for (i = 0; i < els.length; i++) {
      if (normalize(fields[i].label) === norm) return els[i];
    }
    for (i = 0; i < els.length; i++) {
      const fl = normalize(fields[i].label);
      if (fl && (fl.indexOf(norm) !== -1 || norm.indexOf(fl) !== -1)) return els[i];
    }
    return null;
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg) return;

    if (msg.type === 'SCAN') {
      sendResponse({ fields: collectFields() });
      return;
    }

    if (msg.type === 'FILL') {
      // msg.mapping: { 字段标签: 值(可能是数组) }
      const mapping = msg.mapping || {};
      let filled = 0;
      Object.keys(mapping).forEach(function (label) {
        const val = mapping[label];
        if (val === '' || val == null) return;
        const el = findFieldByLabel(label);
        if (el) {
          fillField(el, val);
          filled++;
        }
      });
      sendResponse({ filled: filled });
      return;
    }

    if (msg.type === 'INSERT') {
      // 插入到「最近聚焦」的输入框（手动兜底，100% 准确）
      const el = lastFocused;
      if (!el || !isFillable(el) || !document.contains(el)) {
        sendResponse({
          ok: false,
          error: '未检测到聚焦的输入框。请先关闭本弹窗，在网页上点击目标输入框（脚本已常驻页面），再重新打开插件点击「插入到当前焦点」。',
        });
        return;
      }
      fillField(el, msg.value);
      sendResponse({ ok: true });
      return;
    }
  });

  // 通知 popup 脚本已就绪（popup 端已用 await executeScript，此消息可忽略）
  try {
    chrome.runtime.sendMessage({ type: 'CONTENT_READY' }).catch(function () {});
  } catch (e) {
    /* ignore */
  }
})();
