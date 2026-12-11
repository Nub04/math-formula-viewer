// Math Formula Viewer - Rust fixture.
// Hover any line, or turn on `mathViewer.inlinePreview` to see them all at once.

fn main() {
    let (x, y, r) = (1.0_f64, 2.0_f64, 5.0_f64);
    let (total, count) = (7.0_f64, 3.0_f64);

    // Method position: the receiver becomes argument one.
    let d = (x * x + y * y).sqrt();
    let h = x.hypot(y);
    let p = x.powi(2);
    let f = x.mul_add(y, r);

    // Free-function spelling resolves to the same entries.
    let s = f64::sqrt(r);

    // `as` casts are parsed and then dropped from the rendered formula.
    let mean = total as f64 / count as f64;

    // Associated constants.
    let area = std::f64::consts::PI * r.powi(2);

    println!("{d} {h} {p} {f} {s} {mean} {area}");
}
