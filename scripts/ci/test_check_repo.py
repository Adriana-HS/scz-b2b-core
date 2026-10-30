"""Regresiones del chequeo documental: fuentes reales frente a archivos locales."""

import contextlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import check_repo


class MarkdownSourcesTest(unittest.TestCase):
    def run_links(self, files: dict[str, str]) -> list[str]:
        with tempfile.TemporaryDirectory(prefix="scz-repo-check-") as directory:
            root = Path(directory).resolve()
            self.assertTrue(root.is_relative_to(Path(tempfile.gettempdir()).resolve()))
            self.assertTrue(root.name.startswith("scz-repo-check-"))
            for name, text in files.items():
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(text, encoding="utf-8")
            with (
                patch.object(check_repo, "ROOT", root),
                patch.object(check_repo, "errors", []),
                contextlib.redirect_stdout(io.StringIO()),
            ):
                check_repo.check_markdown_links()
                return list(check_repo.errors)

    def test_ignora_exports_y_cache_temporal_de_la_raiz(self) -> None:
        errors = self.run_links({
            "exports/chats/chat.md": "[Referencia histórica](ya-no-existe.md)",
            "tmp/cache/paquete/README.md": "[Herramienta externa](fuera-del-paquete.py)",
            "docs/guia.md": "[Requisito](requisito.md)",
            "docs/requisito.md": "Requisito vigente.",
        })
        self.assertEqual(errors, [])

    def test_sigue_rechazando_enlaces_rotos_en_fuentes(self) -> None:
        errors = self.run_links({"docs/guia.md": "[Falta](inexistente.md)"})
        self.assertEqual(len(errors), 1)
        self.assertIn("inexistente.md", errors[0])

    def test_no_oculta_una_carpeta_temporal_dentro_de_docs(self) -> None:
        errors = self.run_links({"docs/tmp/guia.md": "[Falta](inexistente.md)"})
        self.assertEqual(len(errors), 1)


if __name__ == "__main__":
    unittest.main()
