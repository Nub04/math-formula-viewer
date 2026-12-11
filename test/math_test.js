// Math Formula Viewer - JavaScript fixture.
// Hover any line, or turn on `mathViewer.inlinePreview` to see them all at once.

const a = 2.0, b = 3.0, r = 5.0;

// ** is real exponentiation here, and right associative.
const area = Math.PI * r ** 2;
const tower = 2 ** 3 ** 2;

const h = Math.sqrt(a * a + b * b);
const q = Math.hypot(a, b);
const t = Math.atan2(b, a);
const c = Math.cbrt(r);

// ^ is still bitwise XOR, so it renders as XOR and not as a power.
const bits = 12 ^ 10;

console.log(area, tower, h, q, t, c, bits);
