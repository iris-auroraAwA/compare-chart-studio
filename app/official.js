'use strict';

/*
 * 品牌官网备用数据源
 * ------------------------------------------------------------
 * 搜索顺序：先查中关村在线（server.js），没有匹配结果时再调用这里。
 * 当前已接入：华为、荣耀、OPPO、Apple（vivo / iQOO 在 server.js 中单独实现）。
 * 每个适配器返回统一结构，供前端「联网添加手机」直接使用。
 */

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const CACHE_TTL = 30 * 60 * 1000;
const cache = new Map();
const ctxCache = new Map();

/* ============================================================
 *  基础工具
 * ============================================================ */
async function fetchText(url, opts) {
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
        headers: {
          'User-Agent': UA,
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        }
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const ab = await res.arrayBuffer();
      return { text: new TextDecoder('utf-8').decode(Buffer.from(ab)), finalUrl: res.url || url };
    } catch (e) {
      lastErr = e;
      if (attempt < attempts) await new Promise(r => setTimeout(r, 350));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('请求失败');
}

async function probeImage(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(url, { method: 'HEAD', signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': UA, 'Referer': 'https://consumer.huawei.com/' } });
    return res.ok && /image\//i.test(res.headers.get('content-type') || '');
  } catch (e) { return false; } finally { clearTimeout(timer); }
}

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

function decodeEntities(s) {
  const map = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…', middot: '·', times: '×', reg: '®', trade: '™' };
  return String(s == null ? '' : s).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, e) => {
    if (e.charAt(0) === '#') {
      const n = e.charAt(1).toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!isNaN(n) && n >= 0 && n <= 0x10ffff) { try { return String.fromCodePoint(n); } catch (err) { return m; } }
      return m;
    }
    return Object.prototype.hasOwnProperty.call(map, e) ? map[e] : m;
  });
}

function clean(html) {
  return decodeEntities(String(html == null ? '' : html).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanLines(html) {
  let s = String(html == null ? '' : html).replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s).replace(/\u00a0/g, ' ');
  return s.split(/\n+/).map(x => x.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
}

function cleanCam(s) {
  return String(s || '')
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/像素/g, '')
    .replace(/镜头/g, '')
    .replace(/摄像头/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^(\d+(?:\.\d+)?)\s*(万|亿)\s*/, '$1$2 ')
    .replace(/\s+([，,。；;])/g, '$1')
    .trim();
}

function formatChip(s) {
  let out = String(s || '').replace(/[®™\uFE0F]/g, '').replace(/\s+/g, ' ').trim();
  if (!out) return '';
  out = out.replace(/^海思\s+(?=麒麟)/, '');
  out = out.replace(/^MediaTek\s+/i, '联发科 ');
  out = out.replace(/^Qualcomm\s+/i, '高通 ');
  out = out.replace(/(麒麟|骁龙|天玑|猎户座|Exynos|Tensor)\s*(?=\d)/gi, '$1 ');
  out = out.replace(/(\d)\s*(至尊版|领先版)/g, '$1 $2');
  out = out.replace(/\s*(移动平台|旗舰平台|处理器)$/g, '').trim();
  if (/^A\d+\s*(Pro|Max)?$/i.test(out)) out = '苹果 ' + out;
  return out;
}

function colorHex(name) {
  const n = String(name || '');
  const rules = [
    [/黑|曜石|墨|玄/, '#1E2024'], [/白|雪域|零度|浮光白|天际白|霜白/, '#E6EAEF'],
    [/蓝|晴空|冰川/, '#4A8FD9'], [/绿|翡冷|带感|浅草/, '#6FA36B'],
    [/紫|罗兰|梦核|流光|鸢尾/, '#9B7BC9'], [/金|浮光金|晨曦/, '#C7A566'],
    [/银/, '#B8C2CD'], [/灰|雾|钛/, '#7C838C'], [/粉|樱|贝母/, '#E3A9BD'],
    [/红|丹霞|追光|酒红/, '#B94A45'], [/橙|霞光/, '#D9823B'], [/青/, '#4FA8A8']
  ];
  for (const [re, hex] of rules) if (re.test(n)) return hex;
  return '#9AA4B3';
}

function normRes(s) {
  const m = String(s || '').match(/(\d{3,4})\s*[xX×*]\s*(\d{3,4})/);
  return m ? m[1] + '×' + m[2] : String(s || '').replace(/\s+/g, '');
}

function parseRefresh(text) {
  const s = String(text || '');
  const m = s.match(/(\d+)\s*[-–~至]\s*(\d+)\s*Hz/i);
  if (m) return (/(LTPO|自适应)/i.test(s) ? 'LTPO ' : '') + m[1] + '–' + m[2] + 'Hz';
  const m2 = s.match(/(\d+)\s*Hz/i);
  return m2 ? m2[1] + 'Hz' : '';
}

function firstW(text) {
  const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*W/i);
  return m ? m[1] + 'W' : '';
}

/* ============================================================
 *  统一输出结构
 * ============================================================ */
function buildCanonical(info) {
  const cpu = formatChip(info.cpu) || '官方未公布';
  const os = info.os || '暂无数据';
  const screen = [info.screenSize, info.screenRes, info.screenMat, info.screenRefresh].filter(Boolean).join(' ') || '暂无数据';

  let battery = info.batteryText || '';
  let batteryMarkup = battery;
  if (!battery) {
    const cap = info.batteryCap || '';
    const parts = [], marks = [];
    if (cap) { parts.push(cap); marks.push('{o}' + cap + '{/}'); }
    if (info.wired) { parts.push(info.wired); marks.push(info.wired); }
    if (info.wireless) { parts.push(info.wireless); marks.push(info.wireless); }
    battery = parts.length ? parts.join(' | ') : '暂无数据';
    batteryMarkup = marks.length ? marks.join(' | ') : battery;
  }

  const rear = info.rearCamera || '暂无数据';
  const front = info.frontCamera || '暂无数据';
  const satellite = info.satellite || (info.satelliteUnknown ? '暂无数据' : '不支持');
  const feats = Array.from(new Set((info.features || []).filter(Boolean)));
  const features = feats.length ? feats.slice(0, 6).join(' · ') : '暂无数据';
  const price = info.priceNum ? '￥' + info.priceNum + ' 起' : '暂无数据';
  const priceMarkup = info.priceNum ? '{o}￥' + info.priceNum + '{/} 起' : '暂无数据';

  const mk = v => ({ value: v, markup: v });
  return {
    cpu: mk(cpu), os: mk(os), screen: mk(screen),
    battery: { value: battery, markup: batteryMarkup },
    rearCamera: mk(rear), frontCamera: mk(front),
    satellite: mk(satellite), features: mk(features),
    price: { value: price, markup: priceMarkup }
  };
}

