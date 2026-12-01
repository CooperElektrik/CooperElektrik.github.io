#!/usr/bin/env python3
"""Pure-Python static site generator for Markdown notes under ./markdown/."""

from __future__ import annotations

import argparse
import html
import re
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
MARKDOWN_DIR = ROOT_DIR / "markdown"
SITES_DIR = ROOT_DIR / "sites"

EXTRA_CSS = """\
body {
    text-align: left;
}

h1 {
    font-weight: 500;
    line-height: 1.3;
    margin-top: 0.4em;
    margin-bottom: 0.3em;
}

h2 {
    margin-top: 1.8em;
}

h3, h4 {
    font-weight: 500;
    margin-top: 1.3em;
    margin-bottom: 0.4em;
}

.site-nav {
    font-size: 0.9em;
    padding: 18px 0 8px;
    color: var(--footer-text);
    display: flex;
    gap: 1em;
    flex-wrap: wrap;
}

.toc {
    margin: 1.2em 0 1.6em;
    padding: 0.6em 1em;
    border-left: 4px solid var(--admon-rule);
    font-size: 0.92em;
}

.toc-title {
    font-weight: 600;
    color: var(--admon-text);
    margin-bottom: 0.3em;
}

.toc ul {
    margin: 0.2em 0 0;
    padding-left: 1.2em;
}

.page-pager {
    display: flex;
    justify-content: space-between;
    gap: 1em;
    margin: 2.5em 0 1.2em;
    padding-top: 1em;
    border-top: 1px solid var(--rule);
    font-size: 0.92em;
}

blockquote {
    margin: 1em 0;
    padding: 0.1em 1em;
    border-left: 4px solid var(--admon-rule);
    color: var(--admon-text);
}

hr {
    border: none;
    border-top: 1px solid var(--rule);
    margin: 1.8em 0;
}

.table-wrap {
    overflow-x: auto;
    margin: 1.2em 0;
}

table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.95em;
    text-align: left;
}

th, td {
    padding: 0.55em 0.75em;
    border-bottom: 1px solid var(--rule);
    vertical-align: top;
}

th {
    font-weight: 600;
    border-bottom-width: 2px;
}

code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.88em;
    padding: 0.1em 0.3em;
    border-radius: 3px;
    background: rgba(127, 127, 127, 0.12);
}

pre {
    padding: 0.9em 1em;
    overflow-x: auto;
    border-left: 4px solid var(--rule);
    background: rgba(127, 127, 127, 0.08);
    text-align: left;
}

pre code {
    padding: 0;
    background: none;
}

ul, ol {
    text-align: left;
    padding-left: 1.5em;
}

li {
    margin: 0.25em 0;
}

.page-list {
    list-style-type: square;
    text-align: left;
}

.page-topic {
    color: var(--footer-text);
    font-size: 0.92em;
}
"""

THEME_INIT_SCRIPT = """\
    <script>
        (function () {
            var theme = localStorage.getItem('theme');
            if (theme === 'dark' || theme === 'light') {
                document.documentElement.dataset.theme = theme;
            }
        })();
    </script>"""

THEME_TOGGLE_SCRIPT = """\
    <script>
        (function () {
            var button = document.querySelector('.theme-toggle');
            var root = document.documentElement;

            function isDark() {
                if (root.dataset.theme) return root.dataset.theme === 'dark';
                return window.matchMedia('(prefers-color-scheme: dark)').matches;
            }

            function update() {
                button.textContent = isDark() ? '☀' : '☾';
            }

            button.addEventListener('click', function () {
                var next = isDark() ? 'light' : 'dark';
                root.dataset.theme = next;
                localStorage.setItem('theme', next);
                update();
            });

            window.matchMedia('(prefers-color-scheme: dark)')
                .addEventListener('change', update);

            update();
        })();
    </script>"""

KATEX_HEAD = """\
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" crossorigin="anonymous">
    <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js" crossorigin="anonymous"></script>
    <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js" crossorigin="anonymous"
        onload="renderMathInElement(document.body, {delimiters: [{left: '$$', right: '$$', display: true}, {left: '$', right: '$', display: false}]});"></script>"""

_HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
_HR_RE = re.compile(r"^\s{0,3}([-*_])(?:\s*\1){2,}\s*$")
_LIST_RE = re.compile(r"^(\s*)([*+-]|\d+\.)\s+(.*)$")
_TABLE_SEP_RE = re.compile(r"^\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?$")


