// popup.js — 弹窗界面交互、状态管理、动态注入 content.js、AI 填充与手动兜底插入。
// 开源版：不含任何个人信息。首次使用时，用户填写 API Key 并粘贴简历原文，由 AI 解析生成结构化数据。

// 空简历模板（结构与填充逻辑一致，但不含任何个人数据）。
const EMPTY_RESUME = {
  name: '',
  phone: '',
  email: '',
  age: '',
  educations: [],
  internships: [],
  selfEmployed: { title: '', description: [] },
};

let currentTabId = null;
let currentFields = [];
let resumeObj = null;
let customCards = [];
let fieldAliases = {}; // 字段路径 -> 用户自定义关键词（用 、 隔开）

document.addEventListener('DOMContentLoaded', init);

async function init() {
  const data = await chrome.storage.local.get(['apiKey', 'resumeJson', 'customCards', 'fieldAliases']);
  const apiKeyInput = document.getElementById('apiKey');
  const resumeArea = document.getElementById('resumeJson');

  if (data.apiKey) apiKeyInput.value = data.apiKey;

  let resumeStr = data.resumeJson;
  if (!resumeStr) {
    resumeStr = JSON.stringify(EMPTY_RESUME, null, 2);
    // 首次使用：写入空模板占位（不含个人信息）
    await chrome.storage.local.set({ resumeJson: resumeStr });
  }
  resumeArea.value = resumeStr;
  try {
    resumeObj = JSON.parse(resumeStr);
  } catch (e) {
    resumeObj = EMPTY_RESUME;
  }
  renderCards(resumeObj);

  // 加载已保存的自定义插入卡片
  if (Array.isArray(data.customCards)) {
    customCards = data.customCards;
    // 为旧数据补上稳定 id（用于字段关键词映射）
    customCards.forEach(function (c) {
      if (!c.id) c.id = 'c' + Math.random().toString(36).slice(2);
    });
  }
  renderCustomCards();

  // 加载字段关键词别名
  if (data.fieldAliases && typeof data.fieldAliases === 'object') fieldAliases = data.fieldAliases;

  document.getElementById('settingsToggle').addEventListener('click', function () {
    document.getElementById('settingsPanel').classList.toggle('hidden');
  });
  document.getElementById('saveSettings').addEventListener('click', saveSettings);
  document.getElementById('parseResumeBtn').addEventListener('click', parseResume);
  document.getElementById('aiFillBtn').addEventListener('click', aiFill);
  document.getElementById('keywordFillBtn').addEventListener('click', keywordFill);
  document.getElementById('rescanBtn').addEventListener('click', injectAndScan);
  document.getElementById('addCustomCard').addEventListener('click', addCustomCard);
  document.getElementById('onboardingOpen').addEventListener('click', function () {
    document.getElementById('settingsPanel').classList.remove('hidden');
    document.getElementById('rawResume').focus();
  });

  // 首次使用引导：简历为空则显示引导并自动展开设置面板
  refreshOnboarding();

  await injectAndScan();
}

// 简历是否为空（无姓名、无教育、无实习）
function isResumeEmpty(r) {
  if (!r) return true;
  const hasEdu = Array.isArray(r.educations) && r.educations.length > 0;
  const hasInt = Array.isArray(r.internships) && r.internships.length > 0;
  const hasName = r.name && String(r.name).trim() !== '';
  return !hasEdu && !hasInt && !hasName;
}

function refreshOnboarding() {
  const ob = document.getElementById('onboarding');
  const panel = document.getElementById('settingsPanel');
  if (isResumeEmpty(resumeObj)) {
    ob.classList.remove('hidden');
    panel.classList.remove('hidden'); // 首次自动展开设置，方便配置
  } else {
    ob.classList.add('hidden');
  }
}

function saveAliases() {
  chrome.storage.local.set({ fieldAliases: fieldAliases });
}

// 动态注入 content.js 到当前激活标签页，并扫描字段
async function injectAndScan() {
  const scanStatus = document.getElementById('scanStatus');
  const fieldCount = document.getElementById('fieldCount');
  scanStatus.textContent = '';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) {
      scanStatus.textContent = '无法获取当前标签页。';
      return;
    }
    currentTabId = tab.id;
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    const resp = await chrome.tabs.sendMessage(tab.id, { type: 'SCAN' });
    currentFields = (resp && resp.fields) || [];
    fieldCount.textContent = currentFields.length;
  } catch (e) {
    scanStatus.textContent = '扫描失败：' + (e && e.message ? e.message : String(e));
  }
}