function finalizeDetail(prefix, slug, info) {
  const id = prefix + ':' + slug;
  const rawColors = (info.colors && info.colors.length) ? info.colors : [{ name: '官方配色', path: '' }];
  const seen = new Set();
  const colors = [];
  for (const c of rawColors) {
    const name = String(c.name || '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    colors.push({ code: 'v' + colors.length, name: name, hex: c.hex || colorHex(name), count: 1, path: c.path || '' });
  }
  if (!colors.length) colors.push({ code: 'v0', name: '官方配色', hex: '#9AA4B3', count: 1, path: '' });
  const canonical = buildCanonical(info);
  const ctx = { id: id, colors: colors, colorMap: {}, sourceUrl: info.sourceUrl, sourceName: info.sourceName };
  for (const c of colors) ctx.colorMap[c.code] = c;
  ctxCache.set(id, { ts: Date.now(), ctx: ctx });
  return {
    id: id,
    name: info.name,
    variant: info.variant || '',
    price: canonical.price.value,
    colors: colors.map(c => ({ code: c.code, name: c.name, hex: c.hex, count: 1 })),
    canonical: canonical,
    notes: info.notes || [],
    source: { name: info.sourceName, url: info.sourceUrl }
  };
}

/* ============================================================
 *  华为官网
 * ============================================================ */
function huaweiSlug(q) {
  if (!/华为|huawei|nova|pura|mate/i.test(q)) return '';
  let s = String(q).toLowerCase().replace(/华为|huawei/g, ' ');
  s = s.replace(/\d+\s*(?:gb|tb)(?:\s*[+\/]\s*\d+(?:gb|tb))?/g, ' ');
  s = s.replace(/\b\d+\s*[+]\s*\d+\b/g, ' ').replace(/[（(][^）)]*[）)]/g, ' ');
  s = s.replace(/(全网通|官方标配|行货|国行|手机|新品|5g|4g)/g, ' ');
  s = s.trim().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  s = s.replace(/^([a-z]+)-(\d+)/, '$1$2');
  return s;
}

function parseHuaweiSections(html) {
  const out = {};
  const items = html.split(/<li class="large-accordion__item">/).slice(1);
  for (const it of items) {
    const tm = it.match(/<span class="large-accordion__title[^"]*">([\s\S]*?)<\/span>/);
    if (!tm) continue;
    const title = clean(tm[1]);
    const blocks = [];
    let cur = { subtitle: '', lines: [] };
    const re = /<div class="large-accordion-subtitle[^"]*">([\s\S]*?)<\/div>|<p[^>]*>([\s\S]*?)<\/p>/gi;
    let m;
    while ((m = re.exec(it))) {
      if (m[1] != null) {
        if (cur.subtitle || cur.lines.length) blocks.push(cur);
        cur = { subtitle: clean(m[1]), lines: [] };
      } else if (m[2] != null) {
        const lines = cleanLines(m[2]).filter(x => x && !/^\*/.test(x));
        cur.lines.push.apply(cur.lines, lines);
      }
    }
    if (cur.subtitle || cur.lines.length) blocks.push(cur);
    out[title] = { blocks: blocks, lines: blocks.reduce((a, b) => a.concat(b.lines), []) };
  }
  return out;
}

function hwBlock(sec, keyword) {
  if (!sec) return [];
  if (!keyword) return sec.lines || [];
  const b = (sec.blocks || []).find(x => x.subtitle.indexOf(keyword) >= 0);
  return b ? b.lines : [];
}

function hwFirstLine(sec, keyword) {
  const arr = hwBlock(sec, keyword);
  return arr.length ? arr[0] : '';
}

