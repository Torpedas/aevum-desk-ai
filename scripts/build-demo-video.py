import asyncio
import json
import os
import subprocess
import tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import edge_tts

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
PROOF = json.loads((ROOT / "deployment-proof.json").read_text(encoding="utf-8"))
FFMPEG = Path(r"C:\Users\Maxim\ffmpeg\bin\ffmpeg.exe")
if not FFMPEG.exists():
    FFMPEG = Path("ffmpeg")

VOICE = "en-US-GuyNeural"
W, H = 1920, 1080


def load_font(size: int, bold: bool = False, mono: bool = False):
    if mono:
        candidates = [
            r"C:\Windows\Fonts\consolab.ttf" if bold else r"C:\Windows\Fonts\consola.ttf",
            r"C:\Windows\Fonts\courbd.ttf" if bold else r"C:\Windows\Fonts\cour.ttf",
        ]
    else:
        candidates = [
            r"C:\Windows\Fonts\segoeuib.ttf" if bold else r"C:\Windows\Fonts\segoeui.ttf",
            r"C:\Windows\Fonts\arialbd.ttf" if bold else r"C:\Windows\Fonts\arial.ttf",
        ]
    for p in candidates:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


def draw_badge(draw, x, y, text, bg=(34, 211, 238), fg=(2, 6, 23)):
    font = load_font(24, bold=True, mono=True)
    bbox = draw.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.rounded_rectangle([x, y, x + tw + 30, y + th + 16], radius=14, fill=bg)
    draw.text((x + 15, y + 6), text, fill=fg, font=font)
    return x + tw + 44


def make_title_slide(out_path: Path):
    img = Image.new("RGB", (W, H), (2, 6, 23))
    draw = ImageDraw.Draw(img)
    for gx in range(0, W, 64):
        draw.line([(gx, 0), (gx, H)], fill=(15, 23, 42), width=1)
    for gy in range(0, H, 64):
        draw.line([(0, gy), (W, gy)], fill=(15, 23, 42), width=1)

    draw.rounded_rectangle([90, 90, W - 90, H - 90], radius=28, fill=(15, 23, 42), outline=(34, 211, 238), width=3)

    x = 150
    x = draw_badge(draw, x, 160, "AEVUM BUILDER CHALLENGE #1", bg=(34, 211, 238), fg=(2, 6, 23))
    x = draw_badge(draw, x, 160, "NATIVE AI ASSISTANTS", bg=(52, 211, 153), fg=(2, 6, 23))
    draw_badge(draw, x, 160, "QDAY AEVUM (44005)", bg=(30, 41, 59), fg=(226, 232, 240))

    draw.text((150, 260), "AevumDesk AI", fill=(248, 250, 252), font=load_font(104, bold=True))
    draw.text(
        (150, 390),
        "Autonomous tUSD8 Treasury Copilot, Policy Guardrail & Reconciliation",
        fill=(34, 211, 238),
        font=load_font(40, bold=True),
    )

    bullets = [
        "• Multi-format CSV/JSON/email parser with prompt-injection & duplicate-invoice firewall",
        "• Scoped AevumTreasuryVault (Shanghai EVM): per-tx cap, 24h daily limit, allowlist & kill-switch",
        "• Atomic batchSettleAgent + zero-gas EIP-3009 ReceiveWithAuthorization in tUSD8 (6 decimals)",
        "• Chunked eth_getLogs (<=1,000 blocks) ERP reconciliation + QuickBooks/Xero CSV export",
    ]
    y = 540
    for b in bullets:
        draw.text((150, y), b, fill=(226, 232, 240), font=load_font(28))
        y += 66

    draw.text(
        (150, 880),
        "github.com/Torpedas/aevum-desk-ai   |   torpedas.github.io/aevum-desk-ai/",
        fill=(52, 211, 153),
        font=load_font(30, bold=True, mono=True),
    )
    img.save(out_path)