async function saveSettings() {
  const apiKey = document.getElementById('apiKey').value.trim();
  const resumeStr = document.getElementById('resumeJson').value;
  let obj = null;
  try {
    obj = JSON.parse(resumeStr);
  } catch (e) {
    alert('简历 JSON 格式错误：' + e.message);
    return;
  }
  await chrome.storage.local.set({ apiKey: apiKey, resumeJson: resumeStr });
  resumeObj = obj;
  renderCards(resumeObj);
  refreshOnboarding();
  alert('已保存设置。');
}

// 首次使用：把「简历原文」交给 AI 解析为结构化 JSON，填入简历 JSON 框
async function parseResume() {
  const status = document.getElementById('parseStatus');
  const rawText = document.getElementById('rawResume').value;
  const apiKey = document.getElementById('apiKey').value.trim();

  if (!apiKey) {
    status.textContent = '请先填写智谱 AI API Key。';
    return;
  }
  if (!rawText.trim()) {
    status.textContent = '请先粘贴你的简历原文。';
    return;
  }
  status.textContent = 'AI 解析中，请稍候…';

  chrome.runtime.sendMessage({ type: 'AI_PARSE_RESUME', apiKey: apiKey, rawText: rawText }, async function (resp) {
    if (chrome.runtime.lastError) {
      status.textContent = '通信错误：' + chrome.runtime.lastError.message;
      return;
    }
    if (!resp) {
      status.textContent = '未收到 AI 响应。';
      return;
    }
    if (resp.error) {
      status.textContent = resp.error;
      return;
    }
    const resume = resp.resume;
    if (!resume || typeof resume !== 'object') {
      status.textContent = 'AI 未能解析出有效数据，请检查简历原文后重试。';
      return;
    }
    // 补齐结构，避免缺字段
    const merged = Object.assign({}, EMPTY_RESUME, resume);
    if (!merged.selfEmployed) merged.selfEmployed = { title: '', description: [] };

    const jsonStr = JSON.stringify(merged, null, 2);
    document.getElementById('resumeJson').value = jsonStr;
    resumeObj = merged;
    await chrome.storage.local.set({ apiKey: apiKey, resumeJson: jsonStr });
    renderCards(resumeObj);
    refreshOnboarding();
    status.textContent = '解析完成 ✅ 已生成结构化数据，可在下方 JSON 中微调后保存。';
  });
}

// AI 智能识别并填充
async function aiFill() {
  const status = document.getElementById('aiStatus');
  status.textContent = 'AI 识别中…';
  const data = await chrome.storage.local.get(['apiKey']);
  const apiKey = data.apiKey;
  if (!apiKey) {
    status.textContent = '请先在设置中填写智谱 AI API Key。';
    return;
  }
  if (!currentFields.length) {
    status.textContent = '未扫描到表单字段，请确认当前页面是招聘表单页后点「重新扫描」。';
    return;
  }

  const labels = currentFields.map(function (f) {
    return f.label;
  });

  chrome.runtime.sendMessage({ type: 'AI_FILL', apiKey: apiKey, fields: labels, resume: resumeObj }, function (resp) {
    if (chrome.runtime.lastError) {
      status.textContent = '通信错误：' + chrome.runtime.lastError.message;
      return;
    }
    if (!resp) {
      status.textContent = '未收到 AI 响应。';
      return;
    }
    if (resp.error) {
      status.textContent = resp.error;
      return;
    }
    const mapping = resp.mapping || {};
    // 把 数据路径 解析为 实际值
    const resolved = {};
    Object.keys(mapping).forEach(function (label) {
      const path = mapping[label];
      if (!path) return;
      const val = resolvePath(resumeObj, path);
      if (val !== undefined && val !== null && val !== '') resolved[label] = val;
    });

    if (!Object.keys(resolved).length) {
      status.textContent = 'AI 未匹配到可填充字段，请尝试手动插入。';
      return;
    }

    chrome.tabs.sendMessage(currentTabId, { type: 'FILL', mapping: resolved }, function (r) {
      if (chrome.runtime.lastError) {
        status.textContent = '填充失败：' + chrome.runtime.lastError.message;
        return;
      }
      status.textContent = '已填充 ' + (r && r.filled ? r.filled : 0) + ' 个字段 ✅';
    });
  });
}

// 把类似 'educations[0].school' 的路径解析为实际值
function resolvePath(obj, path) {
  try {
    const normalized = path.replace(/\[(\w+)\]/g, '.$1'); // educations.0.school
    const parts = normalized.split('.').filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length; i++) {
      if (cur == null) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  } catch (e) {
    return undefined;
  }
}

