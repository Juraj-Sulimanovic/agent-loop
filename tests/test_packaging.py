"""The three plugin manifests (Claude Code, Codex, Cursor) agree and point at files that exist.

    python3 -m unittest discover -s tests
"""

from __future__ import annotations

import ast
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MANIFESTS = {tool: json.loads((ROOT / f".{tool}-plugin" / "plugin.json").read_text()) for tool in ("claude", "codex", "cursor")}


class PackagingTest(unittest.TestCase):
    def test_one_name_and_version(self):
        self.assertEqual({m["name"] for m in MANIFESTS.values()}, {"supersprint"})
        self.assertEqual(len({m["version"] for m in MANIFESTS.values()}), 1, {t: m["version"] for t, m in MANIFESTS.items()})

    def test_paths_exist(self):
        for tool, m in MANIFESTS.items():
            for key in ("skills", "hooks"):
                if key in m:
                    self.assertTrue((ROOT / m[key]).exists(), f"{tool} {key}: {m[key]}")
        self.assertTrue((ROOT / "hooks" / "hooks.json").is_file())  # Claude Code and Codex default

    def test_hooks_call_the_cli(self):
        for name, var in (("hooks.json", "${CLAUDE_PLUGIN_ROOT}"), ("cursor-hooks.json", "${CURSOR_PLUGIN_ROOT}")):
            text = (ROOT / "hooks" / name).read_text()
            self.assertIn(f"{var}/scripts/supersprint.py", text)
            self.assertIn("brief --hook", text)

    def test_marketplaces_point_here(self):
        claude = json.loads((ROOT / ".claude-plugin" / "marketplace.json").read_text())
        codex = json.loads((ROOT / ".agents" / "plugins" / "marketplace.json").read_text())
        self.assertEqual(claude["plugins"][0]["source"], "./")
        self.assertEqual(codex["plugins"][0]["source"], {"source": "local", "path": "./"})

    def test_every_skill_has_frontmatter(self):
        for skill in (ROOT / "skills").iterdir():
            text = (skill / "SKILL.md").read_text()
            self.assertTrue(text.startswith(f"---\nname: {skill.name}\n"), skill.name)
            self.assertIn("\ndescription: ", text.split("\n---", 1)[0])

    def test_the_dashboard_page_ships_and_loads_nothing_from_the_internet(self):
        web = ROOT / "scripts" / "web"
        names = {"index.html", "dashboard.css", "dashboard.js", "board.html", "board.css", "board.js"}
        self.assertEqual({p.name for p in web.iterdir() if p.is_file()} & names, names)
        for name in names:
            text = (web / name).read_text()
            urls = re.findall(r"(?:https?:)?//[\w.-]+(?::\d+)?", text)
            far = [u for u in urls if not re.match(r"(?:https?:)?//(?:127\.0\.0\.1|localhost)(?::\d+)?$", u)]
            self.assertEqual(far, [], name)
            self.assertNotRegex(text, r"@import|url\(", name)

    def test_the_scripts_need_no_python_packages(self):
        """Every script imports only the standard library and its sibling scripts. The one exception
        is the terminal UI, which may import Textual and Rich (only when `tui` runs)."""
        scripts = ROOT / "scripts"
        siblings = {p.stem for p in scripts.glob("*.py")}
        optional = {"tui.py": {"textual", "rich"}}
        for path in scripts.glob("*.py"):
            for node in ast.walk(ast.parse(path.read_text())):
                if isinstance(node, ast.Import):
                    names = [a.name for a in node.names]
                elif isinstance(node, ast.ImportFrom) and not node.level:
                    names = [node.module or ""]
                else:
                    continue
                for name in names:
                    top = name.split(".")[0]
                    self.assertTrue(top in sys.stdlib_module_names or top in siblings or top == "__future__"
                                    or top in optional.get(path.name, set()),
                                    f"{path.name} imports {name}")


if __name__ == "__main__":
    unittest.main()
