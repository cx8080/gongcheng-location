/* 给排水隐蔽工程影像定位管理系统
   施工照片在设计图上的定位、按日期检索与影像归档；数据全部本地离线保存。
   制作人：cx
   开源组件：pdf.js (Apache-2.0)
   v1.44：图纸面板支持单独删除任意图纸（含内置演示图），删除后不再自动补回，可一键恢复。
   v1.44（更名＋演示模板）：软件全称改为《给排水隐蔽工程影像定位管理系统》；首次启动
     且本机没有照片时，自动载入随包演示模板（2 张内置图纸＋现场照片＋控制点），
     打开或安装后即可直接演示；已有数据的设备不受影响，可在「工程图纸」里手动恢复模板。
   v1.50：每张图可改名；重点词照片红圈；日期区间筛选与自动备份。
   v1.51：日期条的「年月」标签可点击，一次筛出整月照片；分组与区间端点完全由当前
     图纸已有照片的日期推导，任意图纸、任意年份、以后新导入的照片同样适用。
   v1.52：照片导入压缩但 EXIF 元数据逐段原样保留；EXIF GPS 异常容错。数据全部本地离线保存，
     手动导出 / 导入备份仍是换机与多人协作的唯一方式（不提供线上同步）。
   v1.52 补充：新增「撤销 / 重做」（含已删除照片的完整恢复）；支持把导出备份固化进分发包，
     以后每次解压 zip 都自动导入自己的图纸和照片，换电脑 / 清缓存也不丢。
   v1.52 精度增强：拍照改为多帧定位采样（精度过滤 + 加权中值），照片按定位精度画误差圈；
     标定新增逐点残差 / 离群点提示与可选 6 参数仿射校正；图纸上可实时显示「我的位置」
     蓝点、朝向与精度圈，拖动蓝点即可补一个控制点校准。
   v1.53 补充：精简掉全部识别类功能与界面入口；「我的位置」按当前定位自动切到所在图纸，两张图重叠时优先离图幅中心更近的一张。 */
