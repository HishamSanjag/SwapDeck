import { execFile } from 'node:child_process';
import { LOGIN_SAFE_TIMEOUT_MS } from './cliRunner.ts';
import type { CliRunner } from './cliRunner.ts';
import { redactSecrets } from './redactor.ts';
import type { SessionBundle } from './sessionTransfer.ts';

export interface WslProviderImportSummary {
  imported: number;
  overwritten: number;
  skipped: number;
  activatedSlot: number | null;
  ccswapFound?: boolean;
}

export interface WslImportResult {
  ok: boolean;
  claude?: WslProviderImportSummary;
  codex?: WslProviderImportSummary;
  agy?: WslProviderImportSummary;
  warnings: string[];
  error?: string;
}

const IGNORED_DISTROS = new Set(['docker-desktop', 'docker-desktop-data']);

export function parseWslDistroList(raw: Buffer | string): string[] {
  let text: string;
  if (Buffer.isBuffer(raw)) {
    const hasNull = raw.includes(0);
    text = raw.toString(hasNull ? 'utf16le' : 'utf8');
  } else {
    text = raw;
  }
  return text
    .replace(/^\uFEFF/, '')
    .replaceAll('\u0000', '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !IGNORED_DISTROS.has(line.toLowerCase()));
}

export async function listWslDistros(
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  if (platform !== 'win32') {
    return [];
  }
  return new Promise((resolve) => {
    execFile(
      'wsl.exe',
      ['-l', '-q'],
      {
        encoding: 'buffer',
        windowsHide: true,
        timeout: 8_000,
        maxBuffer: 1024 * 1024,
      },
      (err, stdout) => {
        if (err) {
          resolve([]);
          return;
        }
        resolve(parseWslDistroList(stdout));
      },
    );
  });
}

// Self-contained Python 3 stdlib importer executed inside the target WSL distro.
// Receives JSON payload on stdin and prints ONLY a secret-free JSON summary on stdout.
export const WSL_IMPORT_PYTHON_SCRIPT = String.raw`
import base64
import datetime
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

def atomic_write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(path.parent, 0o700)
    except OSError:
        pass
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), suffix=".tmp")
    try:
        try:
            os.fchmod(fd, 0o600)
        except (AttributeError, OSError):
            pass
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise

def read_json(path: Path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None

def backup_root():
    xdg = os.environ.get("XDG_DATA_HOME", "").strip()
    if xdg:
        p = Path(os.path.expanduser(xdg))
        if p.is_absolute():
            return p / "claude-swap"
    return Path.home() / ".local" / "share" / "claude-swap"

def claude_global_config():
    cfg_dir_env = os.environ.get("CLAUDE_CONFIG_DIR", "").strip()
    base = Path(os.path.expanduser(cfg_dir_env)) if cfg_dir_env else Path.home()
    cfg_dir = base if cfg_dir_env else Path.home() / ".claude"
    legacy = cfg_dir / ".config.json"
    glob_cfg = base / ".claude.json"
    if legacy.is_file():
        try:
            if legacy.stat().st_size > 0 or not glob_cfg.exists():
                return legacy
        except OSError:
            pass
    return glob_cfg

def ensure_claude_onboarding():
    p = claude_global_config()
    if not p.exists():
        return
    data = read_json(p)
    if data is not None and "hasCompletedOnboarding" not in data:
        data["hasCompletedOnboarding"] = True
        atomic_write(p, json.dumps(data, indent=2) + "\n")

def find_ccswap():
    for name in ("ccswap", "claude-swap", "cswap"):
        hit = shutil.which(name)
        if hit:
            return hit
        local = Path.home() / ".local" / "bin" / name
        if local.is_file() and os.access(local, os.X_OK):
            return str(local)
    return None

def find_claude_slot_from_list(list_obj, target_email, target_org):
    accounts = []
    if isinstance(list_obj, dict):
        if isinstance(list_obj.get("providers"), list):
            for p in list_obj["providers"]:
                if isinstance(p, dict) and p.get("id") == "claude":
                    accounts = p.get("accounts") or []
                    break
        elif isinstance(list_obj.get("claude"), dict):
            accounts = list_obj["claude"].get("accounts") or []
        elif isinstance(list_obj.get("accounts"), list):
            accounts = list_obj["accounts"]
    for acc in accounts:
        if not isinstance(acc, dict):
            continue
        em = str(acc.get("email") or "").lower()
        org = str(acc.get("organizationUuid") or "")
        if em == target_email.lower() and (not target_org or org == target_org):
            num = acc.get("number")
            if isinstance(num, int):
                return num
    for acc in accounts:
        if isinstance(acc, dict) and str(acc.get("email") or "").lower() == target_email.lower():
            num = acc.get("number")
            if isinstance(num, int):
                return num
    return None

def claude_active_slot(list_obj):
    sections = [list_obj, list_obj.get("claude")] + list(list_obj.get("providers") or [])
    for section in sections:
        if isinstance(section, dict) and section.get("id", "claude") == "claude" and isinstance(section.get("accounts"), list):
            return next((a.get("number") for a in section["accounts"] if isinstance(a, dict) and a.get("active")), None)
    return None

def claude_live_cred_path():
    cfg_dir_env = os.environ.get("CLAUDE_CONFIG_DIR", "").strip()
    cfg_home = Path(os.path.expanduser(cfg_dir_env)) if cfg_dir_env else Path.home() / ".claude"
    secure_env = os.environ.get("CLAUDE_SECURESTORAGE_CONFIG_DIR")
    if secure_env is None:
        return cfg_home / ".credentials.json"
    if secure_env:
        return Path(os.path.expanduser(secure_env)) / ".credentials.json"
    return Path.home() / ".claude" / ".credentials.json"

def claude_expiry(cred):
    if isinstance(cred, str):
        try:
            cred = json.loads(cred)
        except ValueError:
            return None
    oauth = cred.get("claudeAiOauth") if isinstance(cred, dict) else None
    value = oauth.get("expiresAt") if isinstance(oauth, dict) else None
    return value if isinstance(value, (int, float)) else None

def claude_live_login():
    cred = read_json(claude_live_cred_path())
    account = (read_json(claude_global_config()) or {}).get("oauthAccount")
    account = account if isinstance(account, dict) else {}
    return cred, account, str(account.get("emailAddress") or ""), str(account.get("organizationUuid") or "")

def claude_is_older(entry, cred):
    ours, theirs = claude_expiry(entry.get("credentials")), claude_expiry(cred)
    return ours is not None and theirs is not None and ours < theirs

def import_claude(envelope, force, activate, warnings):
    accounts = envelope.get("accounts") or []
    if not isinstance(accounts, list) or not accounts:
        return None
    cli = find_ccswap()
    active_num = envelope.get("activeAccountNumber")
    target = next((a for a in accounts if a.get("number") == active_num), accounts[0])
    target_email = str(target.get("email") or "")
    target_org = str(target.get("organizationUuid") or "")

    live_cred, live_account, live_email, live_org = claude_live_login()
    if cli:
        # Loading an older copy of the login in use here would replace a working token.
        stale = [
            a for a in accounts
            if live_email and str(a.get("email") or "").lower() == live_email.lower()
            and str(a.get("organizationUuid") or live_org) == live_org and claude_is_older(a, live_cred)
        ]
        for a in stale:
            warnings.append(f"Kept the newer Claude sign-in already in WSL for {a.get('email')}.")
        envelope = dict(envelope, accounts=[a for a in accounts if a not in stale])
        cmd = [cli, "import", "-"]
        if force:
            cmd.append("--force")
        msg = ""
        if envelope["accounts"]:
            proc = subprocess.run(cmd, input=json.dumps(envelope) + "\n", text=True, capture_output=True)
            if proc.returncode != 0:
                raise RuntimeError((proc.stderr or proc.stdout or "ccswap import failed").strip())
            msg = (proc.stderr or proc.stdout or "").strip()
        m_imp = re.search(r"(\d+)\s+imported", msg)
        m_ovr = re.search(r"(\d+)\s+overwritten", msg)
        m_skp = re.search(r"(\d+)\s+skipped", msg)
        activated = None
        if activate and target_email:
            list_cmd = [cli, "list", "--json"]
            if Path(cli).name.lower().startswith("ccswap"):
                list_cmd.extend(["--provider", "claude"])
            ls = subprocess.run(list_cmd, text=True, capture_output=True)
            if ls.stdout.strip():
                try:
                    slot = find_claude_slot_from_list(json.loads(ls.stdout), target_email, target_org)
                    if slot is not None:
                        # A plain switch saves the outgoing login first; --force does not, so it
                        # is only for reloading the account that is already active.
                        sw_cmd = [cli, "switch", str(slot), "--json"]
                        if target not in stale and claude_active_slot(json.loads(ls.stdout)) == slot:
                            sw_cmd.insert(3, "--force")
                        sw = subprocess.run(sw_cmd, text=True, capture_output=True)
                        if sw.returncode == 0:
                            activated = slot
                        else:
                            warnings.append("Claude imported, but auto-activation failed.")
                except Exception:
                    warnings.append("Claude imported, but could not parse list output to auto-activate.")
        ensure_claude_onboarding()
        return {
            "imported": int(m_imp.group(1)) if m_imp else 0,
            "overwritten": int(m_ovr.group(1)) if m_ovr else 0,
            "skipped": int(m_skp.group(1)) if m_skp else 0,
            "activatedSlot": activated,
            "ccswapFound": True,
        }

    # Fallback: write directly to Linux/WSL ccswap store and live Claude login.
    root = backup_root()
    creds_dir = root / "credentials"
    configs_dir = root / "configs"
    seq_path = root / "sequence.json"
    seq = read_json(seq_path) or {"activeAccountNumber": None, "lastUpdated": now_iso(), "sequence": [], "accounts": {}}
    acc_map = seq.get("accounts") if isinstance(seq.get("accounts"), dict) else {}
    sequence = seq.get("sequence") if isinstance(seq.get("sequence"), list) else []
    imported = overwritten = skipped = 0
    activated = None
    active_entry = None

    def saved_cred_path(slot, email):
        return creds_dir / f".creds-{slot}-{email}.enc"

    def read_saved(slot, email):
        try:
            data = json.loads(base64.b64decode(saved_cred_path(slot, email).read_text(encoding="utf-8")).decode("utf-8"))
            return data if isinstance(data, dict) else None
        except (OSError, ValueError):
            return None

    def write_saved(slot, email, cred):
        text = cred if isinstance(cred, str) else json.dumps(cred)
        atomic_write(saved_cred_path(slot, email), base64.b64encode(text.encode("utf-8")).decode("utf-8"))

    def find_slot(email, org):
        return next((k for k, v in acc_map.items() if isinstance(v, dict) and v.get("email") == email and (v.get("organizationUuid") or "") == org), None)

    may_activate = activate or not claude_live_cred_path().exists()
    if activate and live_cred is not None:
        # Save the login in use before anything can replace it.
        if not live_email:
            may_activate = False
            warnings.append("Claude Code in WSL is signed in with a login SwapDeck cannot identify, so it was left active.")
        else:
            slot = find_slot(live_email, live_org)
            if slot is None:
                slot = str(max((int(k) for k in acc_map if str(k).isdigit()), default=0) + 1)
                acc_map[slot] = {
                    "email": live_email,
                    "uuid": live_account.get("accountUuid") or "",
                    "organizationUuid": live_org,
                    "organizationName": live_account.get("organizationName") or "",
                    "added": now_iso(),
                }
                sequence.append(int(slot))
                sequence.sort()
                atomic_write(configs_dir / f".claude-config-{slot}-{live_email}.json", json.dumps({"oauthAccount": live_account}, indent=2))
                warnings.append(f"Saved {live_email}, which was signed in to Claude Code in WSL, as #{slot}.")
            write_saved(slot, live_email, live_cred)

    for entry in accounts:
        email = str(entry.get("email") or "")
        org = str(entry.get("organizationUuid") or "")
        existing = find_slot(email, org)
        if existing is not None:
            saved = read_saved(existing, email)
            keep_local = saved is not None and claude_is_older(entry, saved)
            if not force or keep_local:
                skipped += 1
                if entry is target:
                    activated = int(existing)
                    active_entry = dict(entry, credentials=saved or entry.get("credentials"))
                continue
            slot = existing
            overwritten += 1
        else:
            desired = str(entry.get("number"))
            if desired.isdigit() and desired not in acc_map:
                slot = desired
            else:
                slot = str(max((int(k) for k in acc_map if str(k).isdigit()), default=0) + 1)
            imported += 1

        write_saved(slot, email, entry.get("credentials"))
        cfg_obj = entry.get("config") if isinstance(entry.get("config"), dict) else {}
        atomic_write(configs_dir / f".claude-config-{slot}-{email}.json", json.dumps(cfg_obj, indent=2))
        rec = {
            "email": email,
            "uuid": entry.get("uuid") or "",
            "organizationUuid": org,
            "organizationName": entry.get("organizationName") or "",
            "added": entry.get("added") or now_iso(),
        }
        if entry.get("kind") == "api_key":
            rec["kind"] = "api_key"
        if entry.get("alias"):
            rec["alias"] = entry["alias"]
        if entry.get("standby"):
            rec["standby"] = True
        acc_map[slot] = rec
        if int(slot) not in sequence:
            sequence.append(int(slot))
            sequence.sort()
        if entry is target:
            activated = int(slot)
            active_entry = entry

    seq["accounts"] = acc_map
    seq["sequence"] = sequence
    seq["lastUpdated"] = now_iso()
    if activated is not None and may_activate:
        seq["activeAccountNumber"] = activated
    atomic_write(seq_path, json.dumps(seq, indent=2) + "\n")

    live_cred_path = claude_live_cred_path()
    if active_entry is not None and may_activate:
        raw_cred = active_entry.get("credentials")
        cred_text = raw_cred if isinstance(raw_cred, str) else json.dumps(raw_cred)
        atomic_write(live_cred_path, cred_text)
        oauth_acc = (active_entry.get("config") or {}).get("oauthAccount")
        if isinstance(oauth_acc, dict):
            gcfg_path = claude_global_config()
            gcfg = read_json(gcfg_path) or {}
            gcfg["oauthAccount"] = oauth_acc
            if "hasCompletedOnboarding" not in gcfg:
                gcfg["hasCompletedOnboarding"] = True
            atomic_write(gcfg_path, json.dumps(gcfg, indent=2) + "\n")

    ensure_claude_onboarding()
    warnings.append("ccswap is not installed in this WSL distro yet; sessions were written directly to ~/.local/share/claude-swap and ~/.claude.")
    return {
        "imported": imported,
        "overwritten": overwritten,
        "skipped": skipped,
        "activatedSlot": activated if may_activate else None,
        "ccswapFound": False,
    }

def decode_jwt(tok):
    if not isinstance(tok, str):
        return {}
    parts = tok.split(".")
    if len(parts) != 3:
        return {}
    try:
        padded = parts[1] + "=" * (-len(parts[1]) % 4)
        obj = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}

def ensure_codex_file_store(codex_home: Path, warnings):
    cfg = codex_home / "config.toml"
    if not cfg.exists():
        atomic_write(cfg, 'cli_auth_credentials_store = "file"\n')
        return
    try:
        text = cfg.read_text(encoding="utf-8")
    except OSError:
        warnings.append("Could not read Codex config.toml inside WSL.")
        return
    m = re.search(r"^\s*cli_auth_credentials_store\s*=\s*[\"']?([^\"'\r\n#]+)", text, re.M)
    if m:
        if m.group(1).strip().lower() == "keyring":
            warnings.append('Codex config.toml in WSL uses "keyring"; switch to "file".')
        return
    sep = "" if text.startswith("\n") else "\n"
    atomic_write(cfg, 'cli_auth_credentials_store = "file"\n' + sep + text)

def codex_identity(auth):
    tokens = auth.get("tokens") if isinstance(auth.get("tokens"), dict) else {}
    claims = decode_jwt(tokens.get("id_token"))
    nested = claims.get("https://api.openai.com/auth")
    nested = nested if isinstance(nested, dict) else {}
    return (
        str(claims.get("email") or ""),
        str(tokens.get("account_id") or nested.get("chatgpt_account_id") or ""),
        str(nested.get("chatgpt_plan_type") or ""),
    )

def same_codex_login(email_a, id_a, email_b, id_b):
    # Seats in one workspace share an account id and one email can span workspaces,
    # so a login is the same only when both agree.
    if not email_a or not email_b:
        return bool(id_a) and id_a == id_b
    if email_a.lower() != email_b.lower():
        return False
    known_a = "" if id_a.lower() == email_a.lower() else id_a
    known_b = "" if id_b.lower() == email_b.lower() else id_b
    return not known_a or not known_b or known_a == known_b

def find_codex_slot(acc_map, email, account_id):
    hits = [
        (k, str(v.get("accountId") or "")) for k, v in acc_map.items()
        if isinstance(v, dict) and same_codex_login(email, account_id, str(v.get("email") or ""), str(v.get("accountId") or ""))
    ]
    return next((k for k, stored in hits if stored == account_id), hits[0][0] if hits else None)

def refreshed_at(auth):
    try:
        stamp = datetime.datetime.fromisoformat(re.sub(r"\.\d+", "", str(auth.get("last_refresh"))).replace("Z", "+00:00"))
        return stamp.timestamp() if stamp.tzinfo else None
    except (ValueError, AttributeError):
        return None

def is_newer(a, b):
    at, bt = refreshed_at(a), refreshed_at(b)
    return at is not None and bt is not None and at > bt

def import_codex(payload, force, activate, warnings):
    accounts = payload.get("accounts") or []
    if not isinstance(accounts, list) or not accounts:
        return None
    root = backup_root()
    codex_dir = root / "codex"
    creds_dir = codex_dir / "credentials"
    seq_path = codex_dir / "sequence.json"
    codex_env = os.environ.get("CODEX_HOME", "").strip()
    codex_home = Path(os.path.expanduser(codex_env)) if codex_env else Path.home() / ".codex"
    live_auth_path = codex_home / "auth.json"

    seq = read_json(seq_path) or {"activeAccountNumber": None, "lastUpdated": now_iso(), "accounts": {}}
    acc_map = seq.get("accounts") if isinstance(seq.get("accounts"), dict) else {}
    live_auth = read_json(live_auth_path)
    if live_auth is not None:
        live_email, live_id, live_plan = codex_identity(live_auth)
        live_slot = find_codex_slot(acc_map, live_email, live_id)
        if live_slot is not None:
            # The live file holds the newest rotated token; save it before replacing it.
            saved = read_json(creds_dir / f"account-{live_slot}.json")
            if saved is None or not is_newer(saved, live_auth):
                atomic_write(creds_dir / f"account-{live_slot}.json", json.dumps(live_auth, indent=2) + "\n")
    may_activate = activate or not live_auth_path.exists()
    if activate and live_auth_path.exists():
        if live_auth is None or not live_email:
            may_activate = False
            warnings.append("Codex in WSL is signed in with a login SwapDeck cannot identify, so it was left active.")
        elif live_slot is None:
            # Save them before any entry is read, so an older copy cannot take their place.
            slot = str(max((int(k) for k in acc_map if str(k).isdigit()), default=0) + 1)
            atomic_write(creds_dir / f"account-{slot}.json", json.dumps(live_auth, indent=2) + "\n")
            acc_map[slot] = {"email": live_email, "accountId": live_id or live_email, "planType": live_plan, "added": now_iso()}
            warnings.append(f"Saved {live_email}, which was signed in to Codex in WSL, as #{slot}.")
    imported = overwritten = skipped = 0
    resolved_active = None
    active_auth = None
    target_active_num = payload.get("activeAccountNumber")

    for entry in accounts:
        auth = entry.get("auth")
        if not isinstance(auth, dict):
            continue
        tokens = auth.get("tokens") if isinstance(auth.get("tokens"), dict) else {}
        claims = decode_jwt(tokens.get("id_token"))
        auth_claims = claims.get("https://api.openai.com/auth") if isinstance(claims.get("https://api.openai.com/auth"), dict) else {}
        # The token decides whose login this is; the label in the file could be wrong.
        email = str(claims.get("email") or entry.get("email") or "")
        account_id = str(tokens.get("account_id") or auth_claims.get("chatgpt_account_id") or entry.get("accountId") or "")
        is_target = entry.get("number") == target_active_num

        existing = find_codex_slot(acc_map, email, account_id)
        if existing is not None:
            saved = read_json(creds_dir / f"account-{existing}.json")
            keep_local = saved is not None and is_newer(saved, auth)
            if not force or keep_local:
                skipped += 1
                if is_target:
                    resolved_active = int(existing)
                    active_auth = saved or auth
                continue
            slot = existing
            overwritten += 1
        else:
            desired = str(entry.get("number"))
            if desired.isdigit() and desired not in acc_map:
                slot = desired
            else:
                slot = str(max((int(k) for k in acc_map if str(k).isdigit()), default=0) + 1)
            imported += 1

        atomic_write(creds_dir / f"account-{slot}.json", json.dumps(auth, indent=2) + "\n")
        rec = dict(acc_map.get(slot) or {})
        rec["email"] = email or f"codex-{slot}"
        rec["added"] = entry.get("added") or now_iso()
        if account_id:
            rec["accountId"] = account_id
        if entry.get("planType") or auth_claims.get("chatgpt_plan_type"):
            rec["planType"] = entry.get("planType") or auth_claims.get("chatgpt_plan_type")
        if entry.get("alias"):
            rec["alias"] = entry["alias"]
        if entry.get("standby"):
            rec["standby"] = True
        if entry.get("disabled"):
            rec["disabled"] = True
        acc_map[slot] = rec

        if is_target or active_auth is None:
            resolved_active = int(slot)
            active_auth = auth

    did_activate = active_auth is not None and may_activate

    seq["accounts"] = acc_map
    seq["lastUpdated"] = now_iso()
    if did_activate:
        seq["activeAccountNumber"] = resolved_active
    atomic_write(seq_path, json.dumps(seq, indent=2) + "\n")
    if did_activate:
        atomic_write(live_auth_path, json.dumps(active_auth, indent=2) + "\n")
    ensure_codex_file_store(codex_home, warnings)

    return {
        "imported": imported,
        "overwritten": overwritten,
        "skipped": skipped,
        "activatedSlot": resolved_active if did_activate else None,
    }

def import_agy(payload, force):
    accounts = payload.get("accounts") or []
    if not isinstance(accounts, list) or not accounts:
        return None
    agy_dir = backup_root() / "agy"
    roster_path = agy_dir / "accounts.json"
    roster = read_json(roster_path) or {"version": 1, "accounts": {}}
    acc_map = roster.get("accounts") if isinstance(roster.get("accounts"), dict) else {}
    imported = overwritten = skipped = 0

    for entry in accounts:
        email = str(entry.get("email") or "").strip().lower()
        cred = entry.get("credential")
        if not isinstance(cred, dict):
            continue
        owner = str(cred.get("id_token_email") or "").strip().lower()
        email = owner if "@" in owner else email
        if not email:
            continue
        existing = next((k for k, v in acc_map.items() if isinstance(v, dict) and str(v.get("email") or "").lower() == email), None)
        if existing is not None:
            if not force:
                skipped += 1
                continue
            slot = existing
            overwritten += 1
        else:
            desired = str(entry.get("number"))
            if desired.isdigit() and desired not in acc_map:
                slot = desired
            else:
                slot = str(max((int(k) for k in acc_map if str(k).isdigit()), default=0) + 1)
            imported += 1
        atomic_write(agy_dir / f"account-{slot}.json", json.dumps(cred, indent=2) + "\n")
        rec = {"email": email, "authMethod": entry.get("authMethod") or "consumer"}
        if entry.get("standby"):
            rec["standby"] = True
        if entry.get("added"):
            rec["added"] = entry["added"]
        acc_map[slot] = rec

    roster["version"] = 1
    roster["accounts"] = acc_map
    atomic_write(roster_path, json.dumps(roster, indent=2) + "\n")
    return {
        "imported": imported,
        "overwritten": overwritten,
        "skipped": skipped,
        "activatedSlot": None,
    }

def main():
    try:
        local_bin = str(Path.home() / ".local" / "bin")
        cur_path = os.environ.get("PATH", "")
        if local_bin not in cur_path.split(os.pathsep):
            os.environ["PATH"] = f"{local_bin}{os.pathsep}{cur_path}" if cur_path else local_bin
        req = json.loads(sys.stdin.read())
        bundle = req["bundle"]
        force = bool(req.get("force", True))
        activate = bool(req.get("activate", True))
        providers = bundle.get("providers") or {}
        warnings = []
        result = {"ok": True, "warnings": warnings}
        if isinstance(providers.get("claude"), dict):
            res = import_claude(providers["claude"], force, activate, warnings)
            if res is not None:
                result["claude"] = res
        if isinstance(providers.get("codex"), dict):
            res = import_codex(providers["codex"], force, activate, warnings)
            if res is not None:
                result["codex"] = res
        if isinstance(providers.get("agy"), dict):
            res = import_agy(providers["agy"], force)
            if res is not None:
                result["agy"] = res
        sys.stdout.write(json.dumps(result) + "\n")
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": str(exc), "warnings": []}) + "\n")
        sys.exit(1)

if __name__ == "__main__":
    main()
`;

export async function importBundleIntoWsl(
  distro: string,
  bundle: SessionBundle,
  options: { force: boolean; activate: boolean },
  runner: CliRunner,
): Promise<WslImportResult> {
  const res = await runner.run(
    'wsl.exe',
    [
      '-d',
      distro,
      '--',
      'sh',
      '-c',
      'if command -v python3 >/dev/null 2>&1; then exec python3 -c "$1"; else exec python -c "$1"; fi',
      '_',
      WSL_IMPORT_PYTHON_SCRIPT,
    ],
    {
      stdinText: `${JSON.stringify({
        bundle,
        force: options.force,
        activate: options.activate,
      })}\n`,
      timeoutMs: LOGIN_SAFE_TIMEOUT_MS,
    },
  );

  if (res.timedOut) {
    throw new Error(`Sending sessions to WSL "${distro}" timed out.`);
  }

  let parsed: WslImportResult | null = null;
  const out = res.stdout.trim();
  if (out) {
    try {
      parsed = JSON.parse(out) as WslImportResult;
    } catch {
      // Fall through to error handling below.
    }
  }

  if (res.exitCode !== 0 || !parsed || parsed.ok !== true) {
    const errText = redactSecrets(
      parsed?.error || res.stderr.trim() || out || `wsl.exe exited with code ${res.exitCode}.`,
    );
    throw new Error(errText);
  }

  return {
    ...parsed,
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map((w) => redactSecrets(String(w))) : [],
  };
}
