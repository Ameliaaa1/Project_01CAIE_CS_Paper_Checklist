"""Move the approved PaperLens runtime bundles between checkouts without Git."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import BadZipFile, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
GENERATED = ROOT / "generated"
VERSION = b"PaperLens assets v1 / 7b47b3c8"
MANIFESTS = {
    "production-rag-index": "e8a401e9b9f2b15cb2a9584a34abd842c32b6a7a093fbdd8cc8b524a0b059002",
    "phase-b-overlay": "cfb14a9f4da7f51c9edf4afad135681524f92ee6026fcbb9025dbdb3d1a96879",
    "special-question-overlay": "dfbb23705666a6ec0a81a04c9629f1e845801054fc57f567b592f89ab854f53c",
}


def verify():
    result = subprocess.run(
        ["node", "scripts/verify-production-deployment-bundle.js", "--phase-b"],
        cwd=ROOT, check=True, stdout=subprocess.PIPE,
        env={**os.environ, "PAPERLENS_SPECIAL_QUESTION_OVERLAY_SHA256": MANIFESTS["special-question-overlay"]},
    )
    print(json.loads(result.stdout)["status"])


def members(read):
    # A path can only come from a byte-pinned manifest, never a directory walk or ZIP entry.
    for package, expected in MANIFESTS.items():
        manifest = f"{package}/manifest.json"
        raw = read(manifest)
        if hashlib.sha256(raw).hexdigest() != expected:
            raise ValueError(f"Unapproved manifest: {manifest}")
        yield manifest, raw
        for name, binding in sorted(json.loads(raw)["files"].items()):
            relative = f"{package}/{name}"
            data = read(relative)
            if len(data) != binding["bytes"] or hashlib.sha256(data).hexdigest() != binding["sha256"]:
                raise ValueError(f"Asset mismatch: {relative}")
            yield relative, data


def pack(archive):
    verify()
    # Fixed timestamps, permissions, ordering and stored bytes give a reproducible ZIP.
    with tempfile.TemporaryDirectory(dir=archive.parent) as tmp:
        output = Path(tmp) / "assets.zip"
        with ZipFile(output, "x") as bundle:
            bundle.comment = VERSION
            for name, data in members(lambda key: (GENERATED / key).read_bytes()):
                entry = ZipInfo(name)
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                bundle.writestr(entry, data)
        output.chmod(0o600)
        os.link(output, archive)  # Publish only a complete archive, never overwrite.


def restore(archive):
    targets = [GENERATED / name for name in MANIFESTS]
    if GENERATED.is_symlink() or any(os.path.lexists(target) for target in targets):
        raise ValueError("Restore into a clean checkout without existing bundle directories")
    os.umask(0o022)  # Deployment requires 0755 index directories and readable files.
    with ZipFile(archive) as bundle, tempfile.TemporaryDirectory(dir=GENERATED, prefix=".controlled-assets-") as tmp:
        if bundle.comment != VERSION or any(item.compress_type for item in bundle.infolist()):
            raise ValueError("Unexpected controlled archive version or encoding")
        count = 0
        for name, data in members(bundle.read):
            file = Path(tmp) / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(data)
            count += 1
        if count != len(bundle.infolist()):
            raise ValueError("Duplicate or unbound archive entries")
        installed = []
        try:
            for target in targets:
                (Path(tmp) / target.name).rename(target)
                installed.append(target)
            verify()
        except BaseException:
            for target in installed:
                shutil.rmtree(target)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["pack", "restore"])
    parser.add_argument("archive", type=Path, help="Controlled ZIP outside the checkout")
    args = parser.parse_args()
    archive = args.archive.expanduser().absolute()
    if archive.resolve().is_relative_to(ROOT):
        parser.error("Keep the controlled archive outside the checkout")
    try:
        (pack if args.action == "pack" else restore)(archive)
        print(f"{args.action} OK · SHA-256 {hashlib.sha256(archive.read_bytes()).hexdigest()}")
    except (OSError, ValueError, KeyError, BadZipFile, subprocess.CalledProcessError) as error:
        raise SystemExit(f"Controlled assets: {error}")