async function getHuaweiDetail(slug) {
  return cached('official:huawei:' + slug, async () => {
    const specUrl = 'https://consumer.huawei.com/cn/phones/' + slug + '/specs/';
    const prodUrl = 'https://consumer.huawei.com/cn/phones/' + slug + '/';
    let specHtml;
    try { specHtml = (await fetchText(specUrl, { timeout: 11000 })).text; }
    catch (e) { const err = new Error('华为官网未找到该机型'); err.status = 404; throw err; }
    const sections = parseHuaweiSections(specHtml);
    if (!Object.keys(sections).length) { const err = new Error('华为官网参数页为空'); err.status = 404; throw err; }

    let prodHtml = '';
    try { prodHtml = (await fetchText(prodUrl, { timeout: 9000, retries: 0 })).text; } catch (e) {}
    const prodText = clean(prodHtml.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));
    const specText = clean(specHtml.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));
    const allText = specText + ' ' + prodText;

    // 名称
    let name = '';
    const ld = specHtml.match(/"@type"\s*:\s*"Product"\s*,\s*"name"\s*:\s*"([^"]+)"/);
    if (ld) name = ld[1];
    if (!name) {
      const tm = specHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      if (tm) name = clean(tm[1]).replace(/\s*规格参数[\s\S]*$/, '').trim();
    }
    name = name || ('HUAWEI ' + slug);

    // 处理器 / 系统
    const cpu = (sections['处理器'] ? sections['处理器'].lines : []).filter(x => !/^(CPU|处理器)$/i.test(x)).join(' ');
    const os = (sections['操作系统'] ? sections['操作系统'].lines : []).join(' ');

    // 屏幕
    const scr = sections['屏幕'];
    const sizeRaw = hwFirstLine(scr, '尺寸');
    const resRaw = hwFirstLine(scr, '分辨率');
    const typeRaw = hwFirstLine(scr, '类型');
    const size = sizeRaw.replace(/\s+/g, '');
    const res = normRes(resRaw);
    const matM = typeRaw.match(/(OLED|LCD|AMOLED)/i);
    const mat = matM ? matM[1].toUpperCase() : '';
    const refresh = parseRefresh(typeRaw);

    // 电池与充电
    const batLines = (sections['电池'] ? sections['电池'].lines : []).join(' ');
    const capM = batLines.match(/(?:典型容量|电池容量)[：:]\s*(\d{3,5})\s*mAh/i) || batLines.match(/(\d{3,5})\s*mAh/i);
    const cap = capM ? capM[1] + 'mAh' : '';
    const chg = sections['充电'];
    const wiredLine = hwBlock(chg, '有线充电').join(' ');
    const wired = wiredLine ? firstW(wiredLine) + '有线' : '';
    const wireLine = hwBlock(chg, '无线充电').join(' ');
    let wireless = '';
    if (/不支持/.test(wireLine)) wireless = '不支持无线';
    else if (wireLine && firstW(wireLine)) wireless = firstW(wireLine) + '无线';

    // 后置 / 前置摄像头
    const rearLines = hwBlock(sections['后置摄像头'], '后置摄像头配置');
    const rearParts = rearLines.filter(x => /镜头|红枫原色/.test(x) && !/变焦|像素可能/.test(x)).map(cleanCam).filter(Boolean);
    const rearCamera = rearParts.length ? rearParts.join(' + ') : '';
    const frontLines = hwBlock(sections['前置摄像头'], '前置摄像头像素');
    const frontParts = frontLines.filter(x => /镜头|红枫原色/.test(x)).map(cleanCam).filter(Boolean);
    const frontCamera = frontParts.length ? frontParts.join(' + ') : '';

    // 卫星通信（以官网产品页文案为准）
    const satParts = [];
    if (/天通卫星通话|天通卫星通信/.test(allText)) satParts.push('天通卫星通话');
    if (/北斗卫星图片消息/.test(allText)) satParts.push('北斗卫星图片消息');
    else if (/北斗卫星消息|双向北斗/.test(allText)) satParts.push('北斗卫星消息');

    // 颜色（规格页顶部配色图）
    const colors = [];
    const colorUl = specHtml.match(/<ul class="specs-banner-img">([\s\S]*?)<\/ul>/i);
    if (colorUl) {
      const re = /<img[^>]*src="([^"]+)"[^>]*alt="([^"]+)"/gi;
      let m;
      while ((m = re.exec(colorUl[1]))) {
        const path = m[1].indexOf('//') === 0 ? 'https:' + m[1] : (m[1].indexOf('http') === 0 ? m[1] : 'https://consumer.huawei.com' + (m[1].charAt(0) === '/' ? '' : '/') + m[1]);
        colors.push({ name: m[2].trim(), path: path });
      }
    }
    if (!colors.length) {
      const ct = specHtml.match(/<div class="color-text">([\s\S]*?)<\/div>/i);
      if (ct) clean(ct[1]).split(/[，,、]/).forEach(n => { if (n.trim()) colors.push({ name: n.trim(), path: '' }); });
    }
    // 规格页 specs/xxx.png 是单机背面图；产品列表 list/xxx.png 是官方正反双机渲染图，优先使用后者
    for (const c of colors) {
      if (c.path && c.path.indexOf('/specs/') >= 0) {
        const alt = c.path.replace('/specs/', '/list/');
        if (await probeImage(alt)) c.path = alt;
      }
    }

    // 价格
    let priceNum = '';
    const pm = prodHtml.match(/class="pricing">\s*[¥￥]\s*([\d,]+)/) || prodHtml.match(/"price"\s*:\s*"([\d.]+)"/);
    if (pm) priceNum = pm[1].replace(/[,\.]0+$/, '').replace(/,/g, '');
    if (!priceNum) {
      const pm2 = prodText.match(/[¥￥]\s*([\d,]+)\s*起/);
      if (pm2) priceNum = pm2[1].replace(/,/g, '');
    }

    // 版本
    let variant = '';
    const storeLines = (sections['存储'] ? sections['存储'].lines : []).join(' ');
    const vm = storeLines.match(/(\d+)\s*GB/);
    if (vm) variant = vm[1] + 'GB';

    // 特色功能
    const feats = [];
    const ipM = allText.match(/IP\s?6[89](?:\s*[&＆]\s*IP\s?6[89])?/i);
    if (ipM) feats.push(ipM[0].replace(/\s+/g, '').toUpperCase());
    if (satParts.length) feats.push.apply(feats, satParts);
    if (/NFC/.test(Object.keys(sections).join(' ')) || /(^|\s)NFC(\s|$)/.test(allText)) feats.push('NFC');
    if (/红外传感器|红外遥控/.test(allText)) feats.push('红外遥控');
    if (/星闪/.test(allText)) feats.push('星闪');
    if (/立体声|Histen/.test(allText)) feats.push('立体声双扬声器');
    if (wireless && wireless !== '不支持无线') feats.push(wireless.replace('无线', '无线充电'));

    const info = {
      name: name, variant: variant,
      cpu: cpu, os: os,
      screenSize: size, screenRes: res, screenMat: mat, screenRefresh: refresh,
      batteryCap: cap, wired: wired, wireless: wireless,
      rearCamera: rearCamera, frontCamera: frontCamera,
      satellite: satParts.length ? Array.from(new Set(satParts)).join(' + ') : '',
      satelliteUnknown: !satParts.length,
      features: feats,
      colors: colors,
      priceNum: priceNum,
      sourceName: '华为官网', sourceUrl: prodUrl,
      notes: ['参数与配色来自华为官网']
    };
    return finalizeDetail('hw', slug, info);
  });
}