def parse_inline(text: str) -> str:
    """Convert inline Markdown constructs to HTML while preserving math spans."""
    placeholders: list[str] = []

    def stash(html_snippet: str) -> str:
        idx = len(placeholders)
        placeholders.append(html_snippet)
        return f"\x00PH{idx}\x00"

    # Protect inline code first so math/formatting inside code isn't touched.
    text = re.sub(
        r"`([^`\n]+)`",
        lambda m: stash(f"<code>{html.escape(m.group(1))}</code>"),
        text,
    )
    # Protect display and inline LaTeX math from *, _, etc.
    text = re.sub(
        r"\$\$(.+?)\$\$",
        lambda m: stash(f"$${html.escape(m.group(1))}$$"),
        text,
    )
    text = re.sub(
        r"(?<!\\)\$([^$\n]+?)(?<!\\)\$",
        lambda m: stash(f"${html.escape(m.group(1))}$"),
        text,
    )
    # Protect backslash-escaped punctuation.
    text = re.sub(
        r"\\([\\`*_{}\[\]()#+\-.!|>~])",
        lambda m: stash(html.escape(m.group(1))),
        text,
    )
    # Images and links.
    text = re.sub(
        r"!\[([^\]]*)\]\(([^)\s]+)\)",
        lambda m: stash(
            f'<img src="{html.escape(m.group(2), quote=True)}" '
            f'alt="{html.escape(m.group(1), quote=True)}">'
        ),
        text,
    )
    text = re.sub(
        r"\[([^\]]+)\]\(([^)\s]+)\)",
        lambda m: stash(
            f'<a href="{html.escape(m.group(2), quote=True)}">'
            f"{parse_inline(m.group(1))}</a>"
        ),
        text,
    )

    text = html.escape(text, quote=False)

    # Emphasis and strikethrough.
    text = re.sub(r"\*\*\*(.+?)\*\*\*", r"<strong><em>\1</em></strong>", text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"__(.+?)__", r"<strong>\1</strong>", text)
    text = re.sub(r"\*(.+?)\*", r"<em>\1</em>", text)
    text = re.sub(r"(?<!\w)_(.+?)_(?!\w)", r"<em>\1</em>", text)
    text = re.sub(r"~~(.+?)~~", r"<del>\1</del>", text)

    for idx, snippet in enumerate(placeholders):
        text = text.replace(f"\x00PH{idx}\x00", snippet)
    return text


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [cell.strip() for cell in stripped.split("|")]


def _parse_alignments(sep_line: str) -> list[str]:
    aligns: list[str] = []
    for cell in _split_table_row(sep_line):
        left = cell.startswith(":")
        right = cell.endswith(":")
        if left and right:
            aligns.append("center")
        elif right:
            aligns.append("right")
        else:
            aligns.append("left")
    return aligns


def _is_block_start(lines: list[str], idx: int) -> bool:
    line = lines[idx]
    stripped = line.strip()
    if not stripped:
        return True
    if stripped.startswith("```") or stripped.startswith("$$"):
        return True
    if _HEADING_RE.match(line) or _HR_RE.match(line) or _LIST_RE.match(line):
        return True
    if line.lstrip().startswith(">"):
        return True
    if (
        "|" in line
        and idx + 1 < len(lines)
        and _TABLE_SEP_RE.match(lines[idx + 1].strip())
    ):
        return True
    return False


