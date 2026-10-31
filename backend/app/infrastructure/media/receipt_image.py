"""Solo JPEG/PNG estáticos, límites antes de decodificar, sin metadatos al persistir."""

import hashlib
import io
import math
import statistics

from PIL import Image, ImageOps, UnidentifiedImageError

from app.domain.payments import PreparedReceipt

_MASK = (1 << 64) - 1
_COS = tuple(tuple(math.cos((2 * x + 1) * u * math.pi / 64) for x in range(32)) for u in range(8))


def phash_distance(left: int, right: int) -> int:
    return ((left & _MASK) ^ (right & _MASK)).bit_count()


def _phash(image: Image.Image) -> int:
    small = image.convert("L").resize((32, 32), Image.Resampling.LANCZOS)
    pixels = list(small.tobytes())
    rows = [[sum(pixels[y * 32 + x] * _COS[u][x] for x in range(32)) for u in range(8)] for y in range(32)]
    coefficients = [sum(rows[y][u] * _COS[v][y] for y in range(32)) for v in range(8) for u in range(8)]
    median = statistics.median(coefficients[1:])  # DC excluida del umbral
    unsigned = sum(1 << i for i, value in enumerate(coefficients) if value > median)
    return unsigned if unsigned < (1 << 63) else unsigned - (1 << 64)


class ReceiptImageProcessor:
    def prepare(self, content: bytes, mime_type: str) -> PreparedReceipt:
        if not content or len(content) > 5_000_000:
            raise ValueError("comprobante vacío o mayor a 5 MB")
        detected = (
            "image/png"
            if content.startswith(b"\x89PNG\r\n\x1a\n")
            else "image/jpeg"
            if content.startswith(b"\xff\xd8\xff")
            else None
        )
        if detected is None or detected != mime_type:
            raise ValueError("el tipo declarado no coincide con JPEG/PNG")
        try:
            with Image.open(io.BytesIO(content), formats=["JPEG", "PNG"]) as source:
                if source.width * source.height > 4_000_000 or getattr(source, "n_frames", 1) != 1:
                    raise ValueError("imagen demasiado grande o animada")
                source.load()
                oriented = ImageOps.exif_transpose(source).convert("RGB")
                clean = Image.new("RGB", oriented.size)
                clean.paste(oriented)
                output = io.BytesIO()
                clean.save(output, "JPEG", quality=90)
                return PreparedReceipt(output.getvalue(), hashlib.sha256(content).hexdigest(), _phash(clean))
        except (
            UnidentifiedImageError,
            OSError,
            Image.DecompressionBombError,
            Image.DecompressionBombWarning,
        ) as exc:
            raise ValueError("imagen inválida") from exc