(function () {
'use strict';

var $ = function (s) { return document.querySelector(s); };
var viewport = $('#viewport'), stage = $('#stage'), mapImg = $('#map');
var pinsEl = $('#pins'), calibPinsEl = $('#calibPins');
var sheet = $('#sheet'), mask = $('#mask'), toastEl = $('#toast');

var APP_VER = '1.60';
var APP_FULLNAME = '给排水隐蔽工程影像定位管理系统';
var APP_SHORTNAME = '给排水隐蔽影像定位';
var APP_MAKER = 'cx';
var DEMO_URL = './assets/demo-template.js';
var DEMO_JSON_URL = './assets/demo-template.json';
var DEMO_JS_PREFIX = 'window.PIPE_DEMO_TEMPLATE=';
var LS_DEMO = 'PIPE_DEMO_TEMPLATE_V1';
var BUILTIN = {
  'ruijin-1': { src: './assets/ruijin-plan-1.jpg', name: '瑞金新村 平面图一' },
  'ruijin-2': { src: './assets/ruijin-plan-2.jpg', name: '瑞金新村 平面图二' },
  /* 演示脱敏：由备份导入的真实工程图，沿用原 id 顶替显示脱敏版，已导入的照片与标定不受影响 */
  'dwmw96227rrl0q': { src: './assets/dianyaju-plan-1.jpg', name: '典雅居小区 给水管施工图（演示·已脱敏）', alias: true }
};
var LS_CALIB = 'PIPE_CALIB_V1', LS_DRAW = 'PIPE_DRAW_V1', LS_DATUM = 'PIPE_DATUM_V1';
var LS_AFFINE = 'PIPE_AFFINE_V1', LS_SHOWME = 'PIPE_SHOWME_V1';
var LOC_WARN = 20, ACC_REJECT = 60;
/* 随包用户数据：解压 zip 后自动合并导入自己的图纸和照片（随包文件，不联网） */
var USER_DATA_URL = './assets/user-data.js';
var USER_JS_PREFIX = 'window.PIPE_USER_DATA=';
var LS_USER = 'PIPE_USER_DATA_V1';
var LS_HIDDEN = 'PIPE_HIDDEN_BUILTIN_V1';
/* v1.53 补充：识别类功能、引擎、模型、随包结果与界面入口全部移除，
   App 不再加载任何识别库，也不再读取识别结果。 */
var LS_AUTOSW = 'PIPE_AUTO_SWITCH_V1';
/* 与 sw.js 同步：启动时静默清掉逐版堆积的旧离线缓存 */
var SW_CACHE = 'pipe-photo-v35';
var IMPORTANT_WORDS = ['试验', '水压', '泵压', '停水', '节点', '问题', '水质', '冲洗', '接龙', '接拢', '浊度', '余氯', '满水', '测试'];

var S = {
  drawing: null, drawings: [], uploadReplace: false, calib: [], calibAll: {}, photos: [], T: null,
  scale: 1, tx: 0, ty: 0, fitScale: 1, autoFit: true, viewTouchedAt: 0,
  filter: 'all', rangeFrom: '', mode: 'browse', pending: [], calibPt: null,
  lastFix: null, watchId: null, datum: localStorage.getItem(LS_DATUM) || 'WGS84',
  thumbUrls: {}, installPrompt: null
};
S.affine = localStorage.getItem(LS_AFFINE) === '1';
S.showMe = localStorage.getItem(LS_SHOWME) === '1';
S.autoSwitch = localStorage.getItem(LS_AUTOSW) !== 'off';   /* 我的位置：自动切到所在图纸，默认开 */
S.prevMe = null;

/* ---------- 通用工具 ---------- */
function pad(n) { return (n < 10 ? '0' : '') + n; }
function dkey(t) { var d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function ftime(t) { var d = new Date(t); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
function uid() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function toast(msg, ms) {
  toastEl.textContent = msg; toastEl.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(function () { toastEl.classList.remove('show'); }, ms || 2600);
}
/* 弹层最大高度用运行时算出的 px 值锁定：部分手机 WebView 不支持 dvh，CSS 的
   max-height 整条会失效，弹层按内容自然高度撑出屏幕后 overflow-y:auto 没有高度
   约束就完全滚不动（顶部内容被永久裁掉，表现为「面板无法上下滑动」）。 */
function sizeSheet(keepScroll) {
  if (!sheet || sheet.classList.contains('hidden')) return;
  var vv = window.visualViewport, de = document.documentElement;
  var h = (vv && vv.height) || window.innerHeight || (de && de.clientHeight) || 640;
  var prev = sheet.scrollTop;
  sheet.style.maxHeight = Math.max(220, Math.round(h * .86)) + 'px';
  sheet.style.overflowY = 'auto';
  sheet.scrollTop = keepScroll ? prev : 0;
}
function openSheet(html, bind) {
  stopRepaintTimers();                 // 弹层打开期间不让底图定时重绘抢合成层
  sheet.innerHTML = html; sheet.classList.remove('hidden'); mask.classList.remove('hidden');
  sizeSheet(false);
  if (bind) bind(sheet);
}
function closeSheet() {
  sheet.classList.add('hidden'); mask.classList.add('hidden'); sheet.innerHTML = '';
  repaintStage();                    // 关掉面板后只补一次底图重绘，不排定时任务
}
mask.addEventListener('click', closeSheet);
window.addEventListener('resize', function () { sizeSheet(true); });
if (window.visualViewport) window.visualViewport.addEventListener('resize', function () { sizeSheet(true); });
/* 浏览器走 a[download]；APK 内的 WebView 不处理 blob: 下载，交给 Java 写入手机存储。
   Binder 单次传参有上限，所以把 base64 按 200KB 分块传。返回保存路径（浏览器版返回空串）。 */
function download(blob, name, quiet) {
  return new Promise(function (resolve) {
    var B = window.PipePhotoBridge;
    if (B && typeof B.begin === 'function') {
      var r = new FileReader();
      r.onerror = function () { resolve('ERR:读取备份数据失败'); };
      r.onload = function () {
        try {
          var s = String(r.result), k = s.indexOf(',');
          var b64 = k >= 0 ? s.slice(k + 1) : s;
          B.begin(name, !!quiet);
          var N = 200000;
          for (var i = 0; i < b64.length; i += N) B.chunk(b64.slice(i, i + N));
          resolve(String(B.finish() || ''));
        } catch (e) {
          try { B.cancel(); } catch (x) { }
          resolve('ERR:' + (e.message || e));
        }
      };
      r.readAsDataURL(blob);
      return;
    }
    var a = document.createElement('a'), u = URL.createObjectURL(blob);
    a.href = u; a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(u); a.remove(); }, 3000);
    resolve('');
  });
}

/* ---------- 坐标基准换算 ---------- */
var PI = Math.PI, AXIS = 6378245.0, EE = 0.00669342162296594323;
function outChina(lng, lat) { return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55); }
function transLat(x, y) {
  var r = -100 + 2 * x + 3 * y + .2 * y * y + .1 * x * y + .2 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
  r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
  return r;
}
function transLng(x, y) {
  var r = 300 + x + 2 * y + .1 * x * x + .1 * x * y + .1 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
  r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
  return r;
}
function wgs2gcj(lng, lat) {
  if (outChina(lng, lat)) return [lng, lat];
  var dLat = transLat(lng - 105, lat - 35), dLng = transLng(lng - 105, lat - 35);
  var rad = lat / 180 * PI, magic = Math.sin(rad); magic = 1 - EE * magic * magic;
  var sq = Math.sqrt(magic);
  return [lng + (dLng * 180) / (AXIS / sq * Math.cos(rad) * PI), lat + (dLat * 180) / ((AXIS * (1 - EE)) / (magic * sq) * PI)];
}
function gcj2wgs(lng, lat) {
  if (outChina(lng, lat)) return [lng, lat];
  var wl = lng, wt = lat;
  for (var i = 0; i < 6; i++) { var t = wgs2gcj(wl, wt); wl += lng - t[0]; wt += lat - t[1]; }
  return [wl, wt];
}
function gcj2bd(lng, lat) {
  var z = Math.sqrt(lng * lng + lat * lat) + .00002 * Math.sin(lat * PI * 3000 / 180);
  var th = Math.atan2(lat, lng) + .000003 * Math.cos(lng * PI * 3000 / 180);
  return [z * Math.cos(th) + .0065, z * Math.sin(th) + .006];
}
function bd2gcj(lng, lat) {
  var x = lng - .0065, y = lat - .006;
  var z = Math.sqrt(x * x + y * y) - .00002 * Math.sin(y * PI * 3000 / 180);
  var th = Math.atan2(y, x) - .000003 * Math.cos(x * PI * 3000 / 180);
  return gcj2wgs(z * Math.cos(th), z * Math.sin(th));
}
function toWGS(lng, lat, datum) {
  if (datum === 'GCJ02') return gcj2wgs(lng, lat);
  if (datum === 'BD09') return bd2gcj(lng, lat);
  return [lng, lat];
}
function fromWGS(lng, lat, datum) {
  if (datum === 'GCJ02') return wgs2gcj(lng, lat);
  if (datum === 'BD09') return gcj2bd(wgs2gcj(lng, lat)[0], wgs2gcj(lng, lat)[1]);
  return [lng, lat];
}
function datumName(d) { return d === 'GCJ02' ? 'GCJ-02（高德/腾讯）' : d === 'BD09' ? 'BD-09（百度）' : 'WGS-84（手机 GPS）'; }

/* ---------- 地理配准：经纬度 <-> 图纸像素 ---------- */
function projectLL(lng, lat, o) {
  return { x: (lng - o.lng) * 111320 * Math.cos(o.lat * PI / 180), y: -(lat - o.lat) * 110540 };
}
function unproject(x, y, o) {
  return { lng: o.lng + x / (111320 * Math.cos(o.lat * PI / 180)), lat: o.lat - y / 110540 };
}
/* ---------- 地理配准：经纬度 <-> 图纸像素 ----------
   similar：4 参数（平移 + 旋转 + 等比缩放），≥2 点即可解。但点数少时误差会被
            变换完全吸收，残差看着「很准」，整张图其实可能系统性偏移。
   affine ：6 参数（含 X/Y 不等比缩放与剪切），≥3 点可解，能吸收施工 PDF
            打印拉伸、扫描件变形。由「标定」面板里的开关控制。 */
function solveT(cs, mode, skipDiag) {
  if (!cs || cs.length < 2) return null;
  var o = { lng: cs[0].lng, lat: cs[0].lat };
  var P = cs.map(function (c) { return projectLL(c.lng, c.lat, o); });
  var Q = cs.map(function (c) { return { x: c.px, y: c.py }; });
  var wantAffine = (mode == null ? S.affine : mode) && cs.length >= 3;
  var T = null;
  if (wantAffine) {
    var A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
    for (var i = 0; i < P.length; i++) {
      var v = [P[i].x, P[i].y, 1];
      for (var r = 0; r < 3; r++) {
        for (var c2 = 0; c2 < 3; c2++) A[r][c2] += v[r] * v[c2];
        bx[r] += v[r] * Q[i].x; by[r] += v[r] * Q[i].y;
      }
    }
    function solve3(M, b) {
      var m = [M[0].concat(b[0]), M[1].concat(b[1]), M[2].concat(b[2])];
      for (var k = 0; k < 3; k++) {
        var piv = k;
        for (var j = k + 1; j < 3; j++) if (Math.abs(m[j][k]) > Math.abs(m[piv][k])) piv = j;
        if (Math.abs(m[piv][k]) < 1e-9) return null;
        var tmp = m[k]; m[k] = m[piv]; m[piv] = tmp;
        for (var j2 = k + 1; j2 < 3; j2++) {
          var f = m[j2][k] / m[k][k];
          for (var c3 = k; c3 < 4; c3++) m[j2][c3] -= f * m[k][c3];
        }
      }
      var x = [0, 0, 0];
      for (var k2 = 2; k2 >= 0; k2--) {
        var sum = m[k2][3];
        for (var c4 = k2 + 1; c4 < 3; c4++) sum -= m[k2][c4] * x[c4];
        x[k2] = sum / m[k2][k2];
      }
      return x.every(function (q) { return isFinite(q); }) ? x : null;
    }
    var sx = solve3(A, bx), sy = solve3(A, by);
    if (sx && sy) {
      var det = sx[0] * sy[1] - sx[1] * sy[0];
      if (Math.abs(det) > 1e-12) {
        T = { affine: true, a: sx[0], b: sx[1], c: sx[2], d: sy[0], e: sy[1], f: sy[2],
              origin: o, pm: { x: 0, y: 0 }, ppm: Math.sqrt(Math.abs(det)),
              rot: Math.atan2(sx[1], sx[0]) * 180 / PI,
              stretch: Math.hypot(sx[0], sy[0]) / (Math.hypot(sx[1], sy[1]) || 1) };
      }
    }
  }
  if (!T) {
    function mean(a) { return { x: a.reduce(function (s, v) { return s + v.x; }, 0) / a.length, y: a.reduce(function (s, v) { return s + v.y; }, 0) / a.length }; }
    var pm = mean(P), qm = mean(Q), nA = 0, nB = 0, den = 0;
    for (var i2 = 0; i2 < P.length; i2++) {
      var px = P[i2].x - pm.x, py = P[i2].y - pm.y, qx = Q[i2].x - qm.x, qy = Q[i2].y - qm.y;
      nA += qx * px + qy * py; nB += qy * px - qx * py; den += px * px + py * py;
    }
    if (den < 1e-9) return null;
    var aa = nA / den, bb = nB / den;
    T = { affine: false, a: aa, b: bb, c: qm.x - (aa * pm.x - bb * pm.y), d: qm.y - (bb * pm.x + aa * pm.y),
          origin: o, pm: pm, ppm: Math.hypot(aa, bb), rot: Math.atan2(bb, aa) * 180 / PI, stretch: 1 };
  }
  T.residuals = [];
  for (var j = 0; j < cs.length; j++) {
    var ll = px2ll(cs[j].px, cs[j].py, T);
    T.residuals.push(Math.hypot((ll.lng - cs[j].lng) * 111320 * Math.cos(o.lat * PI / 180), (ll.lat - cs[j].lat) * 110540));
  }
  T.rms = Math.sqrt(T.residuals.reduce(function (s, v) { return s + v * v; }, 0) / T.residuals.length);
  /* 离群点用留一法（leave-one-out）判定：逐个剔除后由其余点重新拟合，
     再看该点的预测偏差。直接用整体残差会被离群点本身拉偏 —— 最小二乘
     对单点污染很敏感，坏点会把所有点的残差一起抬高。阈值以「最一致的
     那个点」为基准，避免坏点混进拟合集时把基准也抬高。 */
  T.outliers = []; T.loo = [];
  if (!skipDiag && cs.length >= 4) {
    var loo = [];
    for (var k = 0; k < cs.length; k++) {
      var rest = cs.filter(function (_, i) { return i !== k; });
      var Tk = solveT(rest, false, true);
      if (!Tk || !Tk.ppm) { loo.push(0); continue; }
      var q = ll2px(cs[k].lng, cs[k].lat, Tk);
      loo.push(Math.hypot(q.x - cs[k].px, q.y - cs[k].py) / Tk.ppm);
    }
    T.loo = loo;
    var srt = loo.slice().sort(function (x, y) { return x - y; });
    var base = srt[0], med = srt[Math.floor(srt.length / 2)];
    var thr2 = Math.max(25, base + Math.max(20, 2.5 * (med - base)));
    loo.forEach(function (v, i) { if (v > thr2) T.outliers.push(i); });
  }
  return T;
}
function ll2px(lng, lat, T) {
  var p = projectLL(lng, lat, T.origin);
  return T.affine
    ? { x: T.a * p.x + T.b * p.y + T.c, y: T.d * p.x + T.e * p.y + T.f }
    : { x: T.a * p.x - T.b * p.y + T.c, y: T.b * p.x + T.a * p.y + T.d };
}
function px2ll(px, py, T) {
  var mx, my;
  if (T.affine) {
    var den = T.a * T.e - T.b * T.d, dx = px - T.c, dy = py - T.f;
    if (Math.abs(den) < 1e-12) return { lng: T.origin.lng, lat: T.origin.lat };
    mx = (T.e * dx - T.b * dy) / den; my = (-T.d * dx + T.a * dy) / den;
  } else {
    var d2 = T.a * T.a + T.b * T.b, dx2 = px - T.c, dy2 = py - T.d;
    if (d2 < 1e-12) return { lng: T.origin.lng, lat: T.origin.lat };
    mx = (T.a * dx2 + T.b * dy2) / d2; my = (-T.b * dx2 + T.a * dy2) / d2;
  }
  return unproject(mx, my, T.origin);
}
/* 标定质量：点数少时残差会被完全吸收，不能当成「可用」；≥4 点才给出结论，
   并自动标出明显偏离的控制点。 */
function calibQuality(T) {
  if (!T) return { level: 'none', text: '尚未标定', outliers: [], n: 0, rms: 0 };
  var n = T.residuals.length, rms = T.rms, level, text;
  if (n < 4) { level = 'few'; text = '仅 ' + n + ' 个控制点：残差不可信，建议补到 4 个以上并分散在图纸四角'; }
  else if (rms > 25) { level = 'poor'; text = '残差 ' + rms.toFixed(1) + ' m 偏大，请重标偏差大的控制点'; }
  else if (rms > 10) { level = 'fair'; text = '残差 ' + rms.toFixed(1) + ' m，基本可用；补点或重标还能更准'; }
  else { level = 'good'; text = '残差 ' + rms.toFixed(1) + ' m，标定可用'; }
  if (T.outliers && T.outliers.length) text += '；第 ' + T.outliers.map(function (i) { return i + 1; }).join('、') + ' 点明显偏离，建议删除或重标';
  return { level: level, text: text, outliers: T.outliers || [], n: n, rms: rms };
}

/* ---------- 多图纸：按 GPS 判断照片应该落在哪张图纸 ----------
   每张图纸有自己独立的控制点（S.calibAll[id]），因此可解出各自的变换。
   相似变换对任意经纬度都能算出像素，单看「是否落在图幅内」并不可靠，
   所以再用该图纸控制点的真实经纬度包围盒（外扩 25%）做地理范围判据。 */
function geoBoxDist(lng, lat, cs) {
  var a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (var i = 0; i < cs.length; i++) {
    var p = cs[i];
    if (p.lng < a) a = p.lng; if (p.lng > b) b = p.lng;
    if (p.lat < c) c = p.lat; if (p.lat > d) d = p.lat;
  }
  var pg = Math.max((b - a) * .25, .0003), pt = Math.max((d - c) * .25, .0003);
  var dx = Math.max(0, (a - pg) - lng, lng - (b + pg)) * 111320 * Math.cos(lat * PI / 180);
  var dy = Math.max(0, (c - pt) - lat, lat - (d + pt)) * 110540;
  return Math.hypot(dx, dy);
}
function drawingForFix(lng, lat) {
  var here = S.drawing && S.drawing.id, cand = [];
  S.drawings.forEach(function (d) {
    var cs = S.calibAll[d.id] || [];
    if (cs.length < 2) return;
    var T = solveT(cs); if (!T) return;
    var q = ll2px(lng, lat, T), w = d.w || 0, h = d.h || 0;
    var dim = w > 0 && h > 0;
    var inSheet = dim ? (q.x >= -w * .02 && q.x <= w * 1.02 && q.y >= -h * .02 && q.y <= h * 1.02) : true;
    var margin = dim ? Math.min(q.x / w, 1 - q.x / w, q.y / h, 1 - q.y / h) : 0;
    cand.push({ id: d.id, name: d.name, T: T, px: q.x, py: q.y, inSheet: inSheet, margin: margin, geoD: geoBoxDist(lng, lat, cs) });
  });
  if (!cand.length) return null;
  var near = cand.filter(function (x) { return x.geoD === 0; });
  var pool = near.length ? near : cand;
  var inside = pool.filter(function (x) { return x.inSheet; });
  /* 没有任何一张已标定图纸能容纳这个 GPS 点，就别乱猜，交给人工选点处理 */
  if (!inside.length) return null;
  /* 先按「离图幅边缘的距离」排序，作为当前图不可用时的兜底顺序。 */
  inside.sort(function (x, y) {
    if (x.geoD !== y.geoD) return x.geoD - y.geoD;
    return y.margin - x.margin;
  });
  var best = inside[0];
  var cur = inside.filter(function (x) { return x.id === here; })[0];
  /* v1.53 修正：同一个 GPS 点同时落在多张已标定图幅内时，优先归到用户当前
     打开的这张图，不再按「谁更靠图幅中心」把照片送到别的图。只有当前图不是
     有效候选（未标定 / 点在图幅外 / 离控制点过远）才按上面的排序选别的图。
     归错时仍可在照片详情的「所属图纸」里手动改。 */
  if (cur) best = cur;
  best.cross = best.id !== here;
  return best;
}

/* ---------- IndexedDB（含内存降级） ---------- */
var db = null, memKV = {}, memPhotos = {};
function openDB() {
  return new Promise(function (res) {
    if (!window.indexedDB) { toast('当前环境不支持本地数据库，数据仅本次有效', 4000); return res(null); }
    var done = false;
    function finish(v) { if (done) return; done = true; res(v); }
    setTimeout(function () { finish(null); }, 4000);
    try {
      var r = indexedDB.open('pipe-photo-db', 1);
      r.onupgradeneeded = function () {
        var d = r.result;
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' });
      };
      r.onsuccess = function () { finish(r.result); };
      r.onerror = function () { finish(null); };
      r.onblocked = function () { finish(null); };
    } catch (e) { finish(null); }
  });
}
function idbReq(store, mode, fn) {
  return new Promise(function (res) {
    if (!db) return res(null);
    var done = false;
    function finish(v) { if (done) return; done = true; res(v); }
    setTimeout(function () { finish(null); }, 4000);
    try {
      var t = db.transaction(store, mode), o = t.objectStore(store), q = fn(o);
      q.onsuccess = function () { finish(q.result); }; q.onerror = function () { finish(null); };
    } catch (e) { finish(null); }
  });
}
function putRec(store, val) {
  if (!db) { if (store === 'kv') memKV[val.k] = val; else memPhotos[val.id] = val; return Promise.resolve(); }
  return idbReq(store, 'readwrite', function (o) { return o.put(val); });
}
function getRec(store, key) {
  if (!db) return Promise.resolve(store === 'kv' ? memKV[key] : memPhotos[key]);
  return idbReq(store, 'readonly', function (o) { return o.get(key); });
}
function allRec(store) {
  if (!db) return Promise.resolve(Object.keys(store === 'kv' ? memKV : memPhotos).map(function (k) { return (store === 'kv' ? memKV : memPhotos)[k]; }));
  return idbReq(store, 'readonly', function (o) { return o.getAll(); });
}
function delRec(store, key) {
  markDirty('删除记录');
  if (!db) { if (store === 'kv') delete memKV[key]; else delete memPhotos[key]; return Promise.resolve(); }
  return idbReq(store, 'readwrite', function (o) { return o.delete(key); });
}


/* ---------- 操作撤销 / 重做 ----------
   做法：在每次「数据变更收尾」时抓一份轻量快照（照片只记元数据，二进制仍留在 IndexedDB）。
   撤销 = 回到上一个快照；被删照片的完整二进制在提交快照时收进 grave，撤销能原样找回。
   不 hook 后台逐张写入，避免历史里塞满无意义的步骤。 */
var HIST = { undo: [], redo: [], last: null, lastSig: '', grave: {}, fullById: {},
             timer: null, label: '', silent: true, busy: false, cap: 30 };

function histSnap() {
  var photos = (S.photos || []).map(function (p) {
    var o = {};
    Object.keys(p).forEach(function (k) { if (k !== 'full' && k !== 'thumb') o[k] = p[k]; });
    return o;
  });
  var cur = '';
  try { cur = localStorage.getItem(LS_DRAW) || ''; } catch (e) { }
  return {
    photos: photos,
    drawings: JSON.parse(JSON.stringify(S.drawings || [])),
    calibAll: JSON.parse(JSON.stringify(S.calibAll || {})),
    datum: S.datum, hidden: hiddenBuiltins(), cur: cur
  };
}
function histSig(s) {
  var t = JSON.stringify(s), h = 5381;
  for (var i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return h + ':' + t.length;
}
function histButtons() {
  var u = $('#btnUndo'), r = $('#btnRedo');
  if (u) {
    u.disabled = !HIST.undo.length;
    u.title = HIST.undo.length ? '撤销：' + HIST.undo[HIST.undo.length - 1].label + '（Ctrl+Z）' : '没有可撤销的操作';
  }
  if (r) {
    r.disabled = !HIST.redo.length;
    r.title = HIST.redo.length ? '重做：' + HIST.redo[HIST.redo.length - 1].label + '（Ctrl+Y）' : '没有可重做的操作';
  }
}
function markDirty(label) {
  if (HIST.silent || HIST.busy) return;
  if (label) HIST.label = label;
  clearTimeout(HIST.timer);
  HIST.timer = setTimeout(commitHistory, 260);
}
function commitHistory() {
  HIST.timer = null;
  if (HIST.silent || HIST.busy) return;
  var snap = histSnap(), sig = histSig(snap);
  if (HIST.lastSig === sig) return;
  /* 本次被删掉的记录，把完整对象留给撤销用（只留引用，不复制二进制） */
  var live = {};
  S.photos.forEach(function (p) { live[p.id] = 1; });
  Object.keys(HIST.fullById).forEach(function (id) {
    if (!live[id]) HIST.grave[id] = HIST.fullById[id];
  });
  HIST.fullById = {};
  S.photos.forEach(function (p) { HIST.fullById[p.id] = p; });
  var gk = Object.keys(HIST.grave);
  if (gk.length > 120) gk.slice(0, gk.length - 120).forEach(function (id) { delete HIST.grave[id]; });
  if (HIST.last) {
    HIST.undo.push({ snap: HIST.last, label: HIST.label || '操作' });
    if (HIST.undo.length > HIST.cap) HIST.undo.shift();
    HIST.redo.length = 0;
  }
  HIST.last = snap; HIST.lastSig = sig; HIST.label = '';
  histButtons();
}
async function histApply(snap) {
  HIST.silent = true;
  try {
    var curById = {};
    S.photos.forEach(function (p) { curById[p.id] = p; });
    var want = {}, out = [];
    for (var i = 0; i < (snap.photos || []).length; i++) {
      var meta = snap.photos[i], id = meta.id;
      if (!id) continue;
      want[id] = 1;
      var base = curById[id] || HIST.grave[id] || await getRec('photos', id);
      if (!base) continue;
      var rec = Object.assign({}, base, meta);
      if (!rec.full && base.full) rec.full = base.full;
      if (!rec.thumb && base.thumb) rec.thumb = base.thumb;
      out.push(rec);
      await putRec('photos', rec);
    }
    var extra = S.photos.filter(function (p) { return !want[p.id]; });
    for (var j = 0; j < extra.length; j++) {
      HIST.grave[extra[j].id] = extra[j];
      await delRec('photos', extra[j].id);
    }
    S.photos = out; S.thumbUrls = {};
    S.drawings = JSON.parse(JSON.stringify(snap.drawings || []));
    await saveDrawingLib();
    S.calibAll = JSON.parse(JSON.stringify(snap.calibAll || {}));
    saveCalibAll();
    S.datum = snap.datum || 'WGS84';
    try { localStorage.setItem(LS_DATUM, S.datum); } catch (e) { }
    saveHiddenBuiltins(snap.hidden || []);
    try { localStorage.setItem(LS_DRAW, snap.cur || (S.drawings[0] || {}).id || 'ruijin-1'); } catch (e) { }
    await loadDrawingLib();
    await loadDrawing(false);
    renderAll();
  } finally { HIST.silent = false; }
}
async function histDo(dir) {
  if (HIST.busy) return;
  clearTimeout(HIST.timer); HIST.timer = null;
  var stack = dir === 'undo' ? HIST.undo : HIST.redo;
  if (!stack.length) { toast(dir === 'undo' ? '没有可撤销的操作' : '没有可重做的操作'); return; }
  HIST.busy = true;
  var cur = histSnap(), item = stack.pop();
  (dir === 'undo' ? HIST.redo : HIST.undo).push({ snap: cur, label: item.label });
  try { await histApply(item.snap); }
  catch (e) { toast('回撤未完成，可再点一次', 4000); }
  HIST.last = item.snap; HIST.lastSig = histSig(item.snap);
  HIST.fullById = {};
  S.photos.forEach(function (p) { HIST.fullById[p.id] = p; });
  HIST.busy = false;
  histButtons();
  toast((dir === 'undo' ? '已撤销：' : '已重做：') + item.label, 2600);
}
/* 测试与调试入口（不影响正常使用） */
window.PIPE_HIST = { state: HIST, snap: histSnap, do: histDo, commit: commitHistory };

/* ---------- 状态持久化 ---------- */
function loadCalibAll() { try { S.calibAll = JSON.parse(localStorage.getItem(LS_CALIB) || '{}') || {}; } catch (e) { S.calibAll = {}; } }
function saveCalibAll() { markDirty('标定'); try { localStorage.setItem(LS_CALIB, JSON.stringify(S.calibAll)); } catch (e) { } }
function saveCalib() { if (!S.drawing) return; S.calibAll[S.drawing.id] = S.calib; saveCalibAll(); }

/* ---------- 图纸库：每个工程一张图，各自独立的控制点与照片 ---------- */
function newDrawingId() { return 'dw' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function drawingBlobKey(id) { return 'drawing:' + id; }
function builtinDrawings() {
  return Object.keys(BUILTIN).map(function (id) {
    return { id: id, name: BUILTIN[id].name, builtin: true, w: 0, h: 0, createdAt: 0 };
  });
}
/* v1.44：内置演示图纸允许单独删除。用一份「已移除」名单记住，
   否则 loadDrawingLib() 每次启动都会把它们自动补回来。 */
function hiddenBuiltins() {
  try {
    var a = JSON.parse(localStorage.getItem(LS_HIDDEN) || '[]');
    return Array.isArray(a) ? a.filter(function (id) { return !!BUILTIN[id]; }) : [];
  } catch (e) { return []; }
}
function saveHiddenBuiltins(a) { markDirty('图纸'); try { localStorage.setItem(LS_HIDDEN, JSON.stringify(a)); } catch (e) { } }
function hideBuiltin(id) {
  if (!BUILTIN[id]) return;
  var a = hiddenBuiltins(); if (a.indexOf(id) < 0) { a.push(id); saveHiddenBuiltins(a); }
}
function unhideBuiltin(id) {
  var a = hiddenBuiltins();
  if (a.indexOf(id) >= 0) saveHiddenBuiltins(a.filter(function (x) { return x !== id; }));
}
function restoreBuiltins() { saveHiddenBuiltins([]); }
function saveDrawingLib() { return putRec('kv', { k: 'drawings', list: S.drawings }); }
function drawingCount(id) { return S.photos.filter(function (p) { return p.drawingId === id; }).length; }
function findDrawing(id) { return S.drawings.find(function (d) { return d.id === id; }); }
function sheetOf(p) { return (p && findDrawing(p.drawingId)) || S.drawing; }
function sheetName(id) { var d = findDrawing(id); return d ? d.name : '已删除的图纸'; }
/* 内置图纸初次使用前的 w/h 是 0，异步补齐，供跨图纸匹配判断图幅范围 */
function fillBuiltinSizes() {
  S.drawings.forEach(function (d) {
    if (!BUILTIN[d.id] || (d.w && d.h)) return;
    imgLoad(BUILTIN[d.id].src).then(function (im) {
      d.w = im.naturalWidth; d.h = im.naturalHeight; saveDrawingLib();
    }).catch(function () { });
  });
}
/* keepPlace=true：正处于「人工选点」时换图纸，不丢待放置队列，
   并把这些照片改归到目标图纸，切过去后继续点位置。loadDrawing 会清空 pending，
   所以必须在这里先存后恢复。 */
async function switchDrawing(id, silent, keepPlace) {
  var keep = (keepPlace && S.mode === 'place' && S.pending.length) ? S.pending.slice() : null;
  try { localStorage.setItem(LS_DRAW, id); } catch (e) { }
  closeSheet(); await loadDrawing(false);
  if (keep) {
    for (var i = 0; i < keep.length; i++) {
      var p = S.photos.find(function (x) { return x.id === keep[i]; });
      if (p && p.drawingId !== id) {
        p.drawingId = id; p.autoSheet = ''; p.px = null; p.py = null;
        await putRec('photos', p);
      }
    }
    S.pending = keep; S.mode = 'place'; renderAll();
    toast('已切到「' + sheetName(id) + '」，继续在图上点这 ' + keep.length + ' 张照片的位置', 4200);
  } else if (!silent) toast('已切换到「' + sheetName(id) + '」');
}
async function loadDrawingLib() {
  var rec = await getRec('kv', 'drawings');
  var list = rec && Array.isArray(rec.list) ? rec.list.filter(function (d) { return d && d.id; }).slice() : [];
  /* 已移除的内置图纸不再自动补回；若备份导入又把它带了回来，视为已恢复，自动撤销隐藏标记 */
  var hidden = hiddenBuiltins().filter(function (id) {
    return !list.some(function (d) { return d.id === id; });
  });
  if (hidden.length !== hiddenBuiltins().length) saveHiddenBuiltins(hidden);
  var missing = builtinDrawings().filter(function (b) {
    return hidden.indexOf(b.id) < 0 && !list.some(function (d) { return d.id === b.id; });
  });
  S.drawings = missing.concat(list);
  /* 演示脱敏图统一使用内置名称：导入记录里的原始文件名可能带姓名，避免演示时露出 */
  S.drawings.forEach(function (d) {
    if (BUILTIN[d.id] && BUILTIN[d.id].alias && !d.renamed) d.name = BUILTIN[d.id].name;
  });
  // 从旧版（单张自定义图纸，固定 id 'custom'）平滑升级，旧记录一条不丢
  var legacy = await getRec('kv', 'drawing');
  if (legacy && legacy.blob) {
    var lid = 'dw_legacy';
    if (!findDrawing(lid)) S.drawings.push({ id: lid, name: legacy.name || '原有自定义图纸', w: legacy.w || 0, h: legacy.h || 0, createdAt: Date.now() });
    await putRec('kv', { k: drawingBlobKey(lid), blob: legacy.blob, name: legacy.name, w: legacy.w, h: legacy.h });
    for (var i = 0; i < S.photos.length; i++) {
      if (S.photos[i].drawingId === 'custom') { S.photos[i].drawingId = lid; await putRec('photos', S.photos[i]); }
    }
    if (S.calibAll['custom'] && !S.calibAll[lid]) { S.calibAll[lid] = S.calibAll['custom']; saveCalibAll(); }
    try { if ((localStorage.getItem(LS_DRAW) || '') === 'custom') localStorage.setItem(LS_DRAW, lid); } catch (e) { }
    await delRec('kv', 'drawing');
  }
  await saveDrawingLib();
  fillBuiltinSizes();
}
async function removeDrawing(id) {
  var d = findDrawing(id); if (!d) return;
  /* 至少要留一张图纸，否则打开软件会没有底图可用；先上传自己的图纸再删演示图 */
  if (S.drawings.length <= 1) { toast('至少保留一张图纸：请先上传自己的工程图纸，再删除内置演示图纸', 4200); return; }
  var isBuiltin = !!BUILTIN[id], n = drawingCount(id);
  var msg = '删除图纸「' + d.name + '」？\n' +
    (n ? '这张图上的 ' + n + ' 张照片也会一起删除，且无法恢复（建议先导出备份）。' : '这张图的控制点也会一并删除。') +
    (isBuiltin ? '\n这是内置演示图纸，删除后不会再自动出现；可在「工程图纸」里一键恢复。' : '');
  if (!confirm(msg)) return;
  var ids = S.photos.filter(function (p) { return p.drawingId === id; }).map(function (p) { return p.id; });
  for (var j = 0; j < ids.length; j++) { await delRec('photos', ids[j]); delete S.thumbUrls[ids[j]]; }
  S.photos = S.photos.filter(function (p) { return p.drawingId !== id; });
  /* 撤销支持：底图记录暂时保留在库里，撤销删图纸时能原样恢复；「清空本机全部数据」仍会真正删除 */
  S.drawings = S.drawings.filter(function (x) { return x.id !== id; });
  await saveDrawingLib();
  if (isBuiltin) hideBuiltin(id);
  delete S.calibAll[id]; saveCalibAll();
  if (S.drawing && S.drawing.id === id) {
    var next = S.drawings[0] ? S.drawings[0].id : 'ruijin-1';
    try { localStorage.setItem(LS_DRAW, next); } catch (e) { }
    await loadDrawing(false);
  }
  closeSheet(); toast(isBuiltin ? '演示图纸已移除，可在「工程图纸」里恢复' : '图纸已删除');
}

/* ---------- 图纸加载 ---------- */
/* 底图常有 5000×3500 像素。onload 只说明「数据下完了」，并不保证整张位图
   解码完毕；Android WebView 会把还没解出来的那几条扫描带画成透明，露出的
   就是用户看到的灰色斑块，手动缩放一次触发重绘才恢复。所以统一等 decode()
   完成再交给界面，且强制同步解码，避免渐进式扫描造成半张图。 */
function imgLoad(src) {
  return new Promise(function (res, rej) {
    var i = new Image(), done = false;
    try { i.decoding = 'sync'; } catch (e) { }
    var timer = setTimeout(function () { if (!done) { done = true; rej(new Error('图片加载超时')); } }, 20000);
    var finish = function () { if (!done) { done = true; clearTimeout(timer); res(i); } };
    i.onload = function () {
      if (done) return;
      if (!i.decode) { finish(); return; }
      /* 个别国产 WebView 的 decode() 会一直挂着，3 秒后按「已可用」放行，
         后续还有重绘兜底，绝不能让底图卡在等待里。 */
      Promise.race([
        i.decode(),
        new Promise(function (r) { setTimeout(r, 3000); })
      ]).then(finish, finish);
    };
    i.onerror = function () { if (!done) { done = true; clearTimeout(timer); rej(new Error('图片加载失败')); } };
    i.src = src;
  });
}
async function loadDrawing(keepView) {
  var id;
  try { id = localStorage.getItem(LS_DRAW) || 'ruijin-1'; } catch (e) { id = 'ruijin-1'; }
  var meta = findDrawing(id);
  if (!meta) { meta = S.drawings[0]; id = meta ? meta.id : 'ruijin-1'; try { localStorage.setItem(LS_DRAW, id); } catch (e) { } }
  var src, name, w = 0, h = 0, rec;
  if (BUILTIN[id]) { src = BUILTIN[id].src; name = (meta && meta.name) || BUILTIN[id].name; }
  else {
    rec = await getRec('kv', drawingBlobKey(id));
    if (rec && rec.blob) { src = URL.createObjectURL(rec.blob); name = (meta && meta.name) || rec.name || '自定义图纸'; w = (meta && meta.w) || rec.w; h = (meta && meta.h) || rec.h; }
    else {
      /* 以前会一声不响换成默认图纸，用户以为切了图其实位置全对不上，必须明说 */
      var lostName = (meta && meta.name) || '该图纸';
      src = BUILTIN['ruijin-1'].src; name = BUILTIN['ruijin-1'].name; id = 'ruijin-1'; meta = findDrawing(id);
      setTimeout(function () { toast('「' + lostName + '」缺少底图文件（备份未包含），已临时显示默认图纸，请到「图纸」重新上传', 9000); }, 400);
    }
  }
  try {
    var im = await imgLoad(src); w = w || im.naturalWidth; h = h || im.naturalHeight;
  } catch (e) {
    /* v1.43：WebView 首次并发加载大底图偶发失败，重试一次；
       无论成败都要给 S.drawing 一个可用对象，否则后续导入照片会读到 null 而报错/白屏。 */
    try {
      await new Promise(function (r) { setTimeout(r, 350); });
      var im2 = await imgLoad(src + (src.indexOf('?') < 0 ? '?retry=1' : '&retry=1'));
      w = w || im2.naturalWidth; h = h || im2.naturalHeight;
    } catch (e2) {
      toast('底图加载失败，请在「图纸」里删除后重新上传', 6000);
    }
  }
  if (!w || !h) { w = w || 1000; h = h || 700; }
  if (meta && (meta.w !== w || meta.h !== h)) { meta.w = w; meta.h = h; saveDrawingLib(); }
  if (S.drawing && S.drawing.src && S.drawing.src.indexOf('blob:') === 0) { try { URL.revokeObjectURL(S.drawing.src); } catch (e) { } }
  S.drawing = { id: id, src: src, name: name, w: w, h: h };
  try { mapImg.decoding = 'sync'; } catch (e) { }
  mapImg.style.opacity = '1';
  mapImg.src = src;
  stage.style.width = w + 'px'; stage.style.height = h + 'px';
  $('#drawingName').textContent = name;
  S.calib = S.calibAll[id] || [];
  S.T = solveT(S.calib);
  S.filter = 'all';
  S.rangeFrom = '';
  // 不再自动进入「点图放置」模式：待处理照片统一由右上角「!」面板逐张处理
  S.pending = [];
  S.mode = 'browse';
  if (!keepView) { fit(); checkFitSoon(); }
  renderAll();
  /* 图层重建：底图到位后的一段时间里多次强制重栅格，覆盖「首帧 /
     后台恢复 / 解码完成」这几个 WebView 最容易丢分块的时刻。 */
  repaintSoon();
  if (mapImg.decode) {
    Promise.race([
      mapImg.decode().catch(function () { }),
      new Promise(function (r) { setTimeout(r, 2500); })
    ]).then(repaintStage, repaintStage);
  }
}
async function setDrawingFile(file) {
  if (!file) return;
  var isPDF = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  closeSheet();
  toast('正在处理图纸，请稍候…', 8000);
  try {
    var blob = file, w, h;
    if (isPDF) {
      if (!window.pdfjsLib) throw new Error('PDF 组件未加载');
      if (!window.pdfjsWorker) {
        await new Promise(function (res, rej) {
          var s = document.createElement('script');
          s.src = './vendor/pdf.worker.js';
          s.onload = res;
          s.onerror = function () { rej(new Error('PDF 渲染组件加载失败')); };
          document.head.appendChild(s);
        });
      }
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = '';
      var data = await file.arrayBuffer();
      var task = window.pdfjsLib.getDocument({ data: data });
      var doc = await task.promise;
      var pageNo = 1;
      if (doc.numPages > 1) pageNo = await askPage(doc.numPages);
      var page = await doc.getPage(pageNo);
      var vp = page.getViewport({ scale: 2 });
      var k = Math.min(1, 4500 / Math.max(vp.width, vp.height));
      vp = page.getViewport({ scale: 2 * k });
      var cv = document.createElement('canvas');
      cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
      var ctx = cv.getContext('2d', { alpha: false });
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      blob = await new Promise(function (res) { cv.toBlob(res, 'image/jpeg', .86); });
      w = cv.width; h = cv.height;
      toast('PDF 第 ' + pageNo + ' 页已转为底图');
    } else {
      var im = await imgLoad(URL.createObjectURL(file));
      w = im.naturalWidth; h = im.naturalHeight;
    }
    var replaceId = S.uploadReplace && S.drawing && !BUILTIN[S.drawing.id] ? S.drawing.id : null;
    S.uploadReplace = false;
    var did = replaceId || newDrawingId();
    await putRec('kv', { k: drawingBlobKey(did), blob: blob, name: file.name, w: w, h: h });
    if (replaceId) {
      var m = findDrawing(did);
      if (m) { m.w = w; m.h = h; m.name = file.name; }
    } else {
      S.drawings.push({ id: did, name: file.name, w: w, h: h, createdAt: Date.now() });
    }
    await saveDrawingLib();
    try { localStorage.setItem(LS_DRAW, did); } catch (e) { }
    await loadDrawing(false);
    toast(replaceId ? '底图已替换，照片和标定保持不变' : '图纸「' + file.name + '」已加入，请先做坐标标定');
  } catch (e) {
    console.error(e);
    toast('处理失败：' + (e && e.message ? e.message : 'PDF 无法解析，可把图纸另存为 JPG/PNG 再上传'), 6000);
  }
}
function askPage(n) {
  return new Promise(function (res) {
    var btns = '';
    for (var i = 1; i <= n; i++) btns += '<button class="btn slim" data-p="' + i + '">第 ' + i + ' 页</button>';
    openSheet('<h3>选择图纸页</h3><p class="sub">这份 PDF 共 ' + n + ' 页，请选择要作为底图的一页。</p><div class="row" style="flex-wrap:wrap">' + btns + '</div>', function (root) {
      root.querySelectorAll('[data-p]').forEach(function (b) {
        b.onclick = function () { closeSheet(); res(+b.dataset.p); };
      });
    });
  });
}

/* ---------- 视图与手势 ---------- */
function applyView() {
  stage.style.transform = 'translate(' + S.tx + 'px,' + S.ty + 'px) scale(' + S.scale + ')';
  updateFitTip();
  renderPins(); renderScaleBar(); renderMyLoc();
}
/* ---------- 底图图层重建（Android WebView 分块缺失） ----------
   约 5000×3500 的 <img> 被 transform:scale 缩小后，部分手机 WebView 只
   栅格化其中若干分块，其余区域露出 #viewport 的灰底，看起来像「图纸缺了
   几块、有灰色斑块」。手动缩放一次就好，说明是合成层没重建而不是图坏了。
   这里用一个肉眼不可见的极小变换抖动（0.07%）加上底图不透明度抖动，跨两帧
   强制重新栅格化，再用真实 S.scale 复原；坐标系、照片落点和标定完全不变。 */
var repaintSeq = 0, repaintRaf = 0, repaintTimers = [];
function stopRepaintTimers() {
  if (!repaintTimers || !repaintTimers.length) { repaintTimers = []; return; }
  repaintTimers.forEach(function (t) { clearTimeout(t); }); repaintTimers = [];
}
function repaintStage() {
  if (!S.drawing) return;
  var n = ++repaintSeq;
  try {
    stage.style.transform = 'translate(' + S.tx + 'px,' + S.ty + 'px) scale(' + (S.scale * 1.0007) + ')';
    mapImg.style.opacity = '0.998';
  } catch (e) { return; }
  var restored = false;
  function restore() {
    if (restored || n !== repaintSeq) return;  // 期间已有更新的重绘或用户操作，由最后那次复原
    restored = true;
    try { mapImg.style.opacity = '1'; } catch (e) { }
    applyView();                   // 写回真实 scale
  }
  if (typeof requestAnimationFrame === 'function' && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(repaintRaf);
    repaintRaf = requestAnimationFrame(function () {
      repaintRaf = requestAnimationFrame(restore);
    });
  }
  /* 页面切到后台时 rAF 会被暂停/节流（个别环境甚至没有 rAF），上面两帧可能
     迟迟不执行，transform 就会停在 1.0007 倍。定时兜底保证一定写回真实比例。 */
  setTimeout(restore, 160);
}
function repaintSoon() {
  stopRepaintTimers();
  if (sheet && !sheet.classList.contains('hidden')) return;  // 弹层打开时暂停，别反复重栅格化抢滚动
  [0, 200, 600, 1400, 2600].forEach(function (ms) {
    repaintTimers.push(setTimeout(repaintStage, ms));
  });
}
/* 图纸被放大到超出屏幕时给一个随时可点的一键恢复，不用去找 ⤢ */
function updateFitTip() {
  var el = $('#fitTip'); if (!el || !S.drawing) return;
  var vw = viewport.clientWidth, vh = viewport.clientHeight;
  var w = S.drawing.w * S.scale, h = S.drawing.h * S.scale;
  var clipped = S.tx < -2 || S.ty < -2 || S.tx + w > vw + 2 || S.ty + h > vh + 2;
  el.classList.toggle('hidden', S.autoFit || !clipped);
}
/* Android WebView 首帧的容器高度常常还没稳定（100dvh、状态栏、横竖屏、
   从后台恢复都会让 #viewport 变化）。所以除首次 fit 外，还要在布局稳定过程中
   反复自检；用户一旦手动缩放/拖动，就停止自动干预，不打扰他的视角。 */
var autoFitTimer = null, fitRetry = 0, lastVpW = 0, lastVpH = 0;
function vpReady() { return viewport.clientWidth >= 40 && viewport.clientHeight >= 40; }
function fitScaleNow() {
  if (!S.drawing) return 0;
  var fs = Math.min(viewport.clientWidth / S.drawing.w, viewport.clientHeight / S.drawing.h) * .96;
  return isFinite(fs) && fs > 0 ? fs : 0;
}
function fit() {
  if (!S.drawing) return;
  if (!vpReady()) { checkFitSoon(); return; }
  var vw = viewport.clientWidth, vh = viewport.clientHeight, fs = fitScaleNow();
  if (!fs) { checkFitSoon(); return; }
  S.fitScale = fs; S.scale = fs;
  S.tx = (vw - S.drawing.w * fs) / 2;
  S.ty = (vh - S.drawing.h * fs) / 2;
  S.autoFit = true; S.viewTouchedAt = 0; fitRetry = 0;
  lastVpW = vw; lastVpH = vh;
  applyView();
}
/* 从后台切回、旋屏、重新打开页面时，一律回到「整张图纸」视图。
   现场最常见的「只看见左上角一小块」就是页面没重载、视图停在上次放大状态。 */
function returnFit() { S.autoFit = true; S.viewTouchedAt = 0; fit(); checkFitSoon(); repaintStage(); }
/* 视图自检：只有真正手动放大/拖动过才停止自动纠正；手指轻点抖动不算。 */
function ensureFit() {
  if (!S.drawing) return;
  if (!S.autoFit && S.viewTouchedAt) return;
  if (!vpReady()) { if (++fitRetry < 20) scheduleFitCheck(200); return; }
  fitRetry = 0;
  var vw = viewport.clientWidth, vh = viewport.clientHeight, fs = fitScaleNow();
  if (!fs) return;
  var wantX = (vw - S.drawing.w * fs) / 2, wantY = (vh - S.drawing.h * fs) / 2;
  if (Math.abs(S.scale - fs) > fs * .015 || Math.abs(S.tx - wantX) > 1.5 || Math.abs(S.ty - wantY) > 1.5) fit();
  else { S.fitScale = fs; lastVpW = vw; lastVpH = vh; }
}
function scheduleFitCheck(ms) { clearTimeout(autoFitTimer); autoFitTimer = setTimeout(ensureFit, ms || 150); }
function checkFitSoon() {
  scheduleFitCheck(120);
  setTimeout(ensureFit, 450);
  setTimeout(ensureFit, 1100);
  setTimeout(ensureFit, 2200);
}
function zoomAt(cx, cy, f) {
  S.autoFit = false; S.viewTouchedAt = Date.now();
  var r = viewport.getBoundingClientRect(), ox = cx - r.left, oy = cy - r.top;
  var ns = clamp(S.scale * f, S.fitScale * .5, Math.max(3, S.fitScale * 30));
  var ix = (ox - S.tx) / S.scale, iy = (oy - S.ty) / S.scale;
  S.scale = ns; S.tx = ox - ix * ns; S.ty = oy - iy * ns;
  applyView();
}
var pts = new Map(), pinch = null, moved = false, dragDist = 0;
/* 视口内的按钮（换张图纸放置、显示整张、缩放）必须放行：
   一旦对它们 setPointerCapture，真机上 pointerup 会被重定向到 viewport，
   按钮收不到 click，表现为「点了没反应」，还可能在选点模式下误放一个点。 */
function isUiTarget(t) {
  return !!(t && t.closest && t.closest('button,a,input,select,textarea,label,.pin,.cpin,.myloc'));
}
viewport.addEventListener('pointerdown', function (e) {
  if (isUiTarget(e.target)) return;
  try { viewport.setPointerCapture(e.pointerId); } catch (x) { }
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = false; dragDist = 0;
  if (pts.size === 2) {
    var a = Array.from(pts.values());
    pinch = { d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), s: S.scale };
  }
});
viewport.addEventListener('pointermove', function (e) {
  if (!pts.has(e.pointerId)) return;
  var prev = pts.get(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 1) {
    var dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    dragDist += Math.abs(dx) + Math.abs(dy);
    // 单击时手指常见 1~5px 抖动，不能因此关掉自动适应
    if (dragDist > 8) { moved = true; S.autoFit = false; S.viewTouchedAt = Date.now(); }
    S.tx += dx; S.ty += dy; applyView();
  } else if (pts.size === 2 && pinch) {
    var a = Array.from(pts.values()), d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
    var r = viewport.getBoundingClientRect();
    var ox = (a[0].x + a[1].x) / 2 - r.left, oy = (a[0].y + a[1].y) / 2 - r.top;
    var ns = clamp(pinch.s * (d / (pinch.d || 1)), S.fitScale * .5, Math.max(3, S.fitScale * 30));
    var ix = (ox - S.tx) / S.scale, iy = (oy - S.ty) / S.scale;
    S.scale = ns; S.tx = ox - ix * ns; S.ty = oy - iy * ns;
    moved = true; S.autoFit = false; S.viewTouchedAt = Date.now(); applyView();
  }
});
function endPtr(e) { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; }
viewport.addEventListener('pointerup', endPtr);
viewport.addEventListener('pointercancel', endPtr);
viewport.addEventListener('wheel', function (e) { e.preventDefault(); zoomAt(e.clientX, e.clientY, e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
$('#zoomIn').onclick = function () { zoomAt(viewport.getBoundingClientRect().left + viewport.clientWidth / 2, viewport.getBoundingClientRect().top + viewport.clientHeight / 2, 1.4); };
$('#zoomOut').onclick = function () { zoomAt(viewport.getBoundingClientRect().left + viewport.clientWidth / 2, viewport.getBoundingClientRect().top + viewport.clientHeight / 2, 1 / 1.4); };
/* 一键适应同时也是「重画图纸」：万一自动重绘没赶上，点一下必定恢复整张图 */
$('#zoomFit').onclick = function () { returnFit(); repaintStage(); };
$('#fitTip').onclick = function () { returnFit(); repaintStage(); };
viewport.addEventListener('click', function (e) {
  if (moved || isUiTarget(e.target)) return;
  var r = viewport.getBoundingClientRect();
  var px = (e.clientX - r.left - S.tx) / S.scale, py = (e.clientY - r.top - S.ty) / S.scale;
  if (px < 0 || py < 0 || px > S.drawing.w || py > S.drawing.h) return;
  if (S.mode === 'place') { placePending(px, py); return; }
  if (S.mode === 'calib') { openCalibForm(px, py); return; }
});
function screenToImg(e) { var r = viewport.getBoundingClientRect(); return { x: (e.clientX - r.left - S.tx) / S.scale, y: (e.clientY - r.top - S.ty) / S.scale }; }
function renderScaleBar() {
  var el = $('#scaleBar');
  if (S.T && S.T.ppm > 0) {
    var meters = 70 / (S.T.ppm * S.scale);
    el.textContent = meters >= 1000 ? '约 ' + (meters / 1000).toFixed(2) + ' km' : '约 ' + meters.toFixed(meters < 10 ? 1 : 0) + ' m';
  } else el.textContent = '未标定 · 1:500 图纸';
}
function renderCalibState() {
  var el = $('#calibState');
  if (S.mode === 'calib') { el.className = 'calib-state warn'; el.textContent = '标定模式 · 已选 ' + S.calib.length + ' 点：继续在图上点选路口；点「标定」→「完成标定」退出'; return; }
  if (S.mode === 'place') {
    el.className = 'calib-state warn';
    el.innerHTML = '还有 ' + S.pending.length + ' 张照片未定位 · 当前「' + esc(sheetName(S.drawing.id)) + '」' +
      '<button class="mini" id="placeSwitch">换张图纸放置</button>';
    var pb = document.getElementById('placeSwitch');
    if (pb) pb.onclick = function (e) { e.stopPropagation(); openPlaceSheetPicker(); };
    return;
  }
  if (!S.T) { el.className = 'calib-state warn'; el.textContent = '尚未标定：先点「标定」，用 4~6 个分散的现场位置建立经纬度与图纸的对应'; return; }
  var Q = calibQuality(S.T);
  el.className = 'calib-state ' + (Q.level === 'good' || Q.level === 'fair' ? 'ok' : 'warn');
  el.textContent = '已配准 ' + S.calib.length + ' 点' + (S.T.affine ? ' · 仿射' : '') + ' · 旋转 ' + S.T.rot.toFixed(1) + '° · 1 像素≈' + (1 / S.T.ppm).toFixed(2) + ' m · 残差 ' + S.T.rms.toFixed(1) + ' m' + (Q.level === 'few' ? '（点数不足，残差不可信）' : '');
}

/* 人工选点过程中随时换图纸：待放置队列不丢，照片改归到新图纸后继续点 */
function openPlaceSheetPicker() {
  var rows = S.drawings.map(function (d) {
    var cur = S.drawing && d.id === S.drawing.id;
    return '<div class="dw-row' + (cur ? ' cur' : '') + '"><div class="dw-info">' +
      '<div class="dw-name">' + esc(d.name) + (cur ? '<span class="tag ok">当前</span>' : '') + '</div>' +
      '<div class="dw-meta">' + (cur ? '留在这张图纸上继续放置' : '把待放置的照片改归到这张图纸并切过去') + '</div></div>' +
      '<div class="dw-ops"><button class="btn slim' + (cur ? '' : ' primary') + '" data-ps="' + esc(d.id) + '">' +
      (cur ? '就在这张' : '切过去放') + '</button></div></div>';
  }).join('');
  openSheet('<h3>换张图纸放置照片</h3>' +
    '<p class="sub">还有 ' + S.pending.length + ' 张照片等待人工选点。选一张图纸，App 会把这些照片改归到它、切过去，然后继续等你点位置；已经放好的照片不受影响。</p>' +
    rows + '<div class="note-box">也可以点底部「图纸」切换，选点队列同样会保留。</div>' +
    '<button class="btn" id="psClose">取消</button>', function (root) {
      root.querySelector('#psClose').onclick = closeSheet;
      root.querySelectorAll('[data-ps]').forEach(function (b) {
        b.onclick = function () { switchDrawing(b.dataset.ps, true, true); };
      });
    });
}

/* ---------- 照片点位渲染 ---------- */
/* 备注 / 文件名里出现重点词，视为需要重点关注的记录，图上圆圈标红 */
function isImportant(p) {
  if (!p) return false;
  var t = String(p.note || '') + ' ' + String(p.file || '');
  for (var i = 0; i < IMPORTANT_WORDS.length; i++) {
    if (t.indexOf(IMPORTANT_WORDS[i]) >= 0) return true;
  }
  return false;
}
function rangeTo() { return S.filter === 'all' ? '9999-12-31' : S.filter; }
/* 年月（YYYY-MM）→ 整月日期区间。用「下个月的第 0 天」取月末，
   大小月 / 闰年 / 跨年都由 Date 自己算，不写死天数、年份或图纸 id。
   任意图纸、任意年份、以后新导入的照片都会走同一套逻辑。 */
function monthRange(ym) {
  var y = +ym.slice(0, 4), m = +ym.slice(5, 7);
  var last = new Date(y, m, 0).getDate();
  return { from: ym + '-01', to: ym + '-' + pad(last) };
}
function visiblePhotos() {
  return S.photos.filter(function (p) {
    if (p.drawingId !== S.drawing.id || p.px == null) return false;
    var k = dkey(p.time);
    if (S.rangeFrom) return k >= S.rangeFrom && k <= rangeTo();
    return S.filter === 'all' || k === S.filter;
  });
}
function thumbURL(p) {
  if (!S.thumbUrls[p.id]) {
    var b = p.thumb || p.full;
    S.thumbUrls[p.id] = b instanceof Blob ? URL.createObjectURL(b) : (p.full || '');
  }
  return S.thumbUrls[p.id];
}
function renderPins() {
  if (!S.drawing) return;
  var vw = viewport.clientWidth, vh = viewport.clientHeight, groups = new Map();
  visiblePhotos().forEach(function (p) {
    var sx = p.px * S.scale + S.tx, sy = p.py * S.scale + S.ty;
    if (sx < -60 || sy < -60 || sx > vw + 60 || sy > vh + 60) return;
    var key = Math.floor(sx / 54) + '_' + Math.floor(sy / 54);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  });
  var inv = 1 / S.scale, html = '';
  groups.forEach(function (arr) {
    var p = arr[0], st = 'left:' + p.px + 'px;top:' + p.py + 'px;transform:translate(-50%,-50%) scale(' + inv + ')';
    if (arr.length === 1) {
      if (p.acc > 0 && S.T && S.T.ppm > 0) {
        var rr = Math.min(400, Math.max(3, p.acc * S.T.ppm));
        html += '<div class="acc-ring' + (p.acc > LOC_WARN ? ' warn' : '') + '" style="left:' + p.px + 'px;top:' + p.py + 'px;width:' + (2 * rr) + 'px;height:' + (2 * rr) + 'px"></div>';
      }
      var imp1 = isImportant(p);
      html += '<div class="pin' + (imp1 ? ' important' : '') + '" style="' + st + '" data-ids="' + p.id + '"' +
        (imp1 ? ' title="重要记录：' + esc(p.note || '') + '"' : '') + '><img src="' + thumbURL(p) + '" alt="施工照片"></div>';
    } else {
      var impN = arr.some(isImportant);
      html += '<div class="pin cluster' + (impN ? ' important' : '') + '" style="' + st + '" data-ids="' +
        arr.map(function (x) { return x.id; }).join(',') + '"' + (impN ? ' title="含重要记录"' : '') + '>' + arr.length + '</div>';
    }
  });
  pinsEl.innerHTML = html;
  calibPinsEl.innerHTML = S.calib.map(function (c, i) {
    var bad = !!(S.T && S.T.outliers && S.T.outliers.indexOf(i) >= 0);
    return '<div class="cpin' + (bad ? ' bad' : '') + '" style="left:' + c.px + 'px;top:' + c.py + 'px;transform:translate(-50%,-50%) scale(' + inv + ')" data-i="' + i + '">' + (i + 1) + '</div>';
  }).join('');
}
function renderDayStrip() {
  var m = new Map();
  S.photos.forEach(function (p) { if (p.drawingId === S.drawing.id) { var k = dkey(p.time); m.set(k, (m.get(k) || 0) + 1); } });
  var days = Array.from(m.entries()).sort(function (a, b) { return b[0].localeCompare(a[0]); });
  var to = rangeTo();
  var inRange = function (k) {
    return S.rangeFrom ? (k >= S.rangeFrom && k <= to) : (S.filter !== 'all' && k === S.filter);
  };
  var quick = '<button class="day quick save" data-q="save" title="立即导出一份完整备份到浏览器下载目录">保存备份</button>' +
    '<button class="day quick" data-q="7" title="以本图纸最新一天为结束，往前 7 天">近 7 天</button>' +
    '<button class="day quick" data-q="30" title="以本图纸最新一天为结束，往前 30 天">近 30 天</button>';
  /* 按 YYYY-MM 分组：每组前放一个常显的「年月」按钮，日期按钮只留日。
     年月一眼可见、按钮最短；分组完全由当前图纸的照片日期推导，任意图纸、
     任意年份组合都适用，不写死年份或图纸 id。days 已按日期降序，同月必然连续。
     点年月按钮 = 把筛选区间设成该月 1 日～月末，一次看完整月；再点一次取消。 */
  var monthTotal = {};
  days.forEach(function (x) {
    var ym = x[0].slice(0, 7);
    monthTotal[ym] = (monthTotal[ym] || 0) + x[1];
  });
  /* 当前是否正好选中了某个整月（含用户手输 1 日～月末的情况），用于高亮 */
  var selMonth = '';
  if (S.rangeFrom && S.filter !== 'all' && S.rangeFrom.slice(8) === '01') {
    var sm = S.rangeFrom.slice(0, 7);
    if (S.filter === monthRange(sm).to) selMonth = sm;
  }
  var html = quick, curMonth = '';
  days.forEach(function (x) {
    var d = x[0], ym = d.slice(0, 7);
    if (ym !== curMonth) {
      curMonth = ym;
      html += '<button type="button" class="daygroup' + (selMonth === ym ? ' active' : '') +
        '" data-ym="' + ym + '" title="' + ym.slice(0, 4) + ' 年 ' + (+ym.slice(5, 7)) +
        ' 月 · ' + monthTotal[ym] + ' 张｜点击只看本月">' + ym + '</button>';
    }
    html += '<button class="day' + (inRange(d) ? ' active' : '') +
      '" data-d="' + d + '" title="' + d + '">' + d.slice(8) + '<b>' + x[1] + '</b></button>';
  });
  $('#dayStrip').innerHTML = html;
  var vis = visiblePhotos(), n = vis.length;
  var imp = vis.filter(isImportant).length;
  $('#dayCount').textContent = n + ' 张' + (imp ? ' · 红圈 ' + imp : '');
  $('#btnAll').classList.toggle('active', S.filter === 'all' && !S.rangeFrom);
  $('#datePick').value = S.filter === 'all' ? dkey(Date.now()) : S.filter;
  $('#dateFrom').value = S.rangeFrom || '';
  $('#dateFrom').classList.toggle('range-on', !!S.rangeFrom);
  var hereDays = S.photos.filter(function (p) { return p.drawingId === S.drawing.id; })
    .map(function (p) { return dkey(p.time); }).sort();
  var hint = $('#emptyHint');
  if (n > 0) { hint.classList.add('hidden'); hint.classList.remove('act'); }
  else if (hereDays.length) {
    /* 本图纸有照片，但所选区间内没有：把真实日期范围摆出来，别让用户以为数据丢了 */
    var lo = hereDays[0], hi = hereDays[hereDays.length - 1];
    var scope = S.rangeFrom ? (S.rangeFrom + ' ~ ' + (S.filter === 'all' ? '今天' : S.filter))
      : (S.filter === 'all' ? '当前筛选' : S.filter);
    /* 其它图纸在这个区间里可能有照片：区间筛选只作用于当前图纸，容易误以为数据没了 */
    var otherHit = S.photos.filter(function (p) {
      if (p.drawingId === S.drawing.id || p.px == null) return false;
      var k = dkey(p.time);
      return S.rangeFrom ? (k >= S.rangeFrom && k <= to) : (S.filter === 'all' || k === S.filter);
    });
    var otherTip = '';
    if (otherHit.length) {
      var oid = otherHit[0].drawingId;
      otherTip = '<br>另有 <b>' + otherHit.length + ' 张</b>照片在其它图纸的该区间内' +
        '<br><span class="hint-btns"><button class="hint-btn" data-act="other" data-id="' + esc(oid) +
        '">切换到「' + esc(sheetName(oid)) + '」</button></span>';
    }
    hint.innerHTML = '<b>所选区间内没有照片</b><br>本图纸共 ' + hereDays.length + ' 张，日期在 <b>' + lo + ' ~ ' + hi +
      '</b><br>当前：' + esc(scope) + otherTip + '<br><span class="hint-btns">' +
      '<button class="hint-btn" data-act="all">查看全部</button>' +
      '<button class="hint-btn" data-act="30">最近 30 天</button></span>';
    hint.classList.remove('hidden'); hint.classList.add('act');
  } else {
    hint.classList.remove('act');
    hint.innerHTML = S.T ? '本图纸还没有照片<br>点「拍照」记录现场' : '图纸可双指缩放，横屏看更清楚<br>标定后照片会自动落到图上';
    hint.classList.remove('hidden');
  }
}
function renderAll() { applyView(); renderDayStrip(); renderCalibState(); renderIssueBadge(); }
/* ---------- 待处理照片：没有定位 / 超出图纸范围 ---------- */
function outOfBounds(p) {
  var d = sheetOf(p);
  if (p.px == null || !d || !d.w || !d.h) return false;
  return p.px < -d.w * .02 || p.py < -d.h * .02 || p.px > d.w * 1.02 || p.py > d.h * 1.02;
}
function issueOf(p) {
  if (p.px == null) {
    /* v1.52：以前不管什么原因都写「没有定位信息」，实际只是「没能落到图上」，
       有 GPS、但坐标异常或图纸控制点不足时这句话会严重误导。 */
    if (p.gpsBad) return 'EXIF 定位异常，需人工选点';
    if (p.lat != null && p.gpsNoMatch) return 'GPS 不在任何图纸范围内';
    if (p.lat != null) {
      var cs = (S.calibAll && S.calibAll[p.drawingId]) || [];
      if (cs.length < 2) return '图纸控制点不足 2 个，无法落图';
      return '定位数据无法换算到图上';
    }
    return '没有定位信息';
  }
  if (outOfBounds(p)) return '位置超出图纸范围';
  return '';
}
/* 待处理照片跨图纸统计：别让其它图纸上没定位的照片被「藏」起来 */
function problemPhotos() { return S.photos.filter(function (p) { return issueOf(p); }); }
function renderIssueBadge() {
  var b = $('#btnIssues'); if (!b) return;
  var n = problemPhotos().length;
  b.classList.toggle('hidden', n === 0);
  $('#issueCount').textContent = n > 99 ? '99+' : n;
}
function openIssuePanel(batchIds, noticeHtml) {
  var list = problemPhotos();
  if (!list.length) { toast('没有待处理的照片'); return; }
  var curId = S.drawing.id;
  var opts = S.drawings.map(function (d) {
    return '<option value="' + esc(d.id) + '"' + (d.id === curId ? ' selected' : '') + '>' +
      esc(d.name) + (d.id === curId ? '（当前打开）' : '') + '</option>';
  }).join('');
  /* 选图入口常驻：以前只有「刚导入」那一刻传了 batchIds 才显示，
     从右上角「!」再次打开就没有，用户会以为选图功能时有时无。 */
  var noGps = list.filter(function (p) { return p.px == null; });
  var batch = (Array.isArray(batchIds) && batchIds.length ? batchIds.map(byId) : noGps)
    .filter(function (p) { return p && p.px == null; });
  var batchHtml = batch.length ?
    '<div class="note-box"><b>' + batch.length + ' 张照片没有定位</b><br>可以整批指定归属图纸，也可以用每一行里的「归到」单独改。默认归到当前打开的「' + esc(S.drawing.name) + '」。整批应用后会切到目标图纸，按顺序逐张点位置。</div>' +
    '<label>把这 ' + batch.length + ' 张照片归到</label><select id="isTarget">' + opts + '</select>' +
    '<button class="btn primary" id="isApply">应用并切到该图纸，依次选点</button>' : '';
  var others = list.filter(function (p) { return p.drawingId !== curId; });
  var moveHtml = others.length ? '<button class="btn" id="isMoveHere">把其它图纸的 ' + others.length +
    ' 张待处理照片都归到「' + esc(S.drawing.name) + '」</button>' : '';
  var rows = list.map(function (p) {
    var other = p.drawingId !== curId;
    return '<div class="issue-row">' +
      '<img src="' + thumbURL(p) + '" alt="缩略图" data-v="' + p.id + '">' +
      '<div class="grow"><div class="t1">' + esc(ftime(p.time)) + '</div>' +
      '<div class="t2"><span class="tag' + (other ? ' warn' : '') + '">' + esc(sheetName(p.drawingId)) + '</span> ' +
      '<span class="status-warn">' + issueOf(p) + '</span> ' + esc(p.file || '施工照片') + '</div>' +
      '<div class="is-pick">归到 <select class="is-sheet" data-sheet="' + esc(p.id) + '" title="改到别的图纸">' +
      S.drawings.map(function (d) { return '<option value="' + esc(d.id) + '"' + (d.id === p.drawingId ? ' selected' : '') + '>' + esc(d.name) + '</option>'; }).join('') +
      '</select></div></div>' +
      '<div class="ops">' +
      (other ? '<button class="btn slim" data-goto="' + esc(p.drawingId) + '">切到该图</button>' : '') +
      '<button class="btn primary slim" data-place="' + p.id + '">人工选点</button>' +
      '<button class="btn slim" data-v2="' + p.id + '">查看/改时间</button>' +
      '<button class="btn slim danger" data-drop="' + p.id + '">删除</button></div></div>';
  }).join('');
  openSheet('<h3>待处理照片 · ' + list.length + ' 张（全部图纸）</h3>' +
    (noticeHtml || '') +
    '<p class="sub">这里汇总所有图纸上没能落到图上或超出范围的照片，具体原因看每行状态标签：没有 GPS、EXIF 定位异常、GPS 不在图纸范围内、或图纸控制点不足 2 个。<b>每一行的「归到」都能直接选图纸</b>，点开照片在「所属图纸」里改也可以。</p>' +
    batchHtml + moveHtml +
    '<div class="note-box amber">点「人工选点」后在图上点一下拍摄位置；<b>图纸有 2 个以上控制点</b>时 App 会反算并写入经纬度，控制点不足则只记录图上位置、不写经纬度。照片不在当前图纸时会先自动切图。水印照片可用「查看/改时间」核对拍摄日期。</div>' +
    rows + '<button class="btn" id="isClose">关闭</button>', function (root) {
      root.querySelector('#isClose').onclick = closeSheet;
      bindCrossButtons(root);
      var ap = root.querySelector('#isApply');
      if (ap) ap.onclick = async function () {
        var tid = root.querySelector('#isTarget').value;
        for (var k = 0; k < batch.length; k++) { batch[k].drawingId = tid; await putRec('photos', batch[k]); }
        closeSheet();
        if (tid !== S.drawing.id) await switchDrawing(tid, true);
        S.pending = batch.map(function (p) { return p.id; });
        S.mode = 'place'; renderAll();
        toast('已归到「' + sheetName(tid) + '」，请按顺序在图上点这 ' + batch.length + ' 张照片的位置');
      };
      var mv = root.querySelector('#isMoveHere');
      if (mv) mv.onclick = async function () {
        if (!confirm('把这 ' + others.length + ' 张待处理照片都改归到「' + S.drawing.name + '」？\n它们仍需在图上人工选点。')) return;
        for (var k = 0; k < others.length; k++) {
          others[k].drawingId = curId; others[k].autoSheet = '';
          others[k].px = null; others[k].py = null; // 旧图纸的像素坐标不能沿用
          await putRec('photos', others[k]);
        }
        renderAll(); openIssuePanel(); toast('已归到当前图纸，可逐张人工选点');
      };
      /* 每行独立选图：改完立刻按新图纸的标定重算位置，没 GPS 的转为人工选点 */
      root.querySelectorAll('[data-sheet]').forEach(function (sel) {
        sel.onchange = async function () {
          var p = byId(sel.dataset.sheet), nd = sel.value;
          if (!p || !nd || nd === p.drawingId) return;
          p.drawingId = nd; p.autoSheet = '';
          var T2 = solveT(S.calibAll[nd] || []);
          if (p.lat != null && T2) { var q = ll2px(p.lng, p.lat, T2); p.px = q.x; p.py = q.y; }
          else { p.px = null; p.py = null; }
          await putRec('photos', p);
          renderAll(); scheduleAutoBackup();
          if (problemPhotos().length) openIssuePanel(); else closeSheet();
          toast('已归到「' + sheetName(nd) + '」' + (p.px == null ? '，点「人工选点」在图上点位置' : '，位置已按该图纸标定重算'), 4600);
        };
      });
      root.querySelectorAll('[data-goto]').forEach(function (b) {
        b.onclick = function () { switchDrawing(b.dataset.goto, false, S.mode === 'place'); };
      });
      root.querySelectorAll('[data-place]').forEach(function (btn) {
        btn.onclick = async function () {
          var p0 = byId(btn.dataset.place);
          if (p0 && p0.drawingId !== S.drawing.id) {
            await switchDrawing(p0.drawingId, true);
            toast('已切到「' + sheetName(p0.drawingId) + '」，请在图上点一下照片位置');
          } else { closeSheet(); toast('请在图上点一下这张照片的拍摄位置'); }
          S.pending = [btn.dataset.place]; S.mode = 'place'; renderAll();
        };
      });
      root.querySelectorAll('[data-v],[data-v2]').forEach(function (el) {
        el.onclick = function () { openPhotoSheet([el.dataset.v || el.dataset.v2]); };
      });
      root.querySelectorAll('[data-drop]').forEach(function (btn) {
        btn.onclick = async function () {
          var id = btn.dataset.drop;
          if (!byId(id) || !confirm('删除这张照片？此操作无法恢复。')) return;
          S.photos = S.photos.filter(function (x) { return x.id !== id; });
          S.pending = S.pending.filter(function (x) { return x !== id; });
          delete S.thumbUrls[id]; await delRec('photos', id);
          scheduleAutoBackup(); renderAll();
          if (problemPhotos().length) openIssuePanel();
          else { closeSheet(); toast('已删除，待处理照片已清空'); }
        };
      });
    });
}
$('#btnIssues').onclick = function () { openIssuePanel(); };

/* ---------- 日期筛选（单日 / 起始～结束区间） ---------- */
$('#btnAll').onclick = function () { S.filter = 'all'; S.rangeFrom = ''; renderAll(); };
$('#dateFrom').onchange = function () {
  var v = this.value || '';
  if (!v) { S.rangeFrom = ''; renderAll(); return; }
  if (S.filter === 'all') S.filter = dkey(Date.now());
  if (v > S.filter) S.filter = v;
  S.rangeFrom = v;
  renderAll();
  var hn = visiblePhotos().length;
  var hd = S.photos.filter(function (p) { return p.drawingId === S.drawing.id; })
    .map(function (p) { return dkey(p.time); }).sort();
  var extra = hn ? ' · ' + hn + ' 张照片'
    : (hd.length ? ' · 本图暂无该区间照片，实际日期 ' + hd[0] + ' ~ ' + hd[hd.length - 1] : ' · 本图暂无照片');
  toast('日期区间：' + S.rangeFrom + ' ~ ' + S.filter + extra, 6500);
};
$('#datePick').onchange = function () {
  S.filter = this.value || 'all';
  if (S.rangeFrom && S.filter !== 'all' && S.filter < S.rangeFrom) S.rangeFrom = '';
  renderAll();
};
$('#prevDay').onclick = function () { shiftDay(-1); };
$('#nextDay').onclick = function () { shiftDay(1); };
function shiftDay(n) {
  var base = S.filter === 'all' ? dkey(Date.now()) : S.filter;
  var d = new Date(base + 'T12:00:00'); d.setDate(d.getDate() + n);
  S.filter = dkey(d);
  if (S.rangeFrom) {
    var f = new Date(S.rangeFrom + 'T12:00:00'); f.setDate(f.getDate() + n);
    S.rangeFrom = dkey(f);
  }
  renderAll();
}
function setQuickRange(n) {
  var ds = S.photos.filter(function (p) { return p.drawingId === S.drawing.id; }).map(function (p) { return dkey(p.time); });
  ds.sort();
  var base = ds.length ? ds[ds.length - 1] : dkey(Date.now());
  var d = new Date(base + 'T12:00:00'); d.setDate(d.getDate() - (n - 1));
  S.rangeFrom = dkey(d); S.filter = base;
  renderAll();
  toast('已选 ' + n + ' 天：' + S.rangeFrom + ' ~ ' + base);
}
$('#dayStrip').addEventListener('click', function (e) {
  var g = e.target.closest('.daygroup');
  if (g) {
    /* 年月标签：整月区间筛选，区间端点由 ym 现算，跟图纸 / 年份 / 导入时间无关 */
    var ym = g.dataset.ym, mr = monthRange(ym);
    if (S.rangeFrom === mr.from && S.filter === mr.to) {
      S.rangeFrom = ''; S.filter = 'all'; renderAll();
      toast('已取消月份筛选，显示全部照片'); return;
    }
    S.rangeFrom = mr.from; S.filter = mr.to; renderAll();
    toast(ym.slice(0, 4) + ' 年 ' + (+ym.slice(5, 7)) + ' 月：' + visiblePhotos().length + ' 张照片', 4200);
    return;
  }
  var q = e.target.closest('.day.quick');
  if (q) { if (q.dataset.q === 'save') saveBackupNow(); else setQuickRange(+q.dataset.q); return; }
  var b = e.target.closest('.day'); if (!b) return;
  S.rangeFrom = '';
  S.filter = S.filter === b.dataset.d ? 'all' : b.dataset.d; renderAll();
});
document.addEventListener('click', function (e) {
  var hb = e.target.closest('.hint-btn');
  if (hb) {
    if (hb.dataset.act === 'all') { S.filter = 'all'; S.rangeFrom = ''; renderAll(); }
    else if (hb.dataset.act === 'other') { switchDrawing(hb.dataset.id); }
    else setQuickRange(30);
    return;
  }
  var pin = e.target.closest('.pin');
  if (pin) { openPhotoSheet(pin.dataset.ids.split(',')); return; }
  var cp = e.target.closest('.cpin');
  if (cp) { openCalibEdit(+cp.dataset.i); }
});

/* ---------- 定位：多帧采样 + 精度筛选 ----------
   单次 getCurrentPosition 常拿到还没收敛的第一帧（尤其刚出楼群 / 地下室），
   现场表现为同一位置落点乱跳。这里在约 2.6 秒窗口内收集多帧，按精度半径
   过滤、加权中值剔离群、剩余样本加权平均，显著削掉随机抖动。 */
function aggregateFix(list) {
  var a = (list || []).filter(function (f) { return f && isFinite(f.lat) && isFinite(f.lng) && Math.abs(f.lat) <= 90 && Math.abs(f.lng) <= 180; });
  if (!a.length) return null;
  function acc(f) { var v = +f.acc; return isFinite(v) && v > 0 ? v : 999; }
  function dist(f, la, lo) { return Math.hypot((f.lat - la) * 110540, (f.lng - lo) * 111320 * Math.cos(la * PI / 180)); }
  var best = Math.min.apply(null, a.map(acc));
  var gate = Math.max(best * 2.5, 12);
  var good = a.filter(function (f) { return acc(f) <= gate && acc(f) <= ACC_REJECT; });
  if (!good.length) good = [a.reduce(function (m, f) { return acc(f) < acc(m) ? f : m; })];
  function wmed(key) {
    var arr = good.map(function (f) { return { v: f[key], w: 1 / Math.pow(Math.max(acc(f), 3), 2) }; }).sort(function (x, y) { return x.v - y.v; });
    var tot = arr.reduce(function (s, x) { return s + x.w; }, 0), c = 0;
    for (var i = 0; i < arr.length; i++) { c += arr[i].w; if (c >= tot / 2) return arr[i].v; }
    return arr[arr.length - 1].v;
  }
  var la = wmed('lat'), lo = wmed('lng');
  var near = good.filter(function (f) { return dist(f, la, lo) <= Math.max(25, 2 * best); });
  if (!near.length) near = good;
  var sw = 0, sla = 0, slo = 0, spread = 0;
  near.forEach(function (f) {
    var w = 1 / Math.pow(Math.max(acc(f), 3), 2);
    sw += w; sla += f.lat * w; slo += f.lng * w; spread = Math.max(spread, dist(f, la, lo));
  });
  var accs = near.map(acc).sort(function (x, y) { return x - y; });
  var heading = null;
  for (var i = a.length - 1; i >= 0; i--) if (isFinite(a[i].heading)) { heading = a[i].heading; break; }
  if (heading == null && a.length >= 2) {
    var f0 = a[0], f1 = a[a.length - 1];
    var dx = (f1.lng - f0.lng) * 111320 * Math.cos(f0.lat * PI / 180), dy = (f1.lat - f0.lat) * 110540;
    if (Math.hypot(dx, dy) > 3) heading = (Math.atan2(dx, dy) * 180 / PI + 360) % 360;
  }
  return { lat: sla / sw, lng: slo / sw, acc: Math.min(accs[Math.floor(accs.length / 2)], 999),
           datum: S.datum, at: Date.now(), n: near.length, samples: a.length, spread: spread, heading: heading };
}
function locate(ms) {
  var wait = ms || 13000, win = Math.min(wait, 2600);
  return new Promise(function (res) {
    if (!navigator.geolocation) return res(null);
    var samples = [], done = false, wid = null, timer = null;
    if (S.lastFix && Date.now() - S.lastFix.at < 6000) samples.push(S.lastFix);
    function mk(p) {
      return { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy,
               heading: p.coords.heading, speed: p.coords.speed, datum: S.datum, at: Date.now() };
    }
    function push(p) {
      if (!p || !p.coords) return;
      samples.push(mk(p));
      if (samples.length >= 4 && p.coords.accuracy <= 10) setTimeout(finish, 300);
    }
    function finish() {
      if (done) return; done = true;
      if (wid != null) { try { navigator.geolocation.clearWatch(wid); } catch (e) { } }
      clearTimeout(timer);
      var f = aggregateFix(samples);
      if (f) S.lastFix = f;
      res(f || S.lastFix || null);
    }
    try { wid = navigator.geolocation.watchPosition(push, function () { }, { enableHighAccuracy: true, maximumAge: 0, timeout: Math.min(12000, wait) }); } catch (e) { }
    try { navigator.geolocation.getCurrentPosition(push, function () { }, { enableHighAccuracy: true, timeout: Math.min(12000, wait), maximumAge: 0 }); } catch (e) { }
    timer = setTimeout(finish, win);
  });
}
function startWatch() {
  if (!navigator.geolocation) return;
  try {
    S.watchId = navigator.geolocation.watchPosition(function (p) {
      if (S.lastFix) S.prevMe = { lat: S.lastFix.lat, lng: S.lastFix.lng, at: S.lastFix.at };
      S.lastFix = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy,
                    heading: p.coords.heading, speed: p.coords.speed, datum: S.datum, at: Date.now() };
      if (S.showMe) { renderMyLoc(); watchAutoSwitch(S.lastFix); }
    }, function () { }, { enableHighAccuracy: true, maximumAge: 8000, timeout: 20000 });
  } catch (e) { }
}

/* ---------- EXIF ----------
   v1.52：一次遍历所有 APP1/Exif 段（部分机型把 GPS 放在扩展段，只读第一个会漏），
   并对 GPS 度/分/秒有理数做合法性校验，避免把错位数据当成真实坐标。 */
function parseExif(buf) {
  var dv = new DataView(buf);
  if (dv.byteLength < 4 || dv.getUint16(0) !== 0xFFD8) return {};
  var off = 2, best = {};
  while (off + 4 < dv.byteLength) {
    if (dv.getUint8(off) !== 0xFF) { off++; continue; }
    var m = dv.getUint8(off + 1);
    if (m === 0xD9 || m === 0xDA) break;
    var len = dv.getUint16(off + 2);
    if (len < 2) break;
    if (m === 0xE1 && len > 10) {
      var st = off + 4;
      if (st + 10 <= dv.byteLength && dv.getUint32(st) === 0x45786966 && dv.getUint16(st + 4) === 0) {
        var r = {};
        try { r = readTiff(dv, st + 6) || {}; } catch (e) { r = {}; }
        if (!best.time && r.time) best.time = r.time;
        if (r.lat != null && r.lng != null) return { time: r.time || best.time, lat: r.lat, lng: r.lng };
      }
    }
    off += 2 + len;
  }
  return best;
}
function readTiff(dv, t) {
  var le = dv.getUint16(t) === 0x4949;
  function g16(o) { return dv.getUint16(o, le); }
  function g32(o) { return dv.getUint32(o, le); }
  if (g16(t + 2) !== 42) return {};
  function ascii(vo, cnt) { var s = ''; for (var i = 0; i < cnt - 1; i++) s += String.fromCharCode(dv.getUint8(vo + i)); return s; }
  function rat(vo) { return g32(vo) / (g32(vo + 4) || 1); }
  function ifd(off, cb) {
    if (off + 2 > dv.byteLength) return;
    var n = g16(off);
    for (var i = 0; i < n; i++) {
      var e = off + 2 + i * 12; if (e + 12 > dv.byteLength) break;
      var tag = g16(e), type = g16(e + 2), cnt = g32(e + 4), vo = e + 8;
      var sz = type === 3 ? 2 : (type === 4 || type === 9) ? 4 : (type === 5 || type === 10) ? 8 : 1;
      if (cnt * sz > 4) vo = t + g32(e + 8);
      if (vo < 0 || vo + cnt * sz > dv.byteLength) continue;
      cb(tag, type, cnt, vo);
    }
  }
  var exifOff = 0, gpsOff = 0, dt = '';
  ifd(t + g32(t + 4), function (tag, type, cnt, vo) {
    if (tag === 0x8769) exifOff = t + g32(vo);
    if (tag === 0x8825) gpsOff = t + g32(vo);
    if (tag === 0x0132 && type === 2) dt = ascii(vo, cnt);
  });
  if (exifOff) ifd(exifOff, function (tag, type, cnt, vo) { if (tag === 0x9003 && type === 2) dt = ascii(vo, cnt); });
  var lat = null, lng = null;
  if (gpsOff) {
    var G = {};
    ifd(gpsOff, function (tag, type, cnt, vo) { G[tag] = { type: type, cnt: cnt, vo: vo }; });
    function ref(t2) { return G[t2] ? String.fromCharCode(dv.getUint8(G[t2].vo)) : ''; }
    /* 度/分/秒必须是 RATIONAL 三元组且各自落在合法区间；
       读到错位的厂商数据时常见「分或秒 > 60」「度 > 180」，一律当作没有 GPS。 */
    function dms(t2, maxDeg) {
      var g = G[t2];
      if (!g || g.type !== 5 || g.cnt < 3) return null;
      var a = rat(g.vo), b = rat(g.vo + 8), c = rat(g.vo + 16);
      if (!isFinite(a) || !isFinite(b) || !isFinite(c)) return null;
      if (a < 0 || a > maxDeg || b < 0 || b > 60.001 || c < 0 || c > 60.001) return null;
      return a + b / 60 + c / 3600;
    }
    var la = dms(2, 90), lo = dms(4, 180);
    if (la != null) lat = (ref(1) === 'S' ? -1 : 1) * la;
    if (lo != null) lng = (ref(3) === 'W' ? -1 : 1) * lo;
  }
  var time = null;
  if (dt) { var mm = dt.match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/); if (mm) time = new Date(+mm[1], +mm[2] - 1, +mm[3], +mm[4], +mm[5], +mm[6]).toISOString(); }
  return { time: time, lat: lat, lng: lng };
}

/* 让出主线程：批量导入时分片渲染，避免卡界面 */
function yieldTick() { return new Promise(function (r) { setTimeout(r, 0); }); }


/* ---------- 图片压缩与拍照 ----------
   v1.53：上传照片压缩后 EXIF 全量保留。canvas.toBlob() 会丢掉 JPEG 的全部
   元数据段，导致导出的照片、自动备份里没有 GPS 与拍摄时间，重新导入也读不到
   定位。这里把原文件 SOI~SOS 之间的 APP1~APP15、COM 段按原始字节、原始顺序
   整段搬到压缩图 APP0 之后：TIFF 内部偏移是相对 TIFF 头起始的，整段原样搬运
   后 GPS / 拍摄时间 / 厂商注释 / IFD1 缩略图指针全部继续有效，一个字节都不改。 */
var PHOTO_MAX_EDGE = 1600, PHOTO_QUALITY = .82;
function metaSegments(headBuf) {
  var out = [];
  if (!headBuf) return out;
  var b = new Uint8Array(headBuf);
  if (b.length < 4 || b[0] !== 0xFF || b[1] !== 0xD8) return out;   // 非 JPEG 无 APP 段
  var off = 2;
  while (off + 4 <= b.length) {
    if (b[off] !== 0xFF) { off++; continue; }
    var m = b[off + 1];
    if (m === 0xD9 || m === 0xDA || m === 0x00) break;
    var len = (b[off + 2] << 8) | b[off + 3];
    if (len < 2 || off + 2 + len > b.length) break;   // 头部被截断，宁可不搬
    /* APP0(JFIF) 由 canvas 自己生成；DQT / DHT / SOF 等编码段不属于元数据 */
    if ((m >= 0xE1 && m <= 0xEF) || m === 0xFE) out.push(b.slice(off, off + 2 + len));
    off += 2 + len;
  }
  return out;
}
function withMeta(blob, segs) {
  segs = segs || [];
  return new Promise(function (res) {
    var fr = new FileReader();
    fr.onload = function () {
      try {
        var src = new Uint8Array(fr.result), ins = 2;
        if (src.length > 6 && src[2] === 0xFF && src[3] === 0xE0) ins = 4 + ((src[4] << 8) | src[5]);
        /* canvas 自己会写 APP 段（Edge/Chromium 常见一段 ICC 或 Exif）。若原样保留，
           每次「导出 → 重新导入」都会多堆一段，元数据无限膨胀且可能出现重复 Orientation。
           这里只留 APP0，其余自带段全部跳过，输出恒等于「原图的元数据段」，反复导入不增长。 */
        var body = ins;
        while (body + 4 <= src.length && src[body] === 0xFF &&
          ((src[body + 1] >= 0xE1 && src[body + 1] <= 0xEF) || src[body + 1] === 0xFE)) {
          var l = (src[body + 2] << 8) | src[body + 3];
          if (l < 2 || body + 2 + l > src.length) break;
          body += 2 + l;
        }
        var total = ins + (src.length - body);
        segs.forEach(function (s) { total += s.length; });
        var out = new Uint8Array(total), p = 0;
        out.set(src.subarray(0, ins), p); p += ins;
        segs.forEach(function (s) { out.set(s, p); p += s.length; });
        out.set(src.subarray(body), p);
        res(new Blob([out], { type: 'image/jpeg' }));
      } catch (e) { res(blob); }
    };
    fr.onerror = function () { res(blob); };
    fr.readAsArrayBuffer(blob);
  });
}
async function makeBitmaps(file, headBuf) {
  var bmp;
  /* 不按 EXIF Orientation 自动旋转：像素朝向与原始编码保持一致，
     原样搬过去的 Orientation 标签才不会被看图软件再转一次。 */
  try { bmp = await createImageBitmap(file, { imageOrientation: 'none' }); }
  catch (e) {
    try { bmp = await createImageBitmap(file); }
    catch (e2) { bmp = await imgLoad(URL.createObjectURL(file)); }
  }
  var w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
  function draw(max, q) {
    var k = Math.min(1, max / Math.max(w, h));
    var cv = document.createElement('canvas'); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
    var c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height); c.drawImage(bmp, 0, 0, cv.width, cv.height);
    return new Promise(function (res) { cv.toBlob(res, 'image/jpeg', q); });
  }
  var segs = metaSegments(headBuf), bytes = 0;
  segs.forEach(function (s) { bytes += s.length; });
  var full = await withMeta(await draw(PHOTO_MAX_EDGE, PHOTO_QUALITY), segs);
  var thumb = await draw(200, .72);          // 缩略图不需要 EXIF，避免无谓体积
  if (bmp.close) bmp.close();
  return { full: full, thumb: thumb, exifKept: segs.length > 0, exifSegs: segs.length, exifBytes: bytes };
}
/* v1.52：部分机型相册能显示「拍摄地点」，但写进 JPEG 的 EXIF GPS 并不是可用的
   现场坐标（实测出现过 60.69, 91.06 这类偏离几千公里的值）。与「拍照时的手机
   GPS」或「任意一张图纸的控制点」都相距超过 5 km 时判为不可信（v1.59 按论文核对口径收紧至 5 km；v1.60 起手机定位分支亦执行同一筛查）：宁可不用，
   也不能把照片标到几千公里外，更不能让它在详情里冒充真实定位。 */
function geoDistM(lng1, lat1, lng2, lat2) {
  var R = 6371000, p1 = lat1 * Math.PI / 180, p2 = lat2 * Math.PI / 180;
  var dl = (lng2 - lng1) * Math.PI / 180, dp = p2 - p1;
  var a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
function badGps(lng, lat, fix) {
  if (!isFinite(lng) || !isFinite(lat) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return true;
  var pts = [];
  if (fix && isFinite(fix.lng) && isFinite(fix.lat)) {
    var w = toWGS(fix.lng, fix.lat, fix.datum || S.datum);
    pts.push({ lng: w[0], lat: w[1] });
  }
  Object.keys(S.calibAll || {}).forEach(function (id) {
    (S.calibAll[id] || []).forEach(function (c) {
      if (isFinite(c.lng) && isFinite(c.lat)) pts.push({ lng: c.lng, lat: c.lat });
    });
  });
  if (!pts.length) return false;            // 没有任何参考点，不轻易否定
  var best = Infinity;
  pts.forEach(function (q) { best = Math.min(best, geoDistM(lng, lat, q.lng, q.lat)); });
  return best > 5000;                    // 离所有已知现场点都超过 5 km
}
async function addPhotoFile(file, fix, order, fromCamera) {
  /* 文件头只读一次，EXIF 解析与元数据搬运共用，少一次大文件 IO */
  var headBuf = null;
  try { headBuf = await file.slice(0, 2 * 1024 * 1024).arrayBuffer(); } catch (e) { }
  var exif = {};
  try { exif = parseExif(headBuf || new ArrayBuffer(0)); } catch (e) { }
  var hasExifTime = !!exif.time;
  var time = exif.time || new Date().toISOString();
  var lat = null, lng = null, src = 'none', acc = null, exifBad = null, fixBad = null;
  var exifHasGps = exif.lat != null && exif.lng != null;
  if (exifHasGps && !badGps(exif.lng, exif.lat, fix)) {
    lat = exif.lat; lng = exif.lng; src = '照片 EXIF GPS';
  } else if (exifHasGps) {
    exifBad = exif.lng.toFixed(6) + ', ' + exif.lat.toFixed(6);
  }
  /* EXIF 没 GPS 时沿用原有兜底（拍照/导入都用当时的手机定位）；
     EXIF 有明显异常时，只有刚拍的照片才用手机 GPS 顶替，
     相册批量导入的历史照片不能拿导入时的位置冒充，交给人工选点。 */
  if (lat == null && fix && (!exifBad || fromCamera)) {
    var w = toWGS(fix.lng, fix.lat, fix.datum || S.datum);
    /* v1.60：手机定位分支与 EXIF 分支同用 5 km 量级筛查。只与已标定控制点比较
       ——不能把 fix 自己算作参考点（那样距离恒为 0）；无控制点时不拦截。 */
    if (!badGps(w[0], w[1], null)) {
      lng = w[0]; lat = w[1]; src = '手机 GPS（拍照时记录）'; acc = fix.acc;
    } else {
      fixBad = w[0].toFixed(6) + ', ' + w[1].toFixed(6);
    }
  }
  var bm;
  try { bm = await makeBitmaps(file, headBuf); } catch (e) { toast('图片读取失败：' + file.name); return; }
  // 带 GPS 的照片按各图纸标定自动归图；若同时落在多张图幅内，优先当前打开的这张图
  var targetId = S.drawing.id, targetT = S.T, matched = null;
  if (lat != null) {
    matched = drawingForFix(lng, lat);
    if (matched) { targetId = matched.id; targetT = matched.T; }
  }
  var rec = {
    id: uid(), drawingId: targetId, time: time, note: '',
    lat: lat, lng: lng, datum: 'WGS84', src: src, acc: acc,
    srcTime: hasExifTime ? 'EXIF 拍摄时间' : '导入时刻（无 EXIF）', hasExifTime: hasExifTime,
    autoSheet: (matched && matched.cross) ? sheetName(matched.id) : '',
    autoSheetId: (matched && matched.cross) ? matched.id : '',
    gpsNoMatch: !!(lat != null && !matched),
    gpsBad: !!exifBad, exifBadRaw: exifBad || '',
    gpsFixBad: !!fixBad, fixBadRaw: fixBad || '',
    px: null, py: null, full: bm.full, thumb: bm.thumb,
    exifKept: !!bm.exifKept, exifSegs: bm.exifSegs || 0, exifBytes: bm.exifBytes || 0,
    file: file.name, order: order || 0
  };
  if (lat != null && targetT) { var q = ll2px(lng, lat, targetT); rec.px = q.x; rec.py = q.y; }
  S.photos.push(rec);
  await putRec('photos', rec);
  if (rec.px == null) S.pending.push(rec.id);
  return rec;
}
/* ---------- 导入结果：GPS 属于其它图纸时明确提示，并可一键切过去看 ---------- */
function crossNoticeHtml(cross, ids, total, noMatchN, uncalibN) {
  var h = '';
  if (ids.length) {
    var rows = ids.map(function (id) {
      return '<div class="cross-row"><div class="grow"><b>' + esc(cross[id].name) + '</b>' +
        '<div class="cross-meta">' + cross[id].n + ' 张照片已归到这张图，位置按它的标定自动标出</div></div>' +
        '<button class="btn slim primary" data-go="' + esc(id) + '">切过去看</button></div>';
    }).join('');
    h += '<div class="cross-box"><div class="cross-h">📍 ' + total + ' 张照片的定位属于其它图纸，已自动归属</div>' +
      '<div class="cross-sub">当前打开的还是「' + esc(S.drawing.name) + '」，这些照片不会显示在这张图上；点「切过去看」就能看到已标好的位置，不用先切图再导入。</div>' +
      rows + '</div>';
  }
  if (noMatchN) {
    h += '<div class="note-box amber"><b>' + noMatchN + ' 张带定位的照片没找到对应图纸</b><br>' +
      'GPS 不在任何已标定图纸的图幅内' +
      (uncalibN ? '，另有 ' + uncalibN + ' 张图纸还没做坐标标定' : '') +
      '。照片暂放在当前图纸并标为待处理，可在照片详情的「所属图纸」里改，或用「人工选点」定位。' +
      (uncalibN ? '补齐标定后重新导入一次即可自动识别。' : '') + '</div>';
  }
  return h;
}
function bindCrossButtons(root) {
  root.querySelectorAll('[data-go]').forEach(function (b) {
    b.onclick = async function () {
      var id = b.dataset.go;
      await switchDrawing(id, true);
      closeSheet();
      toast('已切到「' + sheetName(id) + '」，自动归属的照片就在这张图上');
    };
  });
}
async function afterFiles(extra, newIds) {
  renderAll();
  var fresh = (newIds || []).map(byId).filter(Boolean);
  var probs = fresh.filter(function (p) { return issueOf(p); });
  var cross = {}, crossIds = [], gpsN = 0;
  fresh.forEach(function (p) {
    /* 兼容 1.41 及更早备份里只存了图纸名、没存图纸 id 的记录 */
    var id = p.autoSheetId || (p.autoSheet ? (S.drawings.filter(function (d) { return d.name === p.autoSheet; })[0] || {}).id : '');
    if (!id || !findDrawing(id)) return;
    if (!cross[id]) { cross[id] = { name: sheetName(id), n: 0 }; crossIds.push(id); }
    cross[id].n++; gpsN++;
  });
  var noMatchN = fresh.filter(function (p) { return p.gpsNoMatch; }).length;
  var badGpsN = fresh.filter(function (p) { return p.gpsBad; }).length;
  var fixBadN = fresh.filter(function (p) { return p.gpsFixBad; }).length;
  var uncalibN = S.drawings.filter(function (d) { return !S.calibAll[d.id] || S.calibAll[d.id].length < 2; }).length;
  var badHtml = badGpsN ? '<div class="note-box amber"><b>' + badGpsN + ' 张照片的 EXIF 定位异常，已忽略</b><br>' +
    '照片写出的 GPS 与现场（拍照时手机定位或已标定控制点）相距超过 5 km，不予采用；刚拍的照片改用手机 GPS，其余转为人工选点。可在照片详情里查看被忽略的原值；要重新读取请补满控制点、从相册原图（不要用转发的压缩图）重新导入。</div>' : '';
  var fixBadHtml = fixBadN ? '<div class="note-box amber"><b>' + fixBadN +
    ' 张照片的手机定位异常，已忽略</b><br>拍照/导入时记录的手机定位与任一已标定控制点相距超过 5 km，不予采用并转为人工选点；可在照片详情里查看被忽略的原值。</div>' : '';
  var notice = badHtml + fixBadHtml + crossNoticeHtml(cross, crossIds, gpsN, noMatchN, uncalibN);
  var names = crossIds.map(function (id) { return cross[id].name; }).join('、');
  if (probs.length) {
    S.mode = 'browse';
    var miss = probs.filter(function (p) { return p.px == null; }).length;
    var out = probs.length - miss;
    /* 关键：有待处理照片时也要把跨图归属提示放在面板最上面，不能只塞进 toast 尾巴 */
    openIssuePanel(fresh.filter(function (p) { return p.px == null; }).map(function (p) { return p.id; }), notice);
    toast((extra || '') + '有 ' + miss + ' 张没定位、' + out + ' 张超出图纸范围，点「人工选点」逐张处理'
      + (crossIds.length ? '；另有 ' + gpsN + ' 张照片的定位属于「' + names + '」，已自动归到那张图（面板顶部可切过去看）' : '')
      + (noMatchN ? '；' + noMatchN + ' 张带定位的照片未匹配到图纸' : '')
      + (badGpsN ? '；' + badGpsN + ' 张 EXIF 定位异常已忽略，详见面板' : '')
      + (fixBadN ? '；' + fixBadN + ' 张手机定位异常已忽略，详见面板' : ''), 8000);
  } else if (notice) {
    openSheet('<h3>照片定位自动匹配到图纸</h3>' +
      '<p class="sub">导入时不用先切换图纸：带 GPS 的照片会按每张图纸各自的标定，自动找到所属图纸并标出位置。</p>' +
      notice +
      '<div class="note-box">归错了也不用重拍：点照片 →「所属图纸」改一下，位置会按新图纸的标定重算。</div>' +
      '<button class="btn primary" id="imClose">留在当前图纸</button>', function (root) {
        root.querySelector('#imClose').onclick = closeSheet;
        bindCrossButtons(root);
      });
    toast((extra || '') + (crossIds.length ? '照片的定位属于「' + names + '」，已自动归属并标出，可点「切过去看」'
      : noMatchN + ' 张带定位的照片未匹配到图纸，请见提示'), 8000);
  } else toast((extra || '') + '照片已保存到图纸上');
  scheduleAutoBackup();
}
async function placePending(px, py) {
  var id = S.pending.shift(), r = S.photos.find(function (x) { return x.id === id; });
  if (!r) { S.mode = 'browse'; renderAll(); return; }
  r.px = px; r.py = py;
  if (S.T) {
    var ll = px2ll(px, py, S.T); r.lng = ll.lng; r.lat = ll.lat;
    r.src = '图上手动放置'; r.llFromCalib = true;
    r.gpsBad = false; r.exifBadRaw = '';
  } else {
    /* v1.52：控制点不足 2 个时没有变换可反算，人工选点只记录图上像素。
       以前连 src 都不改，详情里会一直显示导入时的「照片 EXIF GPS」
       和那个可疑经纬度，看起来像「定位来源自己变回去了」。 */
    if (r.gpsBad || r.gpsNoMatch) { r.lat = null; r.lng = null; }
    r.src = '图上手动放置'; r.llFromCalib = false;
  }
  r.gpsNoMatch = false;
  await putRec('photos', r);
  if (!S.pending.length) {
    S.mode = 'browse';
    var left = problemPhotos().length;
    toast(left ? '照片已定位，全部图纸还有 ' + left + ' 张待处理（点右上角「!」）' : '照片已定位');
  } else toast('这张已定位，还有 ' + S.pending.length + ' 张，继续在图上点位置');
  renderAll(); scheduleAutoBackup();
}
$('#btnPhoto').onclick = function () {
  if (!navigator.geolocation) { toast('当前环境无法定位，可用相册上传后手动放置'); }
  var fixP = locate();
  $('#filePhoto').value = '';
  $('#filePhoto').onchange = async function () {
    var f = this.files && this.files[0]; if (!f) return;
    toast('正在保存照片…');
    var fix = await fixP;
    var rec = await addPhotoFile(f, fix, undefined, true);
    await afterFiles('', rec ? [rec.id] : []);
  };
  $('#filePhoto').click();
};
$('#btnUpload').onclick = function () { $('#fileImages').value = ''; $('#fileImages').click(); };
$('#fileImages').onchange = async function () {
  var fs = Array.from(this.files || []); if (!fs.length) return;
  toast('正在导入 ' + fs.length + ' 张照片…', 6000);
  var fix = await locate(3000);       // 定位最多等 3 秒，不再静默等 13 秒
  var need = [], added = [];
  for (var i = 0; i < fs.length; i++) {
    var rec = await addPhotoFile(fs[i], fix, i, false);
    if (rec) added.push(rec);
    if (rec && !rec.hasExifTime) need.push(rec);
    if (i % 6 === 5) { renderAll(); await yieldTick(); }   // 边导入边出图
  }
  renderAll();
  /* 关键：先收尾，照片图标、待处理面板、跨图提示全部到位，界面立即可操作 */
  await afterFiles('', added.map(function (r) { return r.id; }));
  if (need.length) toast('有 ' + need.length + ' 张照片没有拍摄时间，可在「!」面板或照片详情里改时间', 5000);
};

/* ---------- 标定 ---------- */
$('#btnCalib').onclick = function () { openCalibPanel(); };
function parseCoordText(s) {
  if (!s) return null;
  var m = String(s).match(/(-?\d{1,3}\.\d+)\s*[,，\s]+\s*(-?\d{1,3}\.\d+)/);
  if (!m) return null;
  var a = +m[1], b = +m[2];
  if (a > 70 && a < 140) return { lat: b, lng: a };
  if (b > 70 && b < 140) return { lat: a, lng: b };
  return { lat: a, lng: b };
}
function openCalibPanel() {
  var Q = calibQuality(S.T);
  var rows = S.calib.map(function (c, i) {
    var r = S.T && S.T.residuals[i] != null ? S.T.residuals[i] : null;
    var bad = Q.outliers.indexOf(i) >= 0;
    var res = r == null ? '' : ' · 偏差 <b class="' + (bad ? 'res-bad' : '') + '">' + r.toFixed(1) + ' m</b>' + (bad ? ' ⚠ 建议重标' : '');
    return '<div class="list-item"><div class="grow"><div class="t1">' + (i + 1) + '. ' + esc(c.note || '控制点') + (bad ? ' <span class="tag warn">离群</span>' : '') + '</div><div class="t2">' + c.rawLat.toFixed(6) + ', ' + c.rawLng.toFixed(6) + ' · ' + datumName(c.datum) + res + '</div></div><button class="btn danger slim" data-del="' + i + '" style="flex:0 0 62px;margin:0">删除</button></div>';
  }).join('') || '<p class="sub">还没有控制点。</p>';
  var stat = S.T ? '<div class="note-box ' + (Q.level === 'good' ? '' : 'amber') + '"><b>当前配准' + (S.T.affine ? '（仿射校正）' : '（等比相似）') + '</b><br>' +
    S.calib.length + ' 个控制点 · 图纸旋转 ' + S.T.rot.toFixed(2) + '° · 1 像素 ≈ ' + (1 / S.T.ppm).toFixed(3) + ' m' +
    (S.T.affine ? ' · X/Y 比例 ' + S.T.stretch.toFixed(3) : '') + ' · 平均残差 ' + S.T.rms.toFixed(1) + ' m<br>' +
    '<span class="tag ' + (Q.level === 'good' ? 'ok' : (Q.level === 'poor' ? 'warn' : '')) + '">' +
    (Q.level === 'good' ? '可用' : Q.level === 'poor' ? '残差偏大' : Q.level === 'few' ? '点数不足' : '基本可用') + '</span>' + esc(Q.text) + '</div>' :
    (S.calib.length === 1 ? '<div class="note-box amber"><b>只有 1 个控制点，还不能自动落图</b><br>变换至少需要 2 个点，请再补 3~5 个分散的控制点。在此之前带 GPS 的照片标不到图上，人工选点只记录图上位置、不会反算经纬度。</div>' : '');
  openSheet('<h3>坐标标定</h3><p class="sub">在图上点选 <b>4~6 个</b>能明确对应现实位置的点（道路交叉口中心、桥头、井盖），并给出真实经纬度。点数少时误差会被变换完全吸收、看似很准但整张图可能整体偏移，所以点数与分散度比单个点的精度更重要。</p>' +
    '<div class="note-box amber">推荐做法：人站在路口，点「新增控制点」→ 在图上点该路口 → 点「用手机当前位置」，不用手抄坐标。也可点顶部「◎ 我的位置」，把蓝点拖到你实际站的位置来补一个控制点。</div>' + stat +
    '<label class="chk"><input type="checkbox" id="cpAffine"' + (S.affine ? ' checked' : '') + '> 仿射校正：吸收图纸 X/Y 方向不等比拉伸（需 ≥3 点，扫描件 / 打印拉伸时更准）</label>' +
    '<div class="note-box">切换变换只影响之后新导入、重新定位与反算的结果；<b>已落图照片保持原位</b>，避免改动现场已核对过的记录。</div>' +
    '<div class="section-title">已有控制点</div>' + rows +
    '<button class="btn primary" id="addCp">＋ 开始标定（在图上连续点选）</button>' +
    '<button class="btn" id="doneCp">完成标定，返回看图</button>' +
    '<button class="btn" id="clearCp">清空全部控制点</button>', function (root) {
      var af = root.querySelector('#cpAffine');
      if (af) af.onchange = function () {
        S.affine = this.checked;
        try { localStorage.setItem(LS_AFFINE, S.affine ? '1' : '0'); } catch (e) { }
        S.T = solveT(S.calib); renderAll(); openCalibPanel();
        toast(S.affine ? '已启用仿射校正（6 参数）' : '已恢复等比相似变换（4 参数）');
      };
      root.querySelector('#addCp').onclick = function () { closeSheet(); S.mode = 'calib'; renderCalibState(); toast('请在图上点选一个路口或明显地物，建议连续点 4~6 个'); };
      root.querySelector('#doneCp').onclick = function () { S.mode = 'browse'; closeSheet(); renderAll(); toast('标定结束'); };
      root.querySelector('#clearCp').onclick = function () {
        if (!confirm('确定清空当前图纸的全部控制点？照片位置不会删除。')) return;
        S.calib = []; saveCalib(); S.T = null; closeSheet(); renderAll();
      };
      root.querySelectorAll('[data-del]').forEach(function (b) {
        b.onclick = function () { S.calib.splice(+b.dataset.del, 1); saveCalib(); S.T = solveT(S.calib); openCalibPanel(); renderAll(); };
      });
    });
}

function openCalibForm(px, py) {
  S.calibPt = { px: px, py: py };
  var ll = S.T ? px2ll(px, py, S.T) : null;
  openSheet('<h3>新增控制点 ' + (S.calib.length + 1) + '</h3><p class="sub">图上位置：像素 (' + Math.round(px) + ', ' + Math.round(py) + ')' + (ll ? '；按当前配准反算约 ' + ll.lat.toFixed(6) + ', ' + ll.lng.toFixed(6) : '') + '</p>' +
    '<label>粘贴地图坐标（支持「纬度,经度」或「经度,纬度」，自动识别）</label><input id="cpPaste" placeholder="例：32.034512, 118.812345">' +
    '<div class="row"><div><label>纬度 lat</label><input id="cpLat" type="number" step="any" inputmode="decimal" placeholder="32.034512"></div><div><label>经度 lng</label><input id="cpLon" type="number" step="any" inputmode="decimal" placeholder="118.812345"></div></div>' +
    '<label>坐标来源（重要：决定要不要做 GCJ-02 纠偏）</label><select id="cpDatum"><option value="WGS84">手机 GPS / 国外地图（WGS-84）</option><option value="GCJ02">高德 / 腾讯地图（GCJ-02）</option><option value="BD09">百度地图（BD-09）</option></select>' +
    '<label>位置描述</label><input id="cpNote" placeholder="如：瑞金路与解放路交叉口中心">' +
    '<button class="btn" id="cpHere">用手机当前位置填入</button>' +
    '<button class="btn primary" id="cpSave">保存控制点</button>' +
    '<button class="btn" id="cpCancel">取消</button>', function (root) {
      root.querySelector('#cpLat').focus();
      root.querySelector('#cpPaste').oninput = function () {
        var c = parseCoordText(this.value);
        if (c) { root.querySelector('#cpLat').value = c.lat.toFixed(6); root.querySelector('#cpLon').value = c.lng.toFixed(6); }
      };
      root.querySelector('#cpHere').onclick = async function () {
        toast('正在定位…'); var f = await locate();
        if (!f) { toast('定位失败，请检查定位权限'); return; }
        root.querySelector('#cpLat').value = f.lat.toFixed(7);
        root.querySelector('#cpLon').value = f.lng.toFixed(7);
        root.querySelector('#cpDatum').value = f.datum || 'WGS84';
        toast('已填入当前位置，精度约 ' + (f.acc ? f.acc.toFixed(0) + ' m' : '未知'));
      };
      root.querySelector('#cpCancel').onclick = function () { S.mode = 'browse'; closeSheet(); renderCalibState(); };
      root.querySelector('#cpSave').onclick = function () {
        var lat = parseFloat(root.querySelector('#cpLat').value), lng = parseFloat(root.querySelector('#cpLon').value);
        var datum = root.querySelector('#cpDatum').value;
        if (!(lat > -90 && lat < 90 && lng > -180 && lng < 180)) { toast('请输入有效经纬度'); return; }
        var w = toWGS(lng, lat, datum);
        S.calib.push({ px: px, py: py, lng: w[0], lat: w[1], rawLng: lng, rawLat: lat, datum: datum, note: root.querySelector('#cpNote').value.trim() });
        saveCalib(); S.T = solveT(S.calib); S.mode = 'calib'; S.calibPt = null;
        closeSheet(); renderAll();
        toast(S.calib.length < 2 ? '已存 1 点，请继续在图上点第 2 个位置' : '已存 ' + S.calib.length + ' 点，残差 ' + (S.T ? S.T.rms.toFixed(1) : '—') + ' m；可继续加点，或点「标定」→「完成标定」');
      };
    });
}
function openCalibEdit(i) {
  var c = S.calib[i]; if (!c) return;
  var res = S.T && S.T.residuals[i] != null ? S.T.residuals[i].toFixed(1) + ' m' : '—';
  openSheet('<h3>控制点 ' + (i + 1) + '</h3><p class="sub">' + esc(c.note || '未命名') + '</p>' +
    '<div class="kv"><span>原始坐标</span><span>' + c.rawLat.toFixed(6) + ', ' + c.rawLng.toFixed(6) + '</span></div>' +
    '<div class="kv"><span>基准</span><span>' + datumName(c.datum) + '</span></div>' +
    '<div class="kv"><span>图上像素</span><span>' + Math.round(c.px) + ', ' + Math.round(c.py) + '</span></div>' +
    '<div class="kv"><span>配准偏差</span><span>' + res + '</span></div>' +
    '<button class="btn danger" id="cpDel">删除这个控制点</button><button class="btn" id="cpBack">返回</button>', function (root) {
      root.querySelector('#cpDel').onclick = function () { S.calib.splice(i, 1); saveCalib(); S.T = solveT(S.calib); closeSheet(); renderAll(); };
      root.querySelector('#cpBack').onclick = closeSheet;
    });
}

/* ---------- 照片详情 ---------- */
function byId(id) { return S.photos.find(function (p) { return p.id === id; }); }
function openPhotoSheet(ids) {
  var list = ids.map(byId).filter(Boolean); if (!list.length) return;
  var cur = list[0];
  function fullURL(p) { return p.full instanceof Blob ? URL.createObjectURL(p.full) : (p.full || ''); }
  function render() {
    var gcj = wgs2gcj(cur.lng, cur.lat);
    var strip = list.length > 1 ? '<div class="photo-strip">' + list.map(function (p) {
      return '<img src="' + thumbURL(p) + '" data-id="' + p.id + '" class="' + (p.id === cur.id ? 'sel' : '') + '" alt="缩略图">';
    }).join('') + '</div>' : '';
    var status = issueOf(cur);
    var sheetOpts = S.drawings.map(function (d) {
      return '<option value="' + esc(d.id) + '"' + (d.id === cur.drawingId ? ' selected' : '') + '>' +
        esc(d.name) + (d.id === S.drawing.id ? '（当前打开）' : '') + '</option>';
    }).join('');
    openSheet('<h3>' + ftime(cur.time) + '</h3><p class="sub">' + esc(cur.note || cur.file || '施工照片') + '</p>' +
      '<img class="viewer" src="' + fullURL(cur) + '" alt="施工照片">' + strip +
      '<div class="section-title">记录信息</div>' +
      (status ? '<div class="kv"><span>状态</span><span class="status-warn">' + status + '</span></div>' : '') +
      '<div class="kv"><span>拍摄时间来源</span><span>' + (cur.srcTime || 'EXIF / 导入时刻') + '</span></div>' +
      '<div class="kv"><span>定位来源</span><span>' + esc(cur.src || '—') + (cur.acc ? '（±' + Math.round(cur.acc) + ' m）' : '') + '</span></div>' +
      (cur.exifKept ? '<div class="kv"><span>EXIF 元数据</span><span>压缩后完整保留 ' + (cur.exifSegs || 1) + ' 段 · ' + (Math.round((cur.exifBytes || 0) / 1024 * 10) / 10) + ' KB</span></div>' : '') +
      (cur.gpsBad ? '<div class="kv"><span>EXIF 异常原值</span><span>' + esc(cur.exifBadRaw || '—') + '（已忽略）</span></div>' : '') +
      (cur.llFromCalib === false ? '<div class="kv"><span>说明</span><span>该图纸控制点不足 2 个，位置为人工选点，经纬度未经标定反算</span></div>' : '') +
      '<div class="kv"><span>WGS-84</span><span>' + (cur.lat != null ? cur.lat.toFixed(6) + ', ' + cur.lng.toFixed(6) : '无') + '</span></div>' +
      '<div class="kv"><span>GCJ-02（高德/腾讯）</span><span>' + (cur.lat != null ? gcj[1].toFixed(6) + ', ' + gcj[0].toFixed(6) : '无') + '</span></div>' +
      '<div class="kv"><span>图上像素</span><span>' + (cur.px != null ? Math.round(cur.px) + ', ' + Math.round(cur.py) : '未定位') + '</span></div>' +
      '<div class="kv"><span>所属图纸</span><span>' + esc(sheetName(cur.drawingId)) + (cur.autoSheet ? ' · 按 GPS 自动匹配' : '') + '</span></div>' +
      '<label>所属图纸（默认当前这张，可改到别的图纸）</label><select id="phSheet">' + sheetOpts + '</select>' +
      (cur.drawingId !== S.drawing.id ? '<button class="btn" id="phGo">切到「' + esc(sheetName(cur.drawingId)) + '」查看</button>' : '') +
      '<label>备注</label><input id="phNote" value="' + esc(cur.note) + '" placeholder="如：DN300 球墨管沟槽开挖">' +
      '<label>拍摄时间</label><input id="phTime" type="datetime-local" value="' + dkey(cur.time) + 'T' + pad(new Date(cur.time).getHours()) + ':' + pad(new Date(cur.time).getMinutes()) + '">' +
      '<button class="btn primary" id="phSave">保存修改</button>' +
      '<button class="btn" id="phPlaceOther">放到其它图纸上选点…</button>' +
      '<div class="row"><button class="btn" id="phMove">在图上重新放置</button><button class="btn danger" id="phDel">删除照片</button></div>' +
      '<button class="btn" id="phClose">关闭</button>', function (root) {
        root.querySelectorAll('.photo-strip img').forEach(function (im) {
          im.onclick = function () { cur = byId(im.dataset.id); render(); };
        });
        root.querySelector('#phClose').onclick = closeSheet;
        var goBtn = root.querySelector('#phGo');
        if (goBtn) goBtn.onclick = function () { switchDrawing(cur.drawingId); };
        root.querySelector('#phSave').onclick = async function () {
          cur.note = root.querySelector('#phNote').value.trim();
          var v = root.querySelector('#phTime').value;
          if (v) { var d = new Date(v); if (!isNaN(d)) cur.time = d.toISOString(); }
          var sel = root.querySelector('#phSheet'), nd = sel ? sel.value : cur.drawingId;
          var changed = !!nd && nd !== cur.drawingId;
          if (changed) {
            cur.drawingId = nd; cur.autoSheet = '';
            // 换了图纸就要用新图纸自己的标定重算像素；没有 GPS 的留给人工选点
            var T2 = solveT(S.calibAll[nd] || []);
            if (cur.lat != null && T2) { var q = ll2px(cur.lng, cur.lat, T2); cur.px = q.x; cur.py = q.y; }
            else { cur.px = null; cur.py = null; }
          }
          await putRec('photos', cur);
          closeSheet();
          if (changed) {
            if (nd !== S.drawing.id) await switchDrawing(nd, true);
            if (cur.px == null) {
              S.pending = [cur.id]; S.mode = 'place';
              toast('已归到「' + sheetName(nd) + '」，请在图上点一下这张照片的位置');
            } else toast('已改归到「' + sheetName(nd) + '」，位置按该图纸的标定重算');
          } else toast('已保存');
          renderAll(); scheduleAutoBackup();
        };
        root.querySelector('#phPlaceOther').onclick = function () {
          S.pending = S.pending.filter(function (x) { return x !== cur.id; });
          S.pending.unshift(cur.id); S.mode = 'place';
          closeSheet(); renderAll(); openPlaceSheetPicker();
        };
        root.querySelector('#phMove').onclick = async function () {
          if (cur.drawingId !== S.drawing.id) {
            await switchDrawing(cur.drawingId, true);
            toast('已切到「' + sheetName(cur.drawingId) + '」，请在图上点一下照片位置');
          } else { closeSheet(); toast('请在图上点一下这张照片的位置'); }
          S.pending.push(cur.id); S.mode = 'place'; renderAll();
        };
        root.querySelector('#phDel').onclick = function () {
          if (!confirm('删除这张照片？')) return;
          var rest = list.filter(function (p) { return p.id !== cur.id; });
          S.photos = S.photos.filter(function (p) { return p.id !== cur.id; });
          S.pending = S.pending.filter(function (x) { return x !== cur.id; });
          delete S.thumbUrls[cur.id]; delRec('photos', cur.id);
          if (rest.length) { cur = rest[0]; render(); } else closeSheet();
          renderAll(); scheduleAutoBackup();
        };
      });
  }
  render();
}

/* ---------- 图纸合并：同一项目图纸在双方命名/版本不同时并成一张 ---------- */
function photoDupKey(p) {
  return (p.file || '') + '|' + (p.time || '') + '|' +
    (p.lat == null ? '' : (+p.lat).toFixed(6)) + '|' + (p.lng == null ? '' : (+p.lng).toFixed(6));
}
async function mergeDrawings(srcId, dstId, o) {
  var src = findDrawing(srcId), dst = findDrawing(dstId);
  if (!src || !dst || srcId === dstId) { toast('请选择两张不同的图纸'); return; }
  closeSheet();
  toast('正在合并图纸…', 12000);
  var list = S.photos.filter(function (p) { return p.drawingId === srcId; }).slice();
  var st = { moved: 0, recomputed: 0, scaled: 0, needPlace: 0, skipped: 0, calib: false, image: false, deleted: false };
  try {
    /* 标定：默认只在目标图纸没标定时补上源图纸的，避免冲掉本机现场参数 */
    var srcCal = S.calibAll[srcId] || [], dstCal = S.calibAll[dstId] || [];
    if ((o.calib || dstCal.length < 2) && srcCal.length >= 2) {
      S.calibAll[dstId] = JSON.parse(JSON.stringify(srcCal)); st.calib = true; saveCalibAll();
    }
    var dstT = solveT(S.calibAll[dstId] || []);
    /* 底图：可选把源图纸底图复制给目标（目标缺底图、或对方版本更新时有用） */
    if (o.image && !BUILTIN[dstId]) {
      var brec = await getRec('kv', drawingBlobKey(srcId)), blob = brec && brec.blob;
      if (!blob && BUILTIN[srcId]) { try { blob = await d2b(BUILTIN[srcId].src); } catch (e) { } }
      if (blob) {
        await putRec('kv', { k: drawingBlobKey(dstId), blob: blob, name: dst.name, w: src.w || dst.w, h: src.h || dst.h });
        if (src.w && src.h) { dst.w = src.w; dst.h = src.h; await saveDrawingLib(); }
        st.image = true;
      }
    }
    var have = {};
    if (o.skipDup) S.photos.forEach(function (p) { if (p.drawingId === dstId) have[photoDupKey(p)] = 1; });
    var ratioX = (o.scaleNoGps && src.w && dst.w) ? dst.w / src.w : 0;
    var ratioY = (o.scaleNoGps && src.h && dst.h) ? dst.h / src.h : 0;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (o.skipDup && have[photoDupKey(p)]) {
        S.photos = S.photos.filter(function (x) { return x.id !== p.id; });
        S.pending = S.pending.filter(function (x) { return x !== p.id; });
        delete S.thumbUrls[p.id]; await delRec('photos', p.id);
        st.skipped++; continue;
      }
      p.drawingId = dstId; p.autoSheet = ''; p.autoSheetId = ''; p.gpsNoMatch = false;
      /* 关键：像素坐标属于源图纸，换到目标图纸必须按目标图纸的标定重算，否则整体错位 */
      if (dstT && p.lat != null && p.lng != null) {
        var q = ll2px(p.lng, p.lat, dstT); p.px = q.x; p.py = q.y; st.recomputed++;
      } else if (ratioX && ratioY && p.px != null) {
        p.px = p.px * ratioX; p.py = p.py * ratioY; st.scaled++;
      } else {
        p.px = null; p.py = null; st.needPlace++;
      }
      await putRec('photos', p); st.moved++;
    }
    /* v1.44：内置演示图纸同样可删，记入隐藏名单后不会在下次启动时补回 */
    if (o.delSrc) {
      if (BUILTIN[srcId]) hideBuiltin(srcId);
      /* 同上：保留底图，便于撤销图纸合并 */
      S.drawings = S.drawings.filter(function (x) { return x.id !== srcId; });
      await saveDrawingLib();
      delete S.calibAll[srcId]; saveCalibAll();
      st.deleted = true;
    }
    S.photos = (await allRec('photos')) || [];
    try { localStorage.setItem(LS_DRAW, dstId); } catch (e) { }
    await loadDrawing(false);
    renderAll(); scheduleAutoBackup();
    openSheet('<h3>图纸合并完成</h3>' +
      '<p class="sub">「' + esc(src.name) + '」上的记录已并入「' + esc(dst.name) + '」，现在打开的就是目标图纸。</p>' +
      '<div class="kv"><span>并入照片</span><span>' + st.moved + ' 张</span></div>' +
      '<div class="kv"><span>按目标图纸标定重算坐标</span><span>' + st.recomputed + ' 张</span></div>' +
      (st.scaled ? '<div class="kv"><span>按图幅比例迁移（无 GPS）</span><span>' + st.scaled + ' 张</span></div>' : '') +
      (st.skipped ? '<div class="kv"><span>跳过重复照片</span><span>' + st.skipped + ' 张</span></div>' : '') +
      (st.needPlace ? '<div class="note-box amber">' + st.needPlace + ' 张照片没有定位且无法换算坐标，已标为待处理，点右上角「!」逐张人工选点。</div>' : '') +
      '<div class="kv"><span>控制点标定</span><span>' + (st.calib ? '已采用源图纸标定' : '保留目标图纸原有') + '</span></div>' +
      '<div class="kv"><span>底图</span><span>' + (st.image ? '已用源图纸底图替换' : (o.image ? '内置图纸底图自带，未替换' : '保留目标图纸底图')) + '</span></div>' +
      '<div class="kv"><span>源图纸</span><span>' + (st.deleted ? '已删除（内置演示图纸可在「工程图纸」恢复）' : '保留') + '</span></div>' +
      '<button class="btn primary" id="mgDone">完成</button>', function (root) {
        root.querySelector('#mgDone').onclick = closeSheet;
      });
    toast('合并完成：' + st.moved + ' 张照片已并入「' + dst.name + '」', 6000);
  } catch (e) { toast('合并失败：' + e.message, 6000); }
}
function openMergePanel(preferSrcId) {
  if (S.drawings.length < 2) { toast('至少要有两张图纸才能合并'); return; }
  var curId = S.drawing && S.drawing.id;
  var firstOther = (S.drawings.filter(function (d) { return d.id !== curId; })[0] || {}).id;
  var srcId = (preferSrcId && preferSrcId !== curId && findDrawing(preferSrcId)) ? preferSrcId : firstOther;
  var mkOpts = function (sel) {
    return S.drawings.map(function (d) {
      return '<option value="' + esc(d.id) + '"' + (d.id === sel ? ' selected' : '') + '>' +
        esc(d.name) + '（' + drawingCount(d.id) + ' 张照片' + (d.id === curId ? ' · 当前' : '') + '）</option>';
    }).join('');
  };
  openSheet('<h3>合并两张图纸</h3>' +
    '<p class="sub">同一项目的图纸，两个人命名或版本不同，导入对方备份后会变成两张。这里把<b>源图纸上的照片记录并到目标图纸</b>，位置按目标图纸的标定重新计算，不会串位。</p>' +
    '<label>① 从这张图纸取出记录（源）</label><select id="mgSrc">' + mkOpts(srcId) + '</select>' +
    '<label>② 并到这张图纸（目标，保留它的名称和底图）</label><select id="mgDst">' + mkOpts(curId) + '</select>' +
    '<div id="mgPreview" class="note-box"></div>' +
    '<label class="chk"><input type="checkbox" id="mgDup" checked> 跳过目标图纸里已有的重复照片（按文件 + 时间 + GPS 判断）</label>' +
    '<label class="chk"><input type="checkbox" id="mgNoGps" checked> 没有 GPS 的照片按图幅比例迁移位置（两版图范围不同时请取消）</label>' +
    '<label class="chk"><input type="checkbox" id="mgCalib"> 用源图纸的控制点覆盖目标图纸的标定（目标未标定时自动补上）</label>' +
    '<label class="chk"><input type="checkbox" id="mgImage"> 用源图纸的底图替换目标图纸的底图</label>' +
    '<label class="chk"><input type="checkbox" id="mgDel" checked> 合并后删除源图纸（内置演示图纸也可删，误删可在「工程图纸」恢复）</label>' +
    '<div class="note-box amber">合并不可撤销，建议先导出一次备份。合并后会自动切到目标图纸。</div>' +
    '<button class="btn" id="mgBackup">先导出备份</button>' +
    '<button class="btn primary" id="mgGo">开始合并</button>' +
    '<button class="btn" id="mgCancel">取消</button>', function (root) {
      var s = root.querySelector('#mgSrc'), d = root.querySelector('#mgDst');
      function preview() {
        var sd = findDrawing(s.value), dd = findDrawing(d.value);
        var n = drawingCount(s.value), m = drawingCount(d.value);
        var sc = (S.calibAll[s.value] || []).length, dc = (S.calibAll[d.value] || []).length;
        var noGps = S.photos.filter(function (p) { return p.drawingId === s.value && p.lat == null; }).length;
        var same = s.value === d.value;
        root.querySelector('#mgPreview').innerHTML = same ? '<b style="color:#A32D2D">源和目标不能是同一张图纸，请改选。</b>' :
          '「' + esc(sd ? sd.name : '') + '」' + n + ' 张照片 → 「' + esc(dd ? dd.name : '') + '」' + m + ' 张照片。<br>' +
          '目标图纸' + (dc >= 2 ? '已标定 ' + dc + ' 点，带 GPS 的照片会按它重算位置' :
            (sc >= 2 ? '尚未标定，合并时会自动采用源图纸的 ' + sc + ' 个控制点' : '尚未标定，两张图都没标定时照片需人工选点')) +
          '；源图纸有 ' + noGps + ' 张照片没有 GPS。';
        root.querySelector('#mgGo').disabled = same;
      }
      s.onchange = preview; d.onchange = preview; preview();
      root.querySelector('#mgCancel').onclick = closeSheet;
      root.querySelector('#mgBackup').onclick = function () { openExportPanel(); };
      root.querySelector('#mgGo').onclick = function () {
        var sid = s.value, did = d.value;
        if (sid === did) { toast('请选择两张不同的图纸'); return; }
        if (!confirm('把「' + sheetName(sid) + '」上的 ' + drawingCount(sid) + ' 张照片并到「' + sheetName(did) + '」？\n位置会按目标图纸的标定重算；合并不可撤销。')) return;
        mergeDrawings(sid, did, {
          skipDup: root.querySelector('#mgDup').checked,
          scaleNoGps: root.querySelector('#mgNoGps').checked,
          calib: root.querySelector('#mgCalib').checked,
          image: root.querySelector('#mgImage').checked,
          delSrc: root.querySelector('#mgDel').checked
        });
      };
    });
}

/* ---------- 图纸管理：多工程切换 ---------- */
$('#btnDrawing').onclick = function () {
  var hidden = hiddenBuiltins();
  var rows = S.drawings.map(function (d) {
    var cur = S.drawing && S.drawing.id === d.id;
    var n = drawingCount(d.id), c = (S.calibAll[d.id] || []).length;
    return '<div class="dw-row' + (cur ? ' cur' : '') + '">' +
      '<div class="dw-info"><div class="dw-name">' + esc(d.name) + (cur ? '<span class="tag ok">当前</span>' : '') + '</div>' +
      '<div class="dw-meta">' + (d.w ? d.w + '×' + d.h + ' · ' : '') + n + ' 张照片 · ' + (c >= 2 ? '已标定 ' + c + ' 点' : '未标定') + (d.builtin ? ' · 内置' : '') + '</div></div>' +
      '<div class="dw-ops">' +
      (cur ? '' : '<button class="btn slim" data-sw="' + d.id + '">切换</button>') +
      '<button class="btn slim" data-ren="' + d.id + '">改名</button>' +
      '<button class="btn slim danger" data-del="' + d.id + '">删除</button>' +
      '</div></div>';
  }).join('');
  openSheet('<h3>工程图纸</h3><p class="sub">共 ' + S.drawings.length + ' 张图纸。每张图纸的底图、控制点、照片完全独立，来回切换不会丢失。</p>' + rows +
    '<div class="section-title">添加 / 更新图纸</div>' +
    '<button class="btn primary" id="upPdf">＋ 上传新工程图纸（PDF）</button>' +
    '<button class="btn" id="upImg">＋ 上传新工程图纸（JPG / PNG）</button>' +
    (S.drawing && !BUILTIN[S.drawing.id] ? '<button class="btn" id="upReplace">替换当前图纸底图（保留照片与标定）</button>' : '') +
    '<button class="btn" id="dwMerge">⇄ 合并两张图纸（把另一张图的记录并过来）</button>' +
    (hidden.length ? '<button class="btn" id="dwRestore">↺ 恢复内置演示图纸（已移除 ' + hidden.length + ' 张，恢复为默认名称）</button>' : '') +
    '<div class="note-box">每张图纸都可以单独改名、删除；删除时该图纸上的照片和控制点会一并删除，建议先导出备份。<b>内置演示图纸删除后不会再自动出现</b>，需要时用上面的「恢复内置演示图纸」找回（恢复后使用默认名称与空白标定）。至少要保留一张图纸，删不掉最后一张时可先上传自己的工程图纸。内置演示图纸默认使用脱敏名称，也都可以点「改名」换成你要的名字（请勿填回含个人信息的原始文件名）。<br><br>每个工程第一次使用都要单独做一次坐标标定。<b>标定过的图纸能自动认照片</b>：导入带 GPS 的照片时，App 会按各图纸的控制点判断它属于哪张图、弹出提示并自动归属，不用先切图。<br>没有 GPS 的照片默认归到当前图纸，点照片 →「所属图纸」可改到别的图纸；批量导入时也能整批指定归属。<br><b>导入同事备份后多出一张同名/不同版本的图纸</b>，用上面的「合并两张图纸」把对方照片并到你的图纸上，坐标会按你的图纸标定重算。</div>' +
    '<button class="btn" id="dwClose">关闭</button>', function (root) {
      root.querySelectorAll('[data-sw]').forEach(function (b) {
        b.onclick = function () { switchDrawing(b.dataset.sw, false, S.mode === 'place'); };
      });
      root.querySelectorAll('[data-ren]').forEach(function (b) {
        b.onclick = async function () {
          var d = findDrawing(b.dataset.ren); if (!d) return;
          var v = prompt('图纸名称', d.name); if (!v || !v.trim()) return;
          d.name = v.trim(); d.renamed = true; await saveDrawingLib();
          if (S.drawing.id === d.id) { S.drawing.name = d.name; $('#drawingName').textContent = d.name; }
          closeSheet(); $('#btnDrawing').click();
        };
      });
      root.querySelectorAll('[data-del]').forEach(function (b) {
        b.onclick = function () { removeDrawing(b.dataset.del); };
      });
      function pick(mode, accept) {
        S.uploadReplace = (mode === 'replace');
        var f = $('#fileDrawing'); f.value = ''; f.accept = accept; f.click();
      }
      root.querySelector('#upPdf').onclick = function () { pick('new', '.pdf,application/pdf'); };
      root.querySelector('#upImg').onclick = function () { pick('new', 'image/*'); };
      if (root.querySelector('#upReplace')) root.querySelector('#upReplace').onclick = function () { pick('replace', '.pdf,application/pdf,image/*'); };
      root.querySelector('#dwMerge').onclick = function () { openMergePanel(); };
      if (root.querySelector('#dwRestore')) root.querySelector('#dwRestore').onclick = async function () {
        restoreBuiltins();
        await loadDrawingLib();
        closeSheet(); $('#btnDrawing').click();
        toast('内置演示图纸已恢复（默认名称，需重新标定）');
      };
      root.querySelector('#dwClose').onclick = closeSheet;
    });
};
$('#fileDrawing').onchange = function () { setDrawingFile(this.files && this.files[0]); };

/* ---------- 电脑端防清缓存：把备份静默写进用户选的本机文件夹 ---------- */
var BAK_FILE = '管网影像备份-自动.json';
var bakWriting = false;
async function getBakDir() {
  try { var r = await getRec('kv', 'bakDir'); return r && r.handle ? r.handle : null; }
  catch (e) { return null; }
}
async function webAutoBackup(manual) {
  if (!window.showDirectoryPicker) return false;
  var dir = await getBakDir();
  if (!dir) return false;
  try {
    var perm = await dir.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      if (!manual) return false;
      perm = await dir.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') return false;
    }
    if (bakWriting) return false;
    bakWriting = true;
    var blob = await buildBackupBlob();
    var fh = await dir.getFileHandle(BAK_FILE, { create: true });
    var w = await fh.createWritable();
    await w.write(blob); await w.close();
    localStorage.setItem('PIPE_BAK_AT', String(Date.now()));
    if (manual) toast('已写入备份文件：' + BAK_FILE);
    return true;
  } catch (e) {
    if (manual) toast('写盘失败：' + (e && e.message ? e.message : '未知原因') + '，请改用「导出备份」', 6000);
    return false;
  } finally { bakWriting = false; }
}
async function saveBackupNow() {
  toast('正在生成备份…', 5000);
  try {
    var blob = await buildBackupBlob();
    await download(blob, BAK_FILE, false);
    localStorage.setItem('PIPE_BAK_AT', String(Date.now()));
    toast('已保存到浏览器下载目录：' + BAK_FILE + '（约 ' + (blob.size / 1048576).toFixed(1) + ' MB）', 7000);
  } catch (e) {
    toast('保存失败：' + (e && e.message ? e.message : '未知原因') + '，请重试', 6000);
  }
}
async function chooseBakDir() {
  if (window.PipePhotoBridge) { toast('安卓版已自动备份到 内部存储/Download/管网影像备份/，无需设置文件夹', 6000); return; }
  if (!window.showDirectoryPicker) {
    toast('当前打开方式不支持自动写盘。请用 Chrome / Edge 通过本地服务或线上地址打开，或定期点「导出备份」', 7000);
    return;
  }
  try {
    var dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'pipephoto-bak' });
    await putRec('kv', { k: 'bakDir', handle: dir });
    await webAutoBackup(true);
    closeSheet(); $('#btnMore').click();
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('选择文件夹失败：' + (e && e.message ? e.message : '未知原因'), 6000);
  }
}

