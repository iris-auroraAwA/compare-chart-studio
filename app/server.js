#!/usr/bin/env node
'use strict';

/*
 * 对比图工坊 · 本地联网服务
 * ------------------------------------------------------------
 * 作用：
 *   1. 托管「对比图生成器.html」
 *   2. 代理查询手机参数、配色与图片（数据来自 ZOL 中关村在线公开页面）
 *   3. 解决浏览器直接访问第三方网站时的跨域（CORS）限制
 *
 * 运行：node server.js  （可加 --no-open 阻止自动打开浏览器）
 * 依赖：Node.js 18+，无任何第三方依赖
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const official = require('./official.js');

const ROOT = __dirname;
const HTML_FILE = path.join(ROOT, '对比图生成器.html');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const DEFAULT_PORT = Number(process.env.PORT) || 8787;
const CACHE_TTL = 30 * 60 * 1000;
const OPEN_BROWSER = !process.argv.includes('--no-open');

/* ============================================================
 *  基础工具
 * ============================================================ */
const cache = new Map();

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function cached(key, fn, ttl) {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit) {
    if (hit.pending) return hit.pending;
    if (now - hit.ts < (ttl || CACHE_TTL)) return hit.data;
  }
  const pending = (async () => {
    const data = await fn();
    cache.set(key, { ts: Date.now(), data });
    return data;
  })();
  cache.set(key, { ts: now, pending });
  try {
    return await pending;
  } catch (e) {
    const cur = cache.get(key);
    if (cur && cur.pending === pending) cache.delete(key);
    throw e;
  }
}