// 手动插入：把值发送到 content.js，填充到「最近聚焦」的输入框
async function insertValue(value) {
  if (!currentTabId) {
    alert('请先打开招聘页面并等待扫描完成。');
    return;
  }
  try {
    const r = await chrome.tabs.sendMessage(currentTabId, { type: 'INSERT', value: value });
    if (r && r.ok) {
      // 成功，无需提示
    } else if (r && r.error) {
      alert(r.error);
    }
  } catch (e) {
    alert('插入失败：' + (e && e.message ? e.message : String(e)));
  }
}

// 收集所有可插入字段（教育/实习/项目/自定义），每条含关键词数组与值
function collectInsertableFields() {
  const list = [];
  const r = resumeObj || {};

  (r.educations || []).forEach(function (edu, i) {
    list.push({ key: 'edu|' + i + '|school', label: '学校', value: edu.school });
    list.push({ key: 'edu|' + i + '|major', label: '专业', value: edu.major });
    list.push({ key: 'edu|' + i + '|degree', label: '学位', value: edu.degree });
    list.push({ key: 'edu|' + i + '|startDate', label: '开始时间', value: edu.startDate });
    list.push({ key: 'edu|' + i + '|endDate', label: '结束时间', value: edu.endDate });
    list.push({ key: 'edu|' + i + '|honors', label: '荣誉奖项', value: edu.honors });
    list.push({ key: 'edu|' + i + '|courses', label: '相关课程', value: edu.courses });
  });

  (r.internships || []).forEach(function (it, i) {
    list.push({ key: 'int|' + i + '|company', label: '公司', value: it.company });
    list.push({ key: 'int|' + i + '|position', label: '职位', value: it.position });
    list.push({ key: 'int|' + i + '|startDate', label: '开始时间', value: it.startDate });
    list.push({ key: 'int|' + i + '|endDate', label: '结束时间', value: it.endDate });
    list.push({ key: 'int|' + i + '|location', label: '地点', value: it.location });
    const respText = (it.responsibilities || []).join('\n');
    if (respText) list.push({ key: 'int|' + i + '|responsibilities', label: '职责', value: respText });
  });

  if (r.selfEmployed) {
    list.push({ key: 'self|title', label: '标题', value: r.selfEmployed.title });
    const descText = (r.selfEmployed.description || []).join('\n');
    if (descText) list.push({ key: 'self|description', label: '内容', value: descText });
  }

  // 自定义卡片字段（label 本身就是关键词，直接复用）
  customCards.forEach(function (card) {
    (card.fields || []).forEach(function (f, fi) {
      list.push({ key: 'custom|' + card.id + '|' + fi, label: f.label || '', value: f.value || '' });
    });
  });

  return list;
}

// 按关键词填充（本地匹配，无需 API Key）
// 规则：把每个字段的「关键词」按 、 拆分，若某个关键词是页面字段标签的子串（或反之），则填入。
async function keywordFill() {
  const status = document.getElementById('aiStatus');
  if (!currentFields.length) {
    status.textContent = '未扫描到表单字段，请确认当前页面是招聘表单页后点「重新扫描」。';
    return;
  }

  const defs = collectInsertableFields();
  const entries = [];
  defs.forEach(function (d) {
    if (!d.value) return;
    const kwStr = fieldAliases[d.key] !== undefined ? fieldAliases[d.key] : d.label;
    const kws = kwStr
      .split('、')
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
    if (kws.length) entries.push({ keywords: kws, value: String(d.value) });
  });

  const mapping = {};
  currentFields.forEach(function (f) {
    const pageLabel = (f.label || '').trim();
    if (!pageLabel || mapping[pageLabel]) return;
    const pl = pageLabel.toLowerCase();
    for (let i = 0; i < entries.length; i++) {
      const hit = entries[i].keywords.some(function (kw) {
        const k = kw.toLowerCase();
        return k && (pl.indexOf(k) !== -1 || k.indexOf(pl) !== -1);
      });
      if (hit) {
        mapping[pageLabel] = entries[i].value;
        break;
      }
    }
  });

  if (!Object.keys(mapping).length) {
    status.textContent = '没有匹配到任何字段。请检查字段关键词设置，或在网页上点「重新扫描」刷新标签。';
    return;
  }

  chrome.tabs.sendMessage(currentTabId, { type: 'FILL', mapping: mapping }, function (r) {
    if (chrome.runtime.lastError) {
      status.textContent = '填充失败：' + chrome.runtime.lastError.message;
      return;
    }
    status.textContent = '已按关键词填充 ' + (r && r.filled ? r.filled : 0) + ' 个字段 ✅';
  });
}