/* ---------- 存储占用：清理旧离线缓存与临时拍照原图 ----------
   手机端 APK 已禁用 SW，真正的占用大户是应用私有目录里的相机原图与历史备份，
   由 Java 侧清理；网页/PWA 侧顺带清掉逐版堆积的旧离线缓存。两者都不碰业务数据。 */
function purgeOldCaches() {
  if (!window.caches || !caches.keys) return Promise.resolve({ n: 0, names: [] });
  return caches.keys().then(function (keys) {
    var old = keys.filter(function (k) { return k.indexOf('pipe-photo-v') === 0 && k !== SW_CACHE; });
    return Promise.all(old.map(function (k) {
      return caches.delete(k).catch(function () { return false; });
    })).then(function () { return { n: old.length, names: old }; });
  }).catch(function () { return { n: 0, names: [] }; });
}
function fmtMB(b) { return (b / 1048576).toFixed(1) + ' MB'; }
function javaCleanup() {
  try {
    var B = window.PipePhotoBridge;
    if (B && typeof B.cleanup === 'function') return String(B.cleanup() || '');
  } catch (e) { }
  return '';
}
async function storageInfo() {
  var est = { usage: 0, quota: 0 }, cl = [];
  try { if (navigator.storage && navigator.storage.estimate) est = await navigator.storage.estimate(); } catch (e) { }
  try {
    if (window.caches && caches.keys) {
      var keys = await caches.keys();
      for (var i = 0; i < keys.length; i++) {
        var c = await caches.open(keys[i]); var ks = await c.keys();
        cl.push({ name: keys[i], n: ks.length });
      }
    }
  } catch (e) { }
  return { usage: est.usage || 0, quota: est.quota || 0, caches: cl,
           photos: S.photos.length, drawings: S.drawings.length };
}
async function openStoragePanel() {
  var i = await storageInfo();
  var old = i.caches.filter(function (c) { return c.name !== SW_CACHE; });
  var h = '<h3>存储占用 / 清理</h3>' +
    '<p class="sub">覆盖安装会保留全部数据。占用变大通常是<b>临时拍照原图</b>、<b>旧版本离线缓存</b>和<b>历史备份文件</b>堆积。下面清理<b>不会删除任何照片、图纸、标定</b>。</p>' +
    '<div class="kv"><span>网页数据已用</span><span>' + fmtMB(i.usage) + '</span></div>' +
    '<div class="kv"><span>本机照片 / 图纸</span><span>' + i.photos + ' 张 / ' + i.drawings + ' 张</span></div>' +
    '<div class="kv"><span>离线缓存</span><span>' + i.caches.length + ' 份（当前 ' + SW_CACHE + '）</span></div>' +
    (old.length ? '<div class="note-box amber">发现 ' + old.length + ' 份旧版缓存：' + esc(old.map(function (x) { return x.name; }).join('、')) + '，每份约 30 MB。</div>'
                : '<div class="note-box">未发现旧版离线缓存。</div>') +
    '<div class="note-box">安卓版占用大头在应用私有目录：拍照时相机写入的原图、按日期导出的历史备份。系统「清除缓存」清不掉，但点下面按钮可以安全清掉。公共目录 <b>Download/管网影像备份/</b> 里的文件不在此处，需要自己在文件管理里删。</div>' +
    '<div id="stMsg" class="note-box">点下面按钮清理。</div>' +
    '<button class="btn primary" id="doPurge">清理临时原图 / 旧备份 / 旧缓存</button>' +
    '<button class="btn" id="stRefresh">重新读取占用</button>' +
    '<button class="btn" id="stClose">关闭</button>';
  openSheet(h, function (root) {
    root.querySelector('#stClose').onclick = closeSheet;
    root.querySelector('#stRefresh').onclick = function () { closeSheet(); openStoragePanel(); };
    root.querySelector('#doPurge').onclick = async function () {
      var msg = root.querySelector('#stMsg'); if (!msg) return;
      msg.textContent = '正在清理…';
      var r = await purgeOldCaches(), j = javaCleanup(), now = await storageInfo();
      msg.innerHTML = '<b>清理完成</b>：删除 ' + r.n + ' 份旧缓存' + (j ? '；' + esc(j) : '') +
        '。网页数据当前 ' + fmtMB(now.usage) + '（系统显示的应用占用可能需重启刷新）。<br>照片、图纸、标定全部保留。';
      toast('清理完成，照片数据未动', 5000);
    };
  });
}

