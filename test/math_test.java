// Math Formula Viewer - Java fixture.
// Hover any line, or turn on `mathViewer.inlinePreview` to see them all at once.

public class math_test {
    public static void main(String[] args) {
        double a = 2.0, b = 3.0, x = 1.0, r = 5.0;

        double h = Math.sqrt(a * a + b * b);
        double p = Math.pow(r, 2);
        double q = Math.hypot(a, b);
        double t = Math.atan2(b, a);
        double area = Math.PI * Math.pow(r, 2);
        double m = Math.floorMod((int) a, (int) b);

        // ^ is bitwise XOR in Java, never a power - it renders as such.
        int bits = 12 ^ 10;

        System.out.println(h + p + q + t + area + m + bits);
    }
}
