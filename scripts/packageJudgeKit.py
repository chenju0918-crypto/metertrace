"""Build a small, reproducible archive for a reviewer. Python 3.10+, no packages."""
from hashlib import sha256
from pathlib import Path
import re
from zipfile import ZipFile, ZipInfo, ZIP_STORED

ROOT = Path(__file__).resolve().parent.parent
KIT = ROOT / "judge-kit"
REPO = "https://github.com/chenju0918-crypto/metertrace/blob/main/"
FILES = (
    "work-order-description.txt",
    "MTR-9120_interval_reads.csv",
    "work-order-description-corrected.txt",
    "MTR-9120_missing_window.csv",
    "negative-case-description.txt",
    "industrial-work-order.txt",
    "industrial-actual-profile.csv",
    "split-work-order.txt",
    "MTR-4821_half_hour.csv",
    "split-work-order-A.txt",
    "MTR-4821_five_min_A.csv",
    "split-work-order-B.txt",
    "MTR-4821_five_min_B.csv",
)

def portable(text: str) -> bytes:
    return text.replace("\r\n", "\n").encode("utf-8")


def main() -> None:
    paths = {name: portable((KIT / name).read_text(encoding="utf-8")) for name in FILES}
    guide = (KIT / "README.md").read_text(encoding="utf-8")
    guide = guide.replace("](../", "](" + REPO)
    for item in re.findall(r"\]\(([^)]+)\)", guide):
        assert item.startswith("https://") or item in paths, item
    paths["START-HERE.md"] = portable(guide)
    paths["LICENSE"] = portable((ROOT / "LICENSE").read_text(encoding="utf-8"))
    notice = (ROOT / "DATA_NOTICE.md").read_text(encoding="utf-8")
    paths["DATA_NOTICE.md"] = portable(re.sub(r"\]\((?!https://)", "](" + REPO, notice))
    paths["SHA256SUMS.txt"] = portable(
        "".join(f"{sha256(raw).hexdigest()}  {name}\n" for name, raw in sorted(paths.items()))
    )
    destination = KIT / "MeterTrace-fixtures.zip"
    with ZipFile(destination, "w") as output:
        for name, raw in sorted(paths.items()):
            item = ZipInfo(name, (2026, 12, 20, 0, 0, 0))
            item.compress_type = ZIP_STORED
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            output.writestr(item, raw)
    with ZipFile(destination) as info:
        assert info.testzip() is None
        assert info.namelist() == sorted(paths)
        for name, raw in paths.items():
            assert info.read(name) == raw
    print(f"{destination.name}: {len(paths)} files, SHA-256 {sha256(destination.read_bytes()).hexdigest()}")


if __name__ == "__main__":
    main()