/* ---------- 更多：基准、备份、清空 ---------- */
$('#btnMore').onclick = function () {
  var st = S.T ? '已标定 ' + S.calib.length + ' 点，残差 ' + S.T.rms.toFixed(1) + ' m' : '未标定';
  openSheet('<h3>更多设置</h3><p class="sub">数据全部保存在本机，不上传服务器。<b>覆盖安装新版本会自动保留全部照片与图纸</b>；但卸载重装、清除应用数据，或网页版<b>清除浏览器站点数据 / Cookie</b> 都会清空，只能靠备份文件找回。导出可只选部分图纸，导入多人记录时只增不删。</p>' +
    '<label>照片定位采用的坐标基准</label><select id="setDatum"><option value="WGS84">WGS-84（安卓原生 GPS，推荐）</option><option value="GCJ02">GCJ-02（部分国产浏览器/地图）</option><option value="BD09">BD-09（百度）</option></select>' +
    '<label>自动备份（拍照 / 导入后自动存到下载目录）</label><select id="setAuto"><option value="on">开启（推荐，误卸载也能找回）</option><option value="off">关闭</option></select>' +
    '<label>我的位置：自动切到所在图纸</label><select id="setAutoSw"><option value="on">开启（推荐）</option><option value="off">关闭</option></select>' + '<div class="note-box amber"><b>自动切图</b>：点顶部「◎ 我的位置」会按当前定位自动切到所在图纸；走到另一张图范围会先问一句再切；位置同时落在两张图上时，优先离图幅中心更近的一张。<br><b>控制点坐标</b>：从高德/腾讯抄来选 GCJ-02，从手机 GPS 直接取选 WGS-84。两者混用会造成约 300~600 m 的整体偏移。</div>' +
    '<div class="section-title">电脑端防清缓存（网页版）</div>' +
    '<div class="note-box amber"><b>数据本体</b>存在浏览器数据库里，没有可见文件夹；清除站点数据 / Cookie、无痕窗口、换浏览器，或换打开方式（双击文件 / 本地服务 / 线上地址）都会看不到原来的记录。<br><br><b>自动备份文件</b>：安卓版固定写到 <b>内部存储/Download/管网影像备份/</b>；网页版可指定一个文件夹，每次改动后约 8 秒静默覆盖写一份 <b>' + BAK_FILE + '</b>。<b>双击 index.html 打开时浏览器不允许指定文件夹</b>，请用下面的「③ 立即保存备份」手动存到浏览器下载目录，或改用本地服务 / 线上地址打开后开启自动写盘。<br><br>清过站点数据后，文件夹授权也会一起失效，需要重新点「①」选一次；<b>已经写出的备份文件不会被删</b>，用「②」选它即可找回记录。</div>' +
    '<div class="kv"><span>自动备份状态</span><span id="bakStatus">读取中…</span></div>' +
    '<div class="kv"><span>备份文件名</span><span>' + BAK_FILE + '</span></div>' +
    '<div class="kv"><span>安卓自动备份目录</span><span>Download/管网影像备份/</span></div>' +
    '<button class="btn" id="doBakDir">① 选择备份文件夹并立即备份（自动写盘）</button>' +
    '<button class="btn" id="doBakRestore">② 从自动备份恢复（选 ' + BAK_FILE + '）</button>' +
    '<button class="btn primary" id="doBakDownload">③ 立即保存备份到浏览器下载目录（所有打开方式可用）</button>' +
    '<div class="section-title">当前状态</div>' +
    '<div class="kv"><span>软件全称</span><span>' + esc(APP_FULLNAME) + '</span></div>' +
    '<div class="kv"><span>软件版本</span><span>v' + APP_VER + '</span></div>' +
    '<div class="kv"><span>制作人</span><span>' + esc(APP_MAKER) + '</span></div>' +
    '<div class="kv"><span>当前图纸</span><span>' + esc(S.drawing ? S.drawing.name : '加载中…') + '</span></div>' +
    '<div class="kv"><span>图纸库</span><span>共 ' + S.drawings.length + ' 张</span></div>' +
    '<div class="kv"><span>本图纸照片</span><span>' + (S.drawing ? drawingCount(S.drawing.id) : 0) + ' 张（本机共 ' + S.photos.length + ' 张）</span></div>' +
    '<div class="kv"><span>配准</span><span>' + st + '</span></div>' +
    '<div class="kv"><span>最近定位</span><span>' + (S.lastFix ? S.lastFix.lat.toFixed(6) + ', ' + S.lastFix.lng.toFixed(6) : '尚未获取') + '</span></div>' +
    '<div class="section-title">定位精度与校准</div>' +
    '<div class="note-box"><b>多帧定位</b>：拍照时连续采样约 2.6 秒，按精度半径过滤并取加权中值，比单帧定位稳；照片详情里的「±X m」是这次定位的精度半径，图上淡蓝圈就是它，超过 20 m 会转成橙色。<br><b>标定质量</b>：控制点 ≥4 个且分散在图纸四角，残差才有参考价值；「标定」里逐点列出偏差并标出离群点，图纸被拉伸时勾「仿射校正」。<br><b>我的位置 / 自动切图</b>：点顶部「◎」会按当前定位自动切到所在图纸，走动时先询问再切，两张图重叠时选离图幅中心更近的一张；蓝点与朝向实时显示，定位不准时把蓝点拖到你实际站的位置，即可新增一个控制点校准，随时可 ↶ 撤销。</div>' +
    '<div class="section-title">解压即用 / 撤销重做</div>' +
    '<div class="kv"><span>可撤销</span><span>' + HIST.undo.length + ' 步（最多 ' + HIST.cap + ' 步）</span></div>' +
    '<div class="note-box">顶部「↶ ↷」或 Ctrl+Z / Ctrl+Y 可回撤与重做照片、图纸、标定、改名等操作，被删照片也能找回。<br>解压 zip 后本机数据仍在（同一浏览器共用本地存储）；换电脑 / 清缓存想让解压包自带自己的图纸照片，运行随包的「更新随包数据.py」，它会把导出备份固化进 zip，以后每次解压自动导入。</div>' +
    '<div class="section-title">导入导出</div>' +
    '<button class="btn primary" id="doExport">导出备份（可选图纸 / 照片）</button>' +
    '<button class="btn" id="doShare">分享最近的备份（微信 / 网盘）</button>' +
    '<button class="btn" id="doImport">导入备份（合并，不覆盖）</button>' +
    '<button class="btn" id="doGeoloc">立即刷新定位</button>' +
    '<button class="btn" id="doStorage">存储占用 / 清理（不删照片）</button>' +
    '<button class="btn danger" id="doClear">清空本机全部数据</button>' +
    '<button class="btn" id="mClose">关闭</button>', function (root) {
      root.querySelector('#setDatum').value = S.datum;
      root.querySelector('#setDatum').onchange = function () { S.datum = this.value; localStorage.setItem(LS_DATUM, S.datum); toast('定位基准已设为 ' + datumName(S.datum)); };
      var sa = root.querySelector('#setAuto'); sa.value = autoBackupOn() ? 'on' : 'off';
      sa.onchange = function () { localStorage.setItem('autoBackup', this.value); toast(this.value === 'on' ? '已开启自动备份' : '已关闭自动备份'); if (this.value === 'on') scheduleAutoBackup(); };
      var sas = root.querySelector('#setAutoSw');
      if (sas) { sas.value = S.autoSwitch ? 'on' : 'off'; sas.onchange = function () {
        S.autoSwitch = this.value !== 'off';
        try { localStorage.setItem(LS_AUTOSW, S.autoSwitch ? '1' : '0'); } catch (e) { }
        toast(S.autoSwitch ? '已开启「我的位置」自动切图' : '已关闭自动切图');
      }; }
      (async function () {
        var d = await getBakDir();
        var el = root.querySelector('#bakStatus'); if (!el) return;
        var at = +localStorage.getItem('PIPE_BAK_AT') || 0;
        el.textContent = d ? ('已开启 · 文件夹「' + (d.name || '未命名') + '」' + (at ? ' · 上次 ' + ftime(at) : '')) : '未开启';
      })();
      var b1 = root.querySelector('#doBakDir'); if (b1) b1.onclick = chooseBakDir;
      var b2 = root.querySelector('#doBakRestore'); if (b2) b2.onclick = function () { $('#fileRestore').value = ''; $('#fileRestore').click(); };
      var b3 = root.querySelector('#doBakDownload'); if (b3) b3.onclick = function () { closeSheet(); saveBackupNow(); };
      var bst = root.querySelector('#doStorage'); if (bst) bst.onclick = function () { closeSheet(); openStoragePanel(); };
      root.querySelector('#doExport').onclick = openExportPanel;
      root.querySelector('#doShare').onclick = function () {
        try { window.PipePhotoBridge.share(); }
        catch (e) { toast('请先点「导出备份」，再用弹出面板里的「分享备份文件」', 5000); }
      };
      root.querySelector('#doImport').onclick = function () { $('#fileRestore').value = ''; $('#fileRestore').click(); };
      root.querySelector('#doGeoloc').onclick = async function () { toast('正在定位…'); var f = await locate(); toast(f ? '定位成功，精度约 ' + (f.acc ? f.acc.toFixed(0) + ' m' : '未知') : '定位失败'); };
      root.querySelector('#doClear').onclick = function () {
        if (!confirm('将删除全部照片、控制点和所有自定义图纸，且无法恢复（请先导出备份）。\n\n注意：网页版数据存在浏览器里，清除浏览器站点数据 / Cookie 也会导致记录丢失，只能靠备份文件找回。确定？')) return;
        allRec('photos').then(function (a) { (a || []).forEach(function (p) { delRec('photos', p.id); }); });
        allRec('kv').then(function (a) { (a || []).forEach(function (r) { if (r.k === 'drawings' || r.k === 'drawing' || r.k.indexOf('drawing:') === 0) delRec('kv', r.k); }); });
        S.photos = []; S.calib = []; S.calibAll = {}; S.T = null; S.pending = []; S.thumbUrls = {};
        S.drawings = builtinDrawings();
        localStorage.removeItem(LS_CALIB); localStorage.setItem(LS_DRAW, 'ruijin-1');
        restoreBuiltins();
        closeSheet(); loadDrawing(false); toast('已清空');
      };
      root.querySelector('#mClose').onclick = closeSheet;
    });
};
function b2d(b) { return new Promise(function (res) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.readAsDataURL(b); }); }
function d2b(u) { return fetch(u).then(function (r) { return r.blob(); }); }
/* 备份范围：不传参数 = 全部图纸 + 全部照片（自动备份 / 旧流程）。
   传 ids 只导出这些图纸及其照片；includePhotos=false 时只带图纸和标定，文件很小，适合传图纸给同事。
   任意版本都只导出范围内图纸的标定，避免把别的工程参数带进对方手机。 */