/* ============================================================
 *  荣耀官网
 * ============================================================ */
function honorSlug(q) {
  if (!/荣耀|honor|magic/i.test(q)) return '';
  let s = String(q).toLowerCase().replace(/荣耀|honor/g, ' ');
  s = s.replace(/\d+\s*(?:gb|tb)(?:\s*[+\/]\s*\d+(?:gb|tb))?/g, ' ').replace(/\b\d+\s*[+]\s*\d+\b/g, ' ');
  s = s.replace(/[（(][^）)]*[）)]/g, ' ').replace(/(全网通|官方标配|行货|国行|手机|新品|5g|4g)/g, ' ');
  s = s.trim().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!s) return '';
  if (s.indexOf('honor') !== 0) s = 'honor-' + s;
  return s;
}

function parseHonorParams(html) {
  const params = {};
  const re = /<h3 class="products-spec-component-list-item-right-item-list-item-p1[^"]*">([\s\S]*?)<\/h3>([\s\S]*?)(?=<h3 class="products-spec-component-list-item-right-item-list-item-p1|$)/g;
  let m;
  while ((m = re.exec(html))) {
    const name = clean(m[1]);
    if (!name || params[name]) continue;
    const vals = [];
    const vre = /data-value="([^"]*)"/g;
    let vm;
    while ((vm = vre.exec(m[2]))) {
      const val = decodeEntities(vm[1]).replace(/\r/g, '').trim();
      if (val) vals.push(val);
    }
    if (vals.length) params[name] = vals;
  }
  return params;
}

async function getHonorDetail(slug) {
  return cached('official:honor:' + slug, async () => {
    const specUrl = 'https://www.honor.com/cn/phones/' + slug + '/spec/';
    const prodUrl = 'https://www.honor.com/cn/phones/' + slug + '/';
    let html;
    try { html = (await fetchText(specUrl, { timeout: 12000 })).text; }
    catch (e) { const err = new Error('荣耀官网未找到该机型'); err.status = 404; throw err; }
    const params = parseHonorParams(html);
    if (Object.keys(params).length < 5) { const err = new Error('荣耀官网参数页为空'); err.status = 404; throw err; }
    const p = (name) => (params[name] && params[name][0]) || '';
    const allText = clean(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));

    let name = '';
    const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (tm) name = clean(tm[1]).replace(/\s*参数配置[\s\S]*$/, '').replace(/^荣耀(?=[A-Za-z0-9])/, '荣耀 ');
    name = name || ('荣耀 ' + slug.replace(/^honor-/, ''));

    const cpu = p('CPU型号');
    const os = p('操作系统');
    const size = p('屏幕尺寸').replace(/\s+/g, '');
    const res = normRes(p('屏幕分辨率'));
    const mat = p('屏幕类型');
    const refresh = parseRefresh(p('屏幕显示') + ' ' + p('屏幕类型') + ' ' + (params['屏幕刷新率'] ? params['屏幕刷新率'][0] : ''));

    const capM = p('电池容量').match(/(\d{3,5})\s*mAh/i);
    const cap = capM ? capM[1] + 'mAh' : '';
    const wiredRaw = p('有线快充');
    const wired = wiredRaw && firstW(wiredRaw) ? firstW(wiredRaw) + '有线' : '';
    const wireRaw = p('无线充电');
    let wireless = '';
    if (/不支持/.test(wireRaw)) wireless = '不支持无线';
    else if (wireRaw && firstW(wireRaw)) wireless = firstW(wireRaw) + '无线';

    // 后置摄像头：每行形如「5000万超夜神主摄：...」
    const rearRaw = p('后置摄像头');
    const rearParts = [];
    const rre = /(\d+(?:\.\d+)?(?:万|亿)[^：:\n]{0,24})[：:]/g;
    let rm;
    while ((rm = rre.exec(rearRaw))) {
      let n = rm[1].trim().replace(/\s+/g, ' ');
      n = n.replace(/^(\d+(?:\.\d+)?)\s*(万|亿)\s*/, '$1$2 ');
      if (!/传感器|麦克风|闪光灯/.test(n)) rearParts.push(n);
    }
    if (!rearParts.length) {
      rearRaw.split(/\n+/).forEach(l => { if (/^\d/.test(l)) rearParts.push(cleanCam(l.split(/[：:]/)[0])); });
    }
    const rearCamera = rearParts.slice(0, 5).join(' + ');

    // 前置摄像头
    const frontRaw = p('前置摄像头');
    const frontParts = [];
    frontRaw.split(/\n+/).forEach(l => {
      l = l.trim(); if (!l) return;
      const head = l.split(/[：:]/)[0];
      if (/^\d/.test(head)) frontParts.push(head.replace(/\s+/g, ' ').replace(/^(\d+(?:\.\d+)?)\s*(万|亿)\s*/, '$1$2 '));
      else if (l.length <= 14 && /摄像头|深感/.test(l)) frontParts.push(l.replace(/^(\d+(?:\.\d+)?)\s*(万|亿)\s*/, '$1$2 '));
    });
    const frontCamera = frontParts.slice(0, 3).join(' + ');

    // 卫星
    const satParts = [];
    if (/天通卫星通话|天通卫星通信/.test(allText)) satParts.push('天通卫星通话');
    if (/北斗卫星图片消息/.test(allText)) satParts.push('北斗卫星图片消息');
    else if (/北斗卫星消息|双向北斗/.test(allText)) satParts.push('北斗卫星消息');

    // 颜色
    const colors = [];
    const cre = /<input type="hidden" class="color-name-list" value="([^"]+)"\s*\/>[\s\S]*?<img[^>]*src="([^"]+)"/gi;
    let cm;
    while ((cm = cre.exec(html))) {
      const cname = decodeEntities(cm[1]).trim();
      let path = cm[2];
      if (path.indexOf('//') === 0) path = 'https:' + path;
      if (cname && !colors.some(c => c.name === cname)) colors.push({ name: cname, path: path });
    }
    if (!colors.length) {
      // 产品页配色名兜底
      try {
        const prodHtml = (await fetchText(prodUrl, { timeout: 9000, retries: 0 })).text;
        const names = [];
        const nre = /class="cmf-title[^"]*">([^<]{1,10})<\/h3>/g;
        let nm;
        while ((nm = nre.exec(prodHtml))) if (!names.includes(nm[1].trim())) names.push(nm[1].trim());
        names.forEach(n => colors.push({ name: n, path: '' }));
      } catch (e) {}
    }

    // 特色功能
    const feats = [];
    const ipM = allText.match(/IP\s?6[89](?:\s*[\/&＆]\s*IP\s?6[89])?/i);
    if (ipM) feats.push(ipM[0].replace(/\s+/g, '').toUpperCase());
    if (satParts.length) feats.push.apply(feats, satParts);
    if (/支持/.test(p('NFC'))) feats.push('NFC');
    if (/红外/.test(p('其他') + ' ' + p('传感器'))) feats.push('红外遥控');
    if (/支持/.test(p('立体声扬声器'))) feats.push('立体声双扬声器');
    if (wireless && wireless !== '不支持无线') feats.push(wireless.replace('无线', '无线充电'));

    const info = {
      name: name, variant: '',
      cpu: cpu, os: os,
      screenSize: size, screenRes: res, screenMat: mat, screenRefresh: refresh,
      batteryCap: cap, wired: wired, wireless: wireless,
      rearCamera: rearCamera, frontCamera: frontCamera,
      satellite: satParts.length ? Array.from(new Set(satParts)).join(' + ') : '',
      satelliteUnknown: !satParts.length,
      features: feats,
      colors: colors,
      priceNum: '',
      sourceName: '荣耀官网', sourceUrl: specUrl,
      notes: ['参数与配色来自荣耀官网；价格请以官网商城为准']
    };
    return finalizeDetail('honor', slug, info);
  });
}

