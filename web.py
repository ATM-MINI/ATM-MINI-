from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
import secrets
import shutil
import socket
import sqlite3
import time
from functools import wraps

from flask import Flask, jsonify, render_template, request, session

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "bank.db")
LEGACY_DB_PATH = os.path.join(BASE_DIR, "atm_data.db")
DEFAULT_PIN = "123456"
ADMIN_UNBLOCK_PIN = "999999"
MAX_PIN_ATTEMPTS = 3
INITIAL_BALANCE = 1_000_000
SESSION_IDLE_TIMEOUT_SECONDS = 5 * 60
WIB_TZ = timezone(timedelta(hours=7))

BANK_CARD_LENGTHS = {
    "BRI": 15,
    "BCA": 10,
    "MANDIRI": 13,
    "BNI": 10,
    "BSI": 10,
}

BANK_CARD_PREFIXES = {
    "BRI": "0021",
    "BCA": "5289",
    "MANDIRI": "1320",
    "BNI": "0194",
    "BSI": "7110",
}

ALLOWED_CARD_LENGTHS = {10, 13, 15, 16}

BANKS = {
    "BRI": {
        "code": "BRI",
        "name": "Bank BRI",
        "legal_name": "PT BANK RAKYAT INDONESIA (PERSERO) TBK",
        "terminal_id": "ATM-BRI-0412",
        "location": "ATM MINI BRI DIGITAL",
    },
    "BCA": {
        "code": "BCA",
        "name": "Bank BCA",
        "legal_name": "PT BANK CENTRAL ASIA TBK",
        "terminal_id": "ATM-BCA-0821",
        "location": "ATM MINI BCA DIGITAL",
    },
    "MANDIRI": {
        "code": "MANDIRI",
        "name": "Bank Mandiri",
        "legal_name": "PT BANK MANDIRI (PERSERO) TBK",
        "terminal_id": "ATM-MDR-0319",
        "location": "ATM MINI MANDIRI DIGITAL",
    },
    "BNI": {
        "code": "BNI",
        "name": "Bank BNI",
        "legal_name": "PT BANK NEGARA INDONESIA (PERSERO) TBK",
        "terminal_id": "ATM-BNI-0654",
        "location": "ATM MINI BNI DIGITAL",
    },
    "BSI": {
        "code": "BSI",
        "name": "Bank BSI",
        "legal_name": "PT BANK SYARIAH INDONESIA TBK",
        "terminal_id": "ATM-BSI-0907",
        "location": "ATM MINI BSI DIGITAL",
    },
}

app = Flask(__name__, template_folder="templates", static_folder="static")
app.secret_key = os.environ.get("ATM_SECRET_KEY", "atm-mini-bca-dev-secret-key-2026")


@contextmanager
def get_db():
    """Open a SQLite connection, manage transaction commit/rollback, and always close."""
    conn = sqlite3.connect(DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    """Create centralized bank.db tables, migrate legacy atm_data.db if present, and seed bank demo cards."""
    if not os.path.exists(DB_PATH) and os.path.exists(LEGACY_DB_PATH):
        shutil.copy2(LEGACY_DB_PATH, DB_PATH)

    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS accounts (
                card_number TEXT PRIMARY KEY,
                pin TEXT NOT NULL,
                balance INTEGER NOT NULL,
                holder_name TEXT NOT NULL,
                bank_code TEXT NOT NULL DEFAULT 'BCA',
                created_at TEXT NOT NULL,
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                is_blocked INTEGER NOT NULL DEFAULT 0
            )
            """
        )
        existing_cols = {
            row["name"] for row in conn.execute("PRAGMA table_info(accounts)").fetchall()
        }
        if "failed_attempts" not in existing_cols:
            conn.execute("ALTER TABLE accounts ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0")
        if "is_blocked" not in existing_cols:
            conn.execute("ALTER TABLE accounts ADD COLUMN is_blocked INTEGER NOT NULL DEFAULT 0")
        if "bank_code" not in existing_cols:
            conn.execute("ALTER TABLE accounts ADD COLUMN bank_code TEXT NOT NULL DEFAULT 'BCA'")

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ref_no TEXT NOT NULL,
                card_number TEXT NOT NULL,
                tx_type TEXT NOT NULL,
                amount INTEGER NOT NULL,
                direction TEXT NOT NULL,
                target_account TEXT DEFAULT '',
                balance_after INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (card_number) REFERENCES accounts(card_number)
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS notifications (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                card_number TEXT NOT NULL,
                sender_card TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                amount INTEGER NOT NULL,
                message TEXT NOT NULL,
                is_read INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                FOREIGN KEY (card_number) REFERENCES accounts(card_number)
            )
            """
        )

        # Seed realistic per-bank demo cards and sample transfer target if not present
        demo_accounts = [
            ("002101001234501", DEFAULT_PIN, INITIAL_BALANCE, "NASABAH DEMO BRI", "BRI"),
            ("5289102938", DEFAULT_PIN, INITIAL_BALANCE, "NASABAH DEMO BCA", "BCA"),
            ("1320012345678", DEFAULT_PIN, INITIAL_BALANCE, "NASABAH DEMO MANDIRI", "MANDIRI"),
            ("0194567890", DEFAULT_PIN, INITIAL_BALANCE, "NASABAH DEMO BNI", "BNI"),
            ("7110234567", DEFAULT_PIN, INITIAL_BALANCE, "NASABAH DEMO BSI", "BSI"),
            ("8820192837", DEFAULT_PIN, INITIAL_BALANCE, "ANDI PRATAMA", "BCA"),
            ("5289102938475610", DEFAULT_PIN, INITIAL_BALANCE, "NASABAH PRIORITAS", "BCA"),
        ]
        created_at = now_wib_str()
        for card_no, pin, bal, name, b_code in demo_accounts:
            conn.execute(
                """
                INSERT OR IGNORE INTO accounts (
                    card_number, pin, balance, holder_name, bank_code, created_at, failed_attempts, is_blocked
                )
                VALUES (?, ?, ?, ?, ?, ?, 0, 0)
                """,
                (card_no, pin, bal, name, b_code, created_at),
            )


