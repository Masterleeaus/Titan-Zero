import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { qrMatrix, qrSvg } from "../../client/src/lib/qr-code.ts";

// The fixed vector below was decoded back to the exact link with OpenCV's QR decoders while this encoder was
// written (#1115); it locks the output so a later change can't silently break scanning.
const link = "https://titanzero.pro/invoice-view/11111111-1111-4111-8111-111111111111/" + "Ab_-".repeat(10) + "xyz";
const hash = m => createHash("sha256").update(m.map(r => r.map(v => (v ? 1 : 0)).join("")).join("\n")).digest("hex");

test("a customer invoice link encodes to the verified version 7 code", () => {
  const m = qrMatrix(link);
  assert.equal(m.length, 45);
  assert.equal(hash(m), "d6b19541b65d3d4c80033b13acc784e630359d32ff7e90eb3e997aad5317a448");
});

test("version follows length and refuses text that won't fit", () => {
  assert.equal(qrMatrix("HELLO").length, 21);
  assert.equal(qrMatrix("x".repeat(213)).length, 57);
  assert.throws(() => qrMatrix("x".repeat(214)), /too long/);
});

test("finder patterns, dark module and level-M format bits are in place", () => {
  for (const text of ["HELLO", link, "y".repeat(180)]) {
    const m = qrMatrix(text), n = m.length;
    for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) {
      for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++)
        assert.equal(m[cy + dy][cx + dx], Math.max(Math.abs(dx), Math.abs(dy)) !== 2, "finder module");
    }
    assert.equal(m[n - 8][8], true, "dark module");
    let bits = 0;
    const read = [];
    for (let i = 0; i <= 5; i++) read.push(m[i][8]);
    read.push(m[7][8], m[8][8], m[8][7]);
    for (let i = 9; i < 15; i++) read.push(m[8][14 - i]);
    read.forEach((v, i) => { if (v) bits |= 1 << i; });
    const raw = bits ^ 0x5412, data = raw >>> 10;
    assert.equal(data >>> 3, 0, "error correction level M");
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    assert.equal(raw & 0x3ff, rem & 0x3ff, "format BCH code");
  }
});

test("the SVG is self-contained and the encoder never calls out", () => {
  const svg = qrSvg(link);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 53 53"/);
  assert.match(svg, /<rect width="53" height="53" fill="#fff"\/>/);
  assert.doesNotMatch(svg.replace('xmlns="http://www.w3.org/2000/svg"', ""), /https?:|href|<script/i);
  const source = readFileSync(new URL("../../client/src/lib/qr-code.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|import\(|sendBeacon/);
});