/* ============================================================
 *  OPPO 官网
 * ============================================================ */
async function oppoGetCatalog() {
  return cached('official:oppo:catalog', async () => {
    const html = (await fetchText('https://www.oppo.com/cn/smartphones/', { timeout: 12000 })).text;
    const links = [];
    const re = /href="(https:\/\/www\.oppo\.com\/cn\/smartphones\/(series-[^"#?]+?\/[a-z0-9-]+)\/)"/gi;
    let m;
    while ((m = re.exec(html))) {
      const url = m[1], rel = m[2];
      const slug = rel.split('/').pop();
      if (!links.some(l => l.slug === slug)) links.push({ slug: slug, rel: rel, url: url });
    }
    return links;
  });
}

async function oppoResolve(q) {
  if (!/oppo|find|reno|一加|oneplus/i.test(q)) return null;
  const catalog = await oppoGetCatalog();
  let s = String(q).toLowerCase().replace(/oppo|一加|oneplus/g, ' ').replace(/手机/g, ' ');
  s = s.replace(/\d+\s*(?:gb|tb)(?:\s*[+\/]\s*\d+(?:gb|tb))?/g, ' ').replace(/\b\d+\s*[+]\s*\d+\b/g, ' ');
  s = s.trim().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!s) return null;
  let best = null, bestScore = 0;
  for (const l of catalog) {
    let score = 0;
    if (l.slug === s) score = 100;
    else if (l.slug.indexOf(s) === 0 && l.slug.length - s.length <= 10) score = 88 - (l.slug.length - s.length);
    else if (l.slug.indexOf(s) >= 0) score = 66 - (l.slug.length - s.length);
    if (score > bestScore) { best = l; bestScore = score; }
  }
  return bestScore > 0 ? best : null;
}

function parseOppoPairs(html) {
  const pairs = {};
  const re = /<p[^>]*class="[^"]*\bkey\b[^"]*"[^>]*>([\s\S]*?)<\/p>\s*<p[^>]*class="[^"]*\bvalue\b[^"]*"[^>]*>([\s\S]*?)<\/p>/gi;
  let m;
  while ((m = re.exec(html))) {
    let k = clean(m[1]).replace(/\s*\d+$/, '').trim();
    const v = cleanLines(m[2]).join('\n');
    if (k && v && !pairs[k]) pairs[k] = v;
  }
  return pairs;
}

function colorKeywordScore(colorName, fileToken) {
  const c = String(colorName || ''), f = String(fileToken || '').toLowerCase();
  const groups = [
    [['白'], ['white', 'white']], [['黑', '曜'], ['black', 'dark']], [['蓝', '青'], ['blue', 'cyan']],
    [['绿'], ['green']], [['紫'], ['purple', 'violet']], [['金'], ['gold', 'golden']],
    [['银'], ['silver']], [['灰', '钛'], ['ti', 'titanium', 'grey', 'gray']], [['粉'], ['pink']],
    [['红'], ['red', 'pink']], [['橙'], ['orange']]
  ];
  for (const [cn, en] of groups) {
    if (cn.some(x => c.indexOf(x) >= 0) && en.some(x => f.indexOf(x) >= 0)) return 2;
  }
  return 0;
}