def make_screenshot_slide(shot_path: Path, tag: str, title: str, subtitle: str, out_path: Path):
    img = Image.new("RGB", (W, H), (2, 6, 23))
    draw = ImageDraw.Draw(img)

    next_x = draw_badge(draw, 64, 34, tag, bg=(34, 211, 238), fg=(2, 6, 23))
    draw.text((next_x + 12, 34), title, fill=(248, 250, 252), font=load_font(38, bold=True))
    draw.text((64, 96), subtitle, fill=(148, 163, 184), font=load_font(24))

    shot = Image.open(shot_path).convert("RGB")
    target_w, target_h = 1792, 910
    shot.thumbnail((target_w, target_h), Image.Resampling.LANCZOS)
    ox = (W - shot.width) // 2
    oy = 142 + (target_h - shot.height) // 2
    draw.rounded_rectangle([ox - 4, oy - 4, ox + shot.width + 4, oy + shot.height + 4], radius=16, outline=(34, 211, 238), width=3)
    img.paste(shot, (ox, oy))
    img.save(out_path)


def make_closing_slide(out_path: Path):
    img = Image.new("RGB", (W, H), (2, 6, 23))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([120, 140, W - 120, H - 140], radius=28, fill=(15, 23, 42), outline=(52, 211, 153), width=3)
    draw_badge(draw, 190, 200, "VERIFIED ON QDAY AEVUM TESTNET (44005)", bg=(52, 211, 153), fg=(2, 6, 23))
    draw.text((190, 275), "AevumDesk AI — Live On-Chain Proof Registry", fill=(248, 250, 252), font=load_font(48, bold=True))
    draw.text(
        (190, 375),
        f"• Vault (Shanghai):   {PROOF['vaultAddress']} (block {PROOF['deployBlock']})\n"
        f"• tUSD8 Stablecoin:   {PROOF['tusd8Address']}\n"
        f"• Policy Config Tx:   {PROOF['policyTxHash'][:38]}...\n"
        f"• Batch Payout Tx:    {PROOF['batchAgentTxHash'][:38]}...\n"
        f"• Gasless EIP-3009:   {PROOF['gaslessEip3009TxHash'][:38]}...\n"
        f"• Direct Settle Tx:   {PROOF['directSettleTxHash'][:38]}...",
        fill=(203, 213, 225),
        font=load_font(27, mono=True),
    )
    draw.text((190, 790), "MIT Open Source · Compiled for Shanghai · Zero Cancun Opcodes", fill=(34, 211, 238), font=load_font(32, bold=True))
    img.save(out_path)


async def synth(text: str, mp3_path: Path):
    comm = edge_tts.Communicate(text, VOICE, rate="+6%")
    await comm.save(str(mp3_path))


