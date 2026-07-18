// background.js — Service Worker (Manifest V3)
// 职责：
//   1) AI_FILL —— 接收「网页字段标签 + 简历 JSON」，调用智谱 AI (glm-4-flash)，返回 字段标签 -> 简历数据路径 的映射。
//   2) AI_PARSE_RESUME —— 首次使用：接收一段简历原文文本，调用智谱 AI 解析为结构化简历 JSON。
// Service Worker 发起的网络请求不受网页 CORS 限制（扩展特权上下文），因此无需 host_permissions 也可访问智谱 API。

const API_URL = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const MODEL = 'glm-4-flash';

// —— 表单填充：字段标签 -> 简历数据路径 ——
const FILL_SYSTEM_PROMPT =
  '你是一个简历表单填充助手。用户提供了网页表单字段标签和一份包含 educations 和 internships 数组的简历JSON。' +
  '请严格返回一个JSON对象，Key为网页字段标签名，Value为简历JSON中的数据路径（如 \'educations[0].school\' 或 \'internships[0].company\'）。' +
  '如果某个字段找不到匹配项，Value设为空字符串。只返回纯JSON。';

// —— 简历解析：原文文本 -> 结构化 JSON ——
const PARSE_SYSTEM_PROMPT =
  '你是一个简历解析助手。用户会提供一段简历原文文本，请提取信息并严格返回一个 JSON 对象，结构如下：' +
  '{"name":"","phone":"","email":"","age":"",' +
  '"educations":[{"school":"","major":"","degree":"","startDate":"","endDate":"","honors":"","courses":""}],' +
  '"internships":[{"company":"","position":"","startDate":"","endDate":"","location":"","responsibilities":[""]}],' +
  '"selfEmployed":{"title":"","description":[""]}}。' +
  '规则：日期统一用 YYYY-MM 格式；responsibilities 与 description 为字符串数组，每条尽量保留量化数据（如“单场GMV 22,500元”）；' +
  '找不到的字段用空字符串或空数组；把自由职业/自媒体/个人项目等归入 selfEmployed。只返回纯 JSON，不要任何解释或代码块标记。';

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'AI_FILL') {
    handleAIFill(msg, sendResponse);
    return true; // 保持消息通道开放，等待异步响应
  }
  if (msg && msg.type === 'AI_PARSE_RESUME') {
    handleParseResume(msg, sendResponse);
    return true;
  }
  return false;
});

// 通用：调用智谱 chat 接口，返回去除代码块标记后的纯文本
async function callZhipu(apiKey, systemPrompt, userContent) {
  const resp = await fetch(API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + apiKey,
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0.1,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
  });

  if (!resp.ok) {
    const text = await resp.text();
    throw new Error('智谱 API 请求失败 (' + resp.status + ')：' + text.slice(0, 400));
  }

  const data = await resp.json();
  let content = (data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
  content = content.replace(/```json/gi, '').replace(/```/g, '').trim();
  return content;
}

async function handleAIFill(msg, sendResponse) {
  const { apiKey, fields, resume } = msg;

  if (!apiKey) {
    sendResponse({ error: '缺少智谱 AI API Key，请先在设置面板中填写。' });
    return;
  }
  if (!Array.isArray(fields) || fields.length === 0) {
    sendResponse({ error: '未扫描到任何表单字段，请确认当前页面是招聘表单页。' });
    return;
  }

  const userContent =
    '以下是网页表单的字段标签列表：\n' +
    JSON.stringify(fields, null, 2) +
    '\n\n以下是我的简历数据（包含 educations / internships / selfEmployed 等）：\n' +
    JSON.stringify(resume, null, 2) +
    '\n\n请严格按照 System 指示，返回 字段标签 -> 简历数据路径 的 JSON 映射。' +
    '注意：对于「工作职责 / 工作内容 / 主要职责」类多行文本域，请映射到 responsibilities 数组（如 internships[0].responsibilities），' +
    '插件会自动将数组各条目（含数据）拼接后填入；对于「项目经验 / 其他经历」类字段，可映射到 selfEmployed.description。';

  try {
    const content = await callZhipu(apiKey, FILL_SYSTEM_PROMPT, userContent);
    let mapping = {};
    try {
      mapping = JSON.parse(content);
    } catch (e) {
      sendResponse({ error: 'AI 返回结果无法解析为 JSON：\n' + content.slice(0, 400) });
      return;
    }
    sendResponse({ mapping });
  } catch (e) {
    sendResponse({ error: (e && e.message ? e.message : String(e)) });
  }
}

async function handleParseResume(msg, sendResponse) {
  const { apiKey, rawText } = msg;

  if (!apiKey) {
    sendResponse({ error: '缺少智谱 AI API Key，请先在设置面板中填写。' });
    return;
  }
  if (!rawText || !rawText.trim()) {
    sendResponse({ error: '请先在「简历原文」框中粘贴你的简历文本。' });
    return;
  }

  const userContent = '以下是我的简历原文，请解析为规定结构的 JSON：\n\n' + rawText.trim();

  try {
    const content = await callZhipu(apiKey, PARSE_SYSTEM_PROMPT, userContent);
    let resume = null;
    try {
      resume = JSON.parse(content);
    } catch (e) {
      sendResponse({ error: 'AI 返回结果无法解析为 JSON：\n' + content.slice(0, 400) });
      return;
    }
    sendResponse({ resume });
  } catch (e) {
    sendResponse({ error: (e && e.message ? e.message : String(e)) });
  }
}