async function getOppoDetail(slug, rel) {
  return cached('official:oppo:' + slug, async () => {
    const base = 'https://www.oppo.com/cn/smartphones/';
    const relPath = rel || slug + '/';
    const specUrl = 'https://www.oppo.com/cn/smartphones/' + relPath.replace(/\/?$/, '/') + 'specs';
    const prodUrl = 'https://www.oppo.com/cn/smartphones/' + relPath.replace(/\/?$/, '/');
    let html;
    try { html = (await fetchText(specUrl, { timeout: 12000 })).text; }
    catch (e) { const err = new Error('OPPO 官网未找到该机型'); err.status = 404; throw err; }
    const pairs = parseOppoPairs(html);
    if (Object.keys(pairs).length < 5) { const err = new Error('OPPO 官网参数页为空'); err.status = 404; throw err; }
    const p = (k) => pairs[k] || '';
    const plain = clean(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));

    let name = '';
    const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (tm) name = clean(tm[1]).replace(/\s*产品参数[\s\S]*$/, '').trim();
    name = name || ('OPPO ' + slug.replace(/-/g, ' '));

    const cpu = (p('移动平台').split(/[，,]/)[0] || '').trim();
    const osM = plain.match(/ColorOS\s*\d+(?:\.\d+)?/i);
    const os = osM ? osM[0] : '';
    const size = p('尺寸').replace(/\s+/g, '');
    const res = normRes(p('分辨率'));
    const typeText = p('类型');
    const matM = typeText.match(/(AMOLED|OLED|LCD)/i);
    const mat = matM ? matM[1].toUpperCase() : '';
    const refresh = parseRefresh(typeText);

    const capM = p('电池容量').match(/(\d{3,5})\s*mAh/i);
    const cap = capM ? capM[1] + 'mAh' : '';
    const chargeText = p('快速充电');
    const wiredM = chargeText.match(/(\d+(?:\.\d+)?)\s*W[^\n]*(?:超级闪充|有线)/);
    const wired = wiredM ? wiredM[1] + 'W有线' : '';
    const wireM = chargeText.match(/(\d+(?:\.\d+)?)\s*W\s*无线闪充/);
    const wireless = wireM ? wireM[1] + 'W无线' : '';

    // 后置
    const rearLines = p('后置').split(/\n+/).filter(l => /摄像头|镜头/.test(l) && /[：:]/.test(l));
    const rearParts = rearLines.slice(0, 5).map(l => {
      let h = l.split(/[：:]/)[0].replace(/像素/g, '').replace(/摄像头|镜头/g, '').replace(/\s+/g, ' ').trim();
      h = h.replace(/^(\d+(?:\.\d+)?)\s*(万|亿)\s*/, '$1$2 ');
      if (!/前置|后置/.test(h) && /广角|长焦|主摄/.test(h)) h = h; // keep
      return h;
    }).filter(Boolean);
    const rearCamera = rearParts.join(' + ');
    const frontHead = (p('前置').split(/\n+/)[0] || '').split(/[：:]/)[0].replace(/像素/g, '').replace(/摄像头|镜头/g, '').replace(/\s+/g, ' ').trim();
    let frontCamera = frontHead.replace(/^(\d+(?:\.\d+)?)\s*(万|亿)\s*/, '$1$2 ');
    if (frontCamera && !/前置/.test(frontCamera)) frontCamera += ' 前置镜头';
    frontCamera = frontCamera.replace(/\s+/g, ' ').trim();

    // 颜色 + 产品页主图
    let colorNames = [];
    const cm = html.match(/<div class="color-list-name[^"]*">[\s\S]*?<div>([^<]+)<\/div>/i);
    if (cm) colorNames = cm[1].split(/[|｜、,，]/).map(x => x.trim()).filter(Boolean);
    let prodHtml = '';
    try { prodHtml = (await fetchText(prodUrl, { timeout: 9000, retries: 0 })).text; } catch (e) {}
    const og = (prodHtml || html).match(/<meta[^>]*property="og:image"[^>]*content="([^"]+)"/i);
    const defaultImg = og ? og[1] : '';
    const kvImgs = [];
    const kre = /(https?:)?(\/content\/dam\/oppo_com\/[^"'\s<>]*images-kv-phone-([a-z0-9]+)-pc[^"'\s<>]*?\.(?:png|webp))/gi;
    let km;
    while ((km = kre.exec(prodHtml))) {
      const u = (km[1] ? '' : 'https://www.oppo.com') + km[2];
      if (!kvImgs.some(x => x.url === u)) kvImgs.push({ url: u, token: km[3] });
    }
    const colors = colorNames.map(cn => {
      let best = '', bestScore = 0;
      for (const kv of kvImgs) { const sc = colorKeywordScore(cn, kv.token); if (sc > bestScore) { bestScore = sc; best = kv.url; } }
      return { name: cn, path: best || defaultImg };
    });

    // 特色功能
    const allText = plain + ' ' + clean(prodHtml.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));
    const feats = [];
    const ipM = allText.match(/IP\s?6[689](?:\s*[,，\/&＆]\s*IP\s?6[689])*/i);
    if (ipM) feats.push(ipM[0].replace(/\s+/g, '').toUpperCase());
    if (/支持/.test(p('NFC'))) feats.push('NFC');
    if (/红外遥控/.test(allText)) feats.push('红外遥控');
    if (/双扬声器|立体声/.test(allText)) feats.push('立体声双扬声器');
    if (wireless) feats.push(wireless.replace('无线', '无线充电'));

    const info = {
      name: name, variant: '',
      cpu: cpu, os: os,
      screenSize: size, screenRes: res, screenMat: mat, screenRefresh: refresh,
      batteryCap: cap, wired: wired, wireless: wireless,
      rearCamera: rearCamera, frontCamera: frontCamera,
      satellite: '', satelliteUnknown: true,
      features: feats,
      colors: colors,
      priceNum: '',
      sourceName: 'OPPO 官网', sourceUrl: specUrl,
      notes: ['参数与配色来自 OPPO 官网；价格请以官网商城为准']
    };
    return finalizeDetail('oppo', slug, info);
  });
}

/* ============================================================
 *  Apple 官网（当前在售机型；旧机型由 ZOL 覆盖）
 * ============================================================ */
function appleSlug(q) {
  if (!/iphone|苹果|apple/i.test(q)) return '';
  let s = String(q).toLowerCase().replace(/苹果|apple/g, ' ');
  s = s.replace(/\d+\s*(?:gb|tb)(?:\s*[+\/]\s*\d+(?:gb|tb))?/g, ' ').replace(/[（(][^）)]*[）)]/g, ' ');
  s = s.trim().replace(/[^a-z0-9]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return s;
}

