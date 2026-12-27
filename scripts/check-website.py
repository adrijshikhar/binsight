"""Check the static Astro output without making network requests."""

from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit


class Page(HTMLParser):
    def __init__(self, path):
        super().__init__()
        self.ids = set()
        self.links = set()
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name == "id":
                self.ids.add(value)
            if value and name in {"href", "src", "poster", "data-demo-source", "data-demo-poster"}:
                self.links.add(value)


def check_site(root):
    pages = {path: Page(path) for path in root.rglob("*.html")}
    for required in ("index.html", "docs/index.html"):
        if root / required not in pages:
            yield f"Missing {required}"

    for path, page in pages.items():
        source = "/" + path.relative_to(root).as_posix()
        for link in sorted(page.links):
            url = urlsplit(urljoin(source, link))
            if url.scheme or url.netloc:
                continue
            target = root / unquote(url.path).lstrip("/")
            if target.is_dir():
                target /= "index.html"
            if not target.is_file():
                yield f"{source} links to missing file {link}"
            elif target in pages and url.fragment and unquote(url.fragment) not in pages[target].ids:
                yield f"{source} links to missing anchor {link}"


if __name__ == "__main__":
    errors = list(check_site(Path(__file__).resolve().parents[1] / "website" / "dist"))
    if errors:
        raise SystemExit("\n".join(errors))