def now_wib_str() -> str:
    """Return formatted WIB timestamp for receipts and transaction history."""
    return datetime.now(WIB_TZ).strftime("%d/%m/%Y %H:%M:%S")


def get_active_bank() -> dict:
    """Return metadata for the currently selected bank in session."""
    bank_code = (session.get("bank") or "BCA").upper()
    return BANKS.get(bank_code, BANKS["BCA"])


def generate_ref_no(bank_code: str = "BCA") -> str:
    """Generate a unique ATM transaction reference code."""
    stamp = datetime.now(WIB_TZ).strftime("%y%m%d%H%M")
    return f"{bank_code}{stamp}{secrets.token_hex(2).upper()}"


def mask_card(card_number: str) -> str:
    """Mask middle digits of a card number of any bank length for display."""
    clean = str(card_number or "")
    if len(clean) <= 8:
        return clean
    stars = "*" * max(2, len(clean) - 8)
    return f"{clean[:4]} {stars} {clean[-4:]}"


def format_card_spaced(card_number: str) -> str:
    """Format a card number of any length into groups of 4."""
    clean = str(card_number or "")
    return " ".join(clean[i : i + 4] for i in range(0, len(clean), 4))


def format_rupiah(amount: int) -> str:
    """Format integer Rupiah amount with dot thousand separators."""
    return f"Rp {int(amount):,}".replace(",", ".")


def generate_unique_card_number(conn: sqlite3.Connection, bank_code: str) -> str:
    """Generate a unique card number matching the bank's real-life digit length."""
    target_len = BANK_CARD_LENGTHS.get(bank_code, 10)
    prefix = BANK_CARD_PREFIXES.get(bank_code, "5289")
    for _ in range(100):
        suffix_len = max(1, target_len - len(prefix))
        suffix = "".join(str(secrets.randbelow(10)) for _ in range(suffix_len))
        candidate = (prefix + suffix)[:target_len]
        exists = conn.execute(
            "SELECT 1 FROM accounts WHERE card_number = ?", (candidate,)
        ).fetchone()
        if not exists:
            return candidate
    raise RuntimeError("Gagal membuat nomor kartu unik.")


def get_unread_notifications(conn: sqlite3.Connection, card_number: str) -> list[dict]:
    """Fetch unread incoming transfer notifications ordered newest first."""
    rows = conn.execute(
        """
        SELECT id, sender_card, sender_name, amount, message, is_read, created_at
        FROM notifications
        WHERE card_number = ? AND is_read = 0
        ORDER BY id DESC
        """,
        (card_number,),
    ).fetchall()
    return [dict(row) for row in rows]


def get_recent_notifications(conn: sqlite3.Connection, card_number: str, limit: int = 15) -> list[dict]:
    """Fetch recent incoming transfer notifications (read and unread)."""
    rows = conn.execute(
        """
        SELECT id, sender_card, sender_name, amount, message, is_read, created_at
        FROM notifications
        WHERE card_number = ?
        ORDER BY id DESC
        LIMIT ?
        """,
        (card_number, limit),
    ).fetchall()
    return [dict(row) for row in rows]


def derive_holder_name(card_number: str) -> str:
    """Derive a deterministic customer label for any valid 16-digit card."""
    if card_number == "5289102938475610":
        return "NASABAH PRIORITAS"
    return f"NASABAH #{card_number[-4:]}"


def clean_digits(raw: str) -> str:
    """Strip spaces and hyphens from numeric user inputs."""
    return "".join(ch for ch in (raw or "").strip() if ch.isdigit())


def parse_positive_amount(raw_amount) -> tuple[int | None, str | None]:
    """Validate and parse a positive integer Rupiah amount."""
    if raw_amount is None or str(raw_amount).strip() == "":
        return None, "Masukkan nominal transaksi terlebih dahulu."
    cleaned = str(raw_amount).replace(".", "").replace(",", "").strip()
    if not cleaned.isdigit():
        return None, "Nominal harus berupa angka bulat positif."
    amount = int(cleaned)
    if amount <= 0:
        return None, "Nominal harus lebih besar dari Rp 0."
    if amount > 100_000_000:
        return None, "Nominal melebihi batas maksimum per transaksi (Rp 100.000.000)."
    return amount, None


def get_account_mutations(conn: sqlite3.Connection, card_number: str) -> list[dict]:
    """Fetch transaction history ordered newest first."""
    rows = conn.execute(
        """
        SELECT id, ref_no, tx_type, amount, direction, target_account, balance_after, created_at
        FROM transactions
        WHERE card_number = ?
        ORDER BY id DESC
        """,
        (card_number,),
    ).fetchall()
    return [dict(row) for row in rows]


def build_receipt(
    ref_no: str,
    card_number: str,
    tx_type: str,
    amount: int,
    balance_after: int,
    created_at: str,
    target_account: str = "",
    note: str = "",
) -> dict:
    """Build a uniform digital receipt payload for the frontend."""
    bank = get_active_bank()
    return {
        "ref_no": ref_no,
        "created_at": created_at,
        "masked_card": mask_card(card_number),
        "tx_type": tx_type,
        "amount": amount,
        "admin_fee": 0,
        "target_account": target_account,
        "balance_after": balance_after,
        "note": note,
        "bank_code": bank["code"],
        "bank_legal_name": bank["legal_name"],
        "terminal_id": bank["terminal_id"],
        "location": bank["location"],
    }