// 渲染教育 / 实习 / 项目 卡片（默认折叠）
// 每个字段带稳定 key，label 可被用户覆盖为「关键词1、关键词2」用于按关键词填充
function renderCards(resume) {
  const eduWrap = document.getElementById('eduCards');
  const intWrap = document.getElementById('intCards');
  eduWrap.innerHTML = '';
  intWrap.innerHTML = '';

  (resume.educations || []).forEach(function (edu, i) {
    const defs = [
      { key: 'edu|' + i + '|school', label: '学校', value: edu.school },
      { key: 'edu|' + i + '|major', label: '专业', value: edu.major },
      { key: 'edu|' + i + '|degree', label: '学位', value: edu.degree },
      { key: 'edu|' + i + '|startDate', label: '开始时间', value: edu.startDate },
      { key: 'edu|' + i + '|endDate', label: '结束时间', value: edu.endDate },
      { key: 'edu|' + i + '|honors', label: '荣誉奖项', value: edu.honors },
      { key: 'edu|' + i + '|courses', label: '相关课程', value: edu.courses },
    ];
    eduWrap.appendChild(makeCard('🎓 教育', defs));
  });

  (resume.internships || []).forEach(function (it, i) {
    const defs = [
      { key: 'int|' + i + '|company', label: '公司', value: it.company },
      { key: 'int|' + i + '|position', label: '职位', value: it.position },
      { key: 'int|' + i + '|startDate', label: '开始时间', value: it.startDate },
      { key: 'int|' + i + '|endDate', label: '结束时间', value: it.endDate },
      { key: 'int|' + i + '|location', label: '地点', value: it.location },
    ];
    // 职责合并为单条（多段用换行分隔），避免「职责1/2/3」拆分
    const respText = (it.responsibilities || []).join('\n');
    if (respText) defs.push({ key: 'int|' + i + '|responsibilities', label: '职责', value: respText });
    intWrap.appendChild(makeCard('💼 实习', defs));
  });

  // selfEmployed 作为「项目/其他经历」卡片
  if (resume.selfEmployed && (resume.selfEmployed.title || (resume.selfEmployed.description || []).length)) {
    const defs = [{ key: 'self|title', label: '标题', value: resume.selfEmployed.title }];
    const descText = (resume.selfEmployed.description || []).join('\n');
    if (descText) defs.push({ key: 'self|description', label: '内容', value: descText });
    intWrap.appendChild(makeCard('🚀 项目/其他', defs));
  }
}

function makeCard(badge, defs) {
  const card = document.createElement('div');
  card.className = 'card';

  const header = document.createElement('div');
  header.className = 'card-header';

  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = badge + ' ' + (defs[0] ? defs[0].value || '' : '');

  const toggle = document.createElement('button');
  toggle.className = 'card-toggle';
  toggle.textContent = '展开';

  header.appendChild(title);
  header.appendChild(toggle);

  const body = document.createElement('div');
  body.className = 'card-body hidden';

  defs.forEach(function (def) {
    if (def.value === undefined || def.value === null || def.value === '') return;
    body.appendChild(makeFieldRow(def));
  });

  toggle.addEventListener('click', function () {
    body.classList.toggle('hidden');
    toggle.textContent = body.classList.contains('hidden') ? '展开' : '收起';
  });

  card.appendChild(header);
  card.appendChild(body);
  return card;
}

// 单条字段行：可编辑「关键词」输入（支持用 、 隔开多个）+ 值 + 插入按钮
function makeFieldRow(def) {
  const row = document.createElement('div');
  row.className = 'field-row';

  const lbl = document.createElement('input');
  lbl.className = 'field-label-input';
  lbl.placeholder = '关键词(、分隔)';
  lbl.title = '可填多个关键词，用 、 隔开；用于「按关键词填充」匹配。例如：学校经历、毕业院校';
  // 显示用户已存的别名，否则显示默认标签
  lbl.value = fieldAliases[def.key] !== undefined ? fieldAliases[def.key] : def.label;
  lbl.addEventListener('input', function () {
    if (lbl.value.trim() === '') delete fieldAliases[def.key];
    else fieldAliases[def.key] = lbl.value;
    saveAliases();
  });

  const valWrap = document.createElement('div');
  valWrap.className = 'field-value-wrap';
  valWrap.textContent = String(def.value);

  const btn = document.createElement('button');
  btn.className = 'insert-btn';
  btn.textContent = '插入到当前焦点';
  btn.addEventListener('click', function () {
    insertValue(String(def.value));
  });

  row.appendChild(lbl);
  row.appendChild(valWrap);
  row.appendChild(btn);
  return row;
}