function backupScope(opts) {
  opts = opts || {};
  var ids = opts.ids ? opts.ids.filter(function (id) { return !!findDrawing(id); })
    : S.drawings.map(function (d) { return d.id; });
  var set = {}; ids.forEach(function (id) { set[id] = 1; });
  var includePhotos = opts.includePhotos !== false;
  var all = ids.length === S.drawings.length;
  var cur = S.drawing ? S.drawing.id : '';
  var photos = !includePhotos ? [] : (all ? S.photos : S.photos.filter(function (p) {
    return set[p.drawingId] || (!p.drawingId && set[cur]);
  }));
  return { ids: ids, set: set, all: all, includePhotos: includePhotos, photos: photos };
}
function backupStat(sc) {
  var bytes = sc.photos.reduce(function (s, p) {
    return s + (p.full && p.full.size ? p.full.size : 0) + (p.thumb && p.thumb.size ? p.thumb.size : 0);
  }, 0);
  return { drawings: sc.ids.length, photos: sc.photos.length, mb: (bytes * 1.37 / 1048576).toFixed(1), all: sc.all, includePhotos: sc.includePhotos };
}
async function buildBackupBlob(opts) {
  var sc = backupScope(opts);
  var photos = await Promise.all(sc.photos.map(async function (p) {
    return Object.assign({}, p, { full: p.full instanceof Blob ? await b2d(p.full) : p.full, thumb: p.thumb instanceof Blob ? await b2d(p.thumb) : p.thumb });
  }));
  var dw = [];
  for (var i = 0; i < sc.ids.length; i++) {
    var d = findDrawing(sc.ids[i]); if (!d) continue;
    var item = { id: d.id, name: d.name, w: d.w, h: d.h, builtin: !!d.builtin, createdAt: d.createdAt || 0, renamed: !!d.renamed };
    if (!d.builtin) {
      var r = await getRec('kv', drawingBlobKey(d.id));
      if (r && r.blob) item.data = await b2d(r.blob);
    }
    dw.push(item);
  }
  var calib = {};
  Object.keys(S.calibAll || {}).forEach(function (k) { if (sc.set[k]) calib[k] = S.calibAll[k]; });
  var cur = S.drawing ? S.drawing.id : '';
  var payload = {
    app: 'pipe-photo', version: 3, exportedAt: new Date().toISOString(),
    appVer: APP_VER, appName: APP_FULLNAME, maker: APP_MAKER,
    scope: (sc.all && sc.includePhotos) ? 'all' : 'partial', drawingIds: sc.ids, includePhotos: sc.includePhotos,
    calibAll: calib, datum: S.datum, photos: photos, drawings: dw,
    currentDrawing: sc.set[cur] ? cur : (sc.ids[0] || cur)
  };
  return new Blob([JSON.stringify(payload)], { type: 'application/json' });
}
/* 每次数据变动后静默写一份固定名的自动备份到公共下载目录。
   即使误卸载 App 重装，公共目录里的文件仍在，可用「导入备份」恢复。 */