function prettyAppleName(slug) {
  const map = { iphone: 'iPhone', pro: 'Pro', max: 'Max', plus: 'Plus', air: 'Air', mini: 'Mini', e: 'e', se: 'SE', duo: 'Duo' };
  return slug.split('-').map(w => map[w] || w).join(' ');
}

function parseAppleRows(html) {
  const rows = {};
  const parts = html.split(/<div[^>]*class="techspecs-row"[^>]*>/i).slice(1);
  for (const part of parts) {
    const hm = part.match(/class="techspecs-rowheader"[^>]*>([\s\S]*?)<\/div>/i);
    if (!hm) continue;
    const title = clean(hm[1]).replace(/\s*\d+$/, '').trim();
    if (!title || rows[title]) continue;
    const body = part.replace(/<div[^>]*class="techspecs-rowheader"[^>]*>[\s\S]*?<\/div>/i, ' ');
    rows[title] = cleanLines(body).join('\n');
  }
  return rows;
}

async function getAppleDetail(slug) {
  return cached('official:apple:' + slug, async () => {
    const specUrl = 'https://www.apple.com.cn/' + slug + '/specs/';
    const prodUrl = 'https://www.apple.com.cn/' + slug + '/';
    let html, finalUrl;
    try { const r = await fetchText(specUrl, { timeout: 11000 }); html = r.text; finalUrl = r.finalUrl; }
    catch (e) { const err = new Error('Apple 官网未找到该机型'); err.status = 404; throw err; }
    if (finalUrl.indexOf(slug) < 0 || !/techspecs-row/.test(html)) { const err = new Error('Apple 官网未找到该机型参数页'); err.status = 404; throw err; }
    const rows = parseAppleRows(html);
    const r = (name) => rows[name] || '';
    const allText = clean(html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));

    let prodHtml = '';
    try { prodHtml = (await fetchText(prodUrl, { timeout: 9000, retries: 0 })).text; } catch (e) {}
    const prodText = clean(prodHtml.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' '));

    // 外观颜色
    let colorNames = [];
    const appear = r('外观');
    const cl = appear.split(/\n+/).find(l => /色(?:、[^、]+色)+/.test(l) && !/设计|面板/.test(l));
    if (cl) colorNames = cl.replace(/^.*?\s(?=[\u4e00-\u9fa5]+色、)/, '').split('、').map(x => x.trim()).filter(Boolean);
    // 主图
    let defaultImg = '';
    const og = (prodHtml || html).match(/<meta[^>]*property="og:image"[^>]*content="([^"]+)"/i);
    if (og) defaultImg = og[1];
    const colors = colorNames.map(n => ({ name: n, path: defaultImg }));

    // 芯片
    let cpu = '';
    const chip = r('芯片').match(/(A\d+\s?(?:Pro|Max)?)\s*芯片/);
    if (chip) cpu = '苹果 ' + chip[1].replace(/\s+/g, ' ');
    // 系统
    const osM = (r('操作系统') + ' ' + allText).match(/iOS\s*\d+(?:\.\d+)?/);
    const os = osM ? osM[0] : '';
    // 屏幕
    const disp = r('显示屏');
    const szM = disp.match(/(\d+(?:\.\d+)?)\s*英寸/);
    const rsM = disp.match(/(\d{3,4})\s*[x×]\s*(\d{3,4})\s*像素/);
    const rfM = disp.match(/(?:最高)?(?:可达|达)?\s*(\d+)\s*Hz/) || allText.match(/最高(?:可达)?\s*(\d+)\s*Hz/) || allText.match(/(\d+)\s*Hz/);
    const screenSize = szM ? szM[1] + '英寸' : '';
    const screenRes = rsM ? rsM[1] + '×' + rsM[2] : '';
    const screenMat = /OLED/i.test(disp) ? 'OLED' : '';
    const screenRefresh = rfM ? rfM[1] + 'Hz' : '';

    // 后置摄像头
    const camText = r('摄像头');
    const camParts = [];
    camText.split(/\n+/).forEach(l => {
      if (!/^\d+\s*万像素/.test(l)) return;
      if (/摄像头系统$/.test(l) && camParts.length) return;
      const head = l.split(/[，,：:]/)[0].replace(/像素/g, '').replace(/\s+/g, ' ').replace(/^(\d+)\s*万\s*/, '$1万 ');
      if (/主摄|超广角|长焦/.test(head) && !camParts.includes(head)) camParts.push(head);
    });
    const rearCamera = camParts.slice(0, 3).join(' + ');
    // 前置
    const frontLine = (r('前置摄像头').split(/\n+/)[0] || '').replace(/像素/g, '').replace(/\s+/g, ' ').replace(/^(\d+)\s*万\s*/, '$1万 ');
    const frontCamera = frontLine.replace(/^(\d+万)\s*/, '$1 ');

    // 电池（苹果不公布 mAh，用官方续航表述）
    let batteryText = '';
    const batRow = r('电源和电池') || r('电池');
    const hM = (batRow + ' ' + allText).match(/视频播放[^。\n]{0,20}?最长可达\s*(\d+)\s*小时/);
    if (hM) batteryText = '视频播放最长 ' + hM[1] + ' 小时';
    const magM = allText.match(/MagSafe\s*无线充电[^。\n]{0,20}?(\d+)\s*瓦/);
    if (magM) batteryText += (batteryText ? ' | ' : '') + 'MagSafe ' + magM[1] + 'W 无线充电';

    // 价格：Apple 中国官网价格由动态接口返回
    let priceNum = '';
    const pm = prodText.match(/RMB\s*([\d,]+)\s*起/) || prodText.match(/[¥￥]\s*([\d,]+)\s*起/);
    if (pm) priceNum = pm[1].replace(/,/g, '');
    if (!priceNum && prodHtml) {
      const aliasM = prodHtml.match(/<meta name="ac:pricing-alias" content="([^"]+)"/i);
      if (aliasM) {
        const alias = aliasM[1].split('=').pop().trim();
        try {
          const prText = (await fetchText('https://www.apple.com.cn/shop/mcm/product-price?parts=' + encodeURIComponent(alias), { timeout: 8000, retries: 0 })).text;
          const pr = JSON.parse(prText);
          const item = pr.items && pr.items[alias];
          if (item && item.price && item.price.value) priceNum = String(Math.round(item.price.value));
        } catch (e) {}
      }
    }

    // 特色
    const feats = [];
    const ipM = allText.match(/IP\s?6[689]/i);
    if (ipM) feats.push(ipM[0].toUpperCase());
    if (/NFC/.test(allText)) feats.push('NFC');
    if (/MagSafe/.test(allText)) feats.push('MagSafe 无线充电');
    if (/立体声/.test(allText)) feats.push('立体声双扬声器');
    if (/面容\s*ID|Face ID/i.test(allText)) feats.push('面容 ID');

    const info = {
      name: prettyAppleName(slug), variant: '',
      cpu: cpu, os: os,
      screenSize: screenSize, screenRes: screenRes, screenMat: screenMat, screenRefresh: screenRefresh,
      batteryText: batteryText, batteryCap: '', wired: '', wireless: '',
      rearCamera: rearCamera, frontCamera: frontCamera,
      satellite: '', satelliteUnknown: false,
      features: feats,
      colors: colors,
      priceNum: priceNum,
      sourceName: 'Apple 官网', sourceUrl: specUrl,
      notes: ['参数与配色来自 Apple 官网；电池为官方续航表述']
    };
    return finalizeDetail('apple', slug, info);
  });
}