def clear_card_session() -> None:
    """Clear active card session while preserving selected bank theme."""
    bank = session.get("bank")
    session.clear()
    if bank:
        session["bank"] = bank


def is_session_idle_expired() -> bool:
    """Return True when the authenticated ATM session has been idle for 5 minutes or more."""
    last_activity = session.get("last_activity")
    if last_activity is None:
        return False
    try:
        return (int(time.time()) - int(last_activity)) >= SESSION_IDLE_TIMEOUT_SECONDS
    except (TypeError, ValueError):
        return False


def remaining_session_seconds() -> int:
    """Return remaining seconds before idle auto-logout."""
    last_activity = session.get("last_activity")
    if last_activity is None:
        return SESSION_IDLE_TIMEOUT_SECONDS
    try:
        elapsed = max(0, int(time.time()) - int(last_activity))
        return max(0, SESSION_IDLE_TIMEOUT_SECONDS - elapsed)
    except (TypeError, ValueError):
        return SESSION_IDLE_TIMEOUT_SECONDS


def login_required(fn):
    """Require an active, non-expired ATM card session for protected API routes."""

    @wraps(fn)
    def wrapper(*args, **kwargs):
        card_number = session.get("card_number")
        if not card_number:
            return jsonify({"ok": False, "message": "Sesi ATM berakhir. Silakan masukkan kartu Anda."}), 401
        if is_session_idle_expired():
            clear_card_session()
            return jsonify({
                "ok": False,
                "code": "SESSION_TIMEOUT",
                "message": "Sesi otomatis keluar karena ATM tidak digunakan selama 5 menit.",
            }), 401
        # Passive background notification polling must not reset the 5-minute idle timer.
        if request.endpoint != "api_notifications":
            session["last_activity"] = int(time.time())
        return fn(card_number, *args, **kwargs)

    return wrapper