var autoTimer = null;
function autoBackupOn() { try { return localStorage.getItem('autoBackup') !== 'off'; } catch (e) { return true; } }
function scheduleAutoBackup() {
  markDirty('数据变更');
  if (!autoBackupOn()) return;
  clearTimeout(autoTimer);
  autoTimer = setTimeout(async function () {
    /* APK：写到公共下载目录；网页版：写进用户选的本机文件夹（未设置则跳过） */
    if (window.PipePhotoBridge && typeof window.PipePhotoBridge.begin === 'function') {
      try { await download(await buildBackupBlob(), BAK_FILE, true); } catch (e) { }
      return;
    }
    try { await webAutoBackup(false); } catch (e) { }
  }, 8000);
}
/* 导出范围选择：可全选、仅当前图纸、任意勾选；也可只传图纸不带照片。 */
async function openExportPanel() {
  var cur = S.drawing ? S.drawing.id : '';
  /* 先查清每张图纸的底图在不在本机：自定义图纸底图会随备份走，内置图纸双方 App 自带 */
  var img = {};
  for (var i = 0; i < S.drawings.length; i++) {
    var d = S.drawings[i];
    if (BUILTIN[d.id]) { img[d.id] = { txt: '内置自带', bytes: 0, ok: true }; }
    else {
      var r = await getRec('kv', drawingBlobKey(d.id));
      var bytes = (r && r.blob && r.blob.size) || 0;
      img[d.id] = { txt: bytes ? '含底图 ' + (bytes / 1048576).toFixed(1) + ' MB' : '⚠ 缺底图', bytes: bytes, ok: !!bytes };
    }
  }
  var rows = S.drawings.map(function (d) {
    var s = img[d.id];
    return '<label class="pick-row"><input type="checkbox" class="ex-dw" value="' + esc(d.id) + '" checked>' +
      '<span class="grow">' + esc(d.name) + (d.id === cur ? ' <span class="tag">当前</span>' : '') +
      '<br><span class="cnt">' + s.txt + '</span></span>' +
      '<span class="cnt">' + drawingCount(d.id) + ' 张照片</span></label>';
  }).join('');
  openSheet('<h3>导出备份 · 选择范围</h3>' +
    '<p class="sub">默认导出全部图纸和照片。<b>图纸底图和控制点会一起打包</b>，同事手机上没这张图纸也能直接看到。只交某一个工程时只勾那几张图纸即可；对方导入是<b>新增合并</b>，不会覆盖他自己已有的数据。</p>' +
    '<div class="row"><button class="btn slim" id="exAll">全选</button><button class="btn slim" id="exCur">仅当前图纸</button><button class="btn slim" id="exNone">全不选</button></div>' +
    '<div class="section-title">图纸（共 ' + S.drawings.length + ' 张）</div>' +
    '<div class="pick-list">' + rows + '</div>' +
    '<label class="pick-row standalone"><input type="checkbox" id="exPhotos" checked><span class="grow">包含照片</span><span class="cnt">不勾则只传图纸和标定</span></label>' +
    '<div class="note-box amber" id="exSummary"></div>' +
    '<button class="btn primary" id="exGo">导出并保存</button>' +
    '<button class="btn" id="exCancel">取消</button>', function (root) {
      function chosen() {
        return Array.prototype.slice.call(root.querySelectorAll('.ex-dw:checked')).map(function (x) { return x.value; });
      }
      function refresh() {
        var ids = chosen(), inc = root.querySelector('#exPhotos').checked;
        var st = backupStat(backupScope({ ids: ids, includePhotos: inc }));
        var dwBytes = ids.reduce(function (s, id) { return s + (img[id] ? img[id].bytes : 0); }, 0);
        var mb = Number(st.mb) + dwBytes * 1.37 / 1048576;
        var missing = ids.filter(function (id) { return img[id] && !img[id].ok; });
        root.querySelector('#exSummary').innerHTML = '将导出 <b>' + st.drawings + '</b> 张图纸 / <b>' + st.photos + '</b> 张照片，文件约 <b>' + mb.toFixed(1) + ' MB</b>（含图纸底图）' +
          (st.all && st.includePhotos ? '（完整备份）' : '（部分备份）') +
          (ids.length ? '<br>只包含在勾选图纸上的照片；<b>自定义图纸的底图会一起打包</b>，对方不用另存图纸文件，内置图纸双方 App 自带。' : '<br><b>未勾选任何图纸，会导出一个不含图纸的备份。</b>') +
          (missing.length ? '<br><b style="color:var(--amber)">⚠ ' + esc(missing.map(sheetName).join('、')) + ' 本机缺底图，对方导入后看不到图，请先到「图纸」重新上传。</b>' : '');
        return { ids: ids, includePhotos: inc, st: st };
      }
      root.querySelector('#exAll').onclick = function () { root.querySelectorAll('.ex-dw').forEach(function (x) { x.checked = true; }); refresh(); };
      root.querySelector('#exNone').onclick = function () { root.querySelectorAll('.ex-dw').forEach(function (x) { x.checked = false; }); refresh(); };
      root.querySelector('#exCur').onclick = function () {
        root.querySelectorAll('.ex-dw').forEach(function (x) { x.checked = x.value === cur; }); refresh();
      };
      root.querySelectorAll('.ex-dw,#exPhotos').forEach(function (x) { x.onchange = refresh; });
      refresh();
      root.querySelector('#exCancel').onclick = closeSheet;
      root.querySelector('#exGo').onclick = function () {
        var c = refresh();
        if (!c.ids.length && !confirm('没有勾选任何图纸，仍要导出吗？')) return;
        closeSheet(); exportData({ ids: c.ids, includePhotos: c.includePhotos }, c.st);
      };
    });
}
async function exportData(opts, st) {
  toast('正在打包，照片多时请稍候…', 10000);
  try {
    var sc = backupScope(opts);
    var stat = st || backupStat(sc);
    var blob = await buildBackupBlob(opts);
    var complete = stat.all && stat.includePhotos;
    var fname = '管网影像备份-' + dkey(Date.now()) + (complete ? '' : '-部分') + '.json';
    var res = await download(blob, fname);
    if (res.indexOf('ERR:') === 0) { toast('导出失败：' + res.slice(4), 6000); return; }
    if (res) {
      openSheet('<h3>备份已保存</h3>' +
        '<p class="sub">文件已写入手机存储，可在「文件管理 → 下载 → 管网影像备份」找到。建议立即分享到微信或网盘再存一份。同事导入时只会新增，不会覆盖他本机的数据。</p>' +
        '<div class="note-box"><b>文件名</b><br>' + esc(fname) + '<br><br><b>路径</b><br>' + esc(res) + '</div>' +
        '<div class="kv"><span>导出范围</span><span>' + (complete ? '全部图纸 + 全部照片' : stat.drawings + ' 张图纸' + (stat.includePhotos ? '及其照片' : '（不含照片）')) + '</span></div>' +
        '<div class="kv"><span>图纸</span><span>' + stat.drawings + ' 张</span></div>' +
        '<div class="kv"><span>照片</span><span>' + stat.photos + ' 张</span></div>' +
        '<div class="kv"><span>文件大小</span><span>' + (blob.size / 1048576).toFixed(1) + ' MB</span></div>' +
        '<button class="btn primary" id="bkShare">分享备份文件</button>' +
        '<button class="btn" id="bkClose">完成</button>', function (root) {
          root.querySelector('#bkShare').onclick = function () {
            try { window.PipePhotoBridge.share(); } catch (e) { toast('分享失败：' + (e.message || e), 5000); }
          };
          root.querySelector('#bkClose').onclick = closeSheet;
        });
    } else {
      toast('备份已导出：' + stat.drawings + ' 张图纸 / ' + stat.photos + ' 张照片，请到浏览器「下载」目录查看', 6000);
    }
  } catch (e) { toast('导出失败：' + e.message); }
}
$('#fileRestore').onchange = async function () {
  var f = this.files && this.files[0]; if (!f) return;
  try {
    var raw = typeof f.text === 'function' ? await f.text()
      : await new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = rej; r.readAsText(f); });
    /* 随包演示模板是 .js 赋值文件，也允许直接当备份导入 */
    if (raw.slice(0, DEMO_JS_PREFIX.length) === DEMO_JS_PREFIX) {
      raw = raw.slice(DEMO_JS_PREFIX.length).replace(/;\s*$/, '');
    }
    var d = JSON.parse(raw);
    if (d.app !== 'pipe-photo') throw new Error('不是本应用的备份文件');
    openImportPanel(d, f.name || '备份文件');
  } catch (e) { toast('导入失败：' + e.message, 5000); }
};