async function fetchBuffer(url, opts) {
  opts = opts || {};
  const attempts = opts.retries == null ? 1 : opts.retries;
  let lastErr;
  for (let attempt = 0; attempt <= attempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 12000);
    try {
      const res = await fetch(url, {
        signal: ctrl.signal,
        redirect: 'follow',
        headers: Object.assign({
          'User-Agent': UA,
          'Accept': opts.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        }, opts.referer ? { 'Referer': opts.referer } : {}, opts.headers || {})
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const ab = await res.arrayBuffer();
      return { buffer: Buffer.from(ab), contentType: res.headers.get('content-type') || '', finalUrl: res.url || url };
    } catch (e) {
      lastErr = e;
      if (attempt < attempts) await sleep(350);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error((opts.label || '请求失败') + '：' + (lastErr && lastErr.message ? lastErr.message : '网络错误'));
}

function decodeAuto(buffer) {
  const head = buffer.slice(0, 3000).toString('latin1').toLowerCase();
  const m = /charset=["']?\s*([a-z0-9_-]+)/.exec(head);
  let enc = m ? m[1] : 'gb18030';
  if (enc === 'gbk' || enc === 'gb2312' || enc === 'gb-2312') enc = 'gb18030';
  if (enc === 'utf8') enc = 'utf-8';
  try { return new TextDecoder(enc).decode(buffer); }
  catch (e) { return buffer.toString('utf8'); }
}

async function fetchHtml(url, opts) {
  opts = opts || {};
  const { buffer } = await fetchBuffer(url, Object.assign({ retries: 1 }, opts));
  if (opts.encoding === 'utf-8') return new TextDecoder('utf-8').decode(buffer);
  if (opts.encoding === 'gb18030') return new TextDecoder('gb18030').decode(buffer);
  return decodeAuto(buffer);
}

function decodeEntities(s) {
  const map = {
    nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ldquo: '“', rdquo: '”',
    lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…', middot: '·', times: '×', divide: '÷'
  };
  return String(s == null ? '' : s).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
    if (e.charAt(0) === '#') {
      const n = e.charAt(1).toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!isNaN(n) && n >= 0 && n <= 0x10ffff) {
        try { return String.fromCodePoint(n); } catch (err) { return m; }
      }
      return m;
    }
    return Object.prototype.hasOwnProperty.call(map, e) ? map[e] : m;
  });
}

function cleanText(html) {
  return decodeEntities(String(html == null ? '' : html).replace(/<[^>]+>/g, ' '))
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTagsKeepText(html) {
  return decodeEntities(String(html == null ? '' : html).replace(/<[^>]+>/g, ' '))
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ============================================================
 *  GBK 查询参数编码（ZOL 搜索页按 GBK 解码 kword）
 * ============================================================ */
let gbkMap = null;
function encodeGBK(str) {
  if (!gbkMap) {
    gbkMap = new Map();
    const dec = new TextDecoder('gbk');
    for (let lead = 0x81; lead <= 0xfe; lead++) {
      for (let trail = 0x40; trail <= 0xfe; trail++) {
        if (trail === 0x7f) continue;
        let ch;
        try { ch = dec.decode(new Uint8Array([lead, trail])); } catch (e) { continue; }
        if (ch && ch !== '\ufffd' && ch.length === 1 && !gbkMap.has(ch)) gbkMap.set(ch, [lead, trail]);
      }
    }
  }
  let out = '';
  for (const ch of Array.from(String(str))) {
    const cp = ch.codePointAt(0);
    if (cp < 128) {
      out += encodeURIComponent(ch);
      continue;
    }
    const bytes = gbkMap.get(ch);
    if (bytes) {
      out += '%' + bytes[0].toString(16).toUpperCase().padStart(2, '0') + '%' + bytes[1].toString(16).toUpperCase().padStart(2, '0');
    } else {
      out += '%3F';
    }
  }
  return out;
}

/* ============================================================
 *  ZOL 搜索 / 参数 / 图库解析
 * ============================================================ */
function baseModelName(title) {
  return String(title || '')
    .replace(/\s*[（(][^（）()]*[）)]\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function searchPhones(query) {
  const q = String(query || '').trim();
  if (!q) return { query: '', results: [] };
  return cached('zol:search:' + q.toLowerCase(), async () => {
    const url = 'https://search.zol.com.cn/s/all.php?kword=' + encodeGBK(q);
    const html = await fetchHtml(url, { encoding: 'gb18030', timeout: 12000, label: '搜索请求失败' });
    const results = [];
    const seen = new Set();
    const re = /(?:<span class="price">\s*([^<]*?)\s*<\/span>\s*)?<a[^>]+href="(?:https?:)?\/\/detail\.zol\.com\.cn\/cell_phone\/index(\d+)\.shtml"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html))) {
      const price = m[1] ? cleanText(m[1]) : '';
      const id = m[2];
      const title = cleanText(m[3]);
      if (!title || !id) continue;
      const base = baseModelName(title);
      const key = base.toLowerCase().replace(/\s+/g, '');
      if (!key || seen.has(key)) continue;
      seen.add(key);
      results.push({
        id: id,
        title: title,
        baseName: base,
        price: price,
        url: 'https://detail.zol.com.cn/cell_phone/index' + id + '.shtml'
      });
      if (results.length >= 12) break;
    }
    var tokens = q.toLowerCase().split(/\s+/).filter(Boolean).map(function (t) { return t.replace(/\s+/g, ''); });
    var strict = results.filter(function (r) {
      var norm = r.baseName.toLowerCase().replace(/\s+/g, '');
      return tokens.every(function (t) { return norm.indexOf(t) >= 0; });
    });
    // 1) 先用中关村：有精确匹配就直接返回
    if (strict.length) return { query: q, results: strict.slice(0, 8) };
    // 2) 中关村没有精确匹配：尝试各品牌官网（华为/荣耀/OPPO/Apple）
    try {
      var off = await official.searchOfficial(q);
      if (off && off.results && off.results.length) return off;
    } catch (e) { /* 官网未命中则继续 */ }
    // 3) vivo / iQOO 官网
    var vivoSlug = vivoSlugFromQuery(q);
    if (vivoSlug) {
      try {
        var vd = await getVivoDetail(vivoSlug);
        return {
          query: q,
          results: [{
            id: vd.id,
            title: vd.name + (vd.variant ? '（' + vd.variant + '）' : ''),
            baseName: vd.name,
            price: vd.canonical.price.value.replace('￥', '').replace(' 起', '元起'),
            url: vd.source.url
          }]
        };
      } catch (e) { /* 官网没有该机型时继续使用 ZOL 结果 */ }
    }
    // 4) 官网也没有：返回中关村的模糊结果
    return { query: q, results: results.slice(0, 8) };
  });
}

function parseZolProduct(html, id) {
  const title = cleanText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || ['', ''])[1]);
  const pm = html.match(/price__reference[\s\S]{0,500}?price-type["']?>\s*([\d.]+)/i);
  const refPrice = pm ? String(pm[1]).replace(/\.0+$/, '') : '';
  let paramPath = (html.match(/href=["'](\/[^"']*param\.shtml)["']/i) || ['', ''])[1];
  let picPath = (html.match(/href=["'](\/[^"']*pic\.shtml)["']/i) || ['', ''])[1];
  const folder = Math.floor(Number(id) / 1000) + 1;
  if (!paramPath) paramPath = '/' + folder + '/' + id + '/param.shtml';
  if (!picPath) picPath = '/' + folder + '/' + id + '/pic.shtml';
  const big = html.match(/<img[^>]+id=["']big-pic["'][^>]*src=["']([^"']+)["']/i) ||
              html.match(/<img[^>]+src=["']([^"']+)["'][^>]*id=["']big-pic["']/i);
  let mainImage = big ? big[1] : '';
  if (mainImage.indexOf('//') === 0) mainImage = 'https:' + mainImage;
  // 标题前缀，例如「华为nova 14 Ultra 256GB」
  let titlePrefix = '';
  const tpm = title.match(/【([^】]+)】/);
  if (tpm) titlePrefix = tpm[1];
  else titlePrefix = title.split('_')[0] || title;
  return {
    title: title,
    titlePrefix: titlePrefix.trim(),
    refPrice: refPrice,
    paramPath: paramPath,
    picPath: picPath,
    mainImage: mainImage
  };
}

function cleanParamValue(tdHtml) {
  let s = String(tdHtml || '');
  s = s.replace(/<div[^>]*class=["'][^"']*tips[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, ' ');
  s = s.replace(/<em[^>]*class=["'][^"']*edit-param[^"']*["'][^>]*>[\s\S]*?<\/em>/gi, ' ');
  s = s.replace(/<i[^>]*>[\s\S]*?<\/i>/gi, ' ');
  s = s.replace(/<span[^>]*class=["'][^"']*text-hui[^"']*["'][^>]*>[\s\S]*?<\/span>/gi, ' ');
  s = s.replace(/<a[^>]*>([^<]*(?:更多|排行|查看|纠错)[^<]*)<\/a>/gi, ' ');
  let txt = decodeEntities(s.replace(/<[^>]+>/g, ' ')).replace(/\u00a0/g, ' ');
  txt = txt.replace(/[>＞]/g, '');
  txt = txt.replace(/\s*([，,、；;])\s*/g, '$1');
  txt = txt.replace(/\s+/g, ' ').trim();
  txt = txt.replace(/^[，,;；\s]+|[，,;；\s]+$/g, '');
  return txt;
}

function parseZolParams(html) {
  const params = {};
  const rows = html.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
  for (const row of rows) {
    if (!/newPmName_|newPmVal_/.test(row)) continue;
    const mth = row.match(/<th[^>]*>([\s\S]*?)<\/th>/i);
    const mtd = row.match(/<td[^>]*>([\s\S]*?)<\/td>/i);
    if (!mth || !mtd) continue;
    let name = stripTagsKeepText(mth[1]).replace(/[>＞]/g, '').trim();
    if (!name) continue;
    const val = cleanParamValue(mtd[1]);
    if (val && !params[name]) params[name] = val;
  }
  return params;
}

function parseZolColors(html) {
  const colors = [];
  const re = /<a[^>]*href=["']([^"']*pic_(\d+)_1\.shtml)[^"']*["'][^>]*class=["'][^"']*color[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const href = m[1];
    const code = m[2];
    const inner = m[3];
    const hexM = inner.match(/background:\s*(#[0-9a-fA-F]{3,8})/);
    const cntM = inner.match(/<em[^>]*>\((\d+)\)<\/em>/i);
    const name = cleanText(inner.replace(/<em[^>]*>[\s\S]*?<\/em>/gi, ' '));
    if (!name || colors.some(c => c.code === code)) continue;
    let full;
    if (href.indexOf('http') === 0) full = href;
    else if (href.indexOf('//') === 0) full = 'https:' + href;
    else full = 'https://detail.zol.com.cn' + (href.charAt(0) === '/' ? href : '/' + href);
    colors.push({
      code: code,
      name: name,
      hex: hexM ? hexM[1] : '#888888',
      count: cntM ? Number(cntM[1]) : 0,
      path: full.replace(/#.*$/, '')
    });
  }
  return colors;
}

function normalizeZolImage(url) {
  let u = String(url || '').trim();
  if (u.indexOf('//') === 0) u = 'https:' + u;
  if (u.indexOf('http://') === 0) u = 'https://' + u.slice(7);
  // 去掉尺寸后缀，取原图：/product/272_280x210/372/x.png -> /product/272/372/x.png
  u = u.replace(/(\/product\/\d+)_\d+x\d+(\/)/, '$1$2');
  return u;
}

function toThumbUrl(fullUrl) {
  return String(fullUrl || '').replace(/(\/product\/\d+)(\/)/, '$1_280x210$2');
}

function parsePictureList(html) {
  const out = [];
  const start = html.search(/<ul[^>]*class=["'][^"']*picture-list[^"']*["'][^>]*>/i);
  if (start < 0) return out;
  const end = html.indexOf('</ul>', start);
  const seg = html.slice(start, end > start ? end : start + 20000);
  const re = /(?:https?:)?\/\/[a-z0-9.-]+\.zol-img\.com\.cn\/product\/[^"'\s<>]+?\.(?:jpe?g|png|webp)/gi;
  let m;
  while ((m = re.exec(seg))) {
    const u = normalizeZolImage(m[0]);
    if (!out.includes(u)) out.push(u);
  }
  return out;
}

/* ============================================================
 *  参数补全：太平洋电脑网（缺电池/CPU 等） + 百度搜索（缺 CPU 时）
 * ============================================================ */
const PC_BRANDS = [
  { re: /iphone|苹果/i, slug: 'apple' },
  { re: /redmi|红米/i, slug: 'redmi' },
  { re: /小米|xiaomi/i, slug: 'xiaomi' },
  { re: /荣耀|honor/i, slug: 'honor' },
  { re: /华为|huawei|nova|pura|mate/i, slug: 'huawei' },
  { re: /vivo|iqoo/i, slug: 'vivo' },
  { re: /oppo|一加|oneplus|realme|真我/i, slug: 'oppo' },
  { re: /三星|samsung/i, slug: 'samsung' }
];

function normModel(s) {
  return String(s || '').toLowerCase()
    .replace(/苹果|华为|荣耀|小米|红米|三星|魅族|努比亚|摩托罗拉|真我|一加/g, '')
    .replace(/huawei|honor|xiaomi|redmi|apple|vivo|oppo|iqoo|oneplus|realme|samsung|meizu|nubia|motorola/g, '')
    .replace(/[（(][^（）()]*[）)]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

async function pconlineLookup(modelName) {
  const brand = PC_BRANDS.find(b => b.re.test(modelName));
  if (!brand) return null;
  return cached('pconline:' + brand.slug + ':' + modelName.toLowerCase(), async () => {
    const listUrl = 'https://product.pconline.com.cn/mobile/' + brand.slug + '/';
    const listHtml = await fetchHtml(listUrl, { timeout: 12000, label: 'PConline 列表请求失败' });
    const target = normModel(modelName);
    if (!target) return null;
    const links = [];
    const re = /href=["']((?:https?:)?\/\/product\.pconline\.com\.cn\/mobile\/[a-z0-9]+\/(\d+)\.html)["'][^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = re.exec(listHtml))) {
      const title = cleanText(m[3]);
      if (!title || !/\d/.test(m[2])) continue;
      const norm = normModel(title);
      if (!norm) continue;
      let score = 0;
      if (norm === target) score = 100;
      else if (norm.indexOf(target) === 0 && norm.length - target.length <= 6) score = 88 - (norm.length - target.length);
      else if (norm.indexOf(target) >= 0) score = 66 - (norm.length - target.length);
      if (score > 0) links.push({ id: m[2], title: title, url: 'https:' + m[1].replace(/^https:/, ''), score: score });
    }
    links.sort((a, b) => b.score - a.score);
    if (!links.length) return null;
    const best = links[0];
    const detailUrl = best.url.replace(/\.html$/, '_detail.html');
    const detailHtml = await fetchHtml(detailUrl, { timeout: 12000, label: 'PConline 参数请求失败' });
    const rows = {};
    const trs = detailHtml.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || [];
    for (const tr of trs) {
      const mth = tr.match(/<th[^>]*>([\s\S]*?)<\/th>/i);
      const mtd = tr.match(/<td[^>]*>([\s\S]*?)<\/td>/i);
      if (!mth || !mtd) continue;
      const name = cleanText(mth[1]);
      let valHtml = mtd[1];
      valHtml = valHtml.replace(/<div[^>]*class=["'][^"']*tips[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, ' ');
      valHtml = valHtml.replace(/<a[^>]*>([^<]*(?:点击|查看完整|纠错|更多)[^<]*)<\/a>/gi, ' ');
      const val = cleanText(valHtml);
      if (name && val && !rows[name]) rows[name] = val;
    }
    return { url: best.url, title: best.title, rows: rows };
  });
}

function formatChipName(s) {
  let out = String(s || '').replace(/[®™\uFE0F]/g, '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  out = out.replace(/^海思\s+(?=麒麟)/, '');
  out = out.replace(/^MediaTek\s+/i, '联发科 ');
  out = out.replace(/^Qualcomm\s+/i, '高通 ');
  out = out.replace(/(麒麟|骁龙|天玑|猎户座|Exynos|Tensor)\s*(?=\d)/gi, '$1 ');
  out = out.replace(/(\d)\s*(至尊版|领先版)/g, '$1 $2');
  out = out.replace(/\s*(移动平台|旗舰平台|处理器)$/g, '').trim();
  out = out.replace(/^苹果\s*(A\d+)/i, '苹果 $1');
  if (/^A\d+\s*(Pro|Max)?$/i.test(out)) out = '苹果 ' + out;
  return out;
}

async function baiduCpuLookup(modelName) {
  return cached('baidu:cpu:' + modelName.toLowerCase(), async () => {
    const url = 'https://www.baidu.com/s?wd=' + encodeURIComponent(modelName + ' 处理器 型号');
    const html = await fetchHtml(url, { encoding: 'utf-8', timeout: 9000, label: '处理器补全请求失败' });
    let text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ');
    text = stripTagsKeepText(text);
    const chip = '(麒麟\\s?[A-Za-z]?\\d{3,5}[A-Za-z0-9]*|骁龙\\s?\\d+[A-Za-z0-9\\s]{0,14}?(?:至尊版|领先版|Plus|Pro|Gen\\s?\\d)?|天玑\\s?\\d{3,4}[A-Za-z0-9+]*|苹果\\s?A\\d+\\s?(?:Pro|Max)?|Exynos\\s?\\d+[A-Za-z0-9]*|Tensor\\s?G?\\d+[A-Za-z0-9]*|猎户座\\s?\\d+[A-Za-z0-9]*)';
    const re = new RegExp('(?:搭载|采用|配备|内置)(?:了)?\\s*' + chip, 'i');
    const m = re.exec(text);
    if (!m) return '';
    let s = m[1].replace(/\s+/g, ' ').trim();
    s = s.replace(/(?:八核|四核|六核|十核|处理器|芯片|移动平台).*$/g, '').trim();
    return formatChipName(s);
  });
}

/* ============================================================
 *  规范化字段（用于对比图的 8 个标准行）
 * ============================================================ */
function cleanComma(s) {
  return String(s || '').replace(/，/g, ',').replace(/、/g, ',').replace(/；/g, ';').trim();
}

function formatOs(os, p) {
  let s = String(os || '').trim();
  if (!s) return '';
  s = s.replace(/^Xiaomi\s+(HyperOS)/i, '$1');
  if (/^HarmonyOS\s+\d+(\.\d+)?$/i.test(s)) {
    if (/^HarmonyOS\s+\d+$/i.test(s)) s = s.replace(/(\d+)$/, '$1.0');
    return s.replace(/^harmonyos/i, 'HarmonyOS');
  }
  return s;
}

function formatScreen(p) {
  const size = String(p['屏幕尺寸'] || '').replace(/\s+/g, '');
  let res = String(p['分辨率'] || '').replace(/\s*px\s*$/i, '').replace(/\s*[xX*]\s*/g, '×').trim();
  let mat = cleanComma(p['屏幕材质']).split(',')[0].trim();
  if (/OLED/i.test(mat)) mat = 'OLED';
  else if (/LCD/i.test(mat)) mat = 'LCD';
  const rawRefresh = String(p['屏幕刷新率'] || '').replace(/[>＞]/g, '').trim();
  const ltpo = /LTPO/i.test(rawRefresh + ' ' + (p['其他屏幕参数'] || '') + ' ' + (p['屏幕类型'] || '')) || /1\s*[-–~至]\s*120/.test(rawRefresh);
  let refresh = '';
  if (/1\s*[-–~至]\s*120/.test(rawRefresh)) refresh = (ltpo ? 'LTPO ' : '') + '1–120Hz';
  else {
    const rm = rawRefresh.match(/(\d+(?:\.\d+)?)\s*Hz/i);
    if (rm) refresh = rm[1] + 'Hz';
  }
  return [size, res, mat, refresh].filter(Boolean).join(' ');
}

function formatBattery(p, pc) {
  let cap = String(p['电池容量'] || '').replace(/\s*大电池\s*/g, '').trim();
  const cm = cap.match(/(\d{3,5})\s*mAh/i);
  if (cm) cap = cm[1] + 'mAh';
  if (!cap && pc && pc.rows) {
    const pcCap = String(pc.rows['电池容量'] || '').trim();
    const pcm = pcCap.match(/(\d{3,5})\s*mAh/i);
    if (pcm) cap = pcm[1] + 'mAh';
  }
  let wired = '';
  const wiredRaw = String(p['有线充电'] || pc && pc.rows && pc.rows['充电'] || '').replace(/[>＞]/g, '').trim();
  if (wiredRaw) {
    const wm = wiredRaw.match(/(\d+(?:\.\d+)?)\s*w/i);
    if (wm) wired = wm[1] + 'W有线';
    else if (/不支持/.test(wiredRaw)) wired = '';
    else if (/支持/.test(wiredRaw)) wired = '有线充电';
    else wired = wiredRaw;
  }
  let wireless = '';
  const wRaw = String(p['无线充电'] || '').replace(/[>＞]/g, '').trim();
  if (wRaw) {
    if (/不支持/.test(wRaw)) wireless = '不支持无线';
    else {
      const wm = wRaw.match(/(\d+(?:\.\d+)?)\s*w/i);
      if (wm) wireless = wm[1] + 'W无线';
      else if (/MagSafe/i.test(wRaw)) wireless = 'MagSafe无线充电';
      else if (/支持/.test(wRaw) || /无线/.test(wRaw)) wireless = '无线充电';
    }
  }
  const plain = [cap, wired, wireless].filter(Boolean).join(' | ');
  if (!plain) return { value: '', markup: '' };
  const markupParts = [];
  if (cap) markupParts.push('{o}' + cap + '{/}');
  if (wired) markupParts.push(wired);
  if (wireless) markupParts.push(wireless);
  return { value: plain, markup: markupParts.join(' | ') };
}

function parseCameraEntries(str) {
  const s = String(str || '');
  const re = /(后置摄像头|前置摄像头)\s*(\d+)\s*[：:]\s*/g;
  const matches = [];
  let m;
  while ((m = re.exec(s))) matches.push({ type: m[1], idx: Number(m[2]), start: m.index, contentStart: re.lastIndex });
  const out = { rear: {}, front: {} };
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const end = i + 1 < matches.length ? matches[i + 1].start : s.length;
    const text = s.slice(cur.contentStart, end).replace(/[;；]+$/g, '').trim();
    const target = cur.type === '后置摄像头' ? out.rear : out.front;
    target[cur.idx] = text;
  }
  return out;
}

function formatCameras(p, which) {
  const names = parseCameraEntries(p['摄像头名称'] || '');
  const pixels = parseCameraEntries(p['像素'] || '');
  const nmap = which === 'rear' ? names.rear : names.front;
  const pmap = which === 'rear' ? pixels.rear : pixels.front;
  const keys = Array.from(new Set(Object.keys(nmap).concat(Object.keys(pmap)))).sort((a, b) => Number(a) - Number(b));
  const parts = [];
  for (const k of keys) {
    let pix = String(pmap[k] || '').replace(/像素/g, '').trim();
    let name = String(nmap[k] || '').replace(/摄像头|镜头/g, '').replace(/多光谱通道/g, '').replace(/大光圈/g, '').replace(/防抖/g, '').replace(/摄像$/g, '').trim();
    name = name.replace(/\s+/g, ' ');
    if (pix && name) parts.push(pix + ' ' + name);
    else if (pix) parts.push(pix + (which === 'front' ? ' 前置镜头' : ' 镜头'));
    else if (name) parts.push(name);
  }
  if (parts.length) return parts.join(' + ');
  // 兜底：ZOL 部分机型使用「后置摄像头」「前置摄像头」单独字段
  if (which === 'rear') {
    const singles = ['后置摄像头', '后置摄像头2', '后置摄像头3', '后置摄像头4'].map(k => p[k]).filter(Boolean);
    if (singles.length) return singles.join(' + ');
  } else {
    const singles = ['前置摄像头', '前置摄像头2'].map(k => p[k]).filter(Boolean);
    if (singles.length) return singles.join(' + ');
  }
  return '';
}

async function huaweiSatelliteLookup(modelName) {
  if (!/华为|HUAWEI|nova|pura|mate/i.test(modelName)) return '';
  let slug = String(modelName).toLowerCase().replace(/华为|huawei/g, '').replace(/[^a-z0-9]+/g, '');
  if (!slug) return '';
  return cached('huawei:sat:' + slug, async () => {
    const url = 'https://consumer.huawei.com/cn/phones/' + slug + '/specs/';
    let html;
    try { html = await fetchHtml(url, { timeout: 8000, retries: 0, label: '华为官网规格请求失败' }); }
    catch (e) { return ''; }
    const text = stripTagsKeepText(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));
    const idx = text.indexOf('卫星通信');
    if (idx < 0) return '';
    const seg = text.slice(idx, idx + 320);
    const hasTiantong = /天通卫星(?:通话|通信)/.test(seg);
    const hasBeidouPic = /北斗卫星图片消息|北斗图片消息/.test(seg);
    const hasBeidou = /北斗卫星(?:图片)?消息|北斗消息/.test(seg);
    if (hasTiantong && hasBeidou) return '天通卫星通话 + ' + (hasBeidouPic ? '北斗卫星图片消息' : '北斗卫星消息');
    if (hasTiantong) return '天通卫星通话';
    if (hasBeidou) return hasBeidouPic ? '北斗卫星图片消息' : '北斗卫星消息';
    if (/不支持|无卫星/.test(seg)) return '不支持';
    return '';
  });
}

function buildCanonical(params, ctx) {
  const p = params || {};
  const pc = ctx.pconline || null;
  const pcRows = pc && pc.rows ? pc.rows : {};
  let notes = [];

  let cpu = p['CPU型号'] || p['处理器'] || p['CPU'] || '';
  if (!cpu && pcRows['CPU']) {
    cpu = pcRows['CPU'].replace(/点击.*$/g, '').trim();
    notes.push('处理器由太平洋电脑网补全');
  }
  if (!cpu && ctx.baiduChip) {
    cpu = ctx.baiduChip;
    notes.push('处理器由网络搜索补全');
  }
  cpu = formatChipName(cpu);
  if (!cpu) cpu = '官方未公布';

  const os = formatOs(p['操作系统'] || p['出厂系统内核'] || pcRows['操作系统'] || '', p) || '暂无数据';

  const screen = formatScreen(p) || '暂无数据';

  const batteryObj = formatBattery(p, pc);
  if (batteryObj.value && !p['电池容量'] && pcRows['电池容量']) notes.push('电池容量由太平洋电脑网补全');
  const battery = batteryObj.value || '暂无数据';

  let rear = formatCameras(p, 'rear');
  let front = formatCameras(p, 'front');
  // PConline 兜底（部分机型 ZOL 相机字段不全）
  if (!rear && pcRows) {
    const arr = ['后置摄像头', '后置摄像头2', '后置摄像头3', '后置摄像头4'].map(k => pcRows[k]).filter(Boolean);
    if (arr.length) { rear = arr.join(' + '); notes.push('后置影像由太平洋电脑网补全'); }
  }
  if (!front && pcRows) {
    const arr = ['前置摄像头', '前置摄像头2'].map(k => pcRows[k]).filter(Boolean);
    if (arr.length) { front = arr.join(' + '); notes.push('前置影像由太平洋电脑网补全'); }
  }
  rear = rear || '暂无数据';
  front = front || '暂无数据';

  const otherText = [p['其他功能'], p['其他网络参数'], p['三防功能'], p['使用场景'], p['特色功能']].filter(Boolean).join(' ');
  const satParts = [];
  if (/天通卫星/.test(otherText)) satParts.push(/天通卫星通话/.test(otherText) ? '天通卫星通话' : '天通卫星通信');
  if (/北斗卫星消息|北斗消息/.test(otherText)) satParts.push('北斗卫星消息');
  if (/卫星通话|卫星通信/.test(otherText) && !satParts.length) {
    const sm = otherText.match(/[^，,、；;。\s]{0,8}卫星[^，,、；;。\s]{0,8}/);
    if (sm) satParts.push(sm[0]);
  }
  let satellite = satParts.length ? Array.from(new Set(satParts)).join(' + ') : '';
  if (!satellite && ctx.satelliteOverride) {
    satellite = ctx.satelliteOverride;
    notes.push('卫星通信由品牌官网补全');
  }
  if (!satellite && ctx.satelliteChecked) satellite = '暂无数据';
  if (!satellite) satellite = '不支持';

  const feats = [];
  const ipm = String(p['三防功能'] || '').match(/IP\s?\d{2}(?:\s*[&＆]\s*IP\s?\d{2})?/i);
  if (ipm) feats.push(ipm[0].replace(/\s+/g, '').toUpperCase());
  else if (/支持/.test(p['三防功能'] || '')) feats.push('防尘抗水');
  if (satParts.length) feats.push.apply(feats, Array.from(new Set(satParts)));
  if (/支持/.test(p['NFC'] || '')) feats.push('NFC');
  if (/支持/.test(p['红外功能'] || '')) feats.push('红外遥控');
  if (/立体声|双扬声器/.test(p['扬声器'] || '')) feats.push('立体声双扬声器');
  const wFeatRaw = String(p['无线充电'] || '').replace(/[>＞]/g, '').trim();
  if (wFeatRaw && !/不支持/.test(wFeatRaw)) {
    const wm = wFeatRaw.match(/(\d+(?:\.\d+)?)\s*w/i);
    if (wm) feats.push(wm[1] + 'W无线充电');
    else if (/MagSafe/i.test(wFeatRaw)) feats.push('MagSafe无线充电');
    else if (/支持|无线/.test(wFeatRaw)) feats.push('无线充电');
  }
  const extra = cleanComma(p['其他功能']).split(/[,;]/).map(s => s.trim()).filter(s => s && s.length >= 3 && s.length <= 12 && !/卫星|AI|小艺|主题|魔法|摘要|翻译|降噪|隔空|扫码|随身|支付|手势|碰一碰|护眼|动态照片|智控键|闪拍|人像|夜景|微距|高像素|延时|全景|滤镜|抓拍|声控|连拍|水印|短视频|风噪/.test(s));
  for (const e of extra) { if (feats.length >= 6) break; if (!feats.includes(e)) feats.push(e); }
  const features = feats.length ? Array.from(new Set(feats)).slice(0, 6).join(' · ') : '暂无数据';

  let priceNum = String(ctx.refPrice || '').replace(/[^\d.]/g, '').replace(/\.0+$/, '');
  if (!priceNum) priceNum = String(p['电商报价'] || '').replace(/[^\d.]/g, '').replace(/\.0+$/, '');
  const price = priceNum ? '￥' + priceNum + ' 起' : '暂无数据';
  const priceMarkup = priceNum ? '{o}￥' + priceNum + '{/} 起' : '暂无数据';

  const mk = v => ({ value: v, markup: v });
  return {
    cpu: mk(cpu),
    os: mk(os),
    screen: mk(screen),
    battery: { value: battery, markup: batteryObj.markup || battery },
    rearCamera: mk(rear),
    frontCamera: mk(front),
    satellite: mk(satellite),
    features: mk(features),
    price: { value: price, markup: priceMarkup },
    notes: Array.from(new Set(notes))
  };
}

/* ============================================================
 *  机型详情 / 配色图片
 * ============================================================ */
const phoneCtxCache = new Map();

function extractVariant(titlePrefix, params) {
  let v = [params['RAM容量'], params['ROM容量']].filter(Boolean).join('+');
  if (!v) {
    const m = String(titlePrefix || '').match(/(\d+GB(?:\s*[\/+]\s*\d+(?:GB|TB))?|\d+TB)/i);
    if (m) v = m[1].replace(/\s+/g, '');
  }
  return v || '';
}

function fallbackNameFromTitle(titlePrefix) {
  let s = String(titlePrefix || '').trim();
  s = s.replace(/\s*\d+GB(?:\s*[\/+]\s*\d+(?:GB|TB))?\s*$/i, '').replace(/\s*\d+TB\s*$/i, '').trim();
  s = s.replace(/^([\u4e00-\u9fa5]+)(?=[A-Za-z0-9])/, '$1 ');
  return s;
}

/* ============================================================
 *  官网补全：ZOL 缺少无线充电 / 卫星 / 特色功能时，用品牌官网补齐
 * ============================================================ */
function splitFeatStr(v) {
  return String(v || '').split(/\s*·\s*/).map(function (x) { return x.trim(); }).filter(function (x) { return x && x !== '暂无数据'; });
}
function mergeOfficialIntoCanonical(zol, off, notes) {
  if (!zol || !off) return;
  var mk = function (v) { return { value: v, markup: v }; };
  // 电池/充电：ZOL 缺无线充电时用官网版本（官网含完整有线+无线）
  var zolBat = (zol.battery && zol.battery.value) || '';
  var offBat = (off.battery && off.battery.value) || '';
  var hasWireless = function (s) { return /无线|MagSafe|Qi\s*无线/i.test(String(s || '')); };
  if (offBat && offBat !== '暂无数据' && ((!hasWireless(zolBat) && hasWireless(offBat)) || zolBat === '暂无数据')) {
    zol.battery = { value: offBat, markup: (off.battery && off.battery.markup) || offBat };
    notes.push('电池/充电由品牌官网补全');
  }
  // 卫星通信
  var badSat = function (v) { return !v || v === '暂无数据' || v === '不支持'; };
  var zolSat = (zol.satellite && zol.satellite.value) || '';
  var offSat = (off.satellite && off.satellite.value) || '';
  if (badSat(zolSat) && !badSat(offSat)) {
    zol.satellite = { value: offSat, markup: (off.satellite && off.satellite.markup) || offSat };
    notes.push('卫星通信由品牌官网补全');
  }
  // 特色功能：合并并按 IP → 卫星 → 其余 排序，最多 6 项
  var zf = splitFeatStr(zol.features && zol.features.value);
  var of = splitFeatStr(off.features && off.features.value);
  if (of.length) {
    var merged = zf.slice();
    of.forEach(function (item) {
      if (!merged.some(function (y) { return y === item || y.indexOf(item) >= 0 || item.indexOf(y) >= 0; })) merged.push(item);
    });
    var isIp = function (x) { return /^IP\s?\d{2}/i.test(x); };
    var isSat = function (x) { return /卫星/.test(x); };
    var ordered = merged.filter(isIp).concat(merged.filter(isSat), merged.filter(function (x) { return !isIp(x) && !isSat(x); }));
    var seen = {};
    ordered = ordered.filter(function (x) { if (seen[x]) return false; seen[x] = 1; return true; }).slice(0, 6);
    if (ordered.join(' · ') !== zf.join(' · ')) {
      zol.features = mk(ordered.join(' · '));
      notes.push('特色功能由品牌官网补全');
    }
  }
  // 处理器 / 系统 / 屏幕 / 影像兜底
  var fill = function (key, label) {
    var cur = (zol[key] && zol[key].value) || '';
    var nv = (off[key] && off[key].value) || '';
    if ((!cur || cur === '暂无数据' || cur === '官方未公布') && nv && nv !== '暂无数据') {
      zol[key] = { value: nv, markup: (off[key] && off[key].markup) || nv };
      notes.push(label + '由品牌官网补全');
    }
  };
  fill('cpu', '处理器'); fill('os', '系统'); fill('screen', '屏幕');
}

async function enrichWithOfficial(canonical, modelName, notes) {
  try {
    var res = await official.searchOfficial(modelName);
    var first = res && res.results && res.results[0];
    if (!first) return;
    var off = await official.getDetail(first.id);
    if (off && off.canonical) mergeOfficialIntoCanonical(canonical, off.canonical, notes);
  } catch (e) { /* 官网不可用时保持 ZOL 数据 */ }
}

async function getPhoneDetail(id) {
  id = String(id || '').replace(/[^\d]/g, '');
  if (!id) throw new Error('缺少机型编号');
  return cached('zol:phone:' + id, async () => {
    const base = 'https://detail.zol.com.cn';
    const productUrl = base + '/cell_phone/index' + id + '.shtml';
    const prodHtml = await fetchHtml(productUrl, { timeout: 12000, label: '机型页面请求失败' });
    const prod = parseZolProduct(prodHtml, id);

    const [paramRes, picRes] = await Promise.all([
      fetchHtml(base + prod.paramPath, { timeout: 12000, label: '参数页请求失败' }).catch(() => ''),
      fetchHtml(base + prod.picPath, { timeout: 12000, label: '图库页请求失败' }).catch(() => '')
    ]);
    const params = paramRes ? parseZolParams(paramRes) : {};
    const colors = picRes ? parseZolColors(picRes) : [];

    // 官方「外观图」分类（干净渲染图），用于把各配色中的棚拍图排到最前
    let appearance = [];
    if (picRes) {
      const appPath = prod.picPath.replace(/pic\.shtml(\?.*)?$/i, 'pic_15549_1.shtml');
      try {
        const appHtml = await fetchHtml(base + appPath, { timeout: 9000, label: '外观图请求失败' });
        appearance = parsePictureList(appHtml);
      } catch (e) { appearance = []; }
    }

    let modelName = String(params['产品型号'] || '').trim();
    if (!modelName) modelName = fallbackNameFromTitle(prod.titlePrefix) || prod.titlePrefix || ('手机 ' + id);
    modelName = modelName.replace(/\s+/g, ' ').trim();
    modelName = modelName.replace(/\s*(报价|参数|图片|评测|怎么样|价格)$/g, '').trim();
    if (/^苹果\s*iPhone/i.test(modelName)) modelName = modelName.replace(/^苹果\s*/i, '');
    if (/^xiaomi\s+/i.test(modelName)) modelName = modelName.replace(/^xiaomi\s+/i, 'Xiaomi ');
    if (/^huawei\s+/i.test(modelName)) modelName = modelName.replace(/^huawei\s+/i, 'HUAWEI ');
    const variant = extractVariant(prod.titlePrefix, params);
    const refPrice = prod.refPrice || String(params['电商报价'] || '').replace(/[^\d.]/g, '');

    const needCpu = !params['CPU型号'];
    const needBattery = !params['电池容量'];
    const otherAll = [params['其他功能'], params['其他网络参数'], params['三防功能'], params['使用场景'], params['特色功能']].filter(Boolean).join(' ');
    const needSatellite = !/天通卫星|北斗卫星消息|北斗卫星图片消息|北斗消息/.test(otherAll);
    const isHuawei = /华为|HUAWEI|nova|pura|mate/i.test(modelName);
    let pconline = null;
    let baiduChip = '';
    let satelliteOverride = '';
    const tasks = [];
    if (needBattery || (!params['操作系统'] && !params['CPU型号'])) {
      tasks.push(pconlineLookup(modelName).then(r => { pconline = r; }).catch(() => {}));
    }
    if (needCpu) {
      tasks.push(baiduCpuLookup(modelName).then(r => { baiduChip = r; }).catch(() => {}));
    }
    if (needSatellite && isHuawei) {
      tasks.push(huaweiSatelliteLookup(modelName).then(r => { satelliteOverride = r; }).catch(() => {}));
    }
    if (tasks.length) await Promise.all(tasks);

    const canonical = buildCanonical(params, {
      refPrice: refPrice,
      pconline: pconline,
      baiduChip: baiduChip,
      modelName: modelName,
      variant: variant,
      satelliteOverride: satelliteOverride,
      satelliteChecked: needSatellite && isHuawei
    });
    // 华为机型：ZOL 缺少无线充电 / 卫星 / 特色功能时，用华为官网补齐
    if (isHuawei) {
      const batVal = (canonical.battery && canonical.battery.value) || '';
      const satVal = (canonical.satellite && canonical.satellite.value) || '';
      const featVal = (canonical.features && canonical.features.value) || '';
      if (!/无线/.test(batVal) || /暂无数据|不支持/.test(satVal) || /暂无数据/.test(featVal)) {
        await enrichWithOfficial(canonical, modelName, canonical.notes || (canonical.notes = []));
      }
    }
    const notes = canonical.notes || [];
    delete canonical.notes;

    let colorList = colors.slice(0, 10);
    if (!colorList.length) {
      colorList = [{ code: 'main', name: '默认配色', hex: '#9aa0a7', count: 1, path: '' }];
    }

    const ctx = {
      id: id,
      productUrl: productUrl,
      picPath: prod.picPath,
      mainImage: prod.mainImage,
      appearance: appearance,
      colorMap: {},
      colors: colorList.map(c => ({ code: c.code, name: c.name, hex: c.hex, count: c.count, path: c.path }))
    };
    for (const c of ctx.colors) ctx.colorMap[c.code] = c;
    phoneCtxCache.set(id, { ts: Date.now(), ctx: ctx });

    return {
      id: id,
      name: modelName,
      variant: variant,
      price: canonical.price.value,
      colors: ctx.colors.map(c => ({ code: c.code, name: c.name, hex: c.hex, count: c.count })),
      canonical: canonical,
      notes: notes,
      source: { name: 'ZOL中关村在线', url: productUrl }
    };
  });
}

async function getPhoneContext(id) {
  id = String(id || '');
  const rec = phoneCtxCache.get(id);
  if (rec && Date.now() - rec.ts < CACHE_TTL) return rec.ctx;
  await getPhoneDetail(id);
  const fresh = phoneCtxCache.get(id);
  if (!fresh) throw new Error('未找到该机型的图库信息');
  return fresh.ctx;
}

async function getColorImages(id, code) {
  id = String(id || '').replace(/[^\d]/g, '');
  code = String(code || '').replace(/[^\w-]/g, '');
  return cached('zol:color:' + id + ':' + code, async () => {
    const ctx = await getPhoneContext(id);
    const color = ctx.colorMap[code];
    if (!color) { const e = new Error('未找到该配色'); e.status = 404; throw e; }
    let fulls = [];
    if (code === 'main') {
      if (ctx.mainImage) fulls = [normalizeZolImage(ctx.mainImage)];
    } else {
      let pageUrl = color.path;
      if (!pageUrl) {
        pageUrl = 'https://detail.zol.com.cn' + ctx.picPath.replace(/pic\.shtml(\?.*)?$/i, 'pic_' + code + '_1.shtml');
      }
      const html = await fetchHtml(pageUrl, { timeout: 12000, label: '配色图库请求失败' });
      const colorImgs = parsePictureList(html);
      const set = new Set(colorImgs);
      const appSet = new Set(ctx.appearance || []);
      const ranked = [];
      for (const u of (ctx.appearance || [])) { if (set.has(u) && !ranked.includes(u)) ranked.push(u); }
      for (const u of colorImgs) { if (!appSet.has(u) && !ranked.includes(u)) ranked.push(u); }
      fulls = ranked;
    }
    return {
      color: { code: color.code, name: color.name, hex: color.hex, count: color.count },
      total: fulls.length,
      images: fulls.slice(0, 12).map(u => ({ full: u, thumb: toThumbUrl(u) }))
    };
  });
}

/* ============================================================
 *  vivo 官网备用数据源（ZOL 未收录的机型，例如 vivo X300s）
 * ============================================================ */
const vivoCtxCache = new Map();

function vivoSlugFromQuery(q) {
  let s = String(q || '').toLowerCase();
  if (!/vivo|iqoo/.test(s)) return '';
  // iQOO 机型同样使用 vivo 官网参数页（如 iqoo15）
  s = s.replace(/vivo/g, ' ');
  // 去掉容量/版本描述，例如 12GB+256GB、512GB、1TB
  s = s.replace(/\d+\s*(?:gb|tb)(?:\s*[+\/]\s*\d+\s*(?:gb|tb))?/g, ' ');
  s = s.replace(/\b\d+\s*[+]\s*\d+\b/g, ' ');
  s = s.replace(/[（(][^（）()]*[）)]/g, ' ');
  s = s.replace(/(全网通|官方标配|行货|国行|手机|新品|5g|4g)/g, ' ');
  s = s.replace(/[^a-z0-9]+/g, '');
  return s;
}

function vivoCleanLines(html) {
  let s = String(html || '');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s).replace(/\u00a0/g, ' ');
  return s.split(/\n+/).map(function (x) { return x.replace(/[ \t]+/g, ' ').trim(); }).filter(Boolean);
}

function parseVivoPage(html, slug) {
  const title = stripTagsKeepText((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || ['', ''])[1]);
  let name = title.split(/\s*[-–|]\s*/)[0].trim();
  name = name.replace(/\s+(专业影像旗舰|影像旗舰|旗舰|系列|新品|官方).*$/g, '').trim();
  if (/^iqoo/i.test(slug) || /^iqoo/i.test(name)) { if (!/^iqoo/i.test(name)) name = 'iQOO ' + name.replace(/^vivo\s*/i, ''); }
  else if (!/^vivo/i.test(name)) name = 'vivo ' + (slug || '').toUpperCase();

  const params = {};
  const multi = {};
  const sections = html.split(/<li[^>]*class="[^"]*parameter-item[^"]*"[^>]*>/i).slice(1);
  for (const chunk of sections) {
    const secM = chunk.match(/<h2[^>]*class="[^"]*parameter-title[^"]*"[^>]*>([\s\S]*?)<\/h2>/i);
    const section = secM ? stripTagsKeepText(secM[1]) : '';
    const items = chunk.split(/<li[^>]*class="[^"]*attr-item[^"]*"[^>]*>/i).slice(1);
    for (const item of items) {
      const nm = item.match(/<p[^>]*class="[^"]*attr-item-name[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
      const key = nm ? stripTagsKeepText(nm[1]) : section;
      const contentM = item.match(/<div[^>]*class="[^"]*more-text-content[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
      if (!key || !contentM) continue;
      const lines = vivoCleanLines(contentM[1]);
      if (!lines.length) continue;
      if (!(key in params)) params[key] = lines.join(' ');
      if (!(key in multi)) multi[key] = lines;
      if (section && !(section + '/' + key in params)) params[section + '/' + key] = lines.join(' ');
    }
  }

  // 颜色：DOM 列表中的图片 + 内嵌数据中的色值
  const hexByName = {};
  const hexRe = /"(#[0-9a-fA-F]{6})"\s*,\s*"([^"]+)"\s*,\s*"(https:[^"]+)"/g;
  let hm;
  while ((hm = hexRe.exec(html))) hexByName[hm[2]] = hm[1];
  const colors = [];
  const colorRe = /<li[^>]*class="[^"]*color-image-item[^"]*"[^>]*>[\s\S]*?<img[^>]*src="([^"]+)"[^>]*alt="([^"]*)"/gi;
  let cm;
  while ((cm = colorRe.exec(html))) {
    const img = cm[1];
    const alt = cm[2];
    const nm = (alt.match(/[（(]([^）)]+)[）)]/) || [null, alt])[1].trim();
    if (!nm || colors.some(c => c.name === nm)) continue;
    colors.push({
      code: 'v' + colors.length,
      name: nm,
      hex: hexByName[nm] || '#9AA4B3',
      count: 1,
      path: img.indexOf('//') === 0 ? 'https:' + img : img
    });
  }

  // 价格与版本
  let variant = '';
  let priceNum = '';
  const priceLines = multi['建议零售价'] || [];
  for (const line of priceLines) {
    const pm = line.match(/^(.*?)[：:]\s*([\d,]+(?:\.\s*\d+)?)\s*元/);
    if (!pm) continue;
    let label = pm[1].trim();
    const par = label.match(/[（(]([^）)]+)[）)]/);
    if (par) label = par[1].trim();
    else label = label.replace(/^vivo\s+[A-Za-z0-9]+\s*/i, '').replace(/^全网通\s*/,'').trim();
    variant = label;
    priceNum = pm[2].replace(/[,\s]/g, '').replace(/\.0+$/, '');
    break;
  }

  return { name: name, params: params, multi: multi, colors: colors, variant: variant, priceNum: priceNum, title: title };
}

function vivoGet(p, names) {
  for (const n of names) {
    if (p[n]) return p[n];
  }
  return '';
}

function buildVivoCanonical(vp, slug, sourceUrl) {
  const p = vp.params || {};
  const m = vp.multi || {};
  const notes = [];

  const cpu = formatChipName(vivoGet(p, ['CPU型号', '处理器', 'CPU'])) || '官方未公布';
  let os = vivoGet(p, ['操作系统']);
  {
    const rawOs = os || stripTagsKeepText(Object.values(p).join(' ') + ' ' + (vp.title || ''));
    const om = rawOs.match(/基于\s*Android\s*(\d+)\s*开发的\s*(OriginOS\s*\d+(?:\.\d+)?)/i) || rawOs.match(/(OriginOS\s*\d+(?:\.\d+)?)/i);
    if (om) os = om[2] ? om[2] + '（Android ' + om[1] + '）' : om[1];
  }
  os = os || '暂无数据';

  const size = vivoGet(p, ['尺寸（英寸）', '尺寸(英寸)', '屏幕尺寸']);
  let res = vivoGet(p, ['分辨率']).replace(/\s*[xX*×]\s*/g, '×').replace(/像素/g, '').trim();
  const mat = vivoGet(p, ['屏幕材质']);
  let refresh = vivoGet(p, ['刷新率', '屏幕刷新率']).replace(/\s+/g, '');
  refresh = refresh.replace(/(\d+)\s*[-–~至]\s*(\d+)\s*Hz/i, '$1–$2Hz');
  if (refresh && !/^[\d.–-]+Hz$/i.test(refresh)) { const rm = refresh.match(/(\d+)\s*Hz/i); if (rm) refresh = rm[1] + 'Hz'; }
  const screen = [size, res, mat, refresh].filter(Boolean).join(' ') || '暂无数据';

  const capRaw = vivoGet(p, ['电池容量']);
  const capM = capRaw.match(/典型容量[：:]\s*(\d{3,5})\s*mAh/i) || capRaw.match(/(\d{3,5})\s*mAh/i);
  const cap = capM ? capM[1] + 'mAh' : '';
  const charge = vivoGet(p, ['充电规格', '充电']);
  let wired = '';
  let wireless = '';
  const wm = charge.match(/(\d+(?:\.\d+)?)\s*W[^，,。;；\n]{0,8}?(?:有线|闪充|快充)/i);
  if (wm) wired = wm[1] + 'W有线';
  const wwm = charge.match(/(\d+(?:\.\d+)?)\s*W\s*无线/i);
  if (wwm) wireless = wwm[1] + 'W无线';
  const bparts = [];
  const bmark = [];
  if (cap) { bparts.push(cap); bmark.push('{o}' + cap + '{/}'); }
  if (wired) { bparts.push(wired); bmark.push(wired); }
  if (wireless) { bparts.push(wireless); bmark.push(wireless); }
  const battery = bparts.length ? bparts.join(' | ') : '暂无数据';
  const batteryMarkup = bmark.length ? bmark.join(' | ') : battery;

  const rearLines = m['后置摄像头像素'] || (p['后置摄像头像素'] ? [p['后置摄像头像素']] : []);
  const rearParts = rearLines.map(function (line) {
    return line.replace(/^(\d+(?:\.\d+)?(?:万|亿))像素/, '$1 ')
      .replace(/蔡司\d+(?:\.\d+)?(?:万|亿)/g, '蔡司')
      .replace(/像素/g, '')
      .replace(/\s+/g, ' ').trim();
  }).filter(Boolean);
  const rearCamera = rearParts.length ? rearParts.join(' + ') : '暂无数据';

  const frontRaw = vivoGet(p, ['前置摄像头像素']);
  const frontClean = frontRaw.replace(/像素/g, '').trim();
  const frontCamera = frontClean ? (/\d/.test(frontClean) && frontClean.split(/\s+/).length === 1 ? frontClean + ' 前置镜头' : frontClean) : '暂无数据';

  const otherText = Object.values(p).join(' ');
  const satParts = [];
  if (/天通卫星/.test(otherText)) satParts.push(/天通卫星通话/.test(otherText) ? '天通卫星通话' : '天通卫星通信');
  if (/北斗卫星消息|北斗卫星图片消息|北斗消息/.test(otherText)) satParts.push(/北斗卫星图片消息/.test(otherText) ? '北斗卫星图片消息' : '北斗卫星消息');
  const satellite = satParts.length ? Array.from(new Set(satParts)).join(' + ') : '不支持';

  const feats = [];
  if (/双扬声器|立体声/.test(vivoGet(p, ['音乐播放器', '扬声器']))) feats.push('立体声双扬声器');
  if (/支持/.test(vivoGet(p, ['NFC', 'NFC功能']))) feats.push('NFC');
  if (/红外遥控|红外功能/.test(otherText)) feats.push('红外遥控');
  if (wireless) feats.push(wireless.replace('无线', '无线充电'));
  if (/3D超声波|超声波/.test(otherText)) feats.push('3D超声波指纹');
  const features = feats.length ? Array.from(new Set(feats)).slice(0, 6).join(' · ') : '暂无数据';

  const price = vp.priceNum ? '￥' + vp.priceNum + ' 起' : '暂无数据';
  const priceMarkup = vp.priceNum ? '{o}￥' + vp.priceNum + '{/} 起' : '暂无数据';

  const mk = v => ({ value: v, markup: v });
  return {
    cpu: mk(cpu), os: mk(os), screen: mk(screen),
    battery: { value: battery, markup: batteryMarkup },
    rearCamera: mk(rearCamera), frontCamera: mk(frontCamera),
    satellite: mk(satellite), features: mk(features),
    price: { value: price, markup: priceMarkup },
    notes: notes
  };
}

async function getVivoDetail(slug) {
  slug = String(slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!slug) throw new Error('缺少机型标识');
  return cached('vivo:detail:' + slug, async () => {
    const sourceUrl = 'https://www.vivo.com.cn/vivo/param/' + slug;
    const html = await fetchHtml(sourceUrl, { timeout: 10000, retries: 0, label: 'vivo 官网页面请求失败' });
    if (!/color-image-item|parameter-title|attr-item-name/.test(html)) {
      const err = new Error('vivo 官网未找到该机型'); err.status = 404; throw err;
    }
    const vp = parseVivoPage(html, slug);
    const canonical = buildVivoCanonical(vp, slug, sourceUrl);
    const colors = vp.colors.length ? vp.colors : [{ code: 'v0', name: '官方配色', hex: '#9AA4B3', count: 1, path: '' }];
    const id = 'vivo:' + slug;
    const ctx = { id: id, slug: slug, colors: colors, colorMap: {}, sourceUrl: sourceUrl };
    for (const c of colors) ctx.colorMap[c.code] = c;
    vivoCtxCache.set(slug, { ts: Date.now(), ctx: ctx });
    return {
      id: id,
      name: vp.name,
      variant: vp.variant,
      price: canonical.price.value,
      colors: colors.map(c => ({ code: c.code, name: c.name, hex: c.hex, count: 1 })),
      canonical: canonical,
      notes: ['参数与配色来自 vivo 官网'],
      source: { name: 'vivo 官网', url: sourceUrl }
    };
  });
}

async function getVivoColorImages(slug, code) {
  slug = String(slug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const rec = vivoCtxCache.get(slug);
  let ctx;
  if (rec && Date.now() - rec.ts < CACHE_TTL) ctx = rec.ctx;
  else { await getVivoDetail(slug); ctx = (vivoCtxCache.get(slug) || {}).ctx; }
  if (!ctx) throw new Error('未找到该机型的配色信息');
  const color = ctx.colorMap[code];
  if (!color) { const e = new Error('未找到该配色'); e.status = 404; throw e; }
  const images = color.path ? [{ full: color.path, thumb: color.path }] : [];
  return { color: { code: color.code, name: color.name, hex: color.hex, count: 1 }, total: images.length, images: images };
}

/* ============================================================
 *  HTTP 服务
 * ============================================================ */
function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: message || '请求失败' });
}

function isAllowedImageUrl(u) {
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    return /^[a-z0-9.-]+\.zol-img\.com\.cn$/.test(host) || host === 'cn-exstatic-vivofs.iqoo.com' || /\.vivo\.com\.cn$/.test(host) || official.isAllowedImageHost(host);
  } catch (e) { return false; }
}

async function proxyImage(req, res, urlObj) {
  const target = urlObj.searchParams.get('url') || '';
  if (!isAllowedImageUrl(target)) { sendError(res, 400, '不支持的图片地址'); return; }
  try {
    const { buffer, contentType } = await fetchBuffer(target, {
      timeout: 15000,
      retries: 1,
      accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      referer: /\.zol-img\.com\.cn$/i.test(new URL(target).hostname) ? 'https://detail.zol.com.cn/' : (/(vivo|iqoo)\.com\.cn$/i.test(new URL(target).hostname) ? 'https://www.vivo.com.cn/' : (official.getImageReferer(target) || 'https://www.vivo.com.cn/')),
      label: '图片下载失败'
    });
    res.writeHead(200, {
      'Content-Type': contentType && contentType.indexOf('image/') === 0 ? contentType : 'image/jpeg',
      'Content-Length': buffer.length,
      'Cache-Control': 'public, max-age=86400',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(buffer);
  } catch (e) {
    sendError(res, 502, e.message || '图片下载失败');
  }
}

function serveHtml(req, res) {
  fs.readFile(HTML_FILE, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('未找到 对比图生成器.html，请确认 server.js 与它在同一目录。');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': buf.length,
      'Cache-Control': 'no-cache'
    });
    res.end(buf);
  });
}

async function handleRequest(req, res) {
  const urlObj = new URL(req.url, 'http://127.0.0.1');
  let pathname = urlObj.pathname;
  try { pathname = decodeURIComponent(pathname); } catch (e) {}
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400'
    });
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { sendError(res, 405, '仅支持 GET 请求'); return; }

  try {
    if (pathname === '/' || pathname === '/index.html' || decodeURIComponent(pathname) === '/对比图生成器.html') {
      serveHtml(req, res);
      return;
    }
    if (pathname === '/api/status') {
      sendJson(res, 200, { ok: true, name: '对比图工坊联网服务', version: 1, time: new Date().toISOString() });
      return;
    }
    if (pathname === '/api/search') {
      const q = urlObj.searchParams.get('q') || '';
      if (!q.trim()) { sendError(res, 400, '请输入手机型号'); return; }
      const data = await searchPhones(q);
      sendJson(res, 200, Object.assign({ ok: true }, data));
      return;
    }
    let m = pathname.match(/^\/api\/phone\/([a-z]+:[a-z0-9-]+|\d+)\/color$/i);
    if (m) {
      const code = urlObj.searchParams.get('code') || '';
      if (!code) { sendError(res, 400, '缺少配色编号'); return; }
      const pid = m[1];
      const data = pid.indexOf('vivo:') === 0
        ? await getVivoColorImages(pid.slice(5), code)
        : (official.isOfficialId(pid) ? await official.getColorImages(pid, code) : await getColorImages(pid, code));
      sendJson(res, 200, Object.assign({ ok: true }, data));
      return;
    }
    m = pathname.match(/^\/api\/phone\/([a-z]+:[a-z0-9-]+|\d+)$/i);
    if (m) {
      const pid = m[1];
      const data = pid.indexOf('vivo:') === 0
        ? await getVivoDetail(pid.slice(5))
        : (official.isOfficialId(pid) ? await official.getDetail(pid) : await getPhoneDetail(pid));
      sendJson(res, 200, Object.assign({ ok: true }, data));
      return;
    }
    if (pathname === '/api/img') {
      await proxyImage(req, res, urlObj);
      return;
    }
    sendError(res, 404, '接口不存在');
  } catch (e) {
    console.error('[API ERROR]', req.url, e && e.message ? e.message : e);
    sendError(res, e && e.status ? e.status : 500, (e && e.message ? e.message : '服务处理失败'));
  }
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') exec('cmd /c start "" "' + url + '"');
    else if (process.platform === 'darwin') exec('open "' + url + '"');
    else exec('xdg-open "' + url + '"');
  } catch (e) {}
}

function startServer(port, attempt, options) {
  attempt = attempt || 0;
  options = options || {};
  return new Promise(function (resolve, reject) {
    const server = http.createServer((req, res) => {
      handleRequest(req, res).catch(e => {
        console.error('[SERVER ERROR]', e);
        if (!res.headersSent) sendError(res, 500, '服务处理失败');
        else try { res.end(); } catch (err) {}
      });
    });
    let settled = false;
    server.on('error', err => {
      if (err && err.code === 'EADDRINUSE' && attempt < 12) {
        startServer(port + 1, attempt + 1, options).then(resolve, reject);
      } else if (!settled) {
        settled = true;
        reject(err);
      }
    });
    server.listen(port, '127.0.0.1', () => {
      settled = true;
      const actualPort = server.address().port;
      const url = 'http://127.0.0.1:' + actualPort + '/';
      if (!options.quiet) {
        console.log('┌──────────────────────────────────────────────┐');
        console.log('│  对比图工坊 · 联网服务已启动                 │');
        console.log('│  打开地址：' + url.padEnd(32) + '│');
        console.log('│  保持本窗口开启；按 Ctrl + C 可停止服务      │');
        console.log('└──────────────────────────────────────────────┘');
      }
      if (options.openBrowser !== false && OPEN_BROWSER) openBrowser(url);
      resolve({ server: server, port: actualPort, url: url });
    });
  });
}

if (require.main === module) {
  startServer(DEFAULT_PORT, 0, {}).catch(function (err) {
    console.error('服务启动失败：', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = { startServer: startServer };