def execute_balance_tx(
    card_number: str,
    tx_type: str,
    amount: int,
    direction: str,
    target_account: str = "",
) -> tuple[dict, int]:
    """Atomically update account balance, insert mutation record, and return receipt payload."""
    created_at = now_wib_str()
    bank = get_active_bank()
    ref_no = generate_ref_no(bank["code"])

    with get_db() as conn:
        account = conn.execute(
            "SELECT card_number, balance, holder_name FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not account:
            return {"ok": False, "message": "Rekening tidak ditemukan."}, 404

        current_balance = account["balance"]
        if direction == "debit":
            if amount > current_balance:
                return {
                    "ok": False,
                    "code": "INSUFFICIENT_BALANCE",
                    "message": "Saldo Tidak Cukup",
                    "balance": current_balance,
                }, 400
            new_balance = current_balance - amount
        else:
            new_balance = current_balance + amount

        conn.execute(
            "UPDATE accounts SET balance = ? WHERE card_number = ?",
            (new_balance, card_number),
        )
        conn.execute(
            """
            INSERT INTO transactions (
                ref_no, card_number, tx_type, amount, direction, target_account, balance_after, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (ref_no, card_number, tx_type, amount, direction, target_account, new_balance, created_at),
        )
        mutations = get_account_mutations(conn, card_number)

    receipt = build_receipt(
        ref_no=ref_no,
        card_number=card_number,
        tx_type=tx_type,
        amount=amount,
        balance_after=new_balance,
        created_at=created_at,
        target_account=target_account,
    )
    return {
        "ok": True,
        "message": f"{tx_type} berhasil diproses.",
        "balance": new_balance,
        "receipt": receipt,
        "mutations": mutations,
    }, 200


@app.route("/")
def index():
    """Render the single-page ATM Mini interface."""
    return render_template("index.html")


@app.route("/api/bank", methods=["POST"])
def api_select_bank():
    """Persist selected bank code in the current session."""
    data = request.get_json(silent=True) or {}
    bank_code = str(data.get("bank", "")).strip().upper()
    if bank_code not in BANKS:
        return jsonify({"ok": False, "message": "Bank tidak valid."}), 400
    session["bank"] = bank_code
    return jsonify({"ok": True, "bank": bank_code})


@app.route("/api/session", methods=["GET"])
def api_session():
    """Return current authenticated ATM session state if logged in and not idle-expired."""
    card_number = session.get("card_number")
    selected_bank = session.get("bank")
    if not card_number:
        return jsonify({
            "ok": True,
            "authenticated": False,
            "bank": selected_bank,
            "idle_timeout_seconds": SESSION_IDLE_TIMEOUT_SECONDS,
        })

    if is_session_idle_expired():
        clear_card_session()
        return jsonify({
            "ok": True,
            "authenticated": False,
            "expired": True,
            "bank": selected_bank,
            "idle_timeout_seconds": SESSION_IDLE_TIMEOUT_SECONDS,
            "message": "Sesi otomatis keluar karena ATM tidak digunakan selama 5 menit.",
        })

    with get_db() as conn:
        account = conn.execute(
            "SELECT card_number, balance, holder_name, bank_code FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not account:
            session.clear()
            return jsonify({"ok": True, "authenticated": False, "bank": selected_bank})
        mutations = get_account_mutations(conn, card_number)
        notifications = get_unread_notifications(conn, card_number)

    return jsonify(
        {
            "ok": True,
            "authenticated": True,
            "bank": selected_bank or account["bank_code"] or "BCA",
            "idle_timeout_seconds": SESSION_IDLE_TIMEOUT_SECONDS,
            "idle_remaining_seconds": remaining_session_seconds(),
            "account": {
                "raw_card_number": account["card_number"],
                "card_number": format_card_spaced(account["card_number"]),
                "masked_card": mask_card(account["card_number"]),
                "holder_name": account["holder_name"],
                "bank_code": account["bank_code"],
                "balance": account["balance"],
            },
            "mutations": mutations,
            "notifications": notifications,
        }
    )


@app.route("/api/session/ping", methods=["POST"])
@login_required
def api_session_ping(card_number: str):
    """Refresh server-side idle timer when the user actively interacts with the ATM."""
    return jsonify({
        "ok": True,
        "idle_timeout_seconds": SESSION_IDLE_TIMEOUT_SECONDS,
        "idle_remaining_seconds": remaining_session_seconds(),
    })


@app.route("/api/card-status", methods=["GET"])
def api_card_status():
    """Return persisted attempt count and block status for a valid card number."""
    card_number = clean_digits(request.args.get("card_number", ""))
    if len(card_number) not in ALLOWED_CARD_LENGTHS:
        return jsonify({"ok": True, "exists": False, "is_blocked": False, "failed_attempts": 0, "max_attempts": MAX_PIN_ATTEMPTS})

    with get_db() as conn:
        account = conn.execute(
            "SELECT failed_attempts, is_blocked FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
    if not account:
        return jsonify({"ok": True, "exists": False, "is_blocked": False, "failed_attempts": 0, "max_attempts": MAX_PIN_ATTEMPTS})

    return jsonify(
        {
            "ok": True,
            "exists": True,
            "is_blocked": bool(account["is_blocked"]),
            "failed_attempts": account["failed_attempts"],
            "max_attempts": MAX_PIN_ATTEMPTS,
        }
    )


@app.route("/api/unblock", methods=["POST"])
def api_unblock():
    """Unblock a blocked card when the valid 6-digit Admin PIN (999999) is provided."""
    data = request.get_json(silent=True) or {}
    card_number = clean_digits(data.get("card_number", ""))
    admin_pin = clean_digits(data.get("admin_pin", ""))

    if len(card_number) not in ALLOWED_CARD_LENGTHS:
        return jsonify({"ok": False, "message": "Nomor kartu tidak valid (harus 10, 13, 15, atau 16 digit)."}), 400
    if len(admin_pin) != 6:
        return jsonify({"ok": False, "blocked": True, "message": "PIN Admin harus 6 digit angka."}), 400

    with get_db() as conn:
        account = conn.execute(
            "SELECT card_number, is_blocked FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not account:
            return jsonify({"ok": False, "message": "Nomor kartu tidak ditemukan."}), 404

        if admin_pin != ADMIN_UNBLOCK_PIN:
            return jsonify(
                {
                    "ok": False,
                    "blocked": bool(account["is_blocked"]),
                    "message": "PIN Admin salah! Kartu tetap terblokir.",
                }
            ), 401

        conn.execute(
            "UPDATE accounts SET is_blocked = 0, failed_attempts = 0 WHERE card_number = ?",
            (card_number,),
        )

    return jsonify(
        {
            "ok": True,
            "blocked": False,
            "failed_attempts": 0,
            "message": "Blokir kartu berhasil dibuka. Silakan login kembali dengan PIN Anda.",
        }
    )


@app.route("/api/register", methods=["POST"])
def api_register():
    """Create a new user ATM card in centralized bank.db (custom or auto-generated card number) with Rp 1.000.000 initial balance."""
    data = request.get_json(silent=True) or {}
    holder_name = " ".join(str(data.get("holder_name", "")).strip().split()).upper()
    custom_card = clean_digits(data.get("card_number", ""))
    pin = clean_digits(data.get("pin", ""))
    confirm_pin = clean_digits(data.get("confirm_pin", ""))
    bank_code = str(data.get("bank", session.get("bank") or "BCA")).strip().upper()

    if bank_code not in BANKS:
        return jsonify({"ok": False, "message": "Bank tidak valid."}), 400
    expected_len = BANK_CARD_LENGTHS.get(bank_code, 10)
    if custom_card and len(custom_card) != expected_len:
        return jsonify({
            "ok": False,
            "message": f"Nomor kartu {BANKS[bank_code]['name']} harus terdiri dari {expected_len} digit angka.",
        }), 400
    if len(holder_name) < 2 or len(holder_name) > 40:
        return jsonify({"ok": False, "message": "Nama pemilik kartu harus 2 sampai 40 karakter."}), 400
    if len(pin) != 6:
        return jsonify({"ok": False, "message": "PIN harus terdiri dari 6 digit angka."}), 400
    if confirm_pin and confirm_pin != pin:
        return jsonify({"ok": False, "message": "Konfirmasi PIN tidak cocok."}), 400

    created_at = now_wib_str()
    ref_no = generate_ref_no(bank_code)

    with get_db() as conn:
        if custom_card:
            exists = conn.execute(
                "SELECT 1 FROM accounts WHERE card_number = ?", (custom_card,)
            ).fetchone()
            if exists:
                return jsonify({
                    "ok": False,
                    "message": "Nomor kartu tersebut sudah terdaftar. Gunakan nomor lain.",
                }), 409
            card_number = custom_card
        else:
            card_number = generate_unique_card_number(conn, bank_code)
        conn.execute(
            """
            INSERT INTO accounts (
                card_number, pin, balance, holder_name, bank_code, created_at, failed_attempts, is_blocked
            )
            VALUES (?, ?, ?, ?, ?, ?, 0, 0)
            """,
            (card_number, pin, INITIAL_BALANCE, holder_name, bank_code, created_at),
        )
        conn.execute(
            """
            INSERT INTO transactions (
                ref_no, card_number, tx_type, amount, direction, target_account, balance_after, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (ref_no, card_number, "Pembukaan Kartu Baru", INITIAL_BALANCE, "credit", BANKS[bank_code]["name"], INITIAL_BALANCE, created_at),
        )

    return jsonify(
        {
            "ok": True,
            "message": f"Kartu ATM {BANKS[bank_code]['name']} berhasil dibuat!",
            "account": {
                "raw_card_number": card_number,
                "card_number": format_card_spaced(card_number),
                "masked_card": mask_card(card_number),
                "holder_name": holder_name,
                "bank_code": bank_code,
                "bank_name": BANKS[bank_code]["name"],
                "digit_length": len(card_number),
                "balance": INITIAL_BALANCE,
                "created_at": created_at,
            },
        }
    ), 201


@app.route("/api/login", methods=["POST"])
def api_login():
    """Authenticate a bank card number and 6-digit PIN, enforcing 3-strike blocking."""
    data = request.get_json(silent=True) or {}
    card_number = clean_digits(data.get("card_number", ""))
    pin = clean_digits(data.get("pin", ""))
    bank_code = str(data.get("bank", session.get("bank") or "BCA")).strip().upper()
    if bank_code not in BANKS:
        bank_code = "BCA"

    expected_len = BANK_CARD_LENGTHS.get(bank_code, 10)
    if len(card_number) not in ALLOWED_CARD_LENGTHS:
        return jsonify({
            "ok": False,
            "message": f"Nomor kartu {BANKS[bank_code]['name']} harus {expected_len} digit (atau kartu 10/13/15/16 digit yang terdaftar).",
        }), 400
    if len(pin) != 6:
        return jsonify({"ok": False, "message": "PIN harus terdiri dari 6 digit angka."}), 400

    with get_db() as conn:
        account = conn.execute(
            """
            SELECT card_number, pin, balance, holder_name, bank_code, failed_attempts, is_blocked
            FROM accounts
            WHERE card_number = ?
            """,
            (card_number,),
        ).fetchone()

        if account is None:
            if len(card_number) not in (expected_len, 16):
                return jsonify({
                    "ok": False,
                    "message": f"Kartu belum terdaftar. Untuk {BANKS[bank_code]['name']}, masukkan {expected_len} digit atau buat kartu baru.",
                }), 404
            holder_name = derive_holder_name(card_number)
            conn.execute(
                """
                INSERT INTO accounts (
                    card_number, pin, balance, holder_name, bank_code, created_at, failed_attempts, is_blocked
                )
                VALUES (?, ?, ?, ?, ?, ?, 0, 0)
                """,
                (card_number, DEFAULT_PIN, INITIAL_BALANCE, holder_name, bank_code, now_wib_str()),
            )
            account = conn.execute(
                """
                SELECT card_number, pin, balance, holder_name, bank_code, failed_attempts, is_blocked
                FROM accounts
                WHERE card_number = ?
                """,
                (card_number,),
            ).fetchone()

        if account["is_blocked"]:
            return jsonify(
                {
                    "ok": False,
                    "blocked": True,
                    "failed_attempts": MAX_PIN_ATTEMPTS,
                    "max_attempts": MAX_PIN_ATTEMPTS,
                    "message": "Kartu Anda Terblokir, Silahkan Hubungi Bank",
                }
            ), 403

        if pin != account["pin"]:
            new_attempts = account["failed_attempts"] + 1
            if new_attempts >= MAX_PIN_ATTEMPTS:
                conn.execute(
                    "UPDATE accounts SET failed_attempts = ?, is_blocked = 1 WHERE card_number = ?",
                    (MAX_PIN_ATTEMPTS, card_number),
                )
                return jsonify(
                    {
                        "ok": False,
                        "blocked": True,
                        "failed_attempts": MAX_PIN_ATTEMPTS,
                        "max_attempts": MAX_PIN_ATTEMPTS,
                        "message": "Kartu Anda Terblokir, Silahkan Hubungi Bank",
                    }
                ), 403

            conn.execute(
                "UPDATE accounts SET failed_attempts = ? WHERE card_number = ?",
                (new_attempts, card_number),
            )
            return jsonify(
                {
                    "ok": False,
                    "blocked": False,
                    "failed_attempts": new_attempts,
                    "max_attempts": MAX_PIN_ATTEMPTS,
                    "message": f"PIN salah! Percobaan {new_attempts} dari {MAX_PIN_ATTEMPTS}",
                }
            ), 401

        conn.execute(
            "UPDATE accounts SET failed_attempts = 0, is_blocked = 0 WHERE card_number = ?",
            (card_number,),
        )
        holder_name = account["holder_name"]
        balance = account["balance"]
        acct_bank_code = account["bank_code"]
        mutations = get_account_mutations(conn, card_number)
        notifications = get_unread_notifications(conn, card_number)

    session["card_number"] = card_number
    session["bank"] = bank_code
    session["last_activity"] = int(time.time())
    return jsonify(
        {
            "ok": True,
            "message": "Login berhasil.",
            "bank": bank_code,
            "idle_timeout_seconds": SESSION_IDLE_TIMEOUT_SECONDS,
            "idle_remaining_seconds": SESSION_IDLE_TIMEOUT_SECONDS,
            "failed_attempts": 0,
            "blocked": False,
            "account": {
                "raw_card_number": card_number,
                "card_number": format_card_spaced(card_number),
                "masked_card": mask_card(card_number),
                "holder_name": holder_name,
                "bank_code": acct_bank_code,
                "balance": balance,
            },
            "mutations": mutations,
            "notifications": notifications,
        }
    )


@app.route("/api/balance", methods=["GET"])
@login_required
def api_balance(card_number: str):
    """Fetch latest account balance and optional balance-inquiry receipt."""
    with get_db() as conn:
        account = conn.execute(
            "SELECT card_number, balance, holder_name FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
    if not account:
        session.clear()
        return jsonify({"ok": False, "message": "Rekening tidak ditemukan."}), 404

    checked_at = now_wib_str()
    bank = get_active_bank()
    return jsonify(
        {
            "ok": True,
            "balance": account["balance"],
            "checked_at": checked_at,
            "receipt": build_receipt(
                ref_no=generate_ref_no(bank["code"]),
                card_number=card_number,
                tx_type="INFORMASI SALDO",
                amount=account["balance"],
                balance_after=account["balance"],
                created_at=checked_at,
            ),
        }
    )


@app.route("/api/withdraw", methods=["POST"])
@login_required
def api_withdraw(card_number: str):
    """Process cash withdrawal and return updated balance, receipt, and mutations."""
    data = request.get_json(silent=True) or {}
    amount, error = parse_positive_amount(data.get("amount"))
    if error:
        return jsonify({"ok": False, "message": error}), 400

    payload, status = execute_balance_tx(
        card_number=card_number,
        tx_type="Tarik Tunai",
        amount=amount,
        direction="debit",
    )
    return jsonify(payload), status


@app.route("/api/deposit", methods=["POST"])
@login_required
def api_deposit(card_number: str):
    """Process cash deposit and return updated balance, receipt, and mutations."""
    data = request.get_json(silent=True) or {}
    amount, error = parse_positive_amount(data.get("amount"))
    if error:
        return jsonify({"ok": False, "message": error}), 400

    payload, status = execute_balance_tx(
        card_number=card_number,
        tx_type="Setor Tunai",
        amount=amount,
        direction="credit",
    )
    return jsonify(payload), status


TRANSFER_ADMIN_FEES = {
    "sesama": 0,
    "bank_lain": 6_500,
    "ewallet": 1_000,
    "luar_negeri": 50_000,
}

EXCHANGE_RATES = {
    "USD": 15_800,
    "SGD": 11_800,
    "EUR": 17_200,
    "GBP": 20_100,
    "JPY": 105,
    "AUD": 10_500,
    "MYR": 3_400,
    "THB": 445,
    "CNY": 2_180,
    "KRW": 12,
}

DEST_BANKS = ["BCA", "BRI", "Mandiri", "BNI", "BSI", "CIMB Niaga", "Danamon", "Permata", "BTN", "Mega"]
DEST_EWALLETS = ["DANA", "GoPay", "OVO", "ShopeePay", "LinkAja"]
DEST_COUNTRIES = {
    "Amerika Serikat": "USD",
    "Singapura": "SGD",
    "Uni Eropa": "EUR",
    "Inggris": "GBP",
    "Jepang": "JPY",
    "Australia": "AUD",
    "Malaysia": "MYR",
    "Thailand": "THB",
    "Tiongkok": "CNY",
    "Korea Selatan": "KRW",
}


def derive_target_name(target_account: str, transfer_type: str) -> str:
    """Generate a deterministic recipient name from the target account/phone number."""
    first_names = ["ANDI", "BUDI", "CITRA", "DEWI", "EKO", "FITRI", "GALIH", "HANA", "IRFAN", "JOKO",
                   "KARINA", "LINA", "MAYA", "NITA", "OSCAR", "PUTRI", "RIZKY", "SARI", "TONO", "ULI"]
    last_names = ["PRATAMA", "SAPUTRA", "LESTARI", "WIBOWO", "SUSANTO", "KURNIAWAN", "RAHAYU",
                  "HIDAYAT", "PURNAMA", "ANGGRAINI", "NUGROHO", "SETIAWAN", "WAHYUDI", "HARTONO"]
    seed = sum(ord(c) for c in target_account)
    first = first_names[seed % len(first_names)]
    last = last_names[(seed * 7) % len(last_names)]
    return f"{first} {last}"


@app.route("/api/transfer-info", methods=["GET"])
@login_required
def api_transfer_info(card_number: str):
    """Return transfer configuration data (banks, e-wallets, countries, exchange rates)."""
    return jsonify({
        "ok": True,
        "admin_fees": TRANSFER_ADMIN_FEES,
        "exchange_rates": EXCHANGE_RATES,
        "dest_banks": DEST_BANKS,
        "dest_ewallets": DEST_EWALLETS,
        "dest_countries": DEST_COUNTRIES,
    })


@app.route("/api/transfer-lookup", methods=["POST"])
@login_required
def api_transfer_lookup(card_number: str):
    """Look up recipient name from centralized bank.db for card transfers or generate label for external transfers."""
    data = request.get_json(silent=True) or {}
    target_account = clean_digits(data.get("target_account", ""))
    transfer_type = str(data.get("transfer_type", "sesama")).strip()
    if not target_account:
        return jsonify({"ok": False, "message": "Nomor tujuan tidak boleh kosong."}), 400

    if transfer_type in ("sesama", "bank_lain"):
        if target_account == card_number:
            return jsonify({"ok": False, "message": "Nomor kartu tujuan tidak boleh sama dengan kartu Anda."}), 400
        with get_db() as conn:
            target = conn.execute(
                "SELECT card_number, holder_name, bank_code FROM accounts WHERE card_number = ?",
                (target_account,),
            ).fetchone()
        if not target:
            return jsonify({"ok": False, "code": "CARD_NOT_FOUND", "message": "Kartu tidak ditemukan"}), 404
        return jsonify({
            "ok": True,
            "target_name": target["holder_name"],
            "target_bank": target["bank_code"],
        })

    name = derive_target_name(target_account, transfer_type)
    return jsonify({"ok": True, "target_name": name})


@app.route("/api/transfer", methods=["POST"])
@login_required
def api_transfer(card_number: str):
    """Process fund transfer (all types) with PIN confirmation, real card-to-card crediting, and receiver notification."""
    data = request.get_json(silent=True) or {}
    transfer_type = str(data.get("transfer_type", "sesama")).strip()
    target_account = clean_digits(data.get("target_account", ""))
    pin = clean_digits(data.get("pin", ""))
    dest_bank = str(data.get("dest_bank", "")).strip()
    dest_ewallet = str(data.get("dest_ewallet", "")).strip()
    dest_country = str(data.get("dest_country", "")).strip()
    dest_currency = str(data.get("dest_currency", "")).strip().upper()
    swift_code = str(data.get("swift_code", "")).strip().upper()

    # Validate transfer type
    if transfer_type not in TRANSFER_ADMIN_FEES:
        return jsonify({"ok": False, "message": "Jenis transfer tidak valid."}), 400

    # Validate confirmation PIN
    if len(pin) != 6:
        return jsonify({"ok": False, "code": "INVALID_PIN", "message": "Masukkan PIN 6 digit untuk konfirmasi transfer."}), 400

    # Validate target account / phone
    if transfer_type == "ewallet":
        if len(target_account) < 10 or len(target_account) > 14:
            return jsonify({"ok": False, "message": "Nomor HP tujuan harus 10 sampai 14 digit angka."}), 400
    elif transfer_type == "luar_negeri":
        if len(target_account) < 6 or len(target_account) > 20:
            return jsonify({"ok": False, "message": "Nomor rekening tujuan harus 6 sampai 20 digit."}), 400
        if not swift_code or len(swift_code) < 8:
            return jsonify({"ok": False, "message": "Kode SWIFT harus minimal 8 karakter."}), 400
        if dest_currency not in EXCHANGE_RATES:
            return jsonify({"ok": False, "message": "Mata uang tujuan tidak didukung."}), 400
    else:
        if len(target_account) < 6 or len(target_account) > 16:
            return jsonify({"ok": False, "message": "Nomor kartu/rekening tujuan harus 6 sampai 16 digit angka."}), 400

    if transfer_type in ("sesama", "bank_lain") and target_account == card_number:
        return jsonify({"ok": False, "message": "Nomor kartu tujuan tidak boleh sama dengan kartu Anda."}), 400

    # Parse and validate amount
    amount, error = parse_positive_amount(data.get("amount"))
    if error:
        return jsonify({"ok": False, "message": error}), 400
    if amount < 10_000:
        return jsonify({"ok": False, "message": "Minimal transfer adalah Rp 10.000."}), 400

    # Calculate admin fee
    admin_fee = TRANSFER_ADMIN_FEES[transfer_type]
    total_deduction = amount + admin_fee

    # Build descriptive tx_type
    if transfer_type == "sesama":
        tx_label = "Transfer Sesama Bank"
    elif transfer_type == "bank_lain":
        tx_label = f"Transfer Bank Lain ({dest_bank})" if dest_bank else "Transfer Bank Lain"
    elif transfer_type == "ewallet":
        tx_label = f"Transfer E-Wallet ({dest_ewallet})" if dest_ewallet else "Transfer E-Wallet"
    else:
        tx_label = f"Transfer Luar Negeri ({dest_currency})" if dest_currency else "Transfer Luar Negeri"

    # Exchange rate info for international
    exchange_rate = EXCHANGE_RATES.get(dest_currency, 0) if transfer_type == "luar_negeri" else 0
    foreign_amount = round(amount / exchange_rate, 2) if exchange_rate > 0 else 0

    # Build target display string
    if transfer_type == "ewallet":
        target_display = f"{dest_ewallet} - {target_account}"
    elif transfer_type == "bank_lain":
        target_display = f"{dest_bank} - {target_account}" if dest_bank else target_account
    elif transfer_type == "luar_negeri":
        target_display = f"{target_account} (SWIFT: {swift_code})"
    else:
        target_display = target_account

    # Execute the transaction atomically in bank.db
    created_at = now_wib_str()
    bank = get_active_bank()
    ref_no = generate_ref_no(bank["code"])

    with get_db() as conn:
        account = conn.execute(
            "SELECT card_number, pin, balance, holder_name FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not account:
            return jsonify({"ok": False, "message": "Rekening tidak ditemukan."}), 404

        if pin != account["pin"]:
            return jsonify({"ok": False, "code": "INVALID_PIN", "message": "PIN konfirmasi salah."}), 401

        receiver = None
        if transfer_type in ("sesama", "bank_lain"):
            receiver = conn.execute(
                "SELECT card_number, balance, holder_name, bank_code FROM accounts WHERE card_number = ?",
                (target_account,),
            ).fetchone()
            if not receiver:
                return jsonify({"ok": False, "code": "CARD_NOT_FOUND", "message": "Kartu tidak ditemukan"}), 404
            target_name = receiver["holder_name"]
        else:
            target_name = derive_target_name(target_account, transfer_type)

        current_balance = account["balance"]
        if total_deduction > current_balance:
            return jsonify({
                "ok": False,
                "code": "INSUFFICIENT_BALANCE",
                "message": "Saldo tidak cukup",
                "balance": current_balance,
            }), 400

        new_balance = current_balance - total_deduction
        conn.execute(
            "UPDATE accounts SET balance = ? WHERE card_number = ?",
            (new_balance, card_number),
        )
        sender_target_label = f"{target_display} ({target_name})" if receiver else target_display
        conn.execute(
            """
            INSERT INTO transactions (
                ref_no, card_number, tx_type, amount, direction, target_account, balance_after, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (ref_no, card_number, tx_label, total_deduction, "debit", sender_target_label, new_balance, created_at),
        )

        # Credit receiver & insert incoming notification for card-to-card transfer
        if receiver is not None:
            receiver_new_balance = receiver["balance"] + amount
            conn.execute(
                "UPDATE accounts SET balance = ? WHERE card_number = ?",
                (receiver_new_balance, receiver["card_number"]),
            )
            sender_name = account["holder_name"]
            conn.execute(
                """
                INSERT INTO transactions (
                    ref_no, card_number, tx_type, amount, direction, target_account, balance_after, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    ref_no,
                    receiver["card_number"],
                    "Transfer Masuk",
                    amount,
                    "credit",
                    f"Dari: {sender_name} ({mask_card(card_number)})",
                    receiver_new_balance,
                    created_at,
                ),
            )
            notif_msg = f"Kamu menerima transfer {format_rupiah(amount)} dari {sender_name}"
            conn.execute(
                """
                INSERT INTO notifications (
                    card_number, sender_card, sender_name, amount, message, is_read, created_at
                )
                VALUES (?, ?, ?, ?, ?, 0, ?)
                """,
                (receiver["card_number"], card_number, sender_name, amount, notif_msg, created_at),
            )

        mutations = get_account_mutations(conn, card_number)

    receipt = build_receipt(
        ref_no=ref_no,
        card_number=card_number,
        tx_type=tx_label,
        amount=amount,
        balance_after=new_balance,
        created_at=created_at,
        target_account=target_display,
    )
    receipt["admin_fee"] = admin_fee
    receipt["target_name"] = target_name
    if transfer_type == "luar_negeri" and exchange_rate > 0:
        receipt["exchange_rate"] = exchange_rate
        receipt["foreign_amount"] = foreign_amount
        receipt["foreign_currency"] = dest_currency

    return jsonify({
        "ok": True,
        "message": f"{tx_label} berhasil diproses.",
        "balance": new_balance,
        "receipt": receipt,
        "mutations": mutations,
    }), 200


@app.route("/api/notifications", methods=["GET"])
@login_required
def api_notifications(card_number: str):
    """Return latest balance, mutations, and incoming transfer notifications for real-time LAN sync."""
    with get_db() as conn:
        account = conn.execute(
            "SELECT balance FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not account:
            return jsonify({"ok": False, "message": "Rekening tidak ditemukan."}), 404
        unread = get_unread_notifications(conn, card_number)
        recent = get_recent_notifications(conn, card_number)
        mutations = get_account_mutations(conn, card_number)
    return jsonify({
        "ok": True,
        "balance": account["balance"],
        "notifications": unread,
        "recent_notifications": recent,
        "mutations": mutations,
    })


@app.route("/api/notifications/read", methods=["POST"])
@login_required
def api_notifications_read(card_number: str):
    """Mark unread incoming transfer notifications as read."""
    data = request.get_json(silent=True) or {}
    notif_id = data.get("id")
    with get_db() as conn:
        if notif_id is not None:
            conn.execute(
                "UPDATE notifications SET is_read = 1 WHERE id = ? AND card_number = ?",
                (notif_id, card_number),
            )
        else:
            conn.execute(
                "UPDATE notifications SET is_read = 1 WHERE card_number = ? AND is_read = 0",
                (card_number,),
            )
    return jsonify({"ok": True})


@app.route("/api/mutations", methods=["GET"])
@login_required
def api_mutations(card_number: str):
    """Return persisted transaction history and current balance."""
    with get_db() as conn:
        account = conn.execute(
            "SELECT balance FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not account:
            return jsonify({"ok": False, "message": "Rekening tidak ditemukan."}), 404
        mutations = get_account_mutations(conn, card_number)
    return jsonify({"ok": True, "balance": account["balance"], "mutations": mutations})


@app.route("/api/change-pin", methods=["POST"])
@login_required
def api_change_pin(card_number: str):
    """Validate old PIN and update to a new 6-digit PIN."""
    data = request.get_json(silent=True) or {}
    old_pin = clean_digits(data.get("old_pin", ""))
    new_pin = clean_digits(data.get("new_pin", ""))
    confirm_pin = clean_digits(data.get("confirm_pin", ""))

    if len(old_pin) != 6 or len(new_pin) != 6 or len(confirm_pin) != 6:
        return jsonify({"ok": False, "message": "Semua kolom PIN harus terdiri dari 6 digit angka."}), 400
    if new_pin != confirm_pin:
        return jsonify({"ok": False, "message": "Konfirmasi PIN baru tidak cocok."}), 400
    if new_pin == old_pin:
        return jsonify({"ok": False, "message": "PIN baru harus berbeda dari PIN lama."}), 400

    with get_db() as conn:
        account = conn.execute(
            "SELECT pin, balance FROM accounts WHERE card_number = ?",
            (card_number,),
        ).fetchone()
        if not account:
            return jsonify({"ok": False, "message": "Rekening tidak ditemukan."}), 404
        if old_pin != account["pin"]:
            return jsonify({"ok": False, "message": "PIN lama yang Anda masukkan salah."}), 401
        conn.execute(
            "UPDATE accounts SET pin = ? WHERE card_number = ?",
            (new_pin, card_number),
        )
        balance = account["balance"]

    changed_at = now_wib_str()
    bank = get_active_bank()
    return jsonify(
        {
            "ok": True,
            "message": "PIN berhasil diperbarui.",
            "receipt": build_receipt(
                ref_no=generate_ref_no(bank["code"]),
                card_number=card_number,
                tx_type="GANTI PIN",
                amount=0,
                balance_after=balance,
                created_at=changed_at,
                note="PIN KARTU BERHASIL DIPERBARUI",
            ),
        }
    )


@app.route("/api/logout", methods=["POST"])
def api_logout():
    """Clear current ATM card session while preserving selected bank if desired."""
    bank = session.get("bank")
    session.clear()
    if bank:
        session["bank"] = bank
    return jsonify({"ok": True, "message": "Kartu berhasil dikeluarkan. Terima kasih."})


init_db()


def get_lan_ip() -> str:
    """Detect the local LAN IPv4 address for multi-device Wi-Fi access."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


if __name__ == "__main__":
    lan_ip = get_lan_ip()
    print(f"ATM Mini Multi-User Server berjalan di: http://127.0.0.1:5000 dan http://{lan_ip}:5000")
    app.run(debug=True, host="0.0.0.0", port=5000)