/* ============================================================
 *  统一入口
 * ============================================================ */
async function searchOfficial(q) {
  q = String(q || '').trim();
  if (!q) return null;
  const attempts = [];
  const hwSlug = huaweiSlug(q);
  if (hwSlug) attempts.push(async () => {
    const d = await getHuaweiDetail(hwSlug);
    return { id: d.id, title: d.name + (d.variant ? '（' + d.variant + '）' : ''), baseName: d.name, price: d.price.replace('￥', '').replace(' 起', '元起'), url: d.source.url };
  });
  const hnSlug = honorSlug(q);
  if (hnSlug) attempts.push(async () => {
    const d = await getHonorDetail(hnSlug);
    return { id: d.id, title: d.name, baseName: d.name, price: d.price.replace('￥', '').replace(' 起', '元起'), url: d.source.url };
  });
  if (/oppo|find|reno|一加|oneplus/i.test(q)) attempts.push(async () => {
    const hit = await oppoResolve(q);
    if (!hit) throw new Error('no match');
    const d = await getOppoDetail(hit.slug, hit.rel);
    return { id: d.id, title: d.name, baseName: d.name, price: d.price.replace('￥', '').replace(' 起', '元起'), url: d.source.url };
  });
  const apSlug = appleSlug(q);
  if (apSlug) attempts.push(async () => {
    const d = await getAppleDetail(apSlug);
    return { id: d.id, title: d.name, baseName: d.name, price: d.price.replace('￥', '').replace(' 起', '元起'), url: d.source.url };
  });
  for (const fn of attempts) {
    try {
      const result = await fn();
      if (result && result.id) return { query: q, results: [result] };
    } catch (e) { /* 尝试下一个适配器 */ }
  }
  return null;
}

async function getDetail(id) {
  const idx = String(id || '').indexOf(':');
  if (idx < 0) throw new Error('无效的官网机型标识');
  const prefix = id.slice(0, idx), slug = id.slice(idx + 1);
  if (prefix === 'hw') return getHuaweiDetail(slug);
  if (prefix === 'honor') return getHonorDetail(slug);
  if (prefix === 'oppo') {
    const hit = await oppoResolve('oppo ' + slug.replace(/-/g, ' '));
    return getOppoDetail(slug, hit ? hit.rel : slug + '/');
  }
  if (prefix === 'apple') return getAppleDetail(slug);
  throw new Error('暂不支持该官网数据源');
}

async function getColorImages(id, code) {
  let rec = ctxCache.get(id);
  if (!rec || Date.now() - rec.ts > CACHE_TTL) {
    await getDetail(id);
    rec = ctxCache.get(id);
  }
  if (!rec) throw new Error('未找到该机型的配色信息');
  const color = rec.ctx.colorMap[code];
  if (!color) { const err = new Error('未找到该配色'); err.status = 404; throw err; }
  const images = color.path ? [{ full: color.path, thumb: color.path }] : [];
  return { color: { code: color.code, name: color.name, hex: color.hex, count: 1 }, total: images.length, images: images };
}

function isOfficialId(id) {
  return /^(hw|honor|oppo|apple):[a-z0-9-]+$/i.test(String(id || ''));
}

function isAllowedImageHost(host) {
  host = String(host || '').toLowerCase();
  return /(^|\.)honor\.com$/.test(host) || /(^|\.)huawei\.com$/.test(host) || /(^|\.)oppo\.com$/.test(host) ||
    /(^|\.)apple\.com\.cn$/.test(host) || /(^|\.)apple\.com$/.test(host) || /(^|\.)cdn-apple\.com$/.test(host) || /(^|\.)mi-img\.com$/.test(host) ||
    /(^|\.)samsung\.com\.cn$/.test(host);
}

function getImageReferer(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (/honor\.com$/.test(host)) return 'https://www.honor.com/';
    if (/huawei\.com$/.test(host)) return 'https://consumer.huawei.com/';
    if (/oppo\.com$/.test(host)) return 'https://www.oppo.com/';
    if (/apple\.com/.test(host)) return 'https://www.apple.com.cn/';
    return new URL(url).origin + '/';
  } catch (e) { return ''; }
}

module.exports = {
  searchOfficial: searchOfficial,
  getDetail: getDetail,
  getColorImages: getColorImages,
  isOfficialId: isOfficialId,
  isAllowedImageHost: isAllowedImageHost,
  getImageReferer: getImageReferer
};
