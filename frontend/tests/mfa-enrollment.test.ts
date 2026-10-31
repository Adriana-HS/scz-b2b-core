import { describe, expect, it } from "vitest";
import { totpQr } from "@/lib/mfa-enrollment";

describe("QR de alta TOTP devuelto por Auth", () => {
  const secret = "A".repeat(32);
  const prefix = "data:image/svg+xml;utf-8,";
  it("admite el tamaño real observado en GoTrue sin insertar SVG como HTML", () => {
    const svg =
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg">' +
      " ".repeat(410000) +
      "</svg>";
    const qr = totpQr(prefix + svg, secret);
    expect(qr).toBe(`data:image/svg+xml,${encodeURIComponent(svg)}`);
    expect(qr).not.toContain("<svg");
  });
  it("rechaza formatos inesperados, secretos malformados y respuestas excesivas", () => {
    for (const input of [
      "https://other.example.test/qr.svg",
      "data:text/html,<svg/>",
      prefix + "not-svg",
      prefix + "<svg>" + " ".repeat(1024 * 1024),
    ]) {
      expect(totpQr(input, secret)).toBeNull();
    }
    for (const value of ["", "abc123", "A".repeat(129)])
      expect(totpQr(prefix + "<svg/>", value)).toBeNull();
  });
});
