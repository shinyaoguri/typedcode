/**
 * p5.js の `loadImage` と `loadJSON` を、入力ファイル (素材) の名前で引けるようにする部分 (#1296 / ADR-0706)。
 * runner のスクリプト (`p5RunnerDocument.ts`) の文字列にそのまま埋め込む。
 *
 * p5 のファイルは変えず、読み込んだ後・学習者のコードを読む前に、2 つの関数だけを差し替える。素材は iframe の中で作った
 * Blob URL として元の関数に渡すので、`preload()` の待ち合わせ・戻り値・コールバックは p5 のまま (親で作った Blob URL は
 * opaque origin から読めない)。`blob:` の URL は元の関数へそのまま渡し、それ以外の名前 (外の URL も) は素材だけから探す。
 *
 * 読めなかったときは、p5 の代わりにここが名前と理由を出す (圧縮版の p5 は、preload で固まって何も言わない):
 * - 失敗のコールバックが無ければ、捕まえていない例外と同じ形で (名前と理由と、呼んだ行を) 出し、`failure` で終える。例外を
 *   投げるだけでは足りない: runner と p5 のスクリプトは opaque origin から見ると別の配信元なので、そこで投げた例外は、
 *   ブラウザが中身を伏せるか (`Script error.`)、Promise の拒否なら何も知らせない
 * - あれば、stderr に出してからコールバックを呼び、スケッチを続ける
 *
 * 埋め込む側は `g`・`createUrl`・`stringify`・`emit`・`reportUncaught` を同じ関数の中に置く。ここが定義するもの: `isAssetList(files)`・
 * `useAssets(files)`・`installAssetLoaders(P5)`。テンプレートリテラルと `${` は中で使わない (String.raw の都合)。
 */
export const P5_ASSETS_SOURCE = String.raw`
  var MISSING = 'there is no input file with this name';
  // プロトタイプを持たせない ('constructor' のような名前を、素材があると誤らない)
  var assets = Object.create(null);

  function isAssetList(files) {
    return (
      Array.isArray(files) &&
      files.every(function (file) {
        return file && typeof file.path === 'string' && ArrayBuffer.isView(file.bytes);
      })
    );
  }

  function useAssets(files) {
    files.forEach(function (file) {
      assets[file.path] = { bytes: file.bytes, url: null };
    });
  }

  function findAsset(path) {
    return assets[String(path).normalize('NFC').replace(/^(\.\/)+/, '')];
  }

  // draw() の中で呼ばれ続けても写しが増えないよう、URL は素材ごとに 1 つだけ作る
  function assetUrl(asset, type) {
    if (asset.url === null) asset.url = createUrl(new Blob([asset.bytes], { type: type }));
    return asset.url;
  }

  // 例外は呼ばれた時点で作る (スタックに、呼んだコードの行が残る)
  function assetFailure(path, onFailure) {
    var error = new Error();
    var name = String(path);
    if (name.length > 100) name = name.slice(0, 100) + '...';
    return function (reason) {
      error.message = 'Cannot load ' + stringify(name) + ': ' + reason;
      if (typeof onFailure !== 'function') {
        reportUncaught(error);
        throw error; // setup() を始めさせない
      }
      emit('stderr', error.name + ': ' + error.message + '\n');
      onFailure(error);
    };
  }

  // 元の関数を呼ばずに失敗させる。preload() の途中で setup() を始めさせないよう、いまの呼び出しが終わってから知らせる
  function failLater(sketch, fail, reason) {
    Promise.resolve().then(function () {
      fail(reason);
      sketch._decrementPreload();
    });
  }

  function jsonProblem(bytes) {
    try {
      JSON.parse(new TextDecoder().decode(bytes));
      return null;
    } catch (e) {
      return 'it is not valid JSON (' + e.message + ')';
    }
  }

  function isGif(bytes) {
    return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
  }

  // p5 は GIF を fetch して自分で展開し (アニメーションのため)、壊れていると名前の無い例外にする。p5 が fetch を呼ぶ間だけ
  // 差し替えて、展開の失敗を onBroken で受ける
  function withGifResponse(bytes, onBroken, load) {
    var response = {
      headers: {
        get: function () {
          return 'image/gif';
        },
      },
      arrayBuffer: function () {
        return {
          then: function (decode) {
            Promise.resolve(bytes).then(decode).catch(onBroken);
          },
        };
      },
    };
    var fetch = g.fetch;
    g.fetch = function () {
      return Promise.resolve(response);
    };
    try {
      return load();
    } finally {
      g.fetch = fetch;
    }
  }

  function installAssetLoaders(P5) {
    var loadImage = P5.prototype.loadImage;
    var loadJSON = P5.prototype.loadJSON;
    var isBlobUrl = function (path) {
      return /^blob:/.test(path);
    };

    P5.prototype.loadImage = function (path, onSuccess, onFailure) {
      if (isBlobUrl(path)) return loadImage.apply(this, arguments);
      var sketch = this;
      var asset = findAsset(path);
      var fail = assetFailure(path, onFailure);
      if (!asset) {
        failLater(sketch, fail, MISSING);
        return new P5.Image(1, 1, sketch);
      }
      // GIF では p5 が、壊れたフレームごとに失敗を呼び、その後で成功も呼ぶ。知らせるのは先に決まった 1 回だけ
      var settled = false;
      var succeed = function (image) {
        if (settled) return;
        settled = true;
        if (typeof onSuccess === 'function') onSuccess(image);
      };
      var broken = function () {
        if (settled) return;
        settled = true;
        fail('it is not an image that can be decoded');
      };
      var load = function () {
        // SVG だけは種類が要る (ほかの形式はブラウザが中身で見分ける)
        var type = /\.svg$/i.test(path) ? 'image/svg+xml' : 'application/octet-stream';
        return loadImage.call(sketch, assetUrl(asset, type), succeed, broken);
      };
      if (!isGif(asset.bytes)) return load();
      return withGifResponse(
        asset.bytes,
        function (error) {
          // 成功を知らせた後の例外は、コードのコールバックの中のもの (素材のせいにしない)
          if (settled) return reportUncaught(error);
          broken();
          sketch._decrementPreload();
        },
        load
      );
    };

    P5.prototype.loadJSON = function (path) {
      if (isBlobUrl(path)) return loadJSON.apply(this, arguments);
      var args = Array.prototype.slice.call(arguments);
      // p5 と同じく、1 つめの関数が成功、2 つめが失敗
      var callbacks = args.filter(function (arg) {
        return typeof arg === 'function';
      });
      var fail = assetFailure(path, callbacks[1]);
      var asset = findAsset(path);
      var problem = asset ? jsonProblem(asset.bytes) : MISSING;
      if (problem !== null) {
        failLater(this, fail, problem);
        return {};
      }
      args[0] = assetUrl(asset, 'application/json');
      return loadJSON.apply(this, args);
    };
  }
`;
