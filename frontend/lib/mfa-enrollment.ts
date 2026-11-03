// GoTrue devuelve XML SVG (≈406 KB en la prueba real local). Se limita a 1 MiB;
// el navegador lo recibe como imagen codificada, nunca como HTML inyectado.
export function totpQr(qrCode: string, secret: string): string | null {
  const prefix = "data:image/svg+xml;utf-8,";
  const svg = qrCode.startsWith(prefix) ? qrCode.slice(prefix.length) : "";
  if (
    !svg.includes("<svg") ||
    svg.length > 1024 * 1024 ||
    !/^[A-Z2-7]{16,128}=*$/.test(secret)
  )
    return null;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