/* 导入一律「合并追加」：本机数据一条不删。先看摘要再确认，避免误把同事的记录当成整机恢复。 */
function openImportPanel(d, fname) {
  var legacy = !Array.isArray(d.drawings) && d.drawing && d.drawing.data;
  var dw = legacy ? [{ id: 'dw_legacy', name: d.drawing.name || '导入的图纸' }]
    : (d.drawings || []).filter(function (x) { return x && x.id; });
  var ps = d.photos || [];
  var localDw = {}, localPs = {};
  S.drawings.forEach(function (x) { localDw[x.id] = 1; });
  S.photos.forEach(function (x) { localPs[x.id] = 1; });
  var newDw = dw.filter(function (x) { return !localDw[x.id]; });
  var newPs = ps.filter(function (x) { return !localPs[x.id]; }).length;
  var samePs = ps.length - newPs;
  var scope = d.scope === 'partial' ? ('部分备份 · ' + dw.length + ' 张图纸' + (d.includePhotos === false ? '（不含照片）' : ''))
    : (d.includePhotos === false ? '仅图纸和标定' : '完整备份');
  /* 本机没有的图纸里，哪些能拿到底图：备份带 data，或双方 App 自带的内置图纸 */
  var withImg = newDw.filter(function (x) { return x.data || BUILTIN[x.id]; });
  var needImg = newDw.filter(function (x) { return !x.data && !BUILTIN[x.id]; });
  openSheet('<h3>导入备份 · 合并确认</h3>' +
    '<p class="sub">先核对下面的内容，确认后再导入。导入只会<b>新增</b>，不会删除或清空本机任何数据。</p>' +
    '<div class="note-box"><b>' + esc(fname) + '</b><br>' +
    '导出时间：' + esc(d.exportedAt ? ftime(d.exportedAt) : '未知') + '<br>' +
    '来源：' + esc(d.appName || '给排水隐蔽工程影像定位管理系统') + ' v' + esc(d.appVer || '旧版') + ' · 制作人 ' + esc(d.maker || '未标注') + '<br>' +
    '范围：' + esc(scope) + '</div>' +
    '<div class="section-title">与本机数据对比</div>' +
    '<div class="kv"><span>备份内图纸</span><span>' + dw.length + ' 张（新增 ' + newDw.length + ' / 同名 ' + (dw.length - newDw.length) + '）</span></div>' +
    '<div class="kv"><span>备份内照片</span><span>' + ps.length + ' 张（新增 ' + newPs + ' / 已有 ' + samePs + '）</span></div>' +
    '<div class="kv"><span>本机现有</span><span>' + S.photos.length + ' 张照片 / ' + S.drawings.length + ' 张图纸</span></div>' +
    '<div class="kv"><span>新增图纸的底图</span><span>随包 ' + withImg.length + ' 张' + (needImg.length ? ' / 缺 ' + needImg.length + ' 张' : '') + '</span></div>' +
    '<div class="note-box">照片和图纸按唯一编号合并：<b>重复编号默认跳过、保留本机版本</b>；本机没有的才新增。你的坐标基准、已做的控制点标定、当前打开的图纸都不会被改动，不同工程互不干扰。<br><br><b>图纸会一起导入</b>：备份里带底图的自定义图纸会自动新增到图纸库；内置图纸双方 App 自带，不用另传图文件。</div>' +
    (needImg.length ? '<div class="note-box amber">⚠ 备份里没带底图的图纸：<b>' + esc(needImg.map(function (x) { return x.name || x.id; }).join('、')) + '</b>。导入后这些图纸会临时显示默认底图，请到「图纸」重新上传该工程图纸，否则照片位置会对不上。</div>' : '') +
    '<label class="pick-row standalone"><input type="checkbox" id="imOverPhoto"><span class="grow">重复照片用备份内容覆盖</span><span class="cnt">默认关</span></label>' +
    '<label class="pick-row standalone"><input type="checkbox" id="imOverDw"><span class="grow">同名图纸用备份的标定 / 底图覆盖</span><span class="cnt">默认关</span></label>' +
    '<div class="note-box amber">如果同事和你各自给同一张图纸做过标定，别勾第二项：勾了会用他的控制点替换你的，照片位置可能整体偏移。</div>' +
    '<button class="btn primary" id="imGo">合并导入（只增不删）</button>' +
    '<button class="btn" id="imCancel">取消</button>', function (root) {
      root.querySelector('#imCancel').onclick = closeSheet;
      root.querySelector('#imGo').onclick = function () {
        applyBackup(d, {
          overwritePhoto: root.querySelector('#imOverPhoto').checked,
          overwriteDw: root.querySelector('#imOverDw').checked
        }, newDw);
      };
    });
}
async function applyBackup(d, opts, newDw) {
  closeSheet();
  toast('正在合并导入…', 12000);
  var st = { dwNew: 0, dwSame: 0, pNew: 0, pSkip: 0, pOver: 0, calNew: 0, calKeep: 0 };
  try {
    /* 控制点：本机该图纸还没标定时才采用备份的；已标定的默认保留本机，防止被别人的现场参数冲掉 */
    var cal = d.calibAll || {};
    Object.keys(cal).forEach(function (id) {
      var has = S.calibAll[id] && S.calibAll[id].length;
      if (!has || opts.overwriteDw) { S.calibAll[id] = cal[id]; st.calNew++; }
      else st.calKeep++;
    });
    saveCalibAll();
    /* 坐标基准只在「本机从未设置过」时才跟随备份，避免导入后自己拍照整体偏移几百米 */
    try {
      if (!localStorage.getItem(LS_DATUM) && d.datum) { S.datum = d.datum; localStorage.setItem(LS_DATUM, d.datum); }
    } catch (e) { }

    var legacyId = null;
    if (Array.isArray(d.drawings)) {
      for (var k = 0; k < d.drawings.length; k++) {
        var it = d.drawings[k]; if (!it || !it.id) continue;
        var ex = findDrawing(it.id);
        if (!ex) {
          S.drawings.push({ id: it.id, name: it.name || '图纸', w: it.w || 0, h: it.h || 0, builtin: !!it.builtin, createdAt: it.createdAt || 0, renamed: !!it.renamed });
          if (BUILTIN[it.id]) unhideBuiltin(it.id); /* 备份显式带回的内置图视为恢复 */
          st.dwNew++;
        } else {
          st.dwSame++;
          if (opts.overwriteDw) { ex.name = it.name || ex.name; if (it.renamed) ex.renamed = true; }
          if (!ex.w) ex.w = it.w || ex.w;
          if (!ex.h) ex.h = it.h || ex.h;
        }
        /* 备份带了底图就写入：即使 id 恰好和内置图纸同名，对方也可能没有这张底图 */
        if (it.data) {
          var old = await getRec('kv', drawingBlobKey(it.id));
          if ((!old || !old.blob) || opts.overwriteDw) {
            await putRec('kv', { k: drawingBlobKey(it.id), blob: await d2b(it.data), name: it.name, w: it.w, h: it.h });
          }
        }
      }
      await saveDrawingLib();
    } else if (d.drawing && d.drawing.data) {
      legacyId = 'dw_legacy';
      if (!findDrawing(legacyId)) {
        S.drawings.push({ id: legacyId, name: d.drawing.name || '导入的图纸', w: d.drawing.w || 0, h: d.drawing.h || 0, createdAt: Date.now() });
        st.dwNew++;
      } else st.dwSame++;
      var old2 = await getRec('kv', drawingBlobKey(legacyId));
      if ((!old2 || !old2.blob) || opts.overwriteDw) {
        await putRec('kv', { k: drawingBlobKey(legacyId), blob: await d2b(d.drawing.data), name: d.drawing.name, w: d.drawing.w, h: d.drawing.h });
      }
      await saveDrawingLib();
      if (!S.calibAll[legacyId] && Array.isArray(d.calib) && d.calib.length) { S.calibAll[legacyId] = d.calib; saveCalibAll(); }
    }

    var have = {}, idx = {};
    S.photos.forEach(function (p, i) { have[p.id] = 1; idx[p.id] = i; });
    var ps = d.photos || [];
    for (var i = 0; i < ps.length; i++) {
      var p = Object.assign({}, ps[i]);
      if (!p.id) continue;
      if (legacyId && p.drawingId === 'custom') p.drawingId = legacyId;
      if (!p.drawingId) p.drawingId = S.drawing ? S.drawing.id : 'ruijin-1';
      if (have[p.id] && !opts.overwritePhoto) { st.pSkip++; continue; }
      if (typeof p.full === 'string' && p.full.indexOf('data:') === 0) p.full = await d2b(p.full);
      if (typeof p.thumb === 'string' && p.thumb.indexOf('data:') === 0) p.thumb = await d2b(p.thumb);
      await putRec('photos', p);
      /* 大备份不回读整个照片库（读取有 4 秒上限），直接并入内存状态 */
      if (idx[p.id] != null) S.photos[idx[p.id]] = p;
      else { idx[p.id] = S.photos.length; S.photos.push(p); }
      if (have[p.id]) st.pOver++; else { st.pNew++; have[p.id] = 1; }
    }
    await loadDrawing(false);
    scheduleAutoBackup();
    var missImg = (newDw || []).filter(function (x) { return !x.data && !BUILTIN[x.id]; });
    openSheet('<h3>导入完成 · 已合并</h3>' +
      '<p class="sub">本机原有数据一条未删，当前仍停在「' + esc(S.drawing ? S.drawing.name : '') + '」。</p>' +
      '<div class="kv"><span>新增照片</span><span>' + st.pNew + ' 张</span></div>' +
      '<div class="kv"><span>跳过重复照片</span><span>' + st.pSkip + ' 张</span></div>' +
      (st.pOver ? '<div class="kv"><span>覆盖更新照片</span><span>' + st.pOver + ' 张</span></div>' : '') +
      '<div class="kv"><span>新增图纸</span><span>' + st.dwNew + ' 张（含底图 ' + ((newDw || []).length - missImg.length) + '）</span></div>' +
      (missImg.length ? '<div class="note-box amber">⚠ ' + esc(missImg.map(function (x) { return x.name || x.id; }).join('、')) + ' 没有底图文件，请到「图纸」重新上传后再看这些照片的位置。</div>' : '') +
      '<div class="kv"><span>同名图纸保留本机</span><span>' + st.dwSame + ' 张</span></div>' +
      '<div class="kv"><span>控制点标定</span><span>新增 ' + st.calNew + ' / 保留本机 ' + st.calKeep + '</span></div>' +
      '<div class="kv"><span>本机现有</span><span>' + S.photos.length + ' 张照片 / ' + S.drawings.length + ' 张图纸</span></div>' +
      (newDw.length ? '<button class="btn" id="imGoto">切到「' + esc(newDw[0].name || '新图纸') + '」查看</button>' : '') +
      (st.dwNew ? '<button class="btn" id="imMerge">⇄ 新图纸其实是同一张？合并到已有图纸</button>' : '') +
      '<div class="note-box">同一个项目的图纸如果双方命名或版本不同，导入后会多出一张。用「合并两张图纸」可以把新图纸上的照片并到你原有的图纸，位置按原图标定重算。</div>' +
      '<button class="btn primary" id="imDone">完成</button>', function (root) {
        if (root.querySelector('#imGoto')) root.querySelector('#imGoto').onclick = function () { switchDrawing(newDw[0].id); };
        if (root.querySelector('#imMerge')) root.querySelector('#imMerge').onclick = function () { openMergePanel(newDw.length ? newDw[0].id : null); };
        root.querySelector('#imDone').onclick = closeSheet;
      });
    toast('已合并导入：新增 ' + st.pNew + ' 张照片 / ' + st.dwNew + ' 张图纸', 4000);
  } catch (e) { toast('导入失败：' + e.message, 6000); }
}

/* ---------- 使用说明（含本套图纸的坐标系分析） ---------- */
$('#btnHelp').onclick = function () {
  openSheet('<h3>使用说明</h3>' +
    '<div class="section-title">三步开始用</div>' +
    '<div class="note-box"><b>1 标定</b>：点「标定 → 新增控制点」，在图上点一个路口，再点「用手机当前位置」（人站在那个路口）或粘贴经纬度。分散选 2~3 个点即可。<br><b>2 拍照</b>：点「拍照」，App 同时记录 GPS 与拍摄时间，照片自动变成图上的小图标。<br><b>3 回看</b>：用顶部日期或日期条筛选，点图标看大图；同一片区域的照片会自动聚成一个数字标。顶部「起始日期 至 结束日期」可以选一段时间（一周、一月等），日期条前还有「近 7 天／近 30 天」快捷按钮；<b>点日期条上的年月标签（如 2025-09）可一次看整月照片，再点一次或点「全部」回到不过滤</b>，年月标签按当前图纸已有照片自动生成，换图纸或以后新导入的照片都会自动分组。<b>照片备注里写了试验、水压、泵压、停水、节点、问题、水质、冲洗、接龙、接拢、浊度、余氯、满水、测试等词的，图上圆圈会标红</b>，表示需要重点关注的记录。</div>' +
    '<div class="section-title">一个工程有多张图纸</div>' +
    '<div class="note-box">每张图纸要各自标定一次，控制点独立保存、互不干扰。<b>带 GPS 的照片会自动归到对应图纸并标出</b>，即使当时界面停在另一张图上；导入结束会提示归到了哪张图，可一键切过去看。<br><b>没有 GPS 的照片</b>默认归到当前打开的图纸：在「!」面板里每一行都有「归到」下拉可直接选图纸，也可以整批指定，或点开照片 →「所属图纸」单独改；改完切到目标图纸，按提示在图上点一下拍摄位置即可。归属可随时再改，不会丢照片。<br><b>导入同事备份后多出一张图纸</b>（同一项目、只是名字或版本不同）：在「图纸 → ⇄ 合并两张图纸」里选好源和目标，照片会并过去，带 GPS 的按目标图纸标定重算坐标，没 GPS 的按图幅比例迁移或转为人工选点，还可以顺带合并控制点、底图并删掉多余的那张。</div>' +
    '<div class="section-title">关于这套图纸的坐标</div>' +
    '<div class="note-box amber">这套《瑞金新村给水管更新改造工程》施工图（南京市，1:500，2026.04，南京水务集团）在 PDF 中<b>没有写明坐标系名称，也没有坐标格网</b>。全图能查到的平面坐标注记只有一处：<b>X:332049.520  Y:344963.813</b>（第 1 页索引图，工程起点附近）。<br><br>这组数值是<b>地方平面直角坐标（单位：米）</b>，不是经纬度，也不是带号的国家统一高斯投影坐标。南京 1:500 地形图通常使用地方坐标系，其与 CGCS2000 / WGS-84 的转换参数属于受控测绘资料，PDF 里没有提供。<br><br>图上的指北针不是正上方，说明<b>图纸本身带旋转</b>，且可能有独立的平移与缩放。<br><br><b>所以本 App 不依赖图纸坐标系</b>：直接用现场经纬度控制点建立「经纬度 ↔ 图纸像素」的四参数相似变换，自动吸收平移、旋转、缩放和南北翻转。坐标系叫什么名字不影响结果。</div>' +
    '<div class="section-title">精度与常见坑</div>' +
    '<div class="note-box"><b>GCJ-02 偏移</b>：从高德/腾讯地图抄的坐标是 GCJ-02，手机原生 GPS 是 WGS-84，两者在国内相差约 300~600 m。控制点表单里选对来源，App 会自动换算。<br><b>EXIF 会被抹掉</b>：通过微信、部分相册转发的照片，EXIF 里的 GPS 常丢失，所以 App 在拍照时当场调定位接口写坐标，EXIF 只用于读取拍摄时间和兜底。<br><b>压缩不丢 EXIF</b>：导入的照片会等比缩到长边 1600 px、JPEG 质量 0.82 以减小体积，但原图的 EXIF、XMP、ICC、注释等元数据段按原始字节整段写回压缩后的照片，GPS、拍摄时间、厂商信息一个不丢；导出的照片和自动备份里同样保留，重新导入还能读出定位。缩略图不带 EXIF。<br><b>以后新上传的照片都会自动压缩</b>：拍照、相册上传、批量导入走的都是同一套压缩，无需手动操作；内置演示模板里的 68 张照片也已按演示档（长边 1280 px、质量 0.75）压缩以减小安装包，图纸底图保持原尺寸原画质，避免三点标定偏移。<br><b>EXIF GPS 异常</b>：部分机型相册能显示「拍摄地点」，但写进 JPEG 的 GPS 未必是标准、可用的现场坐标。App 会把明显偏离现场（与拍照时手机定位或已标定控制点相距超过 5 km）的 EXIF 坐标判为异常并忽略，刚拍的照片改用手机 GPS、其余转为人工选点，详情里可查看被忽略的原值；补满 2 个以上控制点后用相册原图重新导入即可。<br><b>控制点不足</b>：一张图只有 1 个控制点时无法建立坐标变换，带 GPS 的照片也落不了图、人工选点不会反算经纬度，请先到「标定」补齐。<br><b>精度</b>：开阔地手机 GPS 约 3~8 m，1:500 图上约 1~2 厘米像素；高楼区、树下会更差。<br><b>控制点要分散</b>：选图幅四角附近的路口，比挤在一起的 3 个点准得多。<br><b>图纸只显示一角</b>：点右下角 ⤢ 或屏幕中间的「显示整张图纸」提示条即可；每次打开、旋屏、从后台切回都会自动回到整张图纸。人工选点时想换图纸，点左上角提示里的「换张图纸放置」，或点照片 →「放到其它图纸上选点…」，待放置的照片不会丢。</div>' +
    '<div class="section-title">多人协作：导出范围与导入合并</div>' +
    '<div class="note-box"><b>导出</b>：点「更多 → 导出备份」会先让你勾选图纸，可「全选」「仅当前图纸」或任意组合；还有「包含照片」开关，不勾就只传图纸和控制点，文件很小，适合先把图纸发给同事。<b>图纸底图会一起打包</b>，范围页每张图都标了「含底图 x MB / 内置自带」：自定义图纸对方手机上没有也能直接看到，内置图纸双方 App 自带；标了「⚠ 缺底图」的要先到「图纸」重新上传再导出，否则对方拿到的是空图。每张图纸只带自己的标定，不会把别的工程参数混进去。自动备份始终是完整备份。<br><br><b>导入</b>：一律<b>合并追加、只增不删</b>。导入前会显示备份的来源、时间、范围，以及「新增 / 已存在」各多少；重复编号的照片默认跳过、保留本机版本，你的坐标基准、同名图纸的标定和底图、当前打开的图纸都不会被改动。确认后还会列出新增照片数、跳过数、新增图纸数，并可一键切到新图纸查看。<b>备份里的图纸会自动新增到对方的图纸库，不用另外传 PDF/JPG</b>；万一备份没带底图，确认页和导入结果都会点名提醒哪张图要重新上传。<br><br>所以两个人各自拍的照片，互传备份后会在同一台手机上叠加，不会互相覆盖；只有勾选了「重复项用备份覆盖」才会替换同编号记录。</div>' +
    '<div class="section-title">解压后用：数据在哪 / 撤销回撤</div>' +
    '<div class="note-box"><b>解压后打开，之前加的内容还在吗？</b>照片、图纸、控制点存在<b>浏览器本机</b>（IndexedDB + 本地存储），不在 zip 里、也不在解压出来的文件夹里。同一台电脑、同一个浏览器，解压到任何文件夹再双击 index.html，之前添加的内容都还在（本地网页共用一套存储）；但<b>换电脑、换浏览器、清除浏览器站点数据</b>之后，打开的就只有随包演示模板。<br><br><b>想让解压包自带自己的图纸和照片</b>：先在「更多 → 导出备份」导出 JSON，再双击运行随包的 <b>更新随包数据.py</b>（也可把 JSON 拖到脚本图标上）。它会剔除随包演示数据、只把你新增的照片 / 图纸 / 标定固化进新的 pipe-photo-app.zip，以后任何电脑解压都会自动导入；本机删掉的记录不会被重新塞回来。手动导出 / 导入备份始终保留。<br><br><b>撤销 / 重做</b>：顶部「↶ ↷」或 Ctrl+Z / Ctrl+Y，最多回撤 30 步，覆盖照片增删与移动、图纸增删改名、标定、导入等；连已删除照片的原图也能找回。刷新页面后历史会重置，重要操作前仍建议导出备份。</div>' +
    '<div class="section-title">定位精度与校准</div>' +
    '<div class="note-box">拍照会连续采样几帧定位并按精度筛选，照片详情的「±X m」与图上淡蓝圈表示定位误差范围；控制点建议 4~6 个并分散在图纸四角，「标定」面板会逐点列出偏差。点顶部「◎ 我的位置」可在图上实时看蓝点和朝向，把蓝点拖到实际站位即可补一个控制点校准，校准可用 ↶ 撤销。<br><b>自动切图</b>：点「◎ 我的位置」按当前定位自动切到所在图纸，走到别的图幅会先询问；同时落在两张图上时，选离图幅中心更近的一张。</div>' +
    '<div class="section-title">离线与安装</div>' +
    '<div class="note-box">照片、图纸、控制点都存在手机本地（IndexedDB），工地没信号也能拍照和查看。<br><br><b>备份位置</b>：点「更多 → 导出备份」后，APK 版会存到手机 <b>内部存储/Download/管网影像备份/</b>，导出后界面会显示完整路径，并有「分享备份文件」按钮可直接发到微信或网盘；浏览器版则存到浏览器的「下载」目录。换手机、清数据前务必先导出，并确认文件真的存在。<br><br>用 Chrome / Edge 打开本页后，在浏览器菜单选「安装应用」或「添加到主屏幕」，就会有一个独立图标、全屏运行，用起来和安装的 App 一样。</div>' +
    '<p class="sub" style="text-align:center;margin:14px 0 4px">' + esc(APP_FULLNAME) + ' v' + APP_VER + ' · 制作人 ' + esc(APP_MAKER) + '</p>' +
    '<button class="btn primary" id="hClose">知道了</button>', function (root) { root.querySelector('#hClose').onclick = closeSheet; });
};

