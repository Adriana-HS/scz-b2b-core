"""Archivos y recortes sintéticos, sin datos bancarios reales."""

import hashlib
import io

import pytest
from PIL import Image, ImageDraw

from app.infrastructure.media.receipt_image import ReceiptImageProcessor, phash_distance


def receipt() -> Image.Image:
    image = Image.new("RGB", (480, 700), "white")
    draw = ImageDraw.Draw(image)
    draw.rectangle((10, 20, 450, 80), fill="navy")
    for y in range(130, 550, 40):
        draw.text((30, y), f"COMPROBANTE SINTETICO {y}", fill="black")
    draw.rectangle((300, 560, 430, 680), outline="black", width=8)
    return image


def encode(image: Image.Image, quality: int = 90) -> bytes:
    data = io.BytesIO()
    image.save(data, "JPEG", quality=quality, exif=Image.Exif())
    return data.getvalue()


def test_hash_original_y_archivo_nuevo_sin_exif() -> None:
    image = receipt()
    exif = Image.Exif()
    exif[0x010E] = "metadato privado de prueba"
    data = io.BytesIO()
    image.save(data, "JPEG", exif=exif)
    raw = data.getvalue()
    result = ReceiptImageProcessor().prepare(raw, "image/jpeg")
    assert result.sha256 == hashlib.sha256(raw).hexdigest()
    with Image.open(io.BytesIO(result.content)) as clean:
        assert clean.format == "JPEG" and not clean.getexif()
    assert b"metadato privado" not in result.content


def test_phash_detecta_recorte_pequeno_y_recompresion() -> None:
    processor = ReceiptImageProcessor()
    original = processor.prepare(encode(receipt()), "image/jpeg")
    variants = [encode(receipt(), 40), encode(receipt().crop((1, 1, 479, 699)))]
    for raw in variants:
        other = processor.prepare(raw, "image/jpeg")
        assert other.sha256 != original.sha256
        assert phash_distance(original.phash, other.phash) <= 4


@pytest.mark.parametrize(
    "data,mime",
    [
        (b"not an image", "image/jpeg"),
        (b"%PDF-1.7", "image/png"),
        (encode(receipt()), "image/png"),
        (b"x" * 5_000_001, "image/jpeg"),
    ],
    ids=["texto", "pdf", "mime_falso", "limite_bytes"],
)
def test_entradas_hostiles_se_rechazan(data: bytes, mime: str) -> None:
    with pytest.raises(ValueError):
        ReceiptImageProcessor().prepare(data, mime)


def test_limite_pixeles_y_animacion() -> None:
    data = io.BytesIO()
    Image.new("RGB", (2100, 2100)).save(data, "PNG")
    with pytest.raises(ValueError):
        ReceiptImageProcessor().prepare(data.getvalue(), "image/png")
    data = io.BytesIO()
    receipt().save(data, "PNG", save_all=True, append_images=[receipt().rotate(10)])
    with pytest.raises(ValueError):
        ReceiptImageProcessor().prepare(data.getvalue(), "image/png")


def test_hamming_de_bigint_con_signo() -> None:
    assert phash_distance(-1, 0) == 64
    assert phash_distance(-1, -1) == 0
