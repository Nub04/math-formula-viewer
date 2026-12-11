// Math Formula Viewer test file
// Open this file in the WSL window and hover the expression below
// or enable inline previews (`mathViewer.inlinePreview = true`).

#include <cmath>
#include <iostream>

int main() {
    double a = 2.0;
    double b = 3.0;
    double x = 1.0;
    double r = 5.0;

    // Put the cursor on the next line or hover it to see the rendered formula
    double y = a * b + sin(x) / pow(r, 2);

    // Also try hovering the expression inside this comment:
    // a * b + sin(x) / pow(r, 2)

    std::cout << "y = " << y << std::endl;
    return 0;
}