def markdown_to_html(md_text: str) -> str:
    """Convert a Markdown document into HTML body content."""
    lines = md_text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    out: list[str] = []
    i = 0
    n = len(lines)

    while i < n:
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        # Fenced code block.
        if stripped.startswith("```"):
            lang = stripped[3:].strip()
            code_lines: list[str] = []
            i += 1
            while i < n and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            i += 1  # skip closing fence
            cls = f' class="language-{html.escape(lang, quote=True)}"' if lang else ""
            out.append(f"<pre><code{cls}>{html.escape(chr(10).join(code_lines))}</code></pre>")
            continue

        # Display math block ($$ ... $$).
        if stripped.startswith("$$"):
            if stripped.endswith("$$") and len(stripped) > 2:
                out.append(f"<p>{html.escape(stripped)}</p>")
                i += 1
            else:
                math_lines = [line]
                i += 1
                while i < n:
                    math_lines.append(lines[i])
                    if lines[i].strip().endswith("$$"):
                        i += 1
                        break
                    i += 1
                out.append(f"<p>{html.escape(chr(10).join(math_lines))}</p>")
            continue

        # Heading.
        m_head = _HEADING_RE.match(line)
        if m_head:
            level = len(m_head.group(1))
            raw_heading = m_head.group(2).strip()
            slug = re.sub(r"[^a-z0-9]+", "-", raw_heading.lower()).strip("-")
            id_attr = f' id="{slug}"' if level in (2, 3) and slug else ""
            out.append(f"<h{level}{id_attr}>{parse_inline(raw_heading)}</h{level}>")
            i += 1
            continue

        # Horizontal rule.
        if _HR_RE.match(line):
            out.append("<hr>")
            i += 1
            continue

        # Blockquote.
        if line.lstrip().startswith(">"):
            quote_lines: list[str] = []
            while i < n and lines[i].lstrip().startswith(">"):
                q = lines[i].lstrip()[1:]
                if q.startswith(" "):
                    q = q[1:]
                quote_lines.append(q)
                i += 1
            inner = markdown_to_html("\n".join(quote_lines))
            out.append(f"<blockquote>\n{inner}\n</blockquote>")
            continue

        # Table.
        if (
            "|" in line
            and i + 1 < n
            and _TABLE_SEP_RE.match(lines[i + 1].strip())
        ):
            headers = _split_table_row(line)
            aligns = _parse_alignments(lines[i + 1])
            i += 2
            rows: list[list[str]] = []
            while i < n and "|" in lines[i] and lines[i].strip():
                rows.append(_split_table_row(lines[i]))
                i += 1
            table_html = ['<div class="table-wrap">', "<table>", "<thead><tr>"]
            for col_idx, cell in enumerate(headers):
                align = aligns[col_idx] if col_idx < len(aligns) else "left"
                table_html.append(f'<th style="text-align:{align}">{parse_inline(cell)}</th>')
            table_html.append("</tr></thead>")
            if rows:
                table_html.append("<tbody>")
                for row in rows:
                    table_html.append("<tr>")
                    for col_idx in range(len(headers)):
                        cell = row[col_idx] if col_idx < len(row) else ""
                        align = aligns[col_idx] if col_idx < len(aligns) else "left"
                        table_html.append(f'<td style="text-align:{align}">{parse_inline(cell)}</td>')
                    table_html.append("</tr>")
                table_html.append("</tbody>")
            table_html.append("</table>")
            table_html.append("</div>")
            out.append("\n".join(table_html))
            continue

        # Ordered / unordered lists (with nesting by indentation).
        if _LIST_RE.match(line):
            stack: list[tuple[int, str]] = []  # (indent, "ul" | "ol")
            list_html: list[str] = []
            open_li: list[bool] = []

            def close_top() -> None:
                if open_li and open_li[-1]:
                    list_html.append("</li>")
                    open_li[-1] = False
                _, tag = stack.pop()
                open_li.pop()
                list_html.append(f"</{tag}>")

            while i < n:
                cur = lines[i]
                if not cur.strip():
                    # Look ahead: keep list open if next non-blank line is a list item.
                    j = i + 1
                    while j < n and not lines[j].strip():
                        j += 1
                    if j < n and _LIST_RE.match(lines[j]):
                        i = j
                        continue
                    break
                m_item = _LIST_RE.match(cur)
                if not m_item:
                    break

                indent = len(m_item.group(1).replace("\t", "    "))
                marker = m_item.group(2)
                tag = "ol" if marker.endswith(".") else "ul"
                content = parse_inline(m_item.group(3).strip())

                while stack and indent < stack[-1][0]:
                    close_top()

                if not stack or indent > stack[-1][0]:
                    stack.append((indent, tag))
                    open_li.append(False)
                    list_html.append(f"<{tag}>")
                elif stack[-1][1] != tag:
                    close_top()
                    stack.append((indent, tag))
                    open_li.append(False)
                    list_html.append(f"<{tag}>")
                elif open_li[-1]:
                    list_html.append("</li>")
                    open_li[-1] = False

                list_html.append(f"<li>{content}")
                open_li[-1] = True
                i += 1

            while stack:
                close_top()
            out.append("\n".join(list_html))
            continue

        # Paragraph.
        para_lines = [stripped]
        i += 1
        while i < n and not _is_block_start(lines, i):
            para_lines.append(lines[i].strip())
            i += 1
        out.append(f"<p>{parse_inline(' '.join(para_lines))}</p>")

    return "\n".join(out)


def extract_meta(md_text: str, fallback_title: str) -> tuple[str, str]:
    """Return (title, topic) extracted from the standardized preamble."""
    title = fallback_title
    topic = ""
    for line in md_text.splitlines():
        s = line.strip()
        if s.startswith("# ") and title == fallback_title:
            title = s[2:].strip()
        elif s.startswith("**Topic:**") and not topic:
            topic = s.removeprefix("**Topic:**").strip()
        if title != fallback_title and topic:
            break
    return title, topic


