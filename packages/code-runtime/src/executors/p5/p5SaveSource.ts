/**
 * p5.js の canvas を PNG にして親へ渡す部分 (#1297 / ADR-0706)。runner のスクリプト (`p5RunnerDocument.ts`) の文字列に
 * そのまま埋め込む。
 *
 * sandbox に `allow-downloads` は無く、iframe の中からは保存できない。親の「画像を保存」の要求に、バイト列で答える (確かめて
 * 保存するのは親。`../sandbox/savedImage.ts`)。`save()` と `saveCanvas()` は、そのボタンを使う案内を 1 回の実行につき 1 回だけ
 * 親に頼む (文は親が利用者の言語で出す)。スケッチは続ける。
 *
 * 埋め込む側は `g`・`host`・`runId`・`finished`・`send`・`flush` を同じ関数の中に置く。ここが定義するもの: `saveImage(saveId)`・
 * `installSaveNotice(P5)`。テンプレートリテラル・`${`・`\` は中で使わない。
 */
export const P5_SAVE_SOURCE = `
  // コードが書き換えられないうちに取っておく
  var toBlob = g.HTMLCanvasElement.prototype.toBlob;
  var readBlob = Blob.prototype.arrayBuffer;

  // 作品の canvas。global mode は p5 の持つもの、無ければ instance mode が置いた最初のもの (createGraphics の canvas は、
  // p5Canvas の class を持たない)。寸法は canvas の実際の画素 (画素密度が 2 なら、縦横とも createCanvas の 2 倍)
  function sketchCanvas() {
    var canvas = g.p5 && g.p5.instance && g.p5.instance.canvas;
    return canvas && canvas.isConnected ? canvas : document.querySelector('canvas.p5Canvas');
  }

  // ここから例外を漏らさない (未捕捉の例外は、スケッチの失敗として run を終わらせる)
  function saveImage(saveId) {
    function failed(reason) {
      if (!finished) send({ type: 'image-failed', saveId: saveId, reason: reason });
    }
    try {
      var canvas = sketchCanvas();
      if (!canvas) return failed('no-canvas');
      var width = canvas.width;
      var height = canvas.height;
      toBlob.call(
        canvas,
        function (blob) {
          // 大きすぎる・一辺が 0 の canvas では null になる
          if (!blob) return failed('failed');
          readBlob.call(blob).then(
            function (bytes) {
              if (finished) return;
              var message = { type: 'image', runId: runId, saveId: saveId, width: width, height: height, bytes: bytes };
              host.postMessage(message, '*', [bytes]);
            },
            function () {
              failed('failed');
            }
          );
        },
        'image/png'
      );
    } catch (e) {
      failed('failed');
    }
  }

  function installSaveNotice(P5) {
    var noticed = false;
    P5.prototype.save = P5.prototype.saveCanvas = function () {
      if (noticed || finished) return;
      noticed = true;
      flush(); // 案内を、先に出した出力の後ろに置く
      send({ type: 'notice', notice: 'save-unsupported' });
    };
  }
`;
