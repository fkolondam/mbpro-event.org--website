#!/usr/bin/env python3
"""Render the reserved tenant inventory with the same template as the website."""

import argparse
import json
import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent.parent
EXPECTED = [f"FSP-V-T-A{i:04d}" for i in range(1, 10000)]
TOKEN = re.compile(r"FSP26-A-[a-f0-9]{32}")
WRANGLER = "wrangler@4.171.0"


def inventory_from_d1(database):
    import os

    # npm's Windows command shim needs cmd.exe when started from Python.
    runner = ["cmd.exe", "/d", "/c", "npx.cmd"] if os.name == "nt" else ["npx"]
    if not re.fullmatch(r"[A-Za-z0-9_-]+", database):
        raise ValueError("Nama database D1 tidak valid")
    rows = []
    for offset in range(0, 9999, 500):
        sql = (
            "SELECT voucher_number, qr_token FROM tenant_batch_vouchers "
            f"ORDER BY voucher_number LIMIT 500 OFFSET {offset}"
        )
        result = subprocess.run(
            runner + ["--yes", WRANGLER, "d1", "execute", database, "--remote", "--json", f"--command={sql}"],
            cwd=ROOT, check=True, capture_output=True, text=True, encoding="utf-8",
        )
        for statement in json.loads(result.stdout):
            rows.extend(statement["results"])
    return rows


def verify_inventory(rows):
    rows = sorted(rows, key=lambda row: row["voucher_number"])
    if [row["voucher_number"] for row in rows] != EXPECTED:
        raise ValueError("Inventaris harus tepat A0001 sampai A9999")
    tokens = {row["qr_token"] for row in rows}
    if len(tokens) != len(rows) or not all(TOKEN.fullmatch(token) for token in tokens):
        raise ValueError("Token QR harus unik dan berformat valid")
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--inventory", type=Path, help="JSON inventaris yang sudah disimpan")
    source.add_argument("--database", help="Nama D1 remote yang menyimpan reservasi")
    parser.add_argument("--save-inventory", type=Path)
    parser.add_argument("--origin", required=True, help="Origin HTTPS tempat QR divalidasi")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--sample", type=int, choices=range(1, 10000), metavar="JUMLAH",
                        help="Render hanya N nomor awal untuk pengecekan")
    args = parser.parse_args()
    origin = urlsplit(args.origin)
    if (origin.scheme != "https" or not origin.hostname or origin.username or origin.password
            or origin.path not in ("", "/") or origin.query or origin.fragment):
        parser.error("--origin harus berupa origin HTTPS tanpa path, query, atau kredensial")
    try:
        source_rows = (json.loads(args.inventory.read_text(encoding="utf-8")) if args.inventory
                       else inventory_from_d1(args.database))
        rows = verify_inventory(source_rows)
        if args.save_inventory:
            with args.save_inventory.open("x", encoding="utf-8") as file:
                json.dump(rows, file, separators=(",", ":"))
        selected = rows[:args.sample] if args.sample else rows
        output = args.output.resolve()
        output.mkdir(parents=True, exist_ok=True)
        if any((output / (row["voucher_number"] + ".png")).exists() for row in selected):
            parser.error("Folder tujuan sudah berisi PNG untuk nomor yang dipilih. Pilih folder baru.")
        payload = "\n".join(json.dumps(row, separators=(",", ":")) for row in selected) + "\n"
        subprocess.run(
            ["node", "scripts/render-tenant-voucher-batch.mjs", str(output), args.origin.rstrip("/")],
            cwd=ROOT, input=payload, encoding="utf-8", check=True,
        )
        print(f"{len(selected):,} PNG berhasil dibuat di {output}")
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Gagal: {error}\n")


if __name__ == "__main__":
    main()