/* ---------- PWA ---------- */
window.addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault(); S.installPrompt = e; $('#btnInstall').classList.remove('hidden');
});
$('#btnInstall').onclick = async function () {
  if (!S.installPrompt) { toast('请用浏览器菜单里的「安装应用 / 添加到主屏幕」'); return; }
  S.installPrompt.prompt(); await S.installPrompt.userChoice; S.installPrompt = null; $('#btnInstall').classList.add('hidden');
};
if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
  navigator.serviceWorker.register('./sw.js').catch(function () { });
}
/* 容器尺寸变化（旋转、状态栏、软键盘、WebView 首帧布局）时重新适应屏幕 */
function onVpResize() {
  if (!S.drawing) return;
  var w = viewport.clientWidth, h = viewport.clientHeight;
  if (w === lastVpW && h === lastVpH) return;
  lastVpW = w; lastVpH = h;
  if (S.autoFit || !S.viewTouchedAt) fit(); else renderPins();
  repaintStage();
}
if (window.ResizeObserver) new ResizeObserver(onVpResize).observe(viewport);
/* 底图每次真正 load 完都补一次重建（切图纸、后台恢复后浏览器会重新解码） */
mapImg.addEventListener('load', function () { repaintStage(); });
window.addEventListener('resize', function () { checkFitSoon(); if (S.drawing) renderPins(); });
window.addEventListener('orientationchange', function () { returnFit(); setTimeout(returnFit, 500); });
if (window.visualViewport) window.visualViewport.addEventListener('resize', function () { scheduleFitCheck(180); });
window.addEventListener('pageshow', function () { returnFit(); });
document.addEventListener('visibilitychange', function () { if (!document.hidden) returnFit(); });
window.addEventListener('load', function () { checkFitSoon(); repaintSoon(); });

/* ---------- 随包演示模板 ----------
   模板来自《管网影像备份-2026-11-10-部分.json》：2 张内置图纸、68 张现场照片、
   ruijin-2 的三点标定与坐标基准。仅在本机一张照片都没有、且从未载入过模板时
   自动写入；老用户覆盖安装后原有数据一条不动，也不会被灌入演示照片。 */
/* 内置模板改用 <script> 载入：file:// 下浏览器按 CORS 拦截 fetch，
   而 classic script 不受此限制，源码包解压后双击 index.html 也能自动带出演示数据。
   线上旧版只放 .json 时保留 fetch 兜底，避免发布顺序造成空窗。 */
function loadDemoData() {
  function take() {
    var d = window.PIPE_DEMO_TEMPLATE || null;
    try { delete window.PIPE_DEMO_TEMPLATE; } catch (e) { window.PIPE_DEMO_TEMPLATE = null; }
    return d;
  }
  /* 方式二：<script> 载入。file:// 下 fetch 被 CORS 拦截，classic script 不受此限制；
     只在必要时使用，避免让手机端 V8 解析 39 MB 的对象字面量。 */
  function viaScript() {
    if (window.PIPE_DEMO_TEMPLATE) return Promise.resolve(take());
    return new Promise(function (res) {
      var done = false, s = document.createElement('script');
      var finish = function (v) {
        if (done) return; done = true;
        try { if (s.parentNode) s.parentNode.removeChild(s); } catch (e) { }
        res(v);
      };
      s.src = DEMO_URL;
      s.onload = function () { finish(take()); };
      s.onerror = function () { finish(null); };
      try { document.head.appendChild(s); } catch (e) { finish(null); return; }
      setTimeout(function () { finish(null); }, 60000);
    });
  }
  function fromText(raw) {
    if (!raw) return null;
    if (raw.slice(0, DEMO_JS_PREFIX.length) === DEMO_JS_PREFIX) {
      raw = raw.slice(DEMO_JS_PREFIX.length).replace(/;\s*$/, '');
    }
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  /* 方式一（优先）：读文本后 JSON.parse，内存占用与旧版一致，线上与 APK WebView 走这里 */
  if (location.protocol === 'file:') return viaScript();
  return fetch(DEMO_URL, { cache: 'force-cache' })
    .then(function (r) { return r.ok ? r.text() : null; })
    .then(fromText)
    .catch(function () { return null; })
    .then(function (d) {
      if (d) return d;
      /* 兼容线上旧版只发布 .json 的过渡期 */
      return fetch(DEMO_JSON_URL, { cache: 'force-cache' })
        .then(function (r) { return r.ok ? r.text() : null; })
        .then(fromText)
        .catch(function () { return null; });
    })
    .then(function (d) { return d || viaScript(); });
}
async function installDemoTemplate(force) {
  if (!force) {
    try { if (localStorage.getItem(LS_DEMO)) return false; } catch (e) { }
    if (S.photos && S.photos.length) return false;
  }
  var d;
  try { d = await loadDemoData(); } catch (e) { return false; }
  if (!d || !Array.isArray(d.photos) || !d.photos.length) return false;
  try {
    toast('正在载入演示数据…', 10000);
    var cal = d.calibAll || {};
    Object.keys(cal).forEach(function (id) {
      if (!S.calibAll[id] || !S.calibAll[id].length) S.calibAll[id] = cal[id];
    });
    saveCalibAll();
    if (d.datum && !localStorage.getItem(LS_DATUM)) {
      S.datum = d.datum;
      try { localStorage.setItem(LS_DATUM, d.datum); } catch (e) { }
    }
    var added = [];
    for (var i = 0; i < d.photos.length; i++) {
      var p = Object.assign({}, d.photos[i]);
      if (!p.id) continue;
      if (typeof p.full === 'string' && p.full.indexOf('data:') === 0) p.full = await d2b(p.full);
      if (typeof p.thumb === 'string' && p.thumb.indexOf('data:') === 0) p.thumb = await d2b(p.thumb);
      await putRec('photos', p);
      added.push(p);
    }
    /* 不回读整个照片库：37 MB 会撞上本地数据库读取的 4 秒上限而返回空，
       直接把刚写入的对象并入内存状态，界面立刻可见 */
    var idx = {}; S.photos.forEach(function (x, i) { idx[x.id] = i; });
    added.forEach(function (p) {
      if (idx[p.id] != null) S.photos[idx[p.id]] = p;
      else { idx[p.id] = S.photos.length; S.photos.push(p); }
    });
    /* 模板只含 2 张图纸，多余的内置演示图记入隐藏名单 */
    var keep = {}; (d.drawings || []).forEach(function (x) { if (x && x.id) keep[x.id] = 1; });
    var hid = hiddenBuiltins();
    Object.keys(BUILTIN).forEach(function (id) {
      if (!keep[id] && hid.indexOf(id) < 0) hid.push(id);
    });
    hid = hid.filter(function (id) { return !keep[id]; });
    saveHiddenBuiltins(hid);
    try {
      localStorage.setItem(LS_DEMO, '1');
      localStorage.setItem(LS_DRAW, keep['ruijin-2'] ? 'ruijin-2' : ((d.drawings || [])[0] || {}).id || 'ruijin-1');
    } catch (e) { }
    if (force) {
      await loadDrawingLib();
      await loadDrawing(false);
      renderAll();
      toast('演示模板已恢复：' + S.photos.length + ' 张照片 / ' + S.drawings.length + ' 张图纸', 4200);
    }
    return true;
  } catch (e) {
    try { toast('演示数据载入失败，可在「工程图纸」里手动恢复', 5000); } catch (x) { }
    return false;
  }
}


/* ---------- 随包用户数据：解压 zip 后自动导入自己的图纸和照片 ----------
   与演示模板同样用「file:// 注入 <script> / 其它环境 fetch 文本」两条路，
   避免 file:// 的 CORS 限制。导入一律「只增不删」，并记住已见过的 id：
   本机删掉的记录重启后不会被随包数据重新塞回来。 */
function userSig(d) {
  var p = (d.photos || []).length, w = (d.drawings || []).length;
  return String(p) + '/' + String(w) + '/' + String(d.exportedAt || '') + '/' +
         String(((d.photos || [])[0] || {}).id || '') + '/' + String(((d.photos || []).slice(-1)[0] || {}).id || '');
}
function userFromText(raw) {
  if (!raw) return null;
  if (raw.slice(0, USER_JS_PREFIX.length) === USER_JS_PREFIX) {
    raw = raw.slice(USER_JS_PREFIX.length).replace(/;\s*$/, '');
  } else return null;
  try { return JSON.parse(raw); } catch (e) { return null; }
}
function loadUserData() {
  function viaScript() {
    return new Promise(function (finish) {
      try { delete window.PIPE_USER_DATA; } catch (e) { }
      var sc = document.createElement('script');
      sc.src = USER_DATA_URL;
      sc.onload = function () { finish(window.PIPE_USER_DATA || null); };
      sc.onerror = function () { finish(null); };
      try { document.head.appendChild(sc); } catch (e) { finish(null); return; }
      setTimeout(function () { finish(null); }, 15000);
    });
  }
  if (location.protocol === 'file:') return viaScript();
  return fetch(USER_DATA_URL, { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.text() : null; })
    .then(userFromText)
    .catch(function () { return null; });
}
async function installUserData() {
  var d;
  try { d = await loadUserData(); } catch (e) { return false; }
  if (!d || (!Array.isArray(d.photos) && !Array.isArray(d.drawings))) return false;
  var sig = userSig(d), st = {};
  try { st = JSON.parse(localStorage.getItem(LS_USER) || '{}') || {}; } catch (e) { st = {}; }
  if (st.sig === sig) return false;  /* 这份随包数据已导入过，不再重复、也不复活已删记录 */
  var seenP = {}, seenD = {};
  (st.p || []).forEach(function (id) { seenP[id] = 1; });
  (st.d || []).forEach(function (id) { seenD[id] = 1; });
  var allP = [], allD = [], nP = 0, nD = 0;
  try {
    /* 内置演示图纸的改名也随包带走，但只在本机没改过名时套用 */
    var dn = d.drawNames || {};
    Object.keys(dn).forEach(function (id) {
      var ex = findDrawing(id);
      if (ex && !ex.renamed) { ex.name = dn[id]; ex.renamed = true; }
      else if (!ex) S.drawings.push({ id: id, name: dn[id], builtin: !!BUILTIN[id], w: 0, h: 0, createdAt: 0, renamed: true });
    });
    /* 控制点 / 基准：本机没有才补，绝不覆盖现场参数 */
    var cal = d.calibAll || {};
    Object.keys(cal).forEach(function (id) {
      if ((!S.calibAll[id] || !S.calibAll[id].length) && !seenD[id]) S.calibAll[id] = cal[id];
    });
    saveCalibAll();
    try {
      if (!localStorage.getItem(LS_DATUM) && d.datum) {
        S.datum = d.datum; localStorage.setItem(LS_DATUM, S.datum);
      }
    } catch (e) { }

    if (Array.isArray(d.drawings)) {
      for (var k = 0; k < d.drawings.length; k++) {
        var it = d.drawings[k]; if (!it || !it.id) continue;
        allD.push(it.id);
        if (seenD[it.id]) continue;
        if (!findDrawing(it.id)) {
          S.drawings.push({ id: it.id, name: it.name || '图纸', w: it.w || 0, h: it.h || 0,
                            builtin: !!it.builtin, createdAt: it.createdAt || 0, renamed: !!it.renamed });
          if (BUILTIN[it.id]) unhideBuiltin(it.id);
          nD++;
        }
        if (it.data) {
          await putRec('kv', { k: drawingBlobKey(it.id), blob: await d2b(it.data),
                               name: it.name, w: it.w, h: it.h });
        }
      }
      await saveDrawingLib();
    }
    if (Array.isArray(d.photos)) {
      var idx = {};
      S.photos.forEach(function (x) { idx[x.id] = 1; });
      for (var i = 0; i < d.photos.length; i++) {
        var src = d.photos[i]; if (!src || !src.id) continue;
        allP.push(src.id);
        if (seenP[src.id] || idx[src.id]) continue;
        var q = Object.assign({}, src);
        if (typeof q.full === 'string' && q.full.indexOf('data:') === 0) q.full = await d2b(q.full);
        if (typeof q.thumb === 'string' && q.thumb.indexOf('data:') === 0) q.thumb = await d2b(q.thumb);
        await putRec('photos', q);
        S.photos.push(q); idx[q.id] = 1; nP++;
      }
    }
    var unionP = {}, unionD = {};
    (st.p || []).forEach(function (id) { unionP[id] = 1; });
    (st.d || []).forEach(function (id) { unionD[id] = 1; });
    allP.forEach(function (id) { unionP[id] = 1; });
    allD.forEach(function (id) { unionD[id] = 1; });
    try {
      localStorage.setItem(LS_USER, JSON.stringify({ sig: sig, p: Object.keys(unionP), d: Object.keys(unionD) }));
    } catch (e) { }
    if (nP || nD) toast('已自动载入随包数据：' + nP + ' 张照片 / ' + nD + ' 张图纸', 5000);
    return nP + nD;
  } catch (e) { return false; }
}
window.PIPE_USER = { install: installUserData, load: loadUserData, stateKey: LS_USER };

/* ---------- 启动 ---------- */
async function init() {
  HIST.silent = true;
  db = await openDB();
  loadCalibAll();
  S.photos = (await allRec('photos')) || [];
  await installDemoTemplate(false);
  await installUserData();
  /* 本机没有任何数据时给出可见指引：导入备份或先上传图纸 */
  if (!S.photos.length) {
    setTimeout(function () {
      toast('本机暂无照片：点「更多 → 导入备份」恢复记录，或先上传图纸再拍照', 8000);
    }, 1500);
  }
  await loadDrawingLib();
  await loadDrawing(false);
  startWatch();
  setTimeout(function () {
    if (!S.T && !S.photos.length) toast('先点「标定」建立图纸与经纬度对应，再拍照');
  }, 1200);
  /* 启动过程不算历史：以加载完成的界面为基线 */
  HIST.silent = false;
  HIST.last = histSnap(); HIST.lastSig = histSig(HIST.last);
  HIST.fullById = {};
  S.photos.forEach(function (p) { HIST.fullById[p.id] = p; });
  histButtons();
  /* 静默清理，不弹任何提示 */
  purgeOldCaches();
}
if ($('#btnUndo')) $('#btnUndo').onclick = function () { histDo('undo'); };
if ($('#btnRedo')) $('#btnRedo').onclick = function () { histDo('redo'); };
document.addEventListener('keydown', function (e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  var t = e.target, tag = t && t.tagName ? t.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || (t && t.isContentEditable)) return;
  var k = (e.key || '').toLowerCase();
  if (k === 'z') { e.preventDefault(); histDo(e.shiftKey ? 'redo' : 'undo'); }
  else if (k === 'y') { e.preventDefault(); histDo('redo'); }
});
init();
/* ---------- 我的位置：实时蓝点 / 方向 / 精度圈 / 拖动校准 ---------- */
/* ---------- 自动切图：我的位置落在哪张图纸，就自动切过去 ----------
   两张图幅重叠时按「离各自图幅中心的归一化距离」选最近的一张；离控制点
   范围太远（>600 m）不猜、不切。点「◎ 我的位置」直接切；GPS 走动导致的
   切图先问一句，并有节流与静默期，避免走路时反复打断。 */
var autoSw = { busy: false, lastAsk: 0, lastId: '', hits: 0, snoozeUntil: 0 };
function sheetCandidates(lng, lat) {
  var out = [];
  (S.drawings || []).forEach(function (d) {
    var cs = S.calibAll[d.id] || [];
    if (cs.length < 2) return;
    var T = solveT(cs); if (!T) return;
    var q = ll2px(lng, lat, T), w = d.w || 0, h = d.h || 0;
    if (!w || !h || !isFinite(q.x) || !isFinite(q.y)) return;
    if (q.x < -w * .02 || q.x > w * 1.02 || q.y < -h * .02 || q.y > h * 1.02) return;
    var gd = geoBoxDist(lng, lat, cs);
    if (gd > 600) return;
    var cx = w / 2, cy = h / 2;
    out.push({ id: d.id, name: d.name || sheetName(d.id), px: q.x, py: q.y,
               center: Math.hypot((q.x - cx) / cx, (q.y - cy) / cy), geoD: gd });
  });
  out.sort(function (a, b) {
    if (Math.abs(a.geoD - b.geoD) > 50) return a.geoD - b.geoD;
    return a.center - b.center;      /* 谁更靠近图纸中间就优先哪张图 */
  });
  return out;
}
function bestSheetForFix(fix) {
  if (!fix || !isFinite(fix.lat) || !isFinite(fix.lng)) return null;
  var w = toWGS(fix.lng, fix.lat, fix.datum || S.datum);
  var c = sheetCandidates(w[0], w[1]);
  return c.length ? c[0] : null;
}
function autoSwitchTarget(fix) {
  if (!S.showMe || !S.autoSwitch || !S.drawing) return null;
  var t = bestSheetForFix(fix);
  return (t && t.id !== S.drawing.id) ? t : null;   /* 纯决策，无副作用 */
}
async function autoSwitchByFix(fix, silent) {
  var t = autoSwitchTarget(fix);
  if (!t || autoSw.busy) return null;
  autoSw.busy = true;
  try {
    if (!silent) {
      var now = Date.now();
      if (now < autoSw.snoozeUntil || now - autoSw.lastAsk < 12000) return null;
      autoSw.lastAsk = now;
      if (!confirm('当前位置更靠近「' + t.name + '」，是否切到这张图纸？')) {
        autoSw.snoozeUntil = now + 60000; return null;
      }
    }
    await switchDrawing(t.id, true);
    toast('已按当前位置切到「' + t.name + '」');
    renderMyLoc();
    return t.id;
  } finally { autoSw.busy = false; }
}
/* GPS 持续更新时：连续两帧都指向同一张别的图纸才提示，防止边界抖动 */
function watchAutoSwitch(fix) {
  if (!S.showMe || !S.autoSwitch) return;
  var t = bestSheetForFix(fix);
  if (!t || !S.drawing || t.id === S.drawing.id) { autoSw.hits = 0; autoSw.lastId = ''; return; }
  if (autoSw.lastId === t.id) autoSw.hits++; else { autoSw.lastId = t.id; autoSw.hits = 1; }
  if (autoSw.hits < 2) return;
  autoSw.hits = 0;
  autoSwitchByFix(fix, false);
}

var myDrag = null;
function addDragCalib(px, py) {
  if (!S.T || !S.lastFix) return null;
  var w = toWGS(S.lastFix.lng, S.lastFix.lat, S.lastFix.datum || S.datum);
  S.calib.push({ px: px, py: py, lng: w[0], lat: w[1], rawLng: w[0], rawLat: w[1],
                 datum: 'WGS84', note: '现场拖拽校准 ' + ftime(Date.now()) });
  saveCalib(); commitHistory(); S.T = solveT(S.calib); renderAll();
  return { n: S.calib.length, rms: S.T ? S.T.rms : null };
}
function renderMyLoc() {
  var el = $('#myLoc'); if (!el || myDrag) return;
  var f = S.lastFix;
  if (!S.showMe || !S.T || !f || !S.drawing) { el.innerHTML = ''; el.classList.add('hidden'); return; }
  var w = toWGS(f.lng, f.lat, f.datum || S.datum);
  var q = ll2px(w[0], w[1], S.T);
  if (!isFinite(q.x) || !isFinite(q.y)) { el.innerHTML = ''; return; }
  var acc = Math.max(1, Math.min(f.acc || 0, 200));
  var r = Math.max(3, Math.min(400, acc * S.T.ppm));
  var hdg = isFinite(f.heading) ? f.heading : null;
  if (hdg == null && S.prevMe && Date.now() - S.prevMe.at < 15000) {
    var dx = (f.lng - S.prevMe.lng) * 111320 * Math.cos(f.lat * PI / 180), dy = (f.lat - S.prevMe.lat) * 110540;
    if (Math.hypot(dx, dy) > 2) hdg = (Math.atan2(dx, dy) * 180 / PI + 360) % 360;
  }
  var north = ll2px(w[0], w[1] + 0.0001, S.T);
  var base = Math.atan2(north.x - q.x, q.y - north.y) * 180 / PI;
  var deg = hdg == null ? null : base + hdg;
  var inv = 1 / S.scale;
  el.classList.remove('hidden');
  el.innerHTML =
    '<div class="myloc-acc' + (acc > LOC_WARN ? ' warn' : '') + '" style="left:' + q.x + 'px;top:' + q.y + 'px;width:' + (2 * r) + 'px;height:' + (2 * r) + 'px"></div>' +
    '<div class="myloc" style="left:' + q.x + 'px;top:' + q.y + 'px;transform:translate(-50%,-50%) scale(' + inv + ')" title="拖动到实际位置可校准">' +
      (deg == null ? '' : '<div class="myloc-dir" style="transform:rotate(' + deg.toFixed(1) + 'deg)"></div>') +
      '<div class="myloc-dot"></div></div>' +
    '<div class="myloc-tag" style="left:' + q.x + 'px;top:' + q.y + 'px;transform:translate(-50%,-50%) scale(' + inv + ')">我在这里 · ±' + Math.round(acc) + ' m' +
      (hdg == null ? '' : ' · ' + Math.round(hdg) + '°') + ' · 拖动可校准</div>';
}
function bindMyLoc() {
  var el = $('#myLoc'); if (!el) return;
  el.addEventListener('pointerdown', function (e) {
    var dot = e.target.closest('.myloc');
    if (!dot || !S.T || !S.lastFix) return;
    e.preventDefault(); e.stopPropagation();
    myDrag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, px: 0, py: 0, moved: false };
    try { dot.setPointerCapture(e.pointerId); } catch (x) { }
    dot.classList.add('dragging');
  });
  el.addEventListener('pointermove', function (e) {
    if (!myDrag || e.pointerId !== myDrag.id) return;
    e.preventDefault(); e.stopPropagation();
    var q = screenToImg(e);
    myDrag.px = q.x; myDrag.py = q.y;
    if (Math.hypot(e.clientX - myDrag.x0, e.clientY - myDrag.y0) > 6) myDrag.moved = true;
    var dot = el.querySelector('.myloc');
    if (dot) { dot.style.left = q.x + 'px'; dot.style.top = q.y + 'px'; }
  });
  function end(e) {
    if (!myDrag || e.pointerId !== myDrag.id) return;
    e.preventDefault(); e.stopPropagation();
    var d = myDrag; myDrag = null;
    var dot = el.querySelector('.myloc'); if (dot) dot.classList.remove('dragging');
    if (!d.moved) { renderMyLoc(); return; }
    var w = toWGS(S.lastFix.lng, S.lastFix.lat, S.lastFix.datum || S.datum);
    openSheet('<h3>用当前位置校准图纸</h3>' +
      '<div class="note-box">你已把「我的位置」拖到图上正确位置。加入后会新增 1 个控制点并重新计算标定，之后新拍的照片会更贴合图纸；<b>已落图照片保持原位</b>，不满意可点顶部 ↶ 撤销。</div>' +
      '<div class="kv"><span>手机 GPS</span><span>' + w[1].toFixed(6) + ', ' + w[0].toFixed(6) + ' ±' + Math.round(S.lastFix.acc || 0) + ' m</span></div>' +
      '<div class="kv"><span>图上像素</span><span>' + Math.round(d.px) + ', ' + Math.round(d.py) + '</span></div>' +
      '<div class="kv"><span>控制点</span><span>' + S.calib.length + ' → ' + (S.calib.length + 1) + '</span></div>' +
      '<button class="btn primary" id="dragOk">加入控制点并重算标定</button>' +
      '<button class="btn" id="dragCancel">取消</button>', function (root) {
        root.querySelector('#dragCancel').onclick = function () { closeSheet(); renderMyLoc(); };
        root.querySelector('#dragOk').onclick = function () {
          var r = addDragCalib(d.px, d.py); closeSheet(); renderMyLoc();
          toast('已加入控制点：' + r.n + ' 点 · 残差 ' + (r.rms == null ? '—' : r.rms.toFixed(1)) + ' m');
        };
      });
  }
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
  var btn = $('#btnLoc');
  if (btn) {
    btn.classList.toggle('on', !!S.showMe);
    btn.onclick = async function () {
      S.showMe = !S.showMe;
      try { localStorage.setItem(LS_SHOWME, S.showMe ? '1' : '0'); } catch (e) { }
      btn.classList.toggle('on', S.showMe);
      if (S.showMe && !S.T) toast('先点「标定」建立图纸与经纬度对应，才能显示我的位置');
      renderMyLoc();
      toast(S.showMe ? '已开启「我的位置」：蓝点为实时定位，方向箭头为手机朝向，可拖动校准' : '已关闭「我的位置」');
      /* 点开即按当前定位自动切到所在图纸，不弹确认 */
      if (S.showMe) {
        var f = S.lastFix || await locate(6000);
        if (f) await autoSwitchByFix(f, true);
      }
    };
  }
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindMyLoc);
else bindMyLoc();
/* 调试 / 回归接口：纯函数与只读状态，不改动业务数据 */
window.PIPE_LOC = {
  aggregateFix: aggregateFix, solveT: solveT, calibQuality: calibQuality,
  ll2px: ll2px, px2ll: px2ll, renderMyLoc: renderMyLoc, addDragCalib: addDragCalib,
  renderAll: renderAll, drawingForFix: drawingForFix,
  sheetCandidates: sheetCandidates, bestSheetForFix: bestSheetForFix,
  autoSwitchTarget: autoSwitchTarget, autoSwitchByFix: autoSwitchByFix,
  watchAutoSwitch: watchAutoSwitch, get S() { return S; },
  get state() {
    return { affine: S.affine, showMe: S.showMe, autoSwitch: S.autoSwitch, calibN: S.calib.length,
             rms: S.T ? S.T.rms : null, quality: calibQuality(S.T).level,
             fix: S.lastFix, T: S.T ? { affine: S.T.affine, ppm: S.T.ppm, rot: S.T.rot, rms: S.T.rms, stretch: S.T.stretch } : null };
  }
};

})();
