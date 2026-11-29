// Защита от отпечатков в режимах BySS. Перед этим скриптом браузер ставит
// var __BS = <seed сессии>; var __BS_DESKTOP = true|false (включена ли «Версия для ПК»).
// Шум детерминирован в пределах сессии (повторные проверки совпадают) и меняется при новой сессии.
// Все патчи собраны в protect(win): им защищается и само окно, и окна новых <iframe> (в т. ч. about:blank).
(function () {
  try {
    if (window.__byssPriv) return;
    Object.defineProperty(window, '__byssPriv', { value: 1 });
    var seed = (typeof __BS === 'number' ? __BS : 1) >>> 0;
    var desktop = typeof __BS_DESKTOP !== 'undefined' && __BS_DESKTOP === true;

    function rnd(n) { // псевдослучайное 0..1 от seed и n
      var x = (seed ^ Math.imul(n | 0, 2654435761)) >>> 0;
      x ^= x >>> 15; x = Math.imul(x, 2246822519) >>> 0; x ^= x >>> 13; x = Math.imul(x, 3266489917) >>> 0; x ^= x >>> 16;
      return (x >>> 0) / 4294967296;
    }

    // Маскировка: обёртка -> оригинал в WeakMap. Function.prototype.toString подменяется один раз
    // в каждом окне; на сами обёртки не добавляется ни одного свойства.
    var masks = new WeakMap();
    function hide(fn, real) { try { masks.set(fn, real); } catch (e) {} return fn; }

    var done = new WeakSet(); // окна, которые уже защищены

    function protect(W) {
      if (!W || done.has(W)) return;
      try { done.add(W); } catch (e) { return; }
      var N = W.navigator;

      // ---- toString в этом окне
      try {
        var realToString = W.Function.prototype.toString;
        var fakeToString = {
          toString: function () {
            var target = masks.has(this) ? masks.get(this) : this;
            return realToString.call(target);
          }
        }.toString;
        masks.set(fakeToString, realToString);
        Object.defineProperty(W.Function.prototype, 'toString', { value: fakeToString, writable: true, configurable: true, enumerable: false });
      } catch (e) {}

      function wrap(proto, name, make) {
        try {
          if (!proto) return;
          var real = proto[name]; if (typeof real !== 'function') return;
          var impl = make(real);
          // метод-сокращение: как у нативных — правильное имя и нет свойства prototype
          var fn = ({ [name]() { return impl.apply(this, arguments); } })[name];
          try { Object.defineProperty(fn, 'length', { value: real.length }); } catch (e) {}
          var d = Object.getOwnPropertyDescriptor(proto, name) || { writable: true, configurable: true, enumerable: true };
          Object.defineProperty(proto, name, { value: hide(fn, real), writable: d.writable !== false, configurable: true, enumerable: !!d.enumerable });
        } catch (e) {}
      }

      // геттер свойства (navigator.connection и т. п.) с нативным видом
      function getter(proto, name, make) {
        try {
          if (!proto) return;
          var d = Object.getOwnPropertyDescriptor(proto, name);
          if (!d || typeof d.get !== 'function') return;
          var realGet = d.get, impl = make(realGet);
          var g = Object.getOwnPropertyDescriptor({ get [name]() { return impl.call(this); } }, name).get;
          Object.defineProperty(proto, name, { get: hide(g, realGet), set: d.set, configurable: true, enumerable: d.enumerable });
        } catch (e) {}
      }

      // ---- Canvas: ±1–2 к R/G и ±1 к B
      function noise(data, w) {
        for (var i = 0; i < data.length; i += 4) {
          var r = rnd(i + w);
          if (r < 0.1) {
            var d = r < 0.05 ? -1 : 1;
            data[i] = Math.max(0, Math.min(255, data[i] + d));
            data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + (r < 0.02 ? 2 * d : 0)));
            data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + (rnd(i + 3) < 0.5 ? -1 : 1)));
          }
        }
      }
      var C2D = W.CanvasRenderingContext2D, realGet = C2D && C2D.prototype.getImageData;
      function noisyCopy(canvas) {
        try {
          var w = canvas.width, h = canvas.height; if (!w || !h || w * h > 4e6) return null;
          var c = W.document.createElement('canvas'); c.width = w; c.height = h;
          var x = c.getContext('2d'); x.drawImage(canvas, 0, 0);
          var img = realGet.call(x, 0, 0, w, h); noise(img.data, w); x.putImageData(img, 0, 0); return c;
        } catch (e) { return null; }
      }
      if (C2D) wrap(C2D.prototype, 'getImageData', function (real) {
        return function () { var img = real.apply(this, arguments); try { noise(img.data, img.width); } catch (e) {} return img; };
      });
      if (W.HTMLCanvasElement) {
        wrap(W.HTMLCanvasElement.prototype, 'toDataURL', function (real) {
          return function () { var c = noisyCopy(this); return real.apply(c || this, arguments); };
        });
        wrap(W.HTMLCanvasElement.prototype, 'toBlob', function (real) {
          return function () { var c = noisyCopy(this); return real.apply(c || this, arguments); };
        });
      }

      // ---- WebGL / WebGL2: шум в readPixels, видеокарта под режим (телефон / ПК)
      [W.WebGLRenderingContext, W.WebGL2RenderingContext].forEach(function (G) {
        if (!G) return;
        wrap(G.prototype, 'getParameter', function (real) {
          return function (p) {
            if (p === 0x9245) return desktop ? 'Google Inc. (NVIDIA)' : 'Qualcomm'; // UNMASKED_VENDOR_WEBGL
            if (p === 0x9246) return desktop ? 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)' : 'Adreno (TM) 740'; // UNMASKED_RENDERER_WEBGL
            return real.apply(this, arguments);
          };
        });
        wrap(G.prototype, 'readPixels', function (real) {
          return function () {
            var r = real.apply(this, arguments);
            try { var px = arguments[6]; if (px && px.length) for (var i = 0; i < px.length; i += 97) if (rnd(i) < 0.5) px[i] = px[i] ^ 1; } catch (e) {}
            return r;
          };
        });
      });

      // ---- Audio: шум ~1e-7
      if (W.AudioBuffer) wrap(W.AudioBuffer.prototype, 'getChannelData', function (real) {
        var seen = new WeakSet();
        return function () {
          var d = real.apply(this, arguments);
          try { if (!seen.has(d)) { seen.add(d); for (var i = 0; i < d.length; i += 100) d[i] += (rnd(i) - 0.5) * 2e-7; } } catch (e) {}
          return d;
        };
      });
      if (W.AnalyserNode) wrap(W.AnalyserNode.prototype, 'getFloatFrequencyData', function (real) {
        return function (arr) { var r = real.apply(this, arguments); try { for (var i = 0; i < arr.length; i++) arr[i] += (rnd(i) - 0.5) * 2e-7; } catch (e) {} return r; };
      });

      // ---- Размеры элементов: субпиксельный сдвиг против хеша шрифтов
      var shift = (rnd(7) - 0.5) * 0.002;
      function moved(r) { try { return new W.DOMRect(r.x + shift, r.y + shift, r.width + shift, r.height + shift); } catch (e) { return r; } }
      if (W.Element) {
        wrap(W.Element.prototype, 'getBoundingClientRect', function (real) {
          return function () { return moved(real.apply(this, arguments)); };
        });
        wrap(W.Element.prototype, 'getClientRects', function (real) {
          return function () {
            var list = real.apply(this, arguments), out = [];
            for (var i = 0; i < list.length; i++) out.push(moved(list[i]));
            out.item = function (i) { return out[i] || null; };
            return out;
          };
        });
      }

      // ---- WebRTC: без утечки локального и настоящего IP
      ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate'].forEach(function (n) {
        try { Object.defineProperty(W, n, { value: undefined, configurable: false, writable: false }); } catch (e) {}
      });
      try {
        if (N.mediaDevices) {
          var md = Object.getPrototypeOf(N.mediaDevices);
          wrap(md, 'enumerateDevices', function () { return function () { return Promise.resolve([]); }; });
          wrap(md, 'getUserMedia', function () {
            return function () { return Promise.reject(new W.DOMException('Permission denied', 'NotAllowedError')); };
          });
        }
      } catch (e) {}

      var NavP = W.Navigator && W.Navigator.prototype;

      // ---- Батарея: всегда «на зарядке, 100%» (во всех режимах BySS)
      var battery = null;
      wrap(NavP, 'getBattery', function () {
        return function () {
          if (!battery) {
            battery = {
              charging: true, chargingTime: 0, dischargingTime: Infinity, level: 1,
              onchargingchange: null, onchargingtimechange: null, ondischargingtimechange: null, onlevelchange: null,
              addEventListener: function () {}, removeEventListener: function () {}, dispatchEvent: function () { return true; }
            };
          }
          return Promise.resolve(battery);
        };
      });

      // ---- Тип сети скрыт (как будто браузер его не сообщает)
      getter(NavP, 'connection', function () { return function () { return undefined; }; });

      // ---- Телефонный режим: userAgentData как у обычного Chrome с сокращённым User-Agent
      if (!desktop) {
        var fix = function (list) {
          var out = [];
          (list || []).forEach(function (b) {
            out.push({ brand: /Android WebView/i.test(b.brand) ? 'Google Chrome' : b.brand, version: b.version });
          });
          return out;
        };
        getter(NavP, 'userAgentData', function (realGet) {
          var cache = null;
          return function () {
            var real = realGet.call(this);
            if (!real) return real;
            if (cache) return cache;
            var brands = fix(real.brands);
            var data = {
              brands: brands, mobile: true, platform: 'Android',
              getHighEntropyValues: function (hints) {
                return real.getHighEntropyValues(hints || []).then(function (v) {
                  var o = {};
                  for (var k in v) o[k] = v[k];
                  o.brands = brands; o.mobile = true; o.platform = 'Android';
                  o.model = ''; o.platformVersion = '10.0.0';
                  if (o.fullVersionList) o.fullVersionList = fix(o.fullVersionList);
                  return o;
                });
              },
              toJSON: function () { return { brands: brands, mobile: true, platform: 'Android' }; }
            };
            try { Object.setPrototypeOf(data, Object.getPrototypeOf(real)); } catch (e) {}
            cache = data;
            return cache;
          };
        });
      }

      // ---- Новые <iframe> (в т. ч. пустые about:blank): защищаем их окно при первом обращении
      var IF = W.HTMLIFrameElement;
      if (IF) {
        getter(IF.prototype, 'contentWindow', function (realGet) {
          return function () { var w = realGet.call(this); try { if (w) protect(w); } catch (e) {} return w; };
        });
        getter(IF.prototype, 'contentDocument', function (realGet) {
          return function () {
            var d = realGet.call(this);
            try { if (d && d.defaultView) protect(d.defaultView); } catch (e) {}
            return d;
          };
        });
      }
    }

    protect(window);
  } catch (e) {}
})();