def build_toc(body_html: str) -> str:
    """Insert a compact Table of Contents for H2 sections."""
    headings = re.findall(r'<h2 id="([^"]+)">(.*?)</h2>', body_html)
    toc_items = [
        (slug, label)
        for slug, label in headings
        if slug != "learning-objectives-session-outline"
    ]
    if len(toc_items) < 2:
        return body_html

    links = "\n".join(
        f'        <li><a href="#{slug}">{label}</a></li>'
        for slug, label in toc_items
    )
    toc_html = (
        '<nav class="toc" aria-label="Table of contents">\n'
        '    <div class="toc-title">Contents</div>\n'
        f"    <ul>\n{links}\n    </ul>\n"
        "</nav>\n"
    )
    first_slug = toc_items[0][0]
    target = f'<h2 id="{first_slug}">'
    return body_html.replace(target, toc_html + target, 1)


def render_page(
    title: str,
    body_html: str,
    subfolder: str,
    is_index: bool = False,
    pager_html: str = "",
) -> str:
    """Wrap body HTML in a full page styled like the main site."""
    nav_links = ['<a href="../../index.html">&larr; Home</a>']
    if not is_index:
        nav_links.append(f'<a href="index.html">&larr; {html.escape(subfolder.title())}</a>')

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{html.escape(title)}</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Noto+Serif:ital,wght@0,100..900;1,100..900&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="../../style.css">
    <style>
{EXTRA_CSS}
    </style>
{KATEX_HEAD}
{THEME_INIT_SCRIPT}
</head>
<body>
    <button class="theme-toggle" type="button" aria-label="Toggle dark mode" title="Toggle dark mode">☾</button>

    <nav class="site-nav">
        {" ".join(nav_links)}
    </nav>

    <main>
{body_html}
{pager_html}
    </main>

    <footer>
        <a href="https://github.com/CooperElektrik/CooperElektrik.github.io">source</a>
        <p>&copy; 2026 CooperElektrik</p>
    </footer>

{THEME_TOGGLE_SCRIPT}
</body>
</html>
"""


def build_sites(markdown_dir: Path, sites_dir: Path) -> None:
    """Convert every subfolder in markdown_dir into ./sites/<subfolder>/."""
    if not markdown_dir.is_dir():
        raise FileNotFoundError(f"Markdown directory not found: {markdown_dir}")

    subfolders = sorted(p for p in markdown_dir.iterdir() if p.is_dir())
    for folder in subfolders:
        out_dir = sites_dir / folder.name
        out_dir.mkdir(parents=True, exist_ok=True)

        parsed_pages: list[tuple[str, str, str, str]] = []  # (filename, title, topic, body_html)
        for md_file in sorted(folder.glob("*.md")):
            md_text = md_file.read_text(encoding="utf-8")
            title, topic = extract_meta(md_text, md_file.stem.replace("_", " ").title())
            body_html = build_toc(markdown_to_html(md_text))
            html_name = f"{md_file.stem}.html"
            parsed_pages.append((html_name, title, topic, body_html))

        for idx, (html_name, title, _topic, body_html) in enumerate(parsed_pages):
            prev_link = (
                f'<a href="{html.escape(parsed_pages[idx - 1][0], quote=True)}">'
                f"&larr; {html.escape(parsed_pages[idx - 1][1])}</a>"
                if idx > 0
                else "<span></span>"
            )
            next_link = (
                f'<a href="{html.escape(parsed_pages[idx + 1][0], quote=True)}">'
                f"{html.escape(parsed_pages[idx + 1][1])} &rarr;</a>"
                if idx + 1 < len(parsed_pages)
                else "<span></span>"
            )
            pager_html = f'<nav class="page-pager">{prev_link}{next_link}</nav>'
            page_html = render_page(title, body_html, folder.name, pager_html=pager_html)
            (out_dir / html_name).write_text(page_html, encoding="utf-8")

        if parsed_pages:
            items = []
            for html_name, title, topic, _body in parsed_pages:
                topic_html = (
                    f' <span class="page-topic">&mdash; {html.escape(topic)}</span>'
                    if topic
                    else ""
                )
                items.append(
                    f'    <li><a href="{html.escape(html_name, quote=True)}">'
                    f"{html.escape(title)}</a>{topic_html}</li>"
                )
            index_body = (
                f"<h1>{html.escape(folder.name.title())}</h1>\n"
                f'<ul class="page-list">\n' + "\n".join(items) + "\n</ul>"
            )
            index_html = render_page(folder.name.title(), index_body, folder.name, is_index=True)
            (out_dir / "index.html").write_text(index_html, encoding="utf-8")
            print(f"Built {len(parsed_pages)} page(s) in {out_dir.relative_to(ROOT_DIR)}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Convert markdown/ subfolders to HTML sites.")
    parser.add_argument("--markdown-dir", type=Path, default=MARKDOWN_DIR)
    parser.add_argument("--sites-dir", type=Path, default=SITES_DIR)
    args = parser.parse_args()
    build_sites(args.markdown_dir, args.sites_dir)


if __name__ == "__main__":
    main()
