// Math Formula Viewer - C# fixture.
// Hover any line, or turn on `mathViewer.inlinePreview` to see them all at once.

using System;

class MathTest
{
    static void Main()
    {
        double a = 2.0, b = 3.0, r = 5.0;

        // C# spells these in PascalCase; the dialect answers to either case.
        var h = Math.Sqrt(a * a + b * b);
        var p = Math.Pow(r, 2);
        var t = System.Math.Atan2(b, a);
        var l = Math.Log(r, 2);
        var f = MathF.Abs(a - b);
        var area = Math.PI * Math.Pow(r, 2);

        Console.WriteLine(h + p + t + l + f + area);
    }
}