// ===================== 自定义插入组件 =====================
// 用户可自由新增卡片（如「项目经历」），每个字段都能一键插入到当前聚焦输入框。
// 数据持久化到 chrome.storage.local 的 'customCards'。

function saveCustomCards() {
  chrome.storage.local.set({ customCards: customCards });
}

function addCustomCard() {
  customCards.push({ id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), title: '', fields: [{ label: '', value: '' }] });
  saveCustomCards();
  renderCustomCards();
}

function renderCustomCards() {
  const wrap = document.getElementById('customCards');
  wrap.innerHTML = '';
  customCards.forEach(function (card, ci) {
    wrap.appendChild(buildCustomCard(card, ci));
  });
}

function buildCustomCard(card, ci) {
  const el = document.createElement('div');
  el.className = 'card';

  // 头部：可编辑标题 + 展开/删除
  const header = document.createElement('div');
  header.className = 'card-header';

  const titleInput = document.createElement('input');
  titleInput.className = 'custom-title-input';
  titleInput.placeholder = '卡片标题，如：项目经历';
  titleInput.value = card.title || '';
  titleInput.addEventListener('input', function () {
    card.title = titleInput.value;
    saveCustomCards();
  });
  titleInput.addEventListener('click', function (e) {
    e.stopPropagation();
  });

  const actions = document.createElement('div');
  actions.className = 'card-actions';

  const toggle = document.createElement('button');
  toggle.className = 'card-toggle';
  toggle.textContent = '展开';

  const delCard = document.createElement('button');
  delCard.className = 'mini-btn';
  delCard.textContent = '🗑';
  delCard.title = '删除此卡片';
  delCard.addEventListener('click', function (e) {
    e.stopPropagation();
    customCards.splice(ci, 1);
    saveCustomCards();
    renderCustomCards();
  });

  actions.appendChild(toggle);
  actions.appendChild(delCard);
  header.appendChild(titleInput);
  header.appendChild(actions);

  // 主体：字段列表 + 新增字段
  const body = document.createElement('div');
  body.className = 'card-body hidden';

  (card.fields || []).forEach(function (f, fi) {
    body.appendChild(buildCustomField(card, ci, f, fi));
  });

  const addFieldBtn = document.createElement('button');
  addFieldBtn.className = 'mini-btn add-field-btn';
  addFieldBtn.textContent = '➕ 添加字段';
  addFieldBtn.addEventListener('click', function () {
    card.fields = card.fields || [];
    card.fields.push({ label: '', value: '' });
    saveCustomCards();
    renderCustomCards();
  });
  body.appendChild(addFieldBtn);

  toggle.addEventListener('click', function () {
    body.classList.toggle('hidden');
    toggle.textContent = body.classList.contains('hidden') ? '展开' : '收起';
  });

  el.appendChild(header);
  el.appendChild(body);
  return el;
}

function buildCustomField(card, ci, f, fi) {
  const row = document.createElement('div');
  row.className = 'custom-field-row';

  const labelInput = document.createElement('input');
  labelInput.className = 'custom-field-label';
  labelInput.placeholder = '字段名（也是关键词，可用 、 隔开多个）';
  labelInput.value = f.label || '';
  labelInput.addEventListener('input', function () {
    f.label = labelInput.value;
    saveCustomCards();
  });

  const valInput = document.createElement('textarea');
  valInput.className = 'custom-field-value';
  valInput.placeholder = '填入内容';
  valInput.value = f.value || '';
  valInput.addEventListener('input', function () {
    f.value = valInput.value;
    saveCustomCards();
  });

  const btnWrap = document.createElement('div');
  btnWrap.className = 'custom-field-btns';

  const insertBtn = document.createElement('button');
  insertBtn.className = 'insert-btn';
  insertBtn.textContent = '插入到当前焦点';
  insertBtn.addEventListener('click', function () {
    insertValue(f.value || '');
  });

  const rmBtn = document.createElement('button');
  rmBtn.className = 'mini-btn';
  rmBtn.textContent = '×';
  rmBtn.title = '删除字段';
  rmBtn.addEventListener('click', function () {
    card.fields.splice(fi, 1);
    saveCustomCards();
    renderCustomCards();
  });

  btnWrap.appendChild(insertBtn);
  btnWrap.appendChild(rmBtn);

  row.appendChild(labelInput);
  row.appendChild(valInput);
  row.appendChild(btnWrap);
  return row;
}