def get_duration(mp3_path: Path) -> float:
    ffprobe = FFMPEG.parent / "ffprobe.exe"
    if not ffprobe.exists():
        ffprobe = Path("ffprobe")
    out = subprocess.check_output(
        [str(ffprobe), "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(mp3_path)],
        text=True,
    ).strip()
    return float(out)


async def main():
    scenes = [
        (
            "title",
            "Corporate finance teams want AI assistants to automate tUSD8 stablecoin payouts, "
            "but raw wallet access invites prompt injection, front-running, and broken reconciliation. "
            "Meet AevumDesk AI — built for the Aevum Builder Challenge under the Native AI Assistants track on QDay Aevum testnet.",
        ),
        (
            "copilot",
            "First, the AI Payment Extractor parses CSVs, JSON payloads, or unstructured finance emails and Slack messages. "
            "Before a single transaction reaches signing, our deterministic security firewall detects adversarial prompt injections, "
            "duplicate invoice IDs, unapproved recipients, and per-transaction policy cap violations in real time.",
        ),
        (
            "settlement",
            "Approved invoices stage into the Settlement Desk backed by our deployed AevumTreasuryVault contract on Chain 44005. "
            "Authorized delegates execute atomic batch payouts within rolling twenty-four-hour caps, while external payers sign zero-gas EIP-3009 authorizations bound tightly to payer, payee, invoice ID, and exact amount.",
        ),
        (
            "reconcile",
            "Next, the Chunked Reconciliation Engine polls InvoiceSettled events in strict one-thousand-block chunks to respect QDay's RPC limit. "
            "It automatically matches settled Aevum transactions against internal ERP records, flags mismatches in plain English, and exports accounting-ready CSV reports.",
        ),
        (
            "architecture",
            "Our contract compiles strictly for the Shanghai EVM with zero Cancun opcodes and solves all documented starter-kit risks, "
            "featuring instant owner revocation, expected-amount dust protection, and live transaction hashes verified on Aevum Explorer.",
        ),
        (
            "closing",
            "All contracts, tests, batch settlements, and gasless EIP-3009 proofs are live on QDay Aevum testnet right now. Thanks for watching AevumDesk AI!",
        ),
    ]

    with tempfile.TemporaryDirectory(prefix="aevum_vid_") as td:
        tmp = Path(td)
        slides = {
            "title": tmp / "01_title.png",
            "copilot": tmp / "02_copilot.png",
            "settlement": tmp / "03_settlement.png",
            "reconcile": tmp / "04_reconcile.png",
            "architecture": tmp / "05_architecture.png",
            "closing": tmp / "06_closing.png",
        }
        make_title_slide(slides["title"])
        make_screenshot_slide(
            DOCS / "aevum-copilot.png",
            "AI FIREWALL",
            "Multi-Format Extractor & Prompt-Injection Guard",
            "Parses CSV, JSON, and Slack/email requests while blocking overrides and unapproved payees",
            slides["copilot"],
        )
        make_screenshot_slide(
            DOCS / "aevum-settlement.png",
            "BATCH & EIP-3009",
            "Scoped Vault Payouts & Gasless Settlement Desk",
            "Atomic batchSettleAgent + zero-gas tUSD8 ReceiveWithAuthorization on Chain 44005",
            slides["settlement"],
        )
        make_screenshot_slide(
            DOCS / "aevum-reconcile.png",
            "RECONCILIATION",
            "Chunked Aevum Event Audit (<=1,000 Blocks/Call)",
            "Matches on-chain InvoiceSettled receipts against ERP ledger with CSV export",
            slides["reconcile"],
        )
        make_screenshot_slide(
            DOCS / "aevum-architecture.png",
            "SHANGHAI EVM",
            "Starter-Kit Security Fixes & Live Explorer Proofs",
            "Solidity 0.8.24 Shanghai-safe bytecode + deployed AevumTreasuryVault contract registry",
            slides["architecture"],
        )
        make_closing_slide(slides["closing"])

        segment_files = []
        total_sec = 0.0
        for idx, (key, narration) in enumerate(scenes, start=1):
            mp3 = tmp / f"seg_{idx:02d}.mp3"
            seg_mp4 = tmp / f"seg_{idx:02d}.mp4"
            await synth(narration, mp3)
            dur = get_duration(mp3) + 0.45
            total_sec += dur
            subprocess.run(
                [
                    str(FFMPEG),
                    "-y",
                    "-loop", "1",
                    "-i", str(slides[key]),
                    "-i", str(mp3),
                    "-c:v", "libx264",
                    "-tune", "stillimage",
                    "-preset", "veryfast",
                    "-pix_fmt", "yuv420p",
                    "-r", "30",
                    "-c:a", "aac",
                    "-b:a", "192k",
                    "-t", f"{dur:.2f}",
                    "-shortest",
                    str(seg_mp4),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            segment_files.append(seg_mp4)
            print(f"Rendered segment {idx}/{len(scenes)} ({key}): {dur:.1f}s")

        concat_txt = tmp / "concat.txt"
        concat_txt.write_text("\n".join(f"file '{p.as_posix()}'" for p in segment_files), encoding="utf-8")
        out_mp4 = DOCS / "aevum-desk-demo.mp4"
        subprocess.run(
            [
                str(FFMPEG),
                "-y",
                "-f", "concat",
                "-safe", "0",
                "-i", str(concat_txt),
                "-c", "copy",
                "-movflags", "+faststart",
                str(out_mp4),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        size_mb = out_mp4.stat().st_size / (1024 * 1024)
        print(f"DONE: {out_mp4} ({size_mb:.2f} MB, {total_sec:.1f}s)")


if __name__ == "__main__":
    asyncio.run(main())
