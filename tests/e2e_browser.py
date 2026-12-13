#!/usr/bin/env python3
"""
End-to-end live browser test driving real headless Firefox (Marionette protocol)
against the compiled `lecture-transcriber --headless-port` Rust server, real FFmpeg
video/audio pipelines, and a local mock OpenRouter STT + LLM gateway.
"""

import base64
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class MarionetteClient:
    """Minimal zero-dependency client for Firefox's built-in Marionette protocol v3."""

    def __init__(self, host: str = "127.0.0.1", port: int = 2828):
        self.sock = socket.create_connection((host, port), timeout=10.0)
        self.sock.settimeout(20.0)
        self.buf = b""
        self.msg_id = 0
        banner = self._recv_packet()
        assert banner.get("marionetteProtocol") == 3, f"Unexpected banner: {banner}"

    def _recv_packet(self):
        while b":" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("Marionette socket closed unexpectedly")
            self.buf += chunk
        len_str, rest = self.buf.split(b":", 1)
        length = int(len_str.decode("ascii"))
        while len(rest) < length:
            chunk = self.sock.recv(max(4096, length - len(rest)))
            if not chunk:
                raise RuntimeError("Marionette socket closed mid-frame")
            rest += chunk
        payload, self.buf = rest[:length], rest[length:]
        return json.loads(payload.decode("utf-8"))

    def command(self, name: str, params: dict | None = None):
        self.msg_id += 1
        pkt = json.dumps([0, self.msg_id, name, params or {}]).encode("utf-8")
        frame = f"{len(pkt)}:".encode("ascii") + pkt
        self.sock.sendall(frame)
        resp = self._recv_packet()
        _, resp_id, err, result = resp
        assert resp_id == self.msg_id
        if err is not None:
            raise RuntimeError(f"Marionette error on {name}: {err}")
        return result

    def execute_js(self, script: str, args=None):
        res = self.command(
            "WebDriver:ExecuteScript",
            {"script": script, "args": args or []},
        )
        return res.get("value") if isinstance(res, dict) and "value" in res else res

    def execute_async_js(self, script: str, args=None):
        res = self.command(
            "WebDriver:ExecuteAsyncScript",
            {"script": script, "args": args or []},
        )
        return res.get("value") if isinstance(res, dict) and "value" in res else res

    def close(self):
        try:
            self.command("WebDriver:DeleteSession")
        except Exception:
            pass
        self.sock.close()


class MockOpenRouterHandler(http.server.BaseHTTPRequestHandler):
    stt_delay_sec = 0.0
    llm_delay_sec = 0.0
    two_sections_mode = False
    custom_segments_45_61_mode = False
    recorded_calls = []
    recorded_llm_calls = []

    def log_message(self, fmt, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        body = json.loads(raw.decode("utf-8"))

        if self.path == "/v1/audio/transcriptions":
            delay = MockOpenRouterHandler.stt_delay_sec
            if delay > 0:
                time.sleep(delay)
            ia = body.get("input_audio", {})
            audio_len = len(base64.b64decode(ia.get("data", ""))) if ia.get("data") else 0
            MockOpenRouterHandler.recorded_calls.append(
                {
                    "path": self.path,
                    "model": body.get("model"),
                    "language": body.get("language"),
                    "audio_len": audio_len,
                }
            )
            if MockOpenRouterHandler.custom_segments_45_61_mode:
                payload = {
                    "language": "it",
                    "duration": 130.0,
                    "text": "Blocco a quarantacinque secondi. Blocco a un minuto e uno. Blocco subito dopo.",
                    "segments": [
                        {
                            "start": 45.0,
                            "end": 51.0,
                            "text": "Blocco a quarantacinque secondi.",
                        },
                        {
                            "start": 61.0,
                            "end": 61.8,
                            "text": "Blocco a un minuto e uno.",
                        },
                        {
                            "start": 62.0,
                            "end": 70.0,
                            "text": "Blocco subito dopo.",
                        },
                    ],
                }
            else:
                payload = {
                    "language": "it",
                    "duration": 8.0,
                    "text": "Buongiorno ehm a tutti. Oggi studiamo il secondo principio della termodinamica.",
                    "segments": [
                        {
                            "start": 0.2,
                            "end": 3.5,
                            "text": "Buongiorno ehm a tutti.",
                        },
                        {
                            "start": 4.0,
                            "end": 7.8,
                            "text": "Oggi studiamo il secondo principio della termodinamica.",
                        },
                    ],
                }
            self._send_json(payload)
            return

        if self.path == "/v1/chat/completions":
            llm_delay = MockOpenRouterHandler.llm_delay_sec
            if llm_delay > 0:
                time.sleep(llm_delay)
            MockOpenRouterHandler.recorded_llm_calls.append(
                {
                    "model": body.get("model"),
                    "max_tokens": body.get("max_tokens"),
                }
            )
            sys_prompt = body["messages"][0]["content"]
            user_prompt = body["messages"][1]["content"]
            if "transcript editor" in sys_prompt:
                parsed = json.loads(user_prompt)
                cleaned = [
                    {
                        "id": item["id"],
                        "text": item["text"].replace(" ehm ", " "),
                    }
                    for item in parsed.get("sentences", [])
                ]
                content = json.dumps({"sentences": cleaned})
            else:
                if MockOpenRouterHandler.two_sections_mode:
                    content = json.dumps(
                        {
                            "sections": [
                                {
                                    "start_sec": 0.0,
                                    "end_sec": 65.0,
                                    "title": "Slide 1–2: Secondo Principio",
                                    "markdown_text": "- **Entropia**: `dS >= 0`",
                                },
                                {
                                    "start_sec": 65.0,
                                    "end_sec": 130.0,
                                    "title": "Slide 3–4: Ciclo di Carnot",
                                    "markdown_text": "- **Rendimento massimo**: `1 - T_c / T_h`",
                                },
                            ]
                        }
                    )
                else:
                    content = json.dumps(
                        {
                            "sections": [
                                {
                                    "start_sec": 0.0,
                                    "end_sec": 120.0,
                                    "title": "Slide 1–2: Secondo Principio ed Entropia",
                                    "markdown_text": "- **Sistema isolato**: `dS >= 0`\n- *Irreversibilità* dei processi reali",
                                }
                            ]
                        }
                    )
            self._send_json(
                {
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": content,
                            }
                        }
                    ]
                }
            )
            return

        self.send_response(404)
        self.end_headers()

    def _send_json(self, obj):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def wait_until(predicate, timeout_sec: float = 15.0, label: str = "condition"):
    deadline = time.time() + timeout_sec
    last_val = None
    while time.time() < deadline:
        last_val = predicate()
        if last_val:
            return last_val
        time.sleep(0.15)
    raise AssertionError(f"Timed out waiting for {label} (last={last_val!r})")


def main():
    bin_path = REPO_ROOT / "src-tauri" / "target" / "debug" / "lecture-transcriber"
    if not bin_path.is_file():
        raise SystemExit(f"Binary not found at {bin_path}; run cargo build first.")
    if not shutil.which("firefox"):
        print("firefox not installed; skipping live browser test.")
        return

    with tempfile.TemporaryDirectory(prefix="lt_e2e_browser_") as tmp:
        tmp_dir = Path(tmp)
        data_dir = tmp_dir / "data"
        ff_profile = tmp_dir / "ff_profile"
        ff_profile.mkdir(parents=True, exist_ok=True)

        # Generate real H.264 + AAC MP4 video lecture and WAV audio lecture via FFmpeg
        video_mp4 = tmp_dir / "lezione_termodinamica.mp4"
        audio_wav = tmp_dir / "lezione_analisi.wav"
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-f", "lavfi", "-i", "testsrc=size=320x180:rate=12:duration=8.0",
                "-f", "lavfi", "-i", "sine=frequency=360:duration=8.0",
                "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-shortest", str(video_mp4),
            ],
            check=True,
        )
        subprocess.run(
            [
                "ffmpeg", "-y", "-v", "error",
                "-f", "lavfi", "-i", "sine=frequency=440:duration=4.0",
                "-ac", "1", "-ar", "16000", str(audio_wav),
            ],
            check=True,
        )

        # 1. Start mock OpenRouter gateway
        mock_port = find_free_port()
        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", mock_port), MockOpenRouterHandler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        mock_base_url = f"http://127.0.0.1:{mock_port}/v1"

        # 2. Start real compiled Rust LectureTranscriber headless server
        app_port = find_free_port()
        server_proc = subprocess.Popen(
            [
                str(bin_path),
                "--headless-port", str(app_port),
                "--data-dir", str(data_dir),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

        # 3. Start headless Firefox with Marionette on a free port
        marionette_port = find_free_port()
        prefs_js = ff_profile / "user.js"
        prefs_js.write_text(
            f'user_pref("marionette.port", {marionette_port});\n'
            'user_pref("media.autoplay.default", 0);\n',
            encoding="utf-8",
        )
        ff_env = dict(
            os.environ,
            HOME=str(ff_profile),
            XDG_CONFIG_HOME=str(ff_profile),
            XDG_CACHE_HOME=str(ff_profile),
            MOZ_DISABLE_CONTENT_SANDBOX="1",
            MOZ_DISABLE_GMP_SANDBOX="1",
            MOZ_DISABLE_RDD_SANDBOX="1",
            MOZ_DISABLE_SOCKET_PROCESS_SANDBOX="1",
        )
        ff_proc = subprocess.Popen(
            ["firefox", "--headless", "--marionette", "--profile", str(ff_profile)],
            env=ff_env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

        client = None
        try:
            # Wait for both Rust server and Firefox Marionette
            wait_until(
                lambda: _can_connect("127.0.0.1", app_port),
                timeout_sec=10.0,
                label="Rust headless server",
            )
            wait_until(
                lambda: _can_connect("127.0.0.1", marionette_port),
                timeout_sec=15.0,
                label="Firefox Marionette",
            )

            client = MarionetteClient("127.0.0.1", marionette_port)
            client.command("WebDriver:NewSession", {"capabilities": {}})
            client.command("WebDriver:SetTimeouts", {"script": 15000, "pageLoad": 15000})
            client.command("WebDriver:Navigate", {"url": f"http://127.0.0.1:{app_port}/"})

            # Install global uncaught error trap and wait for `/api/bootstrap` completion
            wait_until(
                lambda: client.execute_js(
                    "window.__e2eErrors = window.__e2eErrors || [];"
                    "if (!window.__e2eHooked) {"
                    "  window.__e2eHooked = true;"
                    "  window.addEventListener('error', e => window.__e2eErrors.push(String(e.message)));"
                    "  window.addEventListener('unhandledrejection', e => window.__e2eErrors.push(String(e.reason)));"
                    "}"
                    "return document.getElementById('select-stt-model')?.options.length >= 5;"
                ),
                label="bootstrap options loaded",
            )

            # A0. Verify language selection is removed from top header and present on first open (#auth-dialog)
            first_open_lang_info = client.execute_js(
                "const headerHasLang = Boolean(document.querySelector('header.app-header [data-set-ui-lang], header.app-header .lang-switch-pill'));"
                "const authDlg = document.getElementById('auth-dialog');"
                "const firstOpenLangGroup = document.getElementById('auth-first-open-lang-group');"
                "const visibleOnFirstOpen = Boolean(authDlg && authDlg.open && firstOpenLangGroup && !firstOpenLangGroup.classList.contains('hidden'));"
                "document.getElementById('btn-auth-ui-lang-it').click();"
                "const itAuthTitle = document.getElementById('auth-modal-title').textContent.trim();"
                "const itOptionsBtnSynced = document.getElementById('btn-ui-lang-it').classList.contains('active') && document.getElementById('btn-ui-lang-it').getAttribute('aria-pressed') === 'true';"
                "document.getElementById('btn-auth-ui-lang-en').click();"
                "const enAuthTitle = document.getElementById('auth-modal-title').textContent.trim();"
                "authDlg.close();"
                "return { headerHasLang, visibleOnFirstOpen, itAuthTitle, itOptionsBtnSynced, enAuthTitle };"
            )
            assert first_open_lang_info == {
                "headerHasLang": False,
                "visibleOnFirstOpen": True,
                "itAuthTitle": "Inserisci Chiave API",
                "itOptionsBtnSynced": True,
                "enAuthTitle": "Enter API Key",
            }, f"First-open language selector check failed: {first_open_lang_info}"

            # A. Test EN <-> IT UI language switcher in Options, min-section options (60..300s default 120s) & theme/typography modal
            min_sec_info = client.execute_js(
                "const sel = document.getElementById('select-min-section-sec');"
                "return { val: sel.value, opts: Array.from(sel.options).map(o => o.value) };"
            )
            assert min_sec_info == {
                "val": "120",
                "opts": ["60", "90", "120", "180", "240", "300"],
            }, f"Expected min-section-sec default 120 and 60..300 options, got {min_sec_info!r}"

            llm_and_yt_info = client.execute_js(
                "const llmOpts = Array.from(document.getElementById('select-llm-model').options).map(o => o.value);"
                "const wsLlmOpts = Array.from(document.getElementById('workspace-llm-model').options).map(o => o.value);"
                "const ytCookieVal = document.getElementById('select-youtube-cookies').value;"
                "return { llmOpts, wsLlmOpts, ytCookieVal };"
            )
            assert "google/gemini-4-hydrogen" in llm_and_yt_info["llmOpts"], f"Missing Hydrogen in setup LLM options: {llm_and_yt_info}"
            assert "google/gemini-4-neon" in llm_and_yt_info["llmOpts"], f"Missing Neon in setup LLM options: {llm_and_yt_info}"
            assert "google/gemini-4-hydrogen" in llm_and_yt_info["wsLlmOpts"], f"Missing Hydrogen in workspace LLM options: {llm_and_yt_info}"
            assert "google/gemini-4-neon" in llm_and_yt_info["wsLlmOpts"], f"Missing Neon in workspace LLM options: {llm_and_yt_info}"
            assert "__custom__" in llm_and_yt_info["wsLlmOpts"], f"Missing custom option in workspace LLM options: {llm_and_yt_info}"
            assert llm_and_yt_info["ytCookieVal"] == "auto", f"Expected default YouTube cookies 'auto', got {llm_and_yt_info}"

            # Verify Options (#appearance-dialog) About card in English: CC0-1.0, Repo link, Antigravity thank-you,
            # WAI-ARIA group semantics, above-the-fold visibility at default 1480x930, scrollability at 960x660,
            # and Tauri IPC link interception (Element click, Text-node click, middle-click auxclick, and fallback).
            client.command("WebDriver:SetWindowRect", {"width": 1480, "height": 930})
            about_en_info = client.execute_async_js(
                """
                const [done] = arguments;
                (async () => {
                  document.getElementById('btn-open-appearance').click();
                  const dlg = document.getElementById('appearance-dialog');
                  const card = document.getElementById('options-about-card');
                  const headingEl = document.getElementById('options-about-heading');
                  const badge = document.getElementById('options-about-license-badge')?.textContent.trim();
                  const desc = document.getElementById('options-about-desc')?.textContent.trim();
                  const thanks = document.getElementById('options-about-thanks')?.textContent.trim();
                  const repoLink = document.getElementById('link-about-github-repo');
                  const docsLink = document.getElementById('link-about-docs');
                  const licenseLink = document.getElementById('link-about-license');
                  const cardVisible = Boolean(card && card.offsetParent !== null);
                  const noHorizontalOverflow = card ? card.scrollWidth <= card.clientWidth + 1 : false;
                  const fitsDefaultWindow = dlg ? dlg.scrollHeight <= dlg.clientHeight + 2 : false;
                  const thanksItalic = window.getComputedStyle(document.getElementById('options-about-thanks')).fontStyle;
                  const repoNoUnderline = window.getComputedStyle(repoLink).textDecorationLine;

                  // Simulate Tauri WebView IPC bridge to verify external-link interception
                  // on Element click, Text-node click, middle-click auxclick, + fallback on IPC failure
                  const tauriCalls = [];
                  let fallbackOpened = null;
                  const origWindowOpen = window.open;
                  window.open = (url, target, features) => {
                    fallbackOpened = { url, target, features };
                    return null;
                  };
                  let shouldFailNext = false;
                  window.__TAURI__ = {
                    core: {
                      invoke: async (cmd, payload) => {
                        tauriCalls.push({ cmd, payload });
                        if (shouldFailNext) {
                          throw new Error('simulated xdg-open failure');
                        }
                        return { opened: true };
                      }
                    }
                  };
                  let prevented = false;
                  let textClickPrevented = false;
                  let auxClickPrevented = false;
                  let rightClickPrevented = false;
                  try {
                    const clickEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
                    repoLink.dispatchEvent(clickEv);
                    prevented = clickEv.defaultPrevented;
                    await new Promise(r => setTimeout(r, 25));

                    const textEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
                    repoLink.firstChild.dispatchEvent(textEv);
                    textClickPrevented = textEv.defaultPrevented;
                    await new Promise(r => setTimeout(r, 25));

                    const auxEv = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
                    licenseLink.dispatchEvent(auxEv);
                    auxClickPrevented = auxEv.defaultPrevented;
                    await new Promise(r => setTimeout(r, 25));

                    const rightEv = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 2 });
                    licenseLink.dispatchEvent(rightEv);
                    rightClickPrevented = rightEv.defaultPrevented;

                    shouldFailNext = true;
                    const failEv = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
                    docsLink.dispatchEvent(failEv);
                    await new Promise(r => setTimeout(r, 25));
                  } finally {
                    delete window.__TAURI__;
                    window.open = origWindowOpen;
                  }
                  dlg.close();
                  done({
                    cardVisible,
                    noHorizontalOverflow,
                    fitsDefaultWindow,
                    dlgScrollHeight: dlg?.scrollHeight,
                    dlgClientHeight: dlg?.clientHeight,
                    cardRole: card?.getAttribute('role'),
                    cardAriaLabelledBy: card?.getAttribute('aria-labelledby'),
                    cardAriaLabel: card?.getAttribute('aria-label'),
                    headingTag: headingEl?.tagName,
                    badge,
                    desc,
                    thanks,
                    thanksItalic,
                    repoNoUnderline,
                    repoHref: repoLink?.getAttribute('href'),
                    repoTarget: repoLink?.getAttribute('target'),
                    repoRel: repoLink?.getAttribute('rel'),
                    repoText: repoLink?.textContent.trim(),
                    docsHref: docsLink?.getAttribute('href'),
                    licenseHref: licenseLink?.getAttribute('href'),
                    prevented,
                    textClickPrevented,
                    auxClickPrevented,
                    rightClickPrevented,
                    tauriCalls,
                    fallbackOpened,
                  });
                })();
                """
            )
            assert about_en_info["cardVisible"] is True, f"Expected visible #options-about-card: {about_en_info}"
            assert about_en_info["noHorizontalOverflow"] is True, f"Unexpected horizontal overflow in #options-about-card: {about_en_info}"
            assert about_en_info["fitsDefaultWindow"] is True, f"Expected #appearance-dialog to fit above fold at 1480x930 without clipping #options-about-card: {about_en_info}"
            assert (
                about_en_info["cardRole"] == "group"
                and about_en_info["cardAriaLabelledBy"] == "options-about-heading"
                and about_en_info["cardAriaLabel"] is None
                and about_en_info["headingTag"] == "H3"
            ), f"Expected valid WAI-ARIA group + <h3> heading on #options-about-card, got {about_en_info}"
            assert "CC0-1.0" in about_en_info["badge"] and "CC0-1.0" in about_en_info["desc"], f"Missing CC0-1.0 in EN options: {about_en_info}"
            assert (
                about_en_info["thanks"]
                == "This work was supported in part by complimentary access to Google Antigravity and Gemini 4 Carbon to accelerate scientific workflows. I thank the Antigravity team for their generosity."
            ), f"Unexpected EN Antigravity thank-you text: {about_en_info['thanks']!r}"
            assert about_en_info["thanksItalic"] == "italic", f"Expected italic thank-you note, got {about_en_info}"
            assert about_en_info["repoNoUnderline"] == "none", f"Expected button link without underline, got {about_en_info}"
            assert about_en_info["repoHref"] == "https://github.com/dylanfesta/LectureTranscriber", f"Unexpected repo href: {about_en_info}"
            assert about_en_info["docsHref"] == "https://dylanfesta.github.io/LectureTranscriber/", f"Unexpected docs href: {about_en_info}"
            assert about_en_info["licenseHref"] == "https://github.com/dylanfesta/LectureTranscriber/blob/main/LICENSE", f"Unexpected license href: {about_en_info}"
            assert about_en_info["repoTarget"] == "_blank" and about_en_info["repoRel"] == "noopener noreferrer", f"Missing target/rel: {about_en_info}"
            assert (
                about_en_info["prevented"] is True
                and about_en_info["textClickPrevented"] is True
                and about_en_info["auxClickPrevented"] is True
                and about_en_info["rightClickPrevented"] is False
                and about_en_info["tauriCalls"] == [
                    {
                        "cmd": "api_dispatch",
                        "payload": {
                            "method": "POST",
                            "path": "/api/open-url",
                            "body": {"url": "https://github.com/dylanfesta/LectureTranscriber"},
                        },
                    },
                    {
                        "cmd": "api_dispatch",
                        "payload": {
                            "method": "POST",
                            "path": "/api/open-url",
                            "body": {"url": "https://github.com/dylanfesta/LectureTranscriber"},
                        },
                    },
                    {
                        "cmd": "api_dispatch",
                        "payload": {
                            "method": "POST",
                            "path": "/api/open-url",
                            "body": {"url": "https://github.com/dylanfesta/LectureTranscriber/blob/main/LICENSE"},
                        },
                    },
                    {
                        "cmd": "api_dispatch",
                        "payload": {
                            "method": "POST",
                            "path": "/api/open-url",
                            "body": {"url": "https://dylanfesta.github.io/LectureTranscriber/"},
                        },
                    },
                ]
            ), f"Expected Tauri IPC /api/open-url interception on Element click, Text-node click, and middle-click auxclick, got {about_en_info}"
            assert about_en_info["fallbackOpened"] == {
                "url": "https://dylanfesta.github.io/LectureTranscriber/",
                "target": "_blank",
                "features": "noopener,noreferrer",
            }, f"Expected window.open fallback when Tauri /api/open-url rejects: {about_en_info}"

            # Also verify minimum window height (960x660 from tauri.conf.json): vertical scroll reaches #options-about-card cleanly
            client.command("WebDriver:SetWindowRect", {"width": 960, "height": 660})
            min_win_info = client.execute_js(
                "document.getElementById('btn-open-appearance').click();"
                "const dlg = document.getElementById('appearance-dialog');"
                "const repo = document.getElementById('link-about-github-repo');"
                "repo.scrollIntoView({ block: 'nearest' });"
                "const dr = dlg.getBoundingClientRect();"
                "const rr = repo.getBoundingClientRect();"
                "const reachable = rr.bottom <= dr.bottom + 2 && rr.top >= dr.top - 2;"
                "const noHorizOverflow = dlg.scrollWidth <= dlg.clientWidth + 1;"
                "dlg.close();"
                "return { reachable, noHorizOverflow };"
            )
            assert min_win_info == {"reachable": True, "noHorizOverflow": True}, f"960x660 Options scroll check failed: {min_win_info}"
            client.command("WebDriver:SetWindowRect", {"width": 1480, "height": 930})

            theme_attrs = client.execute_js(
                "document.getElementById('btn-open-appearance').click();"
                "const dlg = document.getElementById('appearance-dialog');"
                "const wasOpen = dlg.open;"
                "document.getElementById('btn-ui-lang-it').click();"
                "const itHeading = document.querySelector('#view-setup h2').textContent.trim();"
                "const itFitsDefaultWindow = dlg.scrollHeight <= dlg.clientHeight + 2;"
                "const itNoHorizOverflow = dlg.scrollWidth <= dlg.clientWidth + 1;"
                "const itBadge = document.getElementById('options-about-license-badge').textContent.trim();"
                "const itDesc = document.getElementById('options-about-desc').textContent.trim();"
                "const itThanks = document.getElementById('options-about-thanks').textContent.trim();"
                "const itRepoText = document.getElementById('link-about-github-repo').textContent.trim();"
                "const itDocsHref = document.getElementById('link-about-docs').getAttribute('href');"
                "const itDocsText = document.getElementById('link-about-docs').textContent.trim();"
                "document.querySelector('[data-set-theme=\"light\"]').click();"
                "document.querySelector('[data-set-palette=\"green\"]').click();"
                "document.querySelector('[data-set-font=\"serif\"]').click();"
                "document.querySelector('[data-set-size=\"lg\"]').click();"
                "dlg.close();"
                "const r = document.documentElement;"
                "return { wasOpen, itHeading, itFitsDefaultWindow, itNoHorizOverflow, theme: r.getAttribute('data-theme'), palette: r.getAttribute('data-color-theme'), font: r.getAttribute('data-lecture-font'), size: r.getAttribute('data-lecture-font-size'), itBadge, itDesc, itThanks, itRepoText, itDocsHref, itDocsText };"
            )
            assert theme_attrs["wasOpen"] is True
            assert theme_attrs["itHeading"] == "Trascrivi una Nuova Lezione", f"Expected Italian heading from Options language toggle, got {theme_attrs}"
            assert theme_attrs["itFitsDefaultWindow"] is True, f"Expected Italian #appearance-dialog to fit above fold at 1480x930: {theme_attrs}"
            assert theme_attrs["itNoHorizOverflow"] is True, f"Unexpected horizontal overflow in Italian #appearance-dialog: {theme_attrs}"
            assert theme_attrs["theme"] == "light"
            assert theme_attrs["palette"] == "green"
            assert theme_attrs["font"] == "serif"
            assert theme_attrs["size"] == "lg"
            assert theme_attrs["itBadge"] == "Licenza CC0-1.0", f"Unexpected IT badge: {theme_attrs}"
            assert "CC0-1.0" in theme_attrs["itDesc"] and "pubblico dominio" in theme_attrs["itDesc"], f"Unexpected IT CC0 desc: {theme_attrs}"
            assert (
                "Google Antigravity" in theme_attrs["itThanks"]
                and "Gemini 4 Carbon" in theme_attrs["itThanks"]
                and "Ringrazio il team di Antigravity" in theme_attrs["itThanks"]
            ), f"Unexpected IT Antigravity thank-you text: {theme_attrs}"
            assert theme_attrs["itRepoText"] == "Repository GitHub ↗", f"Unexpected IT repo link text: {theme_attrs}"
            assert theme_attrs["itDocsText"] == "Documentazione ↗", f"Unexpected IT docs link text: {theme_attrs}"
            assert theme_attrs["itDocsHref"] == "https://dylanfesta.github.io/LectureTranscriber/it/", f"Expected Italian UI Options docs link to point to /it/, got: {theme_attrs}"

            # B. Test Auth modal: provider↔model sync + session key unlock against mock gateway
            client.execute_async_js(
                """
                const [mockUrl, done] = arguments;
                (async () => {
                  document.getElementById('btn-open-auth').click();
                  const provSel = document.getElementById('select-auth-provider');
                  provSel.value = 'elevenlabs';
                  provSel.dispatchEvent(new Event('change'));
                  await new Promise(r => setTimeout(r, 80));
                  const autoModel = document.getElementById('select-stt-model').value;
                  if (autoModel !== 'elevenlabs/scribe-v2') {
                    throw new Error('Expected elevenlabs auto-model sync, got ' + autoModel);
                  }
                  provSel.value = 'openrouter';
                  provSel.dispatchEvent(new Event('change'));
                  await new Promise(r => setTimeout(r, 80));
                  document.getElementById('input-stt-base-url').value = mockUrl;
                  document.getElementById('input-llm-base-url').value = mockUrl;
                  document.getElementById('chk-session-only-key').checked = true;
                  document.getElementById('chk-session-only-key').dispatchEvent(new Event('change'));
                  document.getElementById('input-new-apikey').value = 'sk-or-v1-browser-live-test-key';
                  document.getElementById('form-save-key').requestSubmit();
                  await new Promise(r => setTimeout(r, 150));
                  done(true);
                })().catch(e => done(String(e)));
                """,
                [mock_base_url],
            )
            unlocked = client.execute_js(
                "return document.getElementById('auth-status-dot').classList.contains('unlocked') && !document.getElementById('auth-dialog').open;"
            )
            assert unlocked is True, "Auth dialog should save session key, mark unlocked, and close"

            # Verify first-open language selector is hidden once a key exists (language now lives in Options)
            lang_hidden_after_setup = client.execute_js(
                "document.getElementById('btn-open-auth').click();"
                "document.getElementById('btn-status-goto-save').click();"
                "const hidden = document.getElementById('auth-first-open-lang-group').classList.contains('hidden');"
                "document.getElementById('auth-dialog').close();"
                "return hidden;"
            )
            assert lang_hidden_after_setup is True, "First-open language selector should hide in Add/Update Key once a key exists"

            # C. Submit Tab 1 (Italian Video Lecture with MAI-Transcribe 2.5 + Clean & Summarize)
            client.execute_js(
                """
                const [videoPath] = arguments;
                document.querySelector('[data-source-type="video"]').click();
                document.getElementById('input-local-path').value = videoPath;
                document.getElementById('input-project-title').value = 'Fisica Tecnica — Lezione 1';
                document.getElementById('select-spoken-language').value = 'it';
                document.getElementById('select-stt-model').value = 'microsoft/mai-transcribe-2.5';
                document.getElementById('select-stt-model').dispatchEvent(new Event('change'));
                document.getElementById('chk-clean-transcript').checked = true;
                document.getElementById('chk-summarize-sections').checked = true;
                document.getElementById('new-lecture-form').requestSubmit();
                """,
                [str(video_mp4)],
            )

            # Wait for Loading Screen -> 3-Pane Workspace transition
            wait_until(
                lambda: client.execute_js(
                    "return !document.getElementById('view-workspace').classList.contains('hidden')"
                    " && document.querySelectorAll('.sentence-item').length === 2"
                    " && document.querySelectorAll('.section-card').length === 1;"
                ),
                timeout_sec=15.0,
                label="Tab 1 workspace ready with 2 sentences and 1 summary section",
            )

            # Verify BOTH Transcript and Summary search bars are CLOSED by default, and eyeglass toggle buttons sit directly left of Export buttons!
            default_search_bars_state = client.execute_js(
                """
                const tBtn = document.getElementById('btn-toggle-transcript-search');
                const tExport = document.getElementById('btn-export-transcript');
                const tBar = document.getElementById('transcript-search-toolbar');
                const sBtn = document.getElementById('btn-toggle-summary-search');
                const sExport = document.getElementById('btn-export-summary');
                const sBar = document.getElementById('summary-search-toolbar');
                const tBtnRect = tBtn.getBoundingClientRect();
                const tExpRect = tExport.getBoundingClientRect();
                const sBtnRect = sBtn.getBoundingClientRect();
                const sExpRect = sExport.getBoundingClientRect();
                return {
                  tClosedByDefault: tBar.classList.contains('hidden') && tBar.offsetParent === null && tBtn.getAttribute('aria-expanded') === 'false',
                  sClosedByDefault: sBar.classList.contains('hidden') && sBar.offsetParent === null && sBtn.getAttribute('aria-expanded') === 'false',
                  tEyeglassLeftOfExport: Boolean(tBtn.querySelector('svg')) && tBtnRect.width > 0 && tBtnRect.right <= tExpRect.left + 1,
                  sEyeglassLeftOfExport: Boolean(sBtn.querySelector('svg')) && sBtnRect.width > 0 && sBtnRect.right <= sExpRect.left + 1,
                };
                """
            )
            assert default_search_bars_state == {
                "tClosedByDefault": True,
                "sClosedByDefault": True,
                "tEyeglassLeftOfExport": True,
                "sEyeglassLeftOfExport": True,
            }, f"Expected closed-by-default search bars with eyeglass buttons left of Export, got {default_search_bars_state!r}"

            # Verify `<video>` loaded over HTTP 206 Range streaming and test synced highlights!
            wait_until(
                lambda: client.execute_js(
                    "const v = document.getElementById('lecture-video');"
                    "return v && v.readyState >= 1 && v.videoWidth === 320;"
                ),
                timeout_sec=10.0,
                label="<video> metadata & dimensions loaded",
            )

            sync_state = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const v = document.getElementById('lecture-video');
                  v.currentTime = 1.0;
                  v.dispatchEvent(new Event('timeupdate'));
                  const s0ActiveAt1 = document.querySelectorAll('.sentence-item')[0].classList.contains('is-active');
                  const sec0ActiveAt1 = document.querySelectorAll('.section-card')[0].classList.contains('is-active');

                  v.currentTime = 5.5;
                  v.dispatchEvent(new Event('timeupdate'));
                  const s1ActiveAt5 = document.querySelectorAll('.sentence-item')[1].classList.contains('is-active');
                  const s0ActiveAt5 = document.querySelectorAll('.sentence-item')[0].classList.contains('is-active');
                  const sec0ActiveAt5 = document.querySelectorAll('.section-card')[0].classList.contains('is-active');

                  done({ s0ActiveAt1, sec0ActiveAt1, s1ActiveAt5, s0ActiveAt5, sec0ActiveAt5 });
                })();
                """
            )
            assert sync_state == {
                "s0ActiveAt1": True,
                "sec0ActiveAt1": True,
                "s1ActiveAt5": True,
                "s0ActiveAt5": False,
                "sec0ActiveAt5": True,
            }, f"Playback sync mismatch: {sync_state}"

            # D. Regression test for Bug 1: Start Tab 2 (slow background STT) while actively editing a sentence in Tab 1!
            MockOpenRouterHandler.stt_delay_sec = 2.8
            client.execute_js(
                """
                const [audioPath] = arguments;
                document.getElementById('btn-new-lecture-tab').click();
                document.querySelector('[data-source-type="audio"]').click();
                document.getElementById('input-local-path').value = audioPath;
                document.getElementById('input-project-title').value = 'Analisi Matematica — Tab 2';
                document.getElementById('select-stt-model').value = 'nvidia/parakeet-tdt-0.6b-v3';
                document.getElementById('new-lecture-form').requestSubmit();
                """,
                [str(audio_wav)],
            )
            wait_until(
                lambda: client.execute_js("return document.querySelectorAll('.project-tab').length === 2;"),
                label="2 tabs open",
            )

            # Switch immediately back to Tab 1 while Tab 2 is processing & open inline editor on Sentence 1
            client.execute_js("document.querySelectorAll('.project-tab')[0].click();")
            wait_until(
                lambda: client.execute_js("return document.querySelectorAll('.sentence-item').length === 2;"),
                label="Switched back to Tab 1",
            )
            client.execute_js(
                """
                document.querySelector('[data-edit-sentence]').click();
                const ta = document.querySelector('.sentence-item textarea');
                ta.value = 'Buongiorno a **tutti** gli studenti di *Fisica*!\\nSeconda riga con `dS >= 0`';
                """
            )

            # Wait 3.3 seconds so multiple 1.3s `pollProcessingProjects()` ticks fire AND Tab 2 transitions to ready!
            time.sleep(3.3)
            draft_after_polling = client.execute_js(
                "const ta = document.querySelector('.sentence-item textarea');"
                "return ta ? ta.value : null;"
            )
            assert (
                draft_after_polling == "Buongiorno a **tutti** gli studenti di *Fisica*!\nSeconda riga con `dS >= 0`"
            ), f"Inline edit draft was clobbered by background tab polling! Got: {draft_after_polling!r}"

            # Save multi-line Sentence 1 (verifying `<br>` line-break preservation!) & edit Summary Section 1 in Markdown
            client.execute_js("document.querySelector('[data-save-sentence]').click();")
            wait_until(
                lambda: client.execute_js(
                    "const html = document.querySelector('.sentence-text')?.innerHTML || '';"
                    "return html.includes('<strong>tutti</strong>') && html.includes('<em>Fisica</em>') && html.includes('<br>') && html.includes('<code>dS &gt;= 0</code>');"
                ),
                label="Saved multi-line sentence Markdown + <br> rendered",
            )

            client.execute_js(
                """
                document.querySelector('[data-edit-sec]').click();
                const mdTa = document.querySelector('.section-card textarea');
                mdTa.value = '- **Entropia**: `dS >= 0` nei sistemi isolati\\n- * Equilibrio* termico';
                mdTa.value = '- **Entropia**: `dS >= 0` nei sistemi isolati\\n- *Equilibrio* termico';
                document.querySelector('[data-save-sec]').click();
                """
            )
            wait_until(
                lambda: client.execute_js(
                    "const html = document.querySelector('.section-card .markdown-body')?.innerHTML || '';"
                    "return html.includes('<code>dS &gt;= 0</code>') && html.includes('<em>Equilibrio</em>');"
                ),
                label="Saved summary section Markdown rendered",
            )

            # E. Test all 3 Export buttons directly from the live browser UI:
            # 1) Export Video Frame as PNG
            client.execute_js("document.getElementById('btn-export-frame-png').click();")
            exports_dir = data_dir / "exports"
            png_files = wait_until(
                lambda: list(exports_dir.glob("*.png")),
                timeout_sec=10.0,
                label="Exported PNG video frame on disk",
            )
            assert png_files[0].read_bytes().startswith(b"\x89PNG\r\n\x1a\n")

            # 2) Export Transcript as .srt
            client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  document.getElementById('btn-export-transcript').click();
                  await new Promise(r => setTimeout(r, 150));
                  const sel = document.getElementById('select-export-format');
                  sel.value = 'srt';
                  sel.dispatchEvent(new Event('change'));
                  await new Promise(r => setTimeout(r, 150));
                  document.getElementById('btn-export-quick-save').click();
                  await new Promise(r => setTimeout(r, 150));
                  done(true);
                })();
                """
            )
            srt_files = wait_until(
                lambda: list(exports_dir.glob("*_transcript.srt")),
                label="Exported .srt transcript on disk",
            )
            srt_text = srt_files[0].read_text(encoding="utf-8")
            assert "Buongiorno a tutti gli studenti di Fisica!" in srt_text, f"Unexpected SRT: {srt_text}"

            # 3) Export Summary as .md
            client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  document.getElementById('btn-export-summary').click();
                  await new Promise(r => setTimeout(r, 150));
                  document.getElementById('btn-export-quick-save').click();
                  await new Promise(r => setTimeout(r, 150));
                  done(true);
                })();
                """
            )
            sum_files = wait_until(
                lambda: list(exports_dir.glob("*_summary.md")),
                label="Exported .md summary on disk",
            )
            assert "dS >= 0" in sum_files[0].read_text(encoding="utf-8")

            # Verify Tab 2 also finished cleanly in Italian (`it`)
            MockOpenRouterHandler.stt_delay_sec = 0.0
            wait_until(
                lambda: client.execute_js(
                    "document.querySelectorAll('.project-tab')[1].click();"
                    "return !document.getElementById('view-workspace').classList.contains('hidden');"
                ),
                timeout_sec=10.0,
                label="Tab 2 workspace ready",
            )

            # E2. Verify per-tab transcript search isolation AND that searching 'code' does not corrupt `<code>` spans!
            search_isolation = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  // Switch to Tab 1 (where Sentence 1 contains `dS >= 0`)
                  document.querySelectorAll('.project-tab')[0].click();
                  await new Promise(r => setTimeout(r, 80));
                  const inp = document.getElementById('input-transcript-search');

                  // 1) Search 'code' — Sentence 1 doesn't contain literal 'code', and if we search 'dS' it highlights cleanly without CODE0 leak
                  inp.value = 'dS';
                  inp.dispatchEvent(new Event('input'));
                  const tab1HtmlDs = document.querySelector('.sentence-text')?.innerHTML || '';
                  const tab1CountDs = document.querySelectorAll('.sentence-item').length;

                  inp.value = 'Fisica';
                  inp.dispatchEvent(new Event('input'));
                  const tab1CountFisica = document.querySelectorAll('.sentence-item').length;

                  // 2) Switch to Tab 2 — search box MUST reset to '' and show all 2 sentences in Tab 2!
                  document.querySelectorAll('.project-tab')[1].click();
                  await new Promise(r => setTimeout(r, 80));
                  const tab2SearchVal = document.getElementById('input-transcript-search').value;
                  const tab2Count = document.querySelectorAll('.sentence-item').length;

                  // 3) Switch back to Tab 1 — Tab 1's 'Fisica' search filter is preserved, then clear it
                  document.querySelectorAll('.project-tab')[0].click();
                  await new Promise(r => setTimeout(r, 80));
                  const tab1RestoredSearch = document.getElementById('input-transcript-search').value;
                  inp.value = '';
                  inp.dispatchEvent(new Event('input'));

                  done({
                    hasCodeMark: tab1HtmlDs.includes('<code><mark>dS</mark> &gt;= 0</code>') && !tab1HtmlDs.includes('CODE0'),
                    tab1CountDs,
                    tab1CountFisica,
                    tab2SearchVal,
                    tab2Count,
                    tab1RestoredSearch,
                  });
                })();
                """
            )
            assert search_isolation == {
                "hasCodeMark": True,
                "tab1CountDs": 1,
                "tab1CountFisica": 1,
                "tab2SearchVal": "",
                "tab2Count": 2,
                "tab1RestoredSearch": "Fisica",
            }, f"Per-tab search isolation or code-span search highlight failed: {search_isolation!r}"

            # E2. Verify active-tab rename & delete buttons ONLY on the tab (removed from lesson info card below) & inline rename
            tab_rename_info = client.execute_async_js(
                """
                const [done] = arguments;
                (async () => {
                  // Click Tab 2 so it becomes active; rename & delete buttons must appear ONLY on active tab, never in .meta-card
                  document.querySelectorAll('.project-tab')[1].click();
                  await new Promise(r => setTimeout(r, 120));
                  const tabs = document.querySelectorAll('.project-tab');
                  const tab1HasEdit = Boolean(tabs[0].querySelector('.tab-edit-btn'));
                  const tab1HasDelete = Boolean(tabs[0].querySelector('.tab-delete-btn'));
                  const tab2EditBtn = tabs[1].querySelector('.tab-edit-btn');
                  const tab2DeleteBtn = tabs[1].querySelector('.tab-delete-btn');
                  const tab2HasEdit = Boolean(tab2EditBtn);
                  const tab2HasDelete = Boolean(tab2DeleteBtn);
                  const metaHasRenameOrDelete = Boolean(
                    document.getElementById('btn-rename-project') ||
                    document.getElementById('btn-delete-active-project') ||
                    document.querySelector('.meta-card [data-edit-tab], .meta-card [data-delete-tab]')
                  );

                  // Click edit button -> inline input opens; Escape cancels without changing title
                  tab2EditBtn.click();
                  await new Promise(r => setTimeout(r, 40));
                  const inpEsc = document.querySelector('.project-tab.active .project-tab-rename-input');
                  const openedWithTitle = inpEsc ? inpEsc.value : '';
                  if (inpEsc) {
                    inpEsc.value = 'Should Not Save';
                    inpEsc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                  }
                  await new Promise(r => setTimeout(r, 60));
                  const titleAfterEsc = document.querySelectorAll('.project-tab')[1].querySelector('.project-tab-title')?.textContent.trim();

                  // Click edit button again -> type new title and press Enter to save
                  document.querySelectorAll('.project-tab')[1].querySelector('.tab-edit-btn').click();
                  await new Promise(r => setTimeout(r, 40));
                  const inpSave = document.querySelector('.project-tab.active .project-tab-rename-input');
                  inpSave.value = 'Analisi Matematica — Rinominata';
                  inpSave.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                  await new Promise(r => setTimeout(r, 180));

                  const tab2TitleAfterSave = document.querySelectorAll('.project-tab')[1].querySelector('.project-tab-title')?.textContent.trim();
                  const wsTitleAfterSave = document.getElementById('workspace-project-title')?.textContent.trim();
                  done({
                    tab1HasEdit,
                    tab1HasDelete,
                    tab2HasEdit,
                    tab2HasDelete,
                    metaHasRenameOrDelete,
                    openedWithTitle,
                    titleAfterEsc,
                    tab2TitleAfterSave,
                    wsTitleAfterSave,
                  });
                })();
                """
            )
            assert tab_rename_info == {
                "tab1HasEdit": False,
                "tab1HasDelete": False,
                "tab2HasEdit": True,
                "tab2HasDelete": True,
                "metaHasRenameOrDelete": False,
                "openedWithTitle": "Analisi Matematica — Tab 2",
                "titleAfterEsc": "Analisi Matematica — Tab 2",
                "tab2TitleAfterSave": "Analisi Matematica — Rinominata",
                "wsTitleAfterSave": "Analisi Matematica — Rinominata",
            }, f"Active-tab inline rename/delete placement check failed: {tab_rename_info!r}"

            # E3. Verify real WebDriver pointer double-click on tab opens rename, and clicking another tab while rename input is focused switches cleanly on first click!
            def _find_el_id(css_sel: str) -> str:
                found = client.command("WebDriver:FindElement", {"using": "css selector", "value": css_sel})
                val = found.get("value", found)
                return list(val.values())[0]

            tab2_title_el = _find_el_id(".project-tab.active .project-tab-title")
            client.command(
                "WebDriver:PerformActions",
                {
                    "actions": [
                        {
                            "type": "pointer",
                            "id": "mouse_tab_dbl",
                            "parameters": {"pointerType": "mouse"},
                            "actions": [
                                {
                                    "type": "pointerMove",
                                    "duration": 0,
                                    "origin": {"element-6066-11e4-a52e-4f735466cecf": tab2_title_el},
                                    "x": 0,
                                    "y": 0,
                                },
                                {"type": "pointerDown", "button": 0},
                                {"type": "pointerUp", "button": 0},
                                {"type": "pointerDown", "button": 0},
                                {"type": "pointerUp", "button": 0},
                            ],
                        }
                    ]
                },
            )
            assert client.execute_js(
                "return Boolean(document.querySelector('.project-tab.active .project-tab-rename-input'));"
            ) is True, "Real pointer double-click on active tab must open inline rename input"
            client.command("WebDriver:ElementClick", {"id": _find_el_id(".project-tab:not(.active)")})
            wait_until(
                lambda: client.execute_js(
                    "return document.querySelectorAll('.project-tab')[0].classList.contains('active')"
                    " && !document.querySelector('.project-tab-rename-input');"
                ),
                timeout_sec=5.0,
                label="Single click on Tab 1 while Tab 2 rename input focused switches immediately",
            )

            # F. Verify per-tab `summarizingProjectIds` isolation across Tab 1 & Tab 2:
            # Start slow on-demand summarize on Tab 1 (with 60s = 1 min option!), switch to Tab 2 while running,
            # assert Tab 2's summarize buttons remain enabled, then verify Tab 1 finishes & re-enables cleanly.
            MockOpenRouterHandler.llm_delay_sec = 0.8
            client.execute_js("document.querySelectorAll('.project-tab')[0].click();")
            wait_until(
                lambda: client.execute_js("return document.getElementById('workspace-project-title')?.textContent.includes('Fisica Tecnica');"),
                label="Back on Tab 1 before slow on-demand summarize",
            )
            client.execute_js(
                "const llmSel = document.getElementById('workspace-llm-model');"
                "llmSel.value = 'google/gemini-4-neon';"
                "const sel = document.getElementById('workspace-min-section-sec');"
                "sel.value = '60';"
                "document.getElementById('btn-rerun-summarize').click();"
            )
            tab1_disabled = client.execute_js("return document.getElementById('btn-rerun-summarize').disabled;")
            assert tab1_disabled is True, "Tab 1 btn-rerun-summarize should be disabled while Tab 1 is summarizing"

            # Switch to Tab 2 while Tab 1 is still summarizing
            client.execute_js("document.querySelectorAll('.project-tab')[1].click();")
            wait_until(
                lambda: client.execute_js("return document.getElementById('workspace-project-title')?.textContent.includes('Analisi Matematica');"),
                label="Switched to Tab 2 while Tab 1 is summarizing",
            )
            tab2_disabled = client.execute_js("return document.getElementById('btn-rerun-summarize').disabled;")
            assert tab2_disabled is False, "Tab 2 btn-rerun-summarize MUST NOT be disabled by Tab 1's summarization"

            # Switch back to Tab 1 and wait for Tab 1's on-demand summarize to finish and re-enable
            client.execute_js("document.querySelectorAll('.project-tab')[0].click();")
            wait_until(
                lambda: client.execute_js("return document.getElementById('btn-rerun-summarize').disabled === false;"),
                timeout_sec=10.0,
                label="Tab 1 btn-rerun-summarize re-enabled after completion",
            )
            MockOpenRouterHandler.llm_delay_sec = 0.0
            synced_setup_llm = client.execute_js("return document.getElementById('select-llm-model').value;")
            assert synced_setup_llm == "google/gemini-4-neon", (
                f"Expected #select-llm-model on New Lecture form to sync to 'google/gemini-4-neon', got {synced_setup_llm!r}"
            )

            # F2. Verify Single-Click Keypoint Seeking (both Transcript & Summary) AND Single-Block Editing
            # (opening a second block closes and saves the previous block across Sentence<->Sentence and Sentence<->Section)!
            seek_and_single_edit = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const v = document.getElementById('lecture-video');
                  v.pause();
                  v.currentTime = 0.0;

                  // 1) Single-click Sentence 2's text body directly (NOT .ts-pill) -> moves video to 4.0s
                  const sentences0 = document.querySelectorAll('.sentence-item');
                  sentences0[1].querySelector('.sentence-text').click();
                  const afterClickSent2 = v.currentTime;
                  const sent2Active = sentences0[1].classList.contains('is-active');

                  // 2) Single-click Sentence 1's container directly -> moves video to 0.2s
                  sentences0[0].click();
                  const afterClickSent1 = v.currentTime;
                  const sent1Active = sentences0[0].classList.contains('is-active');

                  // 3) Move video to 6.2s, then single-click Summary Section 1's title & markdown body (NOT .ts-pill) -> moves video to 0.0s
                  v.currentTime = 6.2;
                  document.querySelector('.section-card .section-card-title').click();
                  const afterClickSecTitle = v.currentTime;
                  v.currentTime = 5.4;
                  document.querySelector('.section-card .markdown-body').click();
                  const afterClickSecBody = v.currentTime;

                  // 4) Clicking ✎ Edit on Sentence 1 must NOT move video playhead (set v.currentTime = 5.1 first),
                  // and clicking inside the open <textarea> must NOT move video playhead either!
                  v.currentTime = 5.1;
                  document.querySelectorAll('[data-edit-sentence]')[0].click();
                  const afterClickEditBtn = v.currentTime;
                  const openTa1 = document.querySelector('.sentence-item textarea');
                  openTa1.click();
                  const afterClickInsideEditor = v.currentTime;

                  // 5) Sentence 1 -> Sentence 2: modify Sentence 1, then open Sentence 2 WITHOUT clicking Save!
                  openTa1.value = 'Frase uno **autosalvata** passando al blocco 2';
                  document.querySelector('[data-sentence-id]:nth-child(2) [data-edit-sentence]').click();
                  const editorsCountAfterS1ToS2 = document.querySelectorAll('.inline-editor-box').length;
                  const s1ImmediateHtml = document.querySelectorAll('.sentence-item')[0].querySelector('.sentence-text')?.innerHTML || '';
                  await new Promise(r => setTimeout(r, 120));

                  // 6) Sentence 2 -> Summary Section 1: modify Sentence 2, then click ✎ Edit on Summary Section 1!
                  const openTa2 = document.querySelector('.sentence-item textarea');
                  openTa2.value = 'Frase due *autosalvata* passando al riassunto';
                  document.querySelector('[data-edit-sec]').click();
                  const editorsCountAfterS2ToSec1 = document.querySelectorAll('.inline-editor-box').length;
                  const s2ImmediateHtml = document.querySelectorAll('.sentence-item')[1].querySelector('.sentence-text')?.innerHTML || '';
                  await new Promise(r => setTimeout(r, 120));

                  // 7) Summary Section 1 -> Sentence 1 (via dblclick): modify BOTH section title and markdown, then dblclick Sentence 1!
                  const secTitleInp = document.querySelector('.section-card input[type="text"]');
                  const secMdTa = document.querySelector('.section-card textarea');
                  secTitleInp.value = 'Slide 1–2: Titolo Autosalvato';
                  secMdTa.value = '- **Secondo principio**: `dS >= 0` autosalvato';
                  document.querySelectorAll('.sentence-item')[0].querySelector('.sentence-text').dispatchEvent(
                    new MouseEvent('dblclick', { bubbles: true, cancelable: true })
                  );
                  const editorsCountAfterSec1ToS1 = document.querySelectorAll('.inline-editor-box').length;
                  const secTitleImmediate = document.querySelector('.section-card .section-card-title')?.textContent.trim() || '';
                  const secMdImmediate = document.querySelector('.section-card .markdown-body')?.innerHTML || '';
                  await new Promise(r => setTimeout(r, 120));

                  // Cancel the newly opened Sentence 1 editor and verify backend SQLite persisted all 3 auto-saves!
                  document.querySelector('[data-cancel-sentence]').click();
                  const editorsCountAfterCancel = document.querySelectorAll('.inline-editor-box').length;
                  const projectsResp = await (await fetch('/api/projects?open_only=1')).json();
                  const tab1Id = projectsResp.projects[0].id;
                  const tab2Id = projectsResp.projects[1].id;
                  const persistedTab1 = await (await fetch(`/api/projects/${tab1Id}`)).json();

                  // 8) Switch to Tab 2 (fresh unedited sentences): verify opening Sentence 1 WITHOUT changing text
                  // and switching to Sentence 2 closes Sentence 1 WITHOUT falsely marking it is_edited,
                  // and clearing Sentence 2 to whitespace-only reverts cleanly when switching back!
                  document.querySelectorAll('.project-tab')[1].click();
                  await new Promise(r => setTimeout(r, 100));
                  document.querySelectorAll('[data-edit-sentence]')[0].click();
                  document.querySelector('[data-sentence-id]:nth-child(2) [data-edit-sentence]').click();
                  const editorsOnTab2Switch = document.querySelectorAll('.inline-editor-box').length;
                  const tab2Ta2 = document.querySelector('.sentence-item textarea');
                  tab2Ta2.value = '   \\n  ';
                  document.querySelectorAll('[data-edit-sentence]')[0].click();
                  const tab2S2RevertedText = document.querySelectorAll('.sentence-item')[1].querySelector('.sentence-text')?.textContent.trim() || '';
                  document.querySelector('[data-cancel-sentence]').click();
                  await new Promise(r => setTimeout(r, 80));
                  const persistedTab2 = await (await fetch(`/api/projects/${tab2Id}`)).json();

                  // Switch back to Tab 1 for subsequent tests
                  document.querySelectorAll('.project-tab')[0].click();
                  await new Promise(r => setTimeout(r, 80));

                  done({
                    afterClickSent2: Math.abs(afterClickSent2 - 4.0) < 0.05,
                    sent2Active,
                    afterClickSent1: Math.abs(afterClickSent1 - 0.2) < 0.05,
                    sent1Active,
                    afterClickSecTitle: Math.abs(afterClickSecTitle - 0.0) < 0.05,
                    afterClickSecBody: Math.abs(afterClickSecBody - 0.0) < 0.05,
                    editDidNotSeek: Math.abs(afterClickEditBtn - 5.1) < 0.05 && Math.abs(afterClickInsideEditor - 5.1) < 0.05,
                    editorsCountAfterS1ToS2,
                    s1ImmediateOk: s1ImmediateHtml.includes('<strong>autosalvata</strong>'),
                    editorsCountAfterS2ToSec1,
                    s2ImmediateOk: s2ImmediateHtml.includes('<em>autosalvata</em>'),
                    editorsCountAfterSec1ToS1,
                    secImmediateOk: secTitleImmediate.includes('Slide 1–2: Titolo Autosalvato') && secMdImmediate.includes('autosalvato'),
                    editorsCountAfterCancel,
                    dbS1: persistedTab1.sentences[0].text,
                    dbS2: persistedTab1.sentences[1].text,
                    dbSecTitle: persistedTab1.sections[0].title,
                    dbSecMd: persistedTab1.sections[0].markdown_text,
                    editorsOnTab2Switch,
                    tab2S1NotFalselyEdited: persistedTab2.sentences[0].is_edited === false,
                    tab2S2NotBlanked: tab2S2RevertedText.length > 10 && persistedTab2.sentences[1].text.length > 10,
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert seek_and_single_edit == {
                "afterClickSent2": True,
                "sent2Active": True,
                "afterClickSent1": True,
                "sent1Active": True,
                "afterClickSecTitle": True,
                "afterClickSecBody": True,
                "editDidNotSeek": True,
                "editorsCountAfterS1ToS2": 1,
                "s1ImmediateOk": True,
                "editorsCountAfterS2ToSec1": 1,
                "s2ImmediateOk": True,
                "editorsCountAfterSec1ToS1": 1,
                "secImmediateOk": True,
                "editorsCountAfterCancel": 0,
                "dbS1": "Frase uno **autosalvata** passando al blocco 2",
                "dbS2": "Frase due *autosalvata* passando al riassunto",
                "dbSecTitle": "Slide 1–2: Titolo Autosalvato",
                "dbSecMd": "- **Secondo principio**: `dS >= 0` autosalvato",
                "editorsOnTab2Switch": 1,
                "tab2S1NotFalselyEdited": True,
                "tab2S2NotBlanked": True,
            }, f"Single-click seek or single-block auto-save failed: {seek_and_single_edit!r}"

            # G. Verify `#btn-browse-native-file`, cross-tab window file drop, and `#input-local-path` typing
            # consistently update `#dropzone-status-text`, `#input-project-title`, AND `[data-source-type]` (including audio -> .mp4 video!),
            # and preserve filename across EN/IT UI switches!
            drop_from_workspace = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  // 1) Drop a synthetic .mp3 file on window while actively viewing Tab 1 workspace (activeTab !== 'new')
                  const dtAudio = new DataTransfer();
                  dtAudio.items.add(new File([new Uint8Array([1, 2, 3, 4])], 'Lezione_Meccanica_03.mp3', { type: 'audio/mpeg' }));
                  window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtAudio }));
                  await new Promise(r => setTimeout(r, 220));
                  const audioTabActive = document.querySelector('[data-source-type="audio"]').classList.contains('active');

                  // Toggle UI language via Options and ensure dropzone status text is preserved
                  document.getElementById('btn-open-appearance').click();
                  document.getElementById('btn-ui-lang-en').click();
                  document.getElementById('appearance-dialog').close();
                  const dzEn = document.getElementById('dropzone-status-text').textContent.trim();
                  const titleVal = document.getElementById('input-project-title').value;
                  const pathVal = document.getElementById('input-local-path').value;
                  const setupVisible = !document.getElementById('view-setup').classList.contains('hidden');

                  // 2) Now drop a synthetic .mp4 video while sourceType is 'audio' -> MUST switch back to 'video'!
                  const dtVideo = new DataTransfer();
                  dtVideo.items.add(new File([new Uint8Array([5, 6, 7, 8])], 'Registrazione_Slide_02.mp4', { type: 'video/mp4' }));
                  window.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dtVideo }));
                  await new Promise(r => setTimeout(r, 220));
                  const videoTabActiveAfterMp4Drop = document.querySelector('[data-source-type="video"]').classList.contains('active');
                  const titleAfterMp4Drop = document.getElementById('input-project-title').value;

                  done({
                    setupVisible,
                    audioTabActive,
                    dzEn,
                    titleVal,
                    hasPath: pathVal.length > 0,
                    videoTabActiveAfterMp4Drop,
                    titleAfterMp4Drop,
                  });
                })();
                """
            )
            assert drop_from_workspace == {
                "setupVisible": True,
                "audioTabActive": True,
                "dzEn": "✓ Lezione_Meccanica_03.mp3",
                "titleVal": "Lezione_Meccanica_03",
                "hasPath": True,
                "videoTabActiveAfterMp4Drop": True,
                "titleAfterMp4Drop": "Registrazione_Slide_02",
            }, f"Cross-tab file drop mismatch: {drop_from_workspace!r}"

            browse_result = client.execute_async_js(
                """
                const [pickedPath, done] = arguments;
                (async () => {
                  // Switch to 'audio' source tab first, then pick an .mp4 via #btn-browse-native-file:
                  // MUST switch source tab back to 'video'!
                  document.querySelector('[data-source-type="audio"]').click();
                  const origFetch = window.fetch.bind(window);
                  window.fetch = async (url, opts) => {
                    if (String(url).endsWith('/api/dialogs/pick-media')) {
                      return new Response(JSON.stringify({
                        selected: true,
                        cancelled: false,
                        path: pickedPath,
                        filename: 'Seminario_Ottica_Quantistica.mp4'
                      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
                    }
                    return origFetch(url, opts);
                  };
                  try {
                    document.getElementById('btn-browse-native-file').click();
                    await new Promise(r => setTimeout(r, 120));
                    const browseState = {
                      pathVal: document.getElementById('input-local-path').value,
                      dzText: document.getElementById('dropzone-status-text').textContent.trim(),
                      titleVal: document.getElementById('input-project-title').value,
                      videoTabActive: document.querySelector('[data-source-type="video"]').classList.contains('active'),
                    };

                    // Also verify pasting/typing a path directly into #input-local-path updates dropzone, autofilled title & sourceType
                    const pathInp = document.getElementById('input-local-path');
                    pathInp.value = '/tmp/Corso_Elettromagnetismo.mp3';
                    pathInp.dispatchEvent(new Event('input'));
                    browseState.typedDzText = document.getElementById('dropzone-status-text').textContent.trim();
                    browseState.typedTitleVal = document.getElementById('input-project-title').value;
                    browseState.typedAudioTabActive = document.querySelector('[data-source-type="audio"]').classList.contains('active');

                    done(browseState);
                  } finally {
                    window.fetch = origFetch;
                  }
                })();
                """,
                [str(video_mp4)],
            )
            assert browse_result == {
                "pathVal": str(video_mp4),
                "dzText": "✓ Seminario_Ottica_Quantistica.mp4",
                "titleVal": "Seminario_Ottica_Quantistica",
                "videoTabActive": True,
                "typedDzText": "✓ Corso_Elettromagnetismo.mp3",
                "typedTitleVal": "Corso_Elettromagnetismo",
                "typedAudioTabActive": True,
            }, f"Native browse picker / path typing UI update mismatch: {browse_result!r}"

            # H. Verify Tauri v2 IPC `api_dispatch` + `tauri://drag-drop` event listener in a live same-origin WebView frame
            # (including cross-tab switch to '+ New Lecture', `.mkv` video sourceType inference, and zero duplicate HTTP upload on dropzone DOM drop!)
            tauri_bridge_result = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const htmlText = await (await fetch('/')).text();
                  const ifr = document.createElement('iframe');
                  ifr.style.width = '1280px';
                  ifr.style.height = '800px';
                  document.body.appendChild(ifr);

                  const listeners = {};
                  let uploadCalls = 0;
                  let ipcCalls = 0;

                  const iwin = ifr.contentWindow;
                  const origFetch = iwin.fetch.bind(iwin);
                  iwin.fetch = async (url, opts) => {
                    if (String(url).includes('/api/upload-media')) {
                      uploadCalls++;
                    }
                    return origFetch(url, opts);
                  };
                  iwin.__TAURI__ = {
                    core: {
                      invoke: async (cmd, args) => {
                        if (cmd !== 'api_dispatch') throw new Error('Unexpected IPC cmd: ' + cmd);
                        ipcCalls++;
                        const method = (args.method || 'GET').toUpperCase();
                        const resp = await origFetch(args.path, {
                          method,
                          headers: { 'Content-Type': 'application/json' },
                          body: args.body ? JSON.stringify(args.body) : undefined,
                        });
                        const data = await resp.json().catch(() => ({}));
                        if (!resp.ok) throw new Error(data.detail || ('HTTP ' + resp.status));
                        return data;
                      },
                    },
                    event: {
                      listen: (eventName, cb) => {
                        listeners[eventName] = cb;
                        return Promise.resolve(() => {});
                      },
                    },
                  };

                  const idoc = ifr.contentDocument;
                  idoc.open();
                  idoc.write(htmlText);
                  idoc.close();

                  // Wait for bootstrapApp() inside iframe to open Tab 1 via Tauri IPC
                  for (let i = 0; i < 50; i++) {
                    if (idoc.querySelectorAll('.project-tab').length >= 2 && !idoc.getElementById('view-workspace').classList.contains('hidden')) {
                      break;
                    }
                    await new Promise(r => setTimeout(r, 80));
                  }

                  // Emit tauri://drag-enter then tauri://drag-drop with an .mkv path while viewing Tab 1!
                  listeners['tauri://drag-enter']({ payload: {} });
                  const hadDragover = idoc.getElementById('file-upload-dropzone').classList.contains('dragover');
                  listeners['tauri://drag-drop']({
                    payload: { paths: ['/home/prof/lezioni/Relativita_Ristretta.mkv'] },
                  });
                  await new Promise(r => setTimeout(r, 120));

                  // Also fire a simultaneous DOM drop on #file-upload-dropzone to prove Tauri mode blocks duplicate HTTP upload
                  const dt = new iwin.DataTransfer();
                  dt.items.add(new iwin.File([new Uint8Array([9, 9, 9])], 'Relativita_Ristretta.mkv', { type: 'video/x-matroska' }));
                  idoc.getElementById('file-upload-dropzone').dispatchEvent(
                    new iwin.DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })
                  );
                  await new Promise(r => setTimeout(r, 100));

                  const out = {
                    ipcUsed: ipcCalls >= 2,
                    hadDragover,
                    dragoverCleared: !idoc.getElementById('file-upload-dropzone').classList.contains('dragover'),
                    setupVisible: !idoc.getElementById('view-setup').classList.contains('hidden'),
                    videoTabActive: idoc.querySelector('[data-source-type="video"]').classList.contains('active'),
                    pathVal: idoc.getElementById('input-local-path').value,
                    dzText: idoc.getElementById('dropzone-status-text').textContent.trim(),
                    titleVal: idoc.getElementById('input-project-title').value,
                    uploadCalls,
                  };
                  ifr.remove();
                  done(out);
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert tauri_bridge_result == {
                "ipcUsed": True,
                "hadDragover": True,
                "dragoverCleared": True,
                "setupVisible": True,
                "videoTabActive": True,
                "pathVal": "/home/prof/lezioni/Relativita_Ristretta.mkv",
                "dzText": "✓ Relativita_Ristretta.mkv",
                "titleVal": "Relativita_Ristretta",
                "uploadCalls": 0,
            }, f"Tauri IPC + tauri://drag-drop verification failed: {tauri_bridge_result!r}"

            js_errors = client.execute_js("return window.__e2eErrors || [];")
            assert js_errors == [], f"Uncaught browser JS errors: {js_errors}"
            assert len(MockOpenRouterHandler.recorded_calls) == 2
            assert all(c["language"] == "it" and c["audio_len"] > 500 for c in MockOpenRouterHandler.recorded_calls)
            assert any(
                c["model"] == "google/gemini-4-neon" and c["max_tokens"] == 16384
                for c in MockOpenRouterHandler.recorded_llm_calls
            ), f"Expected Gemini 4 Neon with max_tokens=16384 in LLM calls, got {MockOpenRouterHandler.recorded_llm_calls!r}"

            # I. Verify Simplified API Key Menu, Startup Auto-Prompts (Enter Key vs Unlock Password),
            # Multi-Key Addition, Password Change/Reset, and Deleting Stored Keys in Options!
            secrets_file = data_dir / "secrets.enc"

            # 1) Verify session-only mode hides misleading 'Lock' button, then open Options (#appearance-dialog)
            # and delete existing session key via inline confirmation
            lock_hidden_in_session = client.execute_js(
                "document.getElementById('btn-open-auth').click();"
                "const hidden = document.getElementById('btn-lock-key').classList.contains('hidden');"
                "document.getElementById('auth-dialog').close();"
                "return hidden;"
            )
            assert lock_hidden_in_session is True, "Session-only mode (no secrets.enc) must hide #btn-lock-key"

            client.execute_js(
                "document.getElementById('btn-open-appearance').click();"
                "document.getElementById('btn-delete-key').click();"
            )
            confirm_open = client.execute_js(
                "return !document.getElementById('options-delete-confirm-row').classList.contains('hidden');"
            )
            assert confirm_open is True, "Options Delete Stored Keys must reveal inline confirmation"
            client.execute_js("document.getElementById('btn-confirm-delete-keys').click();")
            wait_until(
                lambda: client.execute_js(
                    "return document.getElementById('btn-delete-key').disabled === true"
                    " && document.getElementById('auth-status-dot').classList.contains('locked');"
                ),
                label="Session key deleted from Options",
            )
            client.execute_js("document.getElementById('appearance-dialog').close();")

            # 2) Reload page with NO saved key -> startup prompt MUST auto-open in clean 'save' view
            # with advanced URLs collapsed and unlock/status/reset panels hidden!
            client.command("WebDriver:Navigate", {"url": f"http://127.0.0.1:{app_port}/"})
            startup_no_key = wait_until(
                lambda: client.execute_js(
                    "window.__e2eErrors = window.__e2eErrors || [];"
                    "const dlg = document.getElementById('auth-dialog');"
                    "if (!dlg || !dlg.open) return false;"
                    "return {"
                    "  saveVisible: !document.getElementById('form-save-key').classList.contains('hidden'),"
                    "  unlockHidden: document.getElementById('form-unlock-key').classList.contains('hidden'),"
                    "  statusHidden: document.getElementById('auth-status-panel').classList.contains('hidden'),"
                    "  resetHidden: document.getElementById('form-reset-password').classList.contains('hidden'),"
                    "  urlsCollapsed: document.getElementById('auth-advanced-urls').open === false,"
                    "};"
                ),
                label="Startup Enter API Key prompt auto-opened",
            )
            assert startup_no_key == {
                "saveVisible": True,
                "unlockHidden": True,
                "statusHidden": True,
                "resetHidden": True,
                "urlsCollapsed": True,
            }, f"Startup Enter Key prompt state mismatch: {startup_no_key!r}"

            # 3) Save an encrypted OpenRouter key to disk (secrets.enc), lock it, and reload page ->
            # startup prompt MUST auto-open in clean 'unlock' password view!
            client.execute_js(
                "const chk = document.getElementById('chk-session-only-key');"
                "chk.checked = false;"
                "chk.dispatchEvent(new Event('change'));"
                "document.getElementById('select-auth-provider').value = 'openrouter';"
                "document.getElementById('input-new-apikey').value = 'sk-or-v1-encrypted-openrouter-key-1111';"
                "document.getElementById('input-new-key-password').value = 'vault-pass-1';"
                "document.getElementById('form-save-key').requestSubmit();"
            )
            wait_until(
                lambda: secrets_file.is_file() and client.execute_js(
                    "return !document.getElementById('auth-dialog').open"
                    " && document.getElementById('auth-status-dot').classList.contains('unlocked');"
                ),
                timeout_sec=10.0,
                label="Encrypted OpenRouter key saved to secrets.enc and unlocked",
            )

            # Open API Key menu while unlocked -> MUST show clean 'status' view, then click Lock
            status_view_check = client.execute_js(
                "document.getElementById('btn-open-auth').click();"
                "const ok = !document.getElementById('auth-status-panel').classList.contains('hidden')"
                " && document.getElementById('form-save-key').classList.contains('hidden')"
                " && document.getElementById('form-unlock-key').classList.contains('hidden');"
                "document.getElementById('btn-lock-key').click();"
                "return ok;"
            )
            assert status_view_check is True, "Clicking API Key when unlocked must open clean status panel"
            wait_until(
                lambda: client.execute_js("return document.getElementById('auth-status-dot').classList.contains('locked');"),
                label="Locked key in memory",
            )

            # Reload page while secrets.enc exists on disk -> startup prompt MUST ask ONLY for password!
            client.command("WebDriver:Navigate", {"url": f"http://127.0.0.1:{app_port}/"})
            startup_locked = wait_until(
                lambda: client.execute_js(
                    "const dlg = document.getElementById('auth-dialog');"
                    "if (!dlg || !dlg.open) return false;"
                    "return {"
                    "  unlockVisible: !document.getElementById('form-unlock-key').classList.contains('hidden'),"
                    "  saveHidden: document.getElementById('form-save-key').classList.contains('hidden'),"
                    "  statusHidden: document.getElementById('auth-status-panel').classList.contains('hidden'),"
                    "  hasAddBtn: !document.getElementById('btn-unlock-goto-save').classList.contains('hidden'),"
                    "  hasResetBtn: !document.getElementById('btn-unlock-goto-reset').classList.contains('hidden'),"
                    "};"
                ),
                label="Startup Unlock API Key password prompt auto-opened",
            )
            assert startup_locked == {
                "unlockVisible": True,
                "saveHidden": True,
                "statusHidden": True,
                "hasAddBtn": True,
                "hasResetBtn": True,
            }, f"Startup Unlock prompt state mismatch: {startup_locked!r}"

            # 4) Wrong password displays inline top-layer error inside #auth-dialog; right password unlocks & closes
            client.execute_js(
                "document.getElementById('input-unlock-password').value = 'wrong-pass';"
                "document.getElementById('form-unlock-key').requestSubmit();"
            )
            wait_until(
                lambda: client.execute_js(
                    "const err = document.getElementById('auth-inline-error');"
                    "const inp = document.getElementById('input-unlock-password');"
                    "return err && !err.classList.contains('hidden') && err.textContent.length > 0"
                    " && inp && inp.getAttribute('aria-invalid') === 'true';"
                ),
                timeout_sec=10.0,
                label="Inline wrong-password error shown inside #auth-dialog with aria-invalid",
            )
            # Also simulate Tauri desktop IPC where invoke() rejects with a raw string ("Incorrect password.")
            client.execute_js(
                "window.__origTauriForTest = window.__TAURI__;"
                "window.__TAURI__ = { core: { invoke: () => Promise.reject('Incorrect password.') } };"
                "document.getElementById('input-unlock-password').value = 'wrong-tauri-pass';"
                "document.getElementById('input-unlock-password').dispatchEvent(new Event('input', { bubbles: true }));"
                "document.getElementById('form-unlock-key').requestSubmit();"
            )
            wait_until(
                lambda: client.execute_js(
                    "const err = document.getElementById('auth-inline-error');"
                    "const inp = document.getElementById('input-unlock-password');"
                    "return err && !err.classList.contains('hidden') && err.textContent.trim().length > 0"
                    " && inp && inp.getAttribute('aria-invalid') === 'true';"
                ),
                timeout_sec=10.0,
                label="Tauri string-rejection wrong-password error shown inside #auth-dialog",
            )
            client.execute_js(
                "if (window.__origTauriForTest === undefined) { delete window.__TAURI__; }"
                " else { window.__TAURI__ = window.__origTauriForTest; }"
                "delete window.__origTauriForTest;"
            )
            client.execute_js(
                "document.getElementById('input-unlock-password').value = 'vault-pass-1';"
                "document.getElementById('form-unlock-key').requestSubmit();"
            )
            wait_until(
                lambda: client.execute_js(
                    "return !document.getElementById('auth-dialog').open"
                    " && document.getElementById('auth-status-dot').classList.contains('unlocked');"
                ),
                timeout_sec=10.0,
                label="Unlocked secrets.enc with vault-pass-1",
            )

            # 5) Add a second provider key (ElevenLabs) while vault is ALREADY unlocked (no redundant password re-entry!),
            # verify `#chk-session-only-key` was reset to false, verify cancelling provider changes restores BOTH
            # active provider and `#select-stt-model` + clears transient secret inputs, and change encryption password!
            unlocked_add_check = client.execute_js(
                "document.getElementById('btn-open-auth').click();"
                "document.getElementById('btn-status-goto-save').click();"
                "const pwHidden = document.getElementById('new-key-password-group').classList.contains('hidden');"
                "const noteShown = !document.getElementById('auth-unlocked-vault-note').classList.contains('hidden');"
                "const sessionUnchecked = document.getElementById('chk-session-only-key').checked === false;"
                "const sel = document.getElementById('select-auth-provider');"
                "sel.value = 'elevenlabs';"
                "sel.dispatchEvent(new Event('change'));"
                "document.getElementById('input-new-apikey').value = 'el-second-stored-key-2222222';"
                "document.getElementById('form-save-key').requestSubmit();"
                "return { pwHidden, noteShown, sessionUnchecked };"
            )
            assert unlocked_add_check == {
                "pwHidden": True,
                "noteShown": True,
                "sessionUnchecked": True,
            }, f"Adding key while vault is already unlocked should hide redundant password field and reset session-only: {unlocked_add_check!r}"
            wait_until(
                lambda: client.execute_js("return !document.getElementById('auth-dialog').open;"),
                timeout_sec=10.0,
                label="Second provider key (ElevenLabs) saved without redundant password re-entry",
            )

            # Switch active provider back to OpenRouter and select MAI-Transcribe 2.5 on New Lecture setup form;
            # then open + Add / Update Key, preview BOTH ElevenLabs (unlocked) and Groq (unconfigured), type a draft secret,
            # and cancel (close dialog): MUST restore OpenRouter + MAI-Transcribe 2.5 AND wipe draft secret input!
            cancel_restore_check = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  document.getElementById('btn-new-lecture-tab').click();
                  document.getElementById('btn-open-auth').click();
                  // Click 'Use' on OpenRouter row inside #auth-unlocked-keys-list
                  const useBtns = Array.from(document.querySelectorAll('#auth-unlocked-keys-list .auth-key-row'));
                  for (const row of useBtns) {
                    if (row.textContent.includes('OpenRouter')) {
                      row.querySelector('button')?.click();
                    }
                  }
                  await new Promise(r => setTimeout(r, 90));
                  document.getElementById('auth-dialog').close();
                  const sttModelSel = document.getElementById('select-stt-model');
                  sttModelSel.value = 'microsoft/mai-transcribe-2.5';
                  sttModelSel.dispatchEvent(new Event('change'));

                  // Now open + Add / Update Key, preview ElevenLabs (which would auto-sync sttModelSel to scribe-v2) & type draft secret
                  document.getElementById('btn-open-auth').click();
                  document.getElementById('btn-status-goto-save').click();
                  const sel = document.getElementById('select-auth-provider');
                  sel.value = 'elevenlabs';
                  sel.dispatchEvent(new Event('change'));
                  await new Promise(r => setTimeout(r, 90));
                  document.getElementById('input-new-apikey').value = 'draft-secret-must-be-cleared';
                  document.getElementById('auth-dialog').close();
                  await new Promise(r => setTimeout(r, 110));

                  done({
                    dotUnlocked: document.getElementById('auth-status-dot').classList.contains('unlocked'),
                    restoredModel: document.getElementById('select-stt-model').value,
                    secretCleared: document.getElementById('input-new-apikey').value === '',
                  });
                })();
                """
            )
            assert cancel_restore_check == {
                "dotUnlocked": True,
                "restoredModel": "microsoft/mai-transcribe-2.5",
                "secretCleared": True,
            }, f"Cancelling + Add Key failed to restore provider/model or clear draft secret: {cancel_restore_check!r}"

            # Change password to 'vault-pass-2'
            client.execute_js(
                "document.getElementById('btn-open-auth').click();"
                "document.getElementById('btn-status-goto-reset').click();"
                "document.getElementById('input-reset-current-password').value = 'vault-pass-1';"
                "document.getElementById('input-reset-new-password').value = 'vault-pass-2';"
                "document.getElementById('form-reset-password').requestSubmit();"
            )
            wait_until(
                lambda: client.execute_js(
                    "return !document.getElementById('auth-status-panel').classList.contains('hidden')"
                    " && document.querySelectorAll('#auth-unlocked-keys-list .auth-key-row').length === 2;"
                ),
                timeout_sec=10.0,
                label="Password changed to vault-pass-2 and both keys remain unlocked",
            )

            # Lock and verify 'vault-pass-2' unlocks BOTH stored keys
            client.execute_js("document.getElementById('btn-lock-key').click();")
            wait_until(
                lambda: client.execute_js(
                    "return !document.getElementById('form-unlock-key').classList.contains('hidden');"
                ),
                label="Switched to unlock view after locking",
            )
            client.execute_js(
                "document.getElementById('input-unlock-password').value = 'vault-pass-2';"
                "document.getElementById('form-unlock-key').requestSubmit();"
            )
            wait_until(
                lambda: client.execute_js(
                    "return !document.getElementById('auth-dialog').open"
                    " && document.getElementById('auth-status-dot').classList.contains('unlocked');"
                ),
                timeout_sec=10.0,
                label="Unlocked both keys with updated password vault-pass-2",
            )

            # 6) Delete stored encrypted keys on disk (secrets.enc) via Options (#appearance-dialog):
            # First remove ONLY ElevenLabs via its per-key × button in Options (keeping OpenRouter stored & unlocked!),
            # then test Cancel on Delete Stored Keys (keeps secrets.enc), then Confirm Delete (removes secrets.enc & locks header)!
            assert secrets_file.is_file(), "secrets.enc must exist on disk before Options deletion test"
            client.execute_js(
                "document.getElementById('btn-open-appearance').click();"
                "document.querySelector('[data-remove-stored-provider=\"elevenlabs\"]').click();"
                "document.getElementById('btn-confirm-delete-keys').click();"
            )
            wait_until(
                lambda: secrets_file.is_file() and client.execute_js(
                    "return document.querySelectorAll('#options-keys-badges [data-remove-stored-provider]').length === 1"
                    " && document.getElementById('auth-status-dot').classList.contains('unlocked');"
                ),
                timeout_sec=10.0,
                label="Removed single ElevenLabs key from secrets.enc in Options while preserving OpenRouter",
            )

            client.execute_js(
                "document.getElementById('btn-delete-key').click();"
                "document.getElementById('btn-cancel-delete-keys').click();"
            )
            assert secrets_file.is_file(), "Cancelling Delete Stored Keys in Options must keep secrets.enc intact"

            client.execute_js(
                "document.getElementById('btn-delete-key').click();"
                "document.getElementById('btn-confirm-delete-keys').click();"
            )
            wait_until(
                lambda: (not secrets_file.exists()) and client.execute_js(
                    "return document.getElementById('btn-delete-key').disabled === true"
                    " && document.getElementById('auth-status-dot').classList.contains('locked');"
                ),
                timeout_sec=10.0,
                label="Stored keys (secrets.enc) permanently deleted from Options",
            )
            client.execute_js("document.getElementById('appearance-dialog').close();")

            # J. Verify 2-Section Summary Lecture: Section 1 -> Section 2 single-block auto-save,
            # non-zero Section 2 single-click keypoint seek (65.0s), drag-selection seek suppression,
            # and immediate Export preview flushing after auto-save!
            audio_long_wav = tmp_dir / "lezione_due_sezioni.wav"
            subprocess.run(
                [
                    "ffmpeg", "-y", "-v", "error",
                    "-f", "lavfi", "-i", "sine=frequency=330:duration=130.0",
                    "-ac", "1", "-ar", "16000", str(audio_long_wav),
                ],
                check=True,
            )
            MockOpenRouterHandler.two_sections_mode = True
            client.execute_async_js(
                """
                const [mockUrl, wavPath, done] = arguments;
                (async () => {
                  document.getElementById('btn-open-auth').click();
                  const sel = document.getElementById('select-auth-provider');
                  sel.value = 'openrouter';
                  sel.dispatchEvent(new Event('change'));
                  await new Promise(r => setTimeout(r, 60));
                  document.getElementById('input-stt-base-url').value = mockUrl;
                  document.getElementById('input-llm-base-url').value = mockUrl;
                  const chk = document.getElementById('chk-session-only-key');
                  chk.checked = true;
                  chk.dispatchEvent(new Event('change'));
                  document.getElementById('input-new-apikey').value = 'sk-or-v1-two-sections-test';
                  document.getElementById('form-save-key').requestSubmit();
                  await new Promise(r => setTimeout(r, 120));

                  document.getElementById('btn-new-lecture-tab').click();
                  document.querySelector('[data-source-type="audio"]').click();
                  document.getElementById('input-local-path').value = wavPath;
                  document.getElementById('input-project-title').value = 'Termodinamica — Due Sezioni';
                  document.getElementById('select-min-section-sec').value = '60';
                  document.getElementById('chk-clean-transcript').checked = true;
                  document.getElementById('chk-summarize-sections').checked = true;
                  document.getElementById('new-lecture-form').requestSubmit();
                  done(true);
                })().catch(e => done(String(e)));
                """,
                [mock_base_url, str(audio_long_wav)],
            )
            wait_until(
                lambda: client.execute_js(
                    "const aud = document.getElementById('lecture-audio');"
                    "return !document.getElementById('view-workspace').classList.contains('hidden')"
                    " && document.querySelectorAll('.section-card').length === 2"
                    " && aud && aud.readyState >= 1;"
                ),
                timeout_sec=15.0,
                label="2-section audio workspace ready with loaded <audio> metadata",
            )

            two_sec_check = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const aud = document.getElementById('lecture-audio');
                  aud.pause();
                  aud.currentTime = 0.0;

                  // 1) Single-click Summary Section 2's markdown body (NOT .ts-pill) -> moves player to 65.0s!
                  const cards = document.querySelectorAll('.section-card');
                  cards[1].querySelector('.markdown-body').click();
                  const timeAfterSec2Click = aud.currentTime;
                  const sec2Active = cards[1].classList.contains('is-active');

                  // 2) Drag-select text inside Summary Section 1 -> MUST NOT jump player back from 65.0s!
                  const sec1Title = cards[0].querySelector('.section-card-title');
                  cards[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
                  const range = document.createRange();
                  range.selectNodeContents(sec1Title);
                  const sel = window.getSelection();
                  sel.removeAllRanges();
                  sel.addRange(range);
                  cards[0].dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 95, clientY: 10 }));
                  sec1Title.click();
                  const timeAfterDragSelect = aud.currentTime;
                  sel.removeAllRanges();

                  // 3) Normal single-click on Summary Section 1's title -> moves player back to 0.0s!
                  sec1Title.click();
                  const timeAfterSec1Click = aud.currentTime;
                  const sec1Active = cards[0].classList.contains('is-active');

                  // 4) Section 1 -> Section 2 single-block editing: edit Section 1, then open Section 2 WITHOUT clicking Save!
                  cards[0].querySelector('[data-edit-sec]').click();
                  document.querySelector('.section-card input[type="text"]').value = 'Sezione 1 Autosalvata';
                  document.querySelector('.section-card textarea').value = '- **Nota 1** salvata passando a Sezione 2';
                  document.querySelectorAll('.section-card')[1].querySelector('[data-edit-sec]').click();
                  const editorsAfterSec1ToSec2 = document.querySelectorAll('.inline-editor-box').length;
                  const sec1TitleDom = document.querySelectorAll('.section-card')[0].querySelector('.section-card-title')?.textContent.trim() || '';

                  // 5) Edit Section 2, switch immediately to Sentence 1 (auto-saving Section 2), AND immediately click Export Summary!
                  document.querySelector('.section-card input[type="text"]').value = 'Sezione 2 Autosalvata';
                  document.querySelector('.section-card textarea').value = '- **Carnot** `eta_max` esportato subito';
                  document.querySelectorAll('[data-edit-sentence]')[0].click();
                  const editorsAfterSec2ToSent1 = document.querySelectorAll('.inline-editor-box').length;
                  document.getElementById('btn-export-summary').click();
                  await new Promise(r => setTimeout(r, 150));
                  const exportPreview = document.getElementById('export-preview-box')?.textContent || '';
                  document.getElementById('export-dialog').close();
                  document.querySelector('[data-cancel-sentence]').click();

                  done({
                    sec2SeekOk: Math.abs(timeAfterSec2Click - 65.0) < 0.05,
                    sec2Active,
                    dragSelectPreservedTime: Math.abs(timeAfterDragSelect - 65.0) < 0.05,
                    sec1SeekOk: Math.abs(timeAfterSec1Click - 0.0) < 0.05,
                    sec1Active,
                    editorsAfterSec1ToSec2,
                    sec1TitleOk: sec1TitleDom.includes('Sezione 1 Autosalvata'),
                    editorsAfterSec2ToSent1,
                    exportHasBothAutoSavedSections:
                      exportPreview.includes('Sezione 1 Autosalvata') &&
                      exportPreview.includes('Nota 1') &&
                      exportPreview.includes('Sezione 2 Autosalvata') &&
                      exportPreview.includes('eta_max'),
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert two_sec_check == {
                "sec2SeekOk": True,
                "sec2Active": True,
                "dragSelectPreservedTime": True,
                "sec1SeekOk": True,
                "sec1Active": True,
                "editorsAfterSec1ToSec2": 1,
                "sec1TitleOk": True,
                "editorsAfterSec2ToSent1": 1,
                "exportHasBothAutoSavedSections": True,
            }, f"2-section seek / Section 1->2 auto-save / drag-select / export flush failed: {two_sec_check!r}"

            # K. Attack edge cases: IME composition Enter/Escape guard, Shift+Click selection suppression,
            # rapid Block A (Save) -> Block B -> Block A async race & HTTP 500 rollback,
            # dirty single-block auto-save on Export / Tab Switch / Clean & Summarize, and last_playback_sec reload!
            edge_cases_check = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const aud = document.getElementById('lecture-audio');
                  aud.pause();

                  // 1) IME composition safety on section title <input>: Enter/Escape while composing must NOT submit or cancel
                  document.querySelectorAll('.section-card')[0].querySelector('[data-edit-sec]').click();
                  const titleInp = document.querySelector('.section-card input[type="text"]');
                  titleInp.value = 'Titolo IME Confermato';
                  titleInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true }));
                  titleInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, keyCode: 229 }));
                  titleInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true }));
                  const imeKeptEditorOpen = document.querySelectorAll('.inline-editor-box').length === 1;
                  titleInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, keyCode: 13 }));
                  await new Promise(r => setTimeout(r, 100));
                  const imeNormalEnterSaved =
                    document.querySelectorAll('.inline-editor-box').length === 0 &&
                    (document.querySelectorAll('.section-card')[0].querySelector('.section-card-title')?.textContent || '').includes('Titolo IME Confermato');

                  // 2) Shift+Click text selection extension must NOT seek, while explicit .ts-pill click MUST seek even with selection
                  aud.currentTime = 65.0;
                  const card0 = document.querySelectorAll('.section-card')[0];
                  const sec0Title = card0.querySelector('.section-card-title');
                  const rng = document.createRange();
                  rng.selectNodeContents(sec0Title);
                  const sel = window.getSelection();
                  sel.removeAllRanges();
                  sel.addRange(rng);
                  sec0Title.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
                  const shiftClickPreservedTime = Math.abs(aud.currentTime - 65.0) < 0.05;
                  card0.querySelector('[data-seek-sec]').click();
                  const pillClickOverrodeSelection = Math.abs(aud.currentTime - 0.0) < 0.05;
                  sel.removeAllRanges();

                  // 3) Rapid Block A (Save) -> Block B -> Block A async race + HTTP 500 failure rollback
                  const origFetch = window.fetch.bind(window);
                  let delayNextPut = true;
                  let failSecondPut = false;
                  window.fetch = async (url, opts) => {
                    const isSentencePut = String(url).includes('/sentences/') && opts && opts.method === 'PUT';
                    if (isSentencePut && delayNextPut) {
                      delayNextPut = false;
                      failSecondPut = true;
                      await new Promise(r => setTimeout(r, 180));
                      return origFetch(url, opts);
                    }
                    if (isSentencePut && failSecondPut) {
                      failSecondPut = false;
                      await new Promise(r => setTimeout(r, 60));
                      return new Response(JSON.stringify({ detail: 'Simulated 500 write error' }), {
                        status: 500,
                        headers: { 'Content-Type': 'application/json' },
                      });
                    }
                    return origFetch(url, opts);
                  };

                  let racePreservedNewDraft = false;
                  let rollbackRestoredConfirmed = false;
                  try {
                    document.querySelectorAll('[data-edit-sentence]')[0].click();
                    document.querySelector('.sentence-item textarea').value = 'Bozza 1 Confermata Server';
                    document.querySelector('[data-save-sentence]').click();
                    // While Save PUT (180ms) is in-flight, switch S1 -> S2 -> S1 and type 'Bozza 2 Attiva'
                    await new Promise(r => setTimeout(r, 30));
                    document.querySelectorAll('[data-edit-sentence]')[0].click(); // opens S2 (only non-editing sentence button)
                    document.querySelectorAll('[data-edit-sentence]')[0].click(); // re-opens S1
                    const reopenedTa = document.querySelector('.sentence-item textarea');
                    reopenedTa.value = 'Bozza 2 Che Fallira 500';
                    await new Promise(r => setTimeout(r, 210));
                    const activeTaAfterFirstPut = document.querySelector('.sentence-item textarea');
                    racePreservedNewDraft =
                      document.querySelectorAll('.inline-editor-box').length === 1 &&
                      Boolean(activeTaAfterFirstPut) &&
                      activeTaAfterFirstPut.value === 'Bozza 2 Che Fallira 500';

                    // Now switch S1 -> S2: triggers auto-save of 'Bozza 2 Che Fallira 500' which hits HTTP 500 and MUST roll back to 'Bozza 1 Confermata Server'
                    document.querySelectorAll('[data-edit-sentence]')[0].click();
                    await new Promise(r => setTimeout(r, 140));
                    const s1RolledBackText = document.querySelectorAll('.sentence-item')[0].querySelector('.sentence-text')?.textContent.trim() || '';
                    const s2StillEditing = document.querySelectorAll('.inline-editor-box').length === 1;
                    rollbackRestoredConfirmed = s1RolledBackText === 'Bozza 1 Confermata Server' && s2StillEditing;
                    document.querySelector('[data-cancel-sentence]').click();
                  } finally {
                    window.fetch = origFetch;
                  }

                  // 4) Single-open-block auto-save on Same-Tab Click (preserves open editor), Tab Switch, Direct Export, and Clean & Summarize
                  const tabs = document.querySelectorAll('.project-tab');
                  const activeTabIdx = Array.from(tabs).findIndex(el => el.classList.contains('active'));
                  const otherTabIdx = activeTabIdx === 0 ? 1 : 0;

                  document.querySelectorAll('[data-edit-sentence]')[0].click();
                  document.querySelector('.sentence-item textarea').value = 'Frase salvata cambiando scheda';
                  // Clicking the already-active tab pill must NOT discard the open editor
                  tabs[activeTabIdx].click();
                  await new Promise(r => setTimeout(r, 60));
                  const sameTabClickKeptEditor =
                    document.querySelectorAll('.inline-editor-box').length === 1 &&
                    document.querySelector('.sentence-item textarea')?.value === 'Frase salvata cambiando scheda';

                  // Switching to another tab MUST close & auto-save the dirty draft
                  aud.currentTime = 48.5;
                  document.querySelectorAll('.project-tab')[otherTabIdx].click();
                  await new Promise(r => setTimeout(r, 120));
                  document.querySelectorAll('.project-tab')[activeTabIdx].click();
                  await new Promise(r => setTimeout(r, 120));
                  const tabSwitchSavedSentence =
                    (document.querySelectorAll('.sentence-item')[0].querySelector('.sentence-text')?.textContent.trim() || '') ===
                    'Frase salvata cambiando scheda';

                  // Direct Export while dirty section editor is open (without clicking Save or opening 2nd block)
                  document.querySelectorAll('.section-card')[0].querySelector('[data-edit-sec]').click();
                  document.querySelector('.section-card input[type="text"]').value = 'Titolo Diretto In Export';
                  document.querySelector('.section-card textarea').value = '- **Esportato direttamente** senza premere Salva';
                  document.getElementById('btn-export-summary').click();
                  await new Promise(r => setTimeout(r, 150));
                  const directExportText = document.getElementById('export-preview-box')?.textContent || '';
                  document.getElementById('export-dialog').close();
                  const directExportAutoSaved =
                    directExportText.includes('Titolo Diretto In Export') &&
                    directExportText.includes('Esportato direttamente') &&
                    document.querySelectorAll('.inline-editor-box').length === 0;

                  // Trigger Clean & Summarize while a section editor is open: must close editor & not leave zombie editingSectionId
                  document.querySelectorAll('.section-card')[0].querySelector('[data-edit-sec]').click();
                  document.getElementById('btn-rerun-summarize').click();
                  for (let i = 0; i < 40; i++) {
                    if (!document.getElementById('btn-rerun-summarize').disabled) break;
                    await new Promise(r => setTimeout(r, 80));
                  }
                  const noEditorAfterSummarize = document.querySelectorAll('.inline-editor-box').length === 0;

                  // Persist 48.5s playback position to SQLite via tab switch, then switch back before reload test
                  aud.currentTime = 48.5;
                  document.querySelectorAll('.project-tab')[otherTabIdx].click();
                  await new Promise(r => setTimeout(r, 100));
                  document.querySelectorAll('.project-tab')[activeTabIdx].click();
                  await new Promise(r => setTimeout(r, 100));

                  done({
                    imeKeptEditorOpen,
                    imeNormalEnterSaved,
                    shiftClickPreservedTime,
                    pillClickOverrodeSelection,
                    racePreservedNewDraft,
                    rollbackRestoredConfirmed,
                    sameTabClickKeptEditor,
                    tabSwitchSavedSentence,
                    directExportAutoSaved,
                    noEditorAfterSummarize,
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert edge_cases_check == {
                "imeKeptEditorOpen": True,
                "imeNormalEnterSaved": True,
                "shiftClickPreservedTime": True,
                "pillClickOverrodeSelection": True,
                "racePreservedNewDraft": True,
                "rollbackRestoredConfirmed": True,
                "sameTabClickKeptEditor": True,
                "tabSwitchSavedSentence": True,
                "directExportAutoSaved": True,
                "noEditorAfterSummarize": True,
            }, f"Edge cases check (IME, Shift+Click, async race/rollback, tab/export/summarize auto-save) failed: {edge_cases_check!r}"

            # Verify last_playback_sec (48.5s) is restored on fresh page load (not clobbered to 0 by pre-loadedmetadata syncPlaybackHighlights)!
            client.command("WebDriver:Navigate", {"url": f"http://127.0.0.1:{app_port}/"})
            restored_pos_ok = wait_until(
                lambda: client.execute_js(
                    "window.__e2eErrors = window.__e2eErrors || [];"
                    "const tabs = document.querySelectorAll('.project-tab');"
                    "if (tabs.length < 3) return false;"
                    "if (!tabs[2].classList.contains('active')) { tabs[2].click(); return false; }"
                    "const aud = document.getElementById('lecture-audio');"
                    "return aud && aud.readyState >= 1 && Math.abs(aud.currentTime - 48.5) < 0.35;"
                ),
                timeout_sec=10.0,
                label="last_playback_sec (48.5s) restored after page reload",
            )
            assert restored_pos_ok is True

            # L. Verify Resizable & Snap-Collapsible 3-Column Workspace, Default-Hidden Summary when No Summary,
            # "Create new block" with Constrained Integer-Seconds Slider (45s & 1:01 -> 46..60), and "Merge with below"!
            client.command("WebDriver:SetWindowRect", {"width": 1480, "height": 930})
            MockOpenRouterHandler.custom_segments_45_61_mode = True
            client.execute_async_js(
                """
                const [mockUrl, wavPath, done] = arguments;
                (async () => {
                  // Re-enter session key after page reload
                  const authDlg = document.getElementById('auth-dialog');
                  if (!authDlg.open) document.getElementById('btn-open-auth').click();
                  const sel = document.getElementById('select-auth-provider');
                  sel.value = 'openrouter';
                  sel.dispatchEvent(new Event('change'));
                  await new Promise(r => setTimeout(r, 60));
                  document.getElementById('input-stt-base-url').value = mockUrl;
                  document.getElementById('input-llm-base-url').value = mockUrl;
                  const chk = document.getElementById('chk-session-only-key');
                  chk.checked = true;
                  chk.dispatchEvent(new Event('change'));
                  document.getElementById('input-new-apikey').value = 'sk-or-v1-columns-and-blocks-test';
                  document.getElementById('form-save-key').requestSubmit();
                  await new Promise(r => setTimeout(r, 120));

                  // Create a new lecture WITHOUT summary (chk-summarize-sections = false)
                  document.getElementById('btn-new-lecture-tab').click();
                  document.querySelector('[data-source-type="audio"]').click();
                  document.getElementById('input-local-path').value = wavPath;
                  document.getElementById('input-project-title').value = 'Lezione Senza Riassunto 45-61';
                  document.getElementById('chk-clean-transcript').checked = false;
                  document.getElementById('chk-summarize-sections').checked = false;
                  document.getElementById('new-lecture-form').requestSubmit();
                  done(true);
                })().catch(e => done(String(e)));
                """,
                [mock_base_url, str(audio_long_wav)],
            )
            wait_until(
                lambda: client.execute_js(
                    "return !document.getElementById('view-workspace').classList.contains('hidden')"
                    " && document.getElementById('workspace-project-title')?.textContent === 'Lezione Senza Riassunto 45-61'"
                    " && document.querySelectorAll('.sentence-item').length === 3;"
                ),
                timeout_sec=15.0,
                label="No-summary 45s-61s workspace tab ready with 3 blocks",
            )

            # L1. Verify top columns bar is gone, Summary rightmost column is collapsed to a vertical handle bar by default
            # when there is no summary, while tabs WITH a summary show all 3 columns!
            default_no_summary_cols = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const noTopColumnsBar = document.getElementById('workspace-columns-bar') === null;
                  const playerEl = document.getElementById('workspace-col-player');
                  const transEl = document.getElementById('workspace-col-transcript');
                  const sumEl = document.getElementById('workspace-col-summary');
                  const barPlayer = document.getElementById('workspace-collapsed-player');
                  const barTrans = document.getElementById('workspace-collapsed-transcript');
                  const barSum = document.getElementById('workspace-collapsed-summary');
                  const r1 = document.getElementById('workspace-resizer-1');
                  const r2 = document.getElementById('workspace-resizer-2');

                  const barSumRect = barSum.getBoundingClientRect();
                  const noSumHiddenByDefault =
                    noTopColumnsBar &&
                    sumEl.classList.contains('hidden') &&
                    sumEl.getBoundingClientRect().width === 0 &&
                    !barSum.classList.contains('hidden') &&
                    barSumRect.width >= 20 &&
                    barSumRect.height > 200 &&
                    Boolean(barSum.querySelector('.collapsed-column-handle')) &&
                    barPlayer.classList.contains('hidden') &&
                    barTrans.classList.contains('hidden') &&
                    !playerEl.classList.contains('hidden') &&
                    !transEl.classList.contains('hidden') &&
                    !r1.classList.contains('hidden') &&
                    r2.classList.contains('hidden');

                  // Switch to Tab 3 (which HAS 2 summary sections) -> Summary column MUST be visible and collapsed bar hidden!
                  const tabs = document.querySelectorAll('.project-tab');
                  tabs[2].click();
                  await new Promise(r => setTimeout(r, 120));
                  const tabWithSumShowsAll3 =
                    !playerEl.classList.contains('hidden') &&
                    !transEl.classList.contains('hidden') &&
                    !sumEl.classList.contains('hidden') &&
                    sumEl.getBoundingClientRect().width > 200 &&
                    barSum.classList.contains('hidden') &&
                    !r1.classList.contains('hidden') &&
                    !r2.classList.contains('hidden');

                  // Switch back to Tab 4 (no summary) -> Summary column is STILL collapsed to its vertical handle bar!
                  tabs[3].click();
                  await new Promise(r => setTimeout(r, 120));
                  const backToNoSumStillHidden =
                    sumEl.classList.contains('hidden') &&
                    !barSum.classList.contains('hidden');

                  done({ noSumHiddenByDefault, tabWithSumShowsAll3, backToNoSumStillHidden });
                })();
                """
            )
            assert default_no_summary_cols == {
                "noSumHiddenByDefault": True,
                "tabWithSumShowsAll3": True,
                "backToNoSumStillHidden": True,
            }, f"Default hidden summary column & vertical handle bar check failed: {default_no_summary_cols!r}"

            # L2. Verify 3-column pointer drag resizing, snap-to-close leaving a vertical handle bar,
            # pull-to-expand by dragging the vertical handle bar (including mid-drag push-back snap-close!) on
            # Summary (right), Player (left), and Transcript (center), plus all-closed reopen!
            resize_and_snap_check = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const tabs = document.querySelectorAll('.project-tab');
                  tabs[2].click(); // 3-column tab with 2 summary sections
                  await new Promise(r => setTimeout(r, 120));

                  const playerEl = document.getElementById('workspace-col-player');
                  const transEl = document.getElementById('workspace-col-transcript');
                  const sumEl = document.getElementById('workspace-col-summary');
                  const barPlayer = document.getElementById('workspace-collapsed-player');
                  const barTrans = document.getElementById('workspace-collapsed-transcript');
                  const barSum = document.getElementById('workspace-collapsed-summary');
                  const r1 = document.getElementById('workspace-resizer-1');
                  const r2 = document.getElementById('workspace-resizer-2');

                  const w0Player = playerEl.getBoundingClientRect().width;
                  const w0Trans = transEl.getBoundingClientRect().width;
                  const w0Sum = sumEl.getBoundingClientRect().width;

                  // 1) Drag Resizer 1 right by +110px: Player grows, Transcript shrinks, Summary stays steady
                  const r1X = r1.getBoundingClientRect().left + 6;
                  r1.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: r1X }));
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r1X + 110 }));
                  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r1X + 110 }));

                  const w1Player = playerEl.getBoundingClientRect().width;
                  const w1Trans = transEl.getBoundingClientRect().width;
                  const w1Sum = sumEl.getBoundingClientRect().width;
                  const r1ResizeOk =
                    Math.abs((w1Player - w0Player) - 110) < 6 &&
                    Math.abs((w0Trans - w1Trans) - 110) < 6 &&
                    Math.abs(w1Sum - w0Sum) < 4;

                  // 2) Drag Resizer 2 far right to snap Summary closed completely -> vertical handle bar #workspace-collapsed-summary appears!
                  const r2X = r2.getBoundingClientRect().left + 6;
                  const curSumW = sumEl.getBoundingClientRect().width;
                  r2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: r2X }));
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r2X + curSumW - 60 }));
                  const sumSnappedClosedMidDrag =
                    sumEl.classList.contains('hidden') &&
                    !barSum.classList.contains('hidden') &&
                    barSum.getBoundingClientRect().width >= 20;
                  // Drag back left mid-gesture -> Summary snaps back open!
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r2X + curSumW - 180 }));
                  const sumReopenedMidDrag =
                    !sumEl.classList.contains('hidden') &&
                    barSum.classList.contains('hidden') &&
                    sumEl.getBoundingClientRect().width >= 195;
                  // Drag right again to 50px and release -> stays closed with vertical handle bar visible on right edge!
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r2X + curSumW - 50 }));
                  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r2X + curSumW - 50 }));
                  const sumStayedClosedWithBar =
                    sumEl.classList.contains('hidden') &&
                    !barSum.classList.contains('hidden') &&
                    barSum.getBoundingClientRect().height > 250;

                  // 3) Pull #workspace-collapsed-summary handle LEFT by 360px -> expands live, push back to 15px -> snaps closed, pull left 360px & release -> stays expanded at ~360px!
                  const playerWBeforeSumPull = playerEl.getBoundingClientRect().width;
                  const barSumX = barSum.getBoundingClientRect().left + 10;
                  barSum.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: barSumX }));
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barSumX - 360 }));
                  const sumPulledOpenMidDrag = !sumEl.classList.contains('hidden') && Math.abs(sumEl.getBoundingClientRect().width - 360) < 16;
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barSumX - 15 }));
                  const sumPushedBackClosedMidDrag = sumEl.classList.contains('hidden') && !barSum.classList.contains('hidden');
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barSumX - 360 }));
                  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: barSumX - 360 }));
                  const sumPulledOpenFinalOk =
                    !sumEl.classList.contains('hidden') &&
                    barSum.classList.contains('hidden') &&
                    Math.abs(sumEl.getBoundingClientRect().width - 360) < 16 &&
                    Math.abs(playerEl.getBoundingClientRect().width - playerWBeforeSumPull) < 12;

                  // 4) Drag Resizer 1 far left to snap Player closed -> #workspace-collapsed-player appears on left edge, then pull it RIGHT by 420px to expand Player!
                  const r1X2 = r1.getBoundingClientRect().left + 6;
                  const curPlayerW = playerEl.getBoundingClientRect().width;
                  r1.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: r1X2 }));
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r1X2 - curPlayerW + 50 }));
                  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r1X2 - curPlayerW + 50 }));
                  const playerSnappedClosedWithBar =
                    playerEl.classList.contains('hidden') &&
                    !barPlayer.classList.contains('hidden') &&
                    barPlayer.getBoundingClientRect().width >= 20;

                  const barPlayerX = barPlayer.getBoundingClientRect().left + 10;
                  barPlayer.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: barPlayerX }));
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barPlayerX + 420 }));
                  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: barPlayerX + 420 }));
                  const playerPulledOpenOk =
                    !playerEl.classList.contains('hidden') &&
                    barPlayer.classList.contains('hidden') &&
                    Math.abs(playerEl.getBoundingClientRect().width - 420) < 18;

                  // 5) Close Center (Transcript) via its ✕ button -> #workspace-collapsed-transcript appears between Player & Summary:
                  // test rapid cross-zero drag (-260 -> +30 -> +270), push-back to +15px & release staying closed with exact neighbor widths, then pull RIGHT by 310px to expand!
                  document.querySelector('[data-close-column="transcript"]').click();
                  const pBeforeCross = Math.round(playerEl.getBoundingClientRect().width);
                  const sBeforeCross = Math.round(sumEl.getBoundingClientRect().width);
                  const centerClosedWithBar =
                    transEl.classList.contains('hidden') &&
                    !barTrans.classList.contains('hidden') &&
                    barTrans.getAttribute('data-expand-dir') === 'both' &&
                    r1.classList.contains('hidden') &&
                    r2.classList.contains('hidden');
                  const barTransX0 = barTrans.getBoundingClientRect().left + 10;
                  barTrans.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: barTransX0 }));
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barTransX0 - 260 }));
                  const crossOpenedLeft = !transEl.classList.contains('hidden');
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barTransX0 + 30 }));
                  const crossJump30Closed = transEl.classList.contains('hidden');
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barTransX0 + 270 }));
                  const crossOpenedRight = !transEl.classList.contains('hidden');
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barTransX0 + 15 }));
                  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: barTransX0 + 15 }));
                  barTrans.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: barTransX0 + 15 }));
                  const centerPushBackStayedClosed =
                    crossOpenedLeft &&
                    crossJump30Closed &&
                    crossOpenedRight &&
                    transEl.classList.contains('hidden') &&
                    Math.abs(Math.round(playerEl.getBoundingClientRect().width) - pBeforeCross) <= 2 &&
                    Math.abs(Math.round(sumEl.getBoundingClientRect().width) - sBeforeCross) <= 2;

                  const barTransX = barTrans.getBoundingClientRect().left + 10;
                  barTrans.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: barTransX }));
                  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: barTransX + 310 }));
                  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: barTransX + 310 }));
                  const centerPulledOpenOk =
                    !transEl.classList.contains('hidden') &&
                    barTrans.classList.contains('hidden') &&
                    Math.abs(transEl.getBoundingClientRect().width - 310) < 18;

                  // 6) Close all 3 columns via their ✕ buttons -> all 3 vertical handle bars remain visible alongside #workspace-all-closed-state, and clicking/pulling reopens all 3!
                  document.querySelector('[data-close-column="player"]').click();
                  document.querySelector('[data-close-column="transcript"]').click();
                  document.querySelector('[data-close-column="summary"]').click();
                  const allClosedBannerAndBarsVisible =
                    !document.getElementById('workspace-all-closed-state').classList.contains('hidden') &&
                    !barPlayer.classList.contains('hidden') &&
                    !barTrans.classList.contains('hidden') &&
                    !barSum.classList.contains('hidden');
                  barPlayer.click();
                  barTrans.click();
                  barSum.click();
                  r1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                  r2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                  const reopenedAll3 =
                    !playerEl.classList.contains('hidden') &&
                    !transEl.classList.contains('hidden') &&
                    !sumEl.classList.contains('hidden');

                  // Switch back to Tab 4 (45s & 1:01s lecture) for block editor tests
                  tabs[3].click();
                  await new Promise(r => setTimeout(r, 120));

                  done({
                    r1ResizeOk,
                    sumSnappedClosedMidDrag,
                    sumReopenedMidDrag,
                    sumStayedClosedWithBar,
                    sumPulledOpenMidDrag,
                    sumPushedBackClosedMidDrag,
                    sumPulledOpenFinalOk,
                    playerSnappedClosedWithBar,
                    playerPulledOpenOk,
                    centerClosedWithBar,
                    centerPushBackStayedClosed,
                    centerPulledOpenOk,
                    allClosedBannerAndBarsVisible,
                    reopenedAll3,
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert resize_and_snap_check == {
                "r1ResizeOk": True,
                "sumSnappedClosedMidDrag": True,
                "sumReopenedMidDrag": True,
                "sumStayedClosedWithBar": True,
                "sumPulledOpenMidDrag": True,
                "sumPushedBackClosedMidDrag": True,
                "sumPulledOpenFinalOk": True,
                "playerSnappedClosedWithBar": True,
                "playerPulledOpenOk": True,
                "centerClosedWithBar": True,
                "centerPushBackStayedClosed": True,
                "centerPulledOpenOk": True,
                "allClosedBannerAndBarsVisible": True,
                "reopenedAll3": True,
            }, f"3-column resize, snap-to-close & vertical handle bar pull-to-expand verification failed: {resize_and_snap_check!r}"

            # L3. Verify "Create new block" (45s & 1:01s -> slider constrained to 46..60 integer seconds) & "Merge with below",
            # plus automatic opening of hidden Summary column when summary is generated!
            block_create_and_merge_check = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const initialItems = document.querySelectorAll('.sentence-item');
                  // Block 0 = 45s (00:45), Block 1 = 61s (01:01), Block 2 = 62s (01:02)
                  const b1CreateDisabled = initialItems[1].querySelector('[data-create-sentence]').disabled;
                  const b2NoMergeBelow = initialItems[2].querySelector('[data-merge-sentence]') === null;

                  // 1) Click "+ Create new block" on Block 0 (45s, followed by 1:01 = 61s) ->
                  // new empty block appears below with slider constrained strictly to [46, 60] step=1!
                  initialItems[0].querySelector('[data-create-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const afterCreateCancelItems = document.querySelectorAll('.sentence-item');
                  const countDuringCreate1 = afterCreateCancelItems.length;
                  const slider1 = afterCreateCancelItems[1].querySelector('input[type="range"].block-time-slider');
                  const ta1 = afterCreateCancelItems[1].querySelector('textarea');
                  const slider1Attrs = slider1
                    ? { min: slider1.min, max: slider1.max, step: slider1.step, emptyText: ta1.value === '' }
                    : null;

                  // Click Cancel on uncommitted newly created block -> removes it cleanly (back to 3 blocks)
                  afterCreateCancelItems[1].querySelector('[data-cancel-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const countAfterCancelNew = document.querySelectorAll('.sentence-item').length;

                  // 2) Create new block below Block 0 (45s) again, set slider to 48s (00:48), and Save WHILE EMPTY!
                  document.querySelectorAll('.sentence-item')[0].querySelector('[data-create-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const createdRow = document.querySelectorAll('.sentence-item')[1];
                  const slider2 = createdRow.querySelector('input[type="range"].block-time-slider');
                  slider2.value = '48';
                  slider2.dispatchEvent(new Event('input', { bubbles: true }));
                  const livePillAt48 = createdRow.querySelector('[data-seek-sec]')?.textContent.trim();
                  createdRow.querySelector('[data-save-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));

                  const savedEmptyRow = document.querySelectorAll('.sentence-item')[1];
                  const hasEmptyPlaceholder = Boolean(savedEmptyRow.querySelector('.sentence-empty-placeholder'));
                  const savedEmptyPill = savedEmptyRow.querySelector('[data-seek-sec]')?.textContent.trim();

                  // 3) Re-open that block via ✎ Edit, move slider to upper bound 60 (01:00), type Markdown text, and Save!
                  savedEmptyRow.querySelector('[data-edit-sentence]').click();
                  const reopenedRow = document.querySelectorAll('.sentence-item')[1];
                  const slider3 = reopenedRow.querySelector('input[type="range"].block-time-slider');
                  const reopenedBounds = { min: slider3.min, max: slider3.max, step: slider3.step };
                  slider3.value = '60';
                  slider3.dispatchEvent(new Event('input', { bubbles: true }));
                  reopenedRow.querySelector('textarea').value = 'Inserito a **un minuto** esatto.';
                  reopenedRow.querySelector('[data-save-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));

                  const rowAt60 = document.querySelectorAll('.sentence-item')[1];
                  const pillAt60 = rowAt60.querySelector('[data-seek-sec]')?.textContent.trim();
                  const htmlAt60 = rowAt60.querySelector('.sentence-text')?.innerHTML || '';

                  // 4) Create new block below the LAST block (62s, duration 130s) -> bounds [63, 130]
                  const itemsBeforeTail = document.querySelectorAll('.sentence-item');
                  itemsBeforeTail[itemsBeforeTail.length - 1].querySelector('[data-create-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const tailRow = document.querySelectorAll('.sentence-item')[4];
                  const tailSlider = tailRow.querySelector('input[type="range"].block-time-slider');
                  const tailBounds = { min: tailSlider.min, max: tailSlider.max, step: tailSlider.step };
                  tailSlider.value = '95';
                  tailSlider.dispatchEvent(new Event('input', { bubbles: true }));
                  tailRow.querySelector('textarea').value = ' Osservazione conclusiva.';
                  tailRow.querySelector('[data-save-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));

                  // 5) "Merge with below": merge Block 0 (45s) with Block 1 (60s) below it!
                  document.querySelectorAll('.sentence-item')[0].querySelector('[data-merge-sentence]').click();
                  await new Promise(r => setTimeout(r, 140));
                  const afterMerge1 = document.querySelectorAll('.sentence-item');
                  const merged0Pill = afterMerge1[0].querySelector('[data-seek-sec]')?.textContent.trim();
                  const merged0Html = afterMerge1[0].querySelector('.sentence-text')?.innerHTML || '';

                  // 6) "Merge with below" FROM INSIDE open editor with unsaved draft modification!
                  afterMerge1[1].querySelector('[data-edit-sentence]').click();
                  const editingMid = document.querySelectorAll('.sentence-item')[1];
                  editingMid.querySelector('textarea').value = 'Bozza modificata prima di unire.';
                  editingMid.querySelector('[data-merge-sentence]').click();
                  await new Promise(r => setTimeout(r, 140));

                  const projectsResp = await (await fetch('/api/projects?open_only=1')).json();
                  const tab4Id = projectsResp.projects[3].id;
                  const persistedTab4 = await (await fetch(`/api/projects/${tab4Id}`)).json();

                  // 7) Generate summary on this no-summary tab -> hidden Summary column MUST open automatically!
                  const sumHiddenBeforeGenerate = document.getElementById('workspace-col-summary').classList.contains('hidden');
                  document.getElementById('btn-rerun-summarize').click();
                  for (let i = 0; i < 40; i++) {
                    if (!document.getElementById('btn-rerun-summarize').disabled) break;
                    await new Promise(r => setTimeout(r, 80));
                  }
                  const sumOpenedAfterGenerate =
                    !document.getElementById('workspace-col-summary').classList.contains('hidden') &&
                    document.querySelectorAll('.section-card').length >= 1;

                  done({
                    b1CreateDisabled,
                    b2NoMergeBelow,
                    countDuringCreate1,
                    slider1Attrs,
                    countAfterCancelNew,
                    livePillAt48,
                    hasEmptyPlaceholder,
                    savedEmptyPill,
                    reopenedBounds,
                    pillAt60,
                    hasBoldAt60: htmlAt60.includes('<strong>un minuto</strong>'),
                    tailBounds,
                    merged0Pill,
                    merged0Combined:
                      merged0Html.includes('Blocco a quarantacinque secondi.') &&
                      merged0Html.includes('<strong>un minuto</strong>'),
                    finalSentenceCount: persistedTab4.sentences.length,
                    dbMergedDraftText: persistedTab4.sentences[1].text,
                    allStartsIntegers: persistedTab4.sentences.every(s => Number.isInteger(s.start_sec)),
                    sumHiddenBeforeGenerate,
                    sumOpenedAfterGenerate,
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert block_create_and_merge_check == {
                "b1CreateDisabled": True,
                "b2NoMergeBelow": True,
                "countDuringCreate1": 4,
                "slider1Attrs": {"min": "46", "max": "60", "step": "1", "emptyText": True},
                "countAfterCancelNew": 3,
                "livePillAt48": "00:48",
                "hasEmptyPlaceholder": True,
                "savedEmptyPill": "00:48",
                "reopenedBounds": {"min": "46", "max": "60", "step": "1"},
                "pillAt60": "01:00",
                "hasBoldAt60": True,
                "tailBounds": {"min": "63", "max": "130", "step": "1"},
                "merged0Pill": "00:45",
                "merged0Combined": True,
                "finalSentenceCount": 3,
                "dbMergedDraftText": "Bozza modificata prima di unire. Blocco subito dopo.",
                "allStartsIntegers": True,
                "sumHiddenBeforeGenerate": True,
                "sumOpenedAfterGenerate": True,
            }, f"Block create (45s..1:01s -> 46..60 slider) & merge-with-below failed: {block_create_and_merge_check!r}"

            # L4. Attack review edge cases in live Firefox:
            #  1) Repeated 3x snap-close + reopen on Summary MUST NOT shrink Player or leak weights across tabs!
            #  2) Summary Section block create, integer slider retiming, Cancel end_sec rollback, empty-section title auto-save, & slider-aware merge-with-below!
            #  3) Active transcript search filter + "Create new block" -> saved empty/non-matching block stays visible until search changes!
            #  4) Duration boundary guard on final block (130s in 130s lecture -> "+ Create new block" disabled) & rapid double-click merge/create serialization!
            review_edge_cases = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const tabs = document.querySelectorAll('.project-tab');
                  // Measure Tab 3 (index 2) 3-column widths before snapping on Tab 4 (index 3)
                  tabs[2].click();
                  await new Promise(r => setTimeout(r, 100));
                  document.getElementById('workspace-resizer-1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
                  const tab3PlayerWBefore = document.getElementById('workspace-col-player').getBoundingClientRect().width;

                  // Switch back to Tab 4 (index 3) and snap Summary closed + reopen via vertical collapsed bar 3 times in a row!
                  tabs[3].click();
                  await new Promise(r => setTimeout(r, 100));
                  document.getElementById('workspace-resizer-1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
                  const playerEl = document.getElementById('workspace-col-player');
                  const sumEl = document.getElementById('workspace-col-summary');
                  const barSum = document.getElementById('workspace-collapsed-summary');
                  const r2 = document.getElementById('workspace-resizer-2');
                  const wPlayerInit = playerEl.getBoundingClientRect().width;
                  for (let cycle = 0; cycle < 3; cycle++) {
                    const r2X = r2.getBoundingClientRect().left + 6;
                    const curSumW = sumEl.getBoundingClientRect().width;
                    r2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: r2X }));
                    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r2X + curSumW - 40 }));
                    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r2X + curSumW - 40 }));
                    barSum.click();
                  }
                  const wPlayerAfter3SnapReopen = playerEl.getBoundingClientRect().width;
                  const noSnapReopenDrift = Math.abs(wPlayerAfter3SnapReopen - wPlayerInit) < 5;

                  // Now leave Summary snapped closed on Tab 4 and check Tab 3 -> Tab 3 must NOT be distorted!
                  {
                    const r2X = r2.getBoundingClientRect().left + 6;
                    const curSumW = sumEl.getBoundingClientRect().width;
                    r2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: r2X }));
                    window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r2X + curSumW - 40 }));
                    window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: r2X + curSumW - 40 }));
                  }
                  tabs[2].click();
                  await new Promise(r => setTimeout(r, 100));
                  const tab3IsolatedOk =
                    !sumEl.classList.contains('hidden') &&
                    Math.abs(playerEl.getBoundingClientRect().width - tab3PlayerWBefore) < 5;

                  // 2) Summary Section block create + Cancel rollback + empty-section title auto-save + slider-aware merge-with-below on Tab 3 (2 sections: 0..65, 65..130)
                  const initSecCards = document.querySelectorAll('.section-card');
                  const sec0PillBefore = initSecCards[0].querySelector('[data-seek-sec]').textContent.trim();
                  initSecCards[0].querySelector('[data-create-sec]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const secCardsDuringCancel = document.querySelectorAll('.section-card');
                  const secSliderCancel = secCardsDuringCancel[1].querySelector('input[type="range"].block-time-slider');
                  const secSliderBounds = { min: secSliderCancel.min, max: secSliderCancel.max, step: secSliderCancel.step };
                  secCardsDuringCancel[1].querySelector('[data-cancel-sec]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const sec0PillAfterCancel = document.querySelectorAll('.section-card')[0].querySelector('[data-seek-sec]').textContent.trim();
                  const secCancelRestoredOk =
                    document.querySelectorAll('.section-card').length === 2 &&
                    sec0PillAfterCancel === sec0PillBefore;

                  // Create section below Section 0, change ONLY title (keep markdown empty!) & switch to Section 2 -> title must auto-save!
                  document.querySelectorAll('.section-card')[0].querySelector('[data-create-sec]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const createdSecCard = document.querySelectorAll('.section-card')[1];
                  createdSecCard.querySelector('input[type="text"]').value = 'Slide Intermedia Vuota';
                  document.querySelectorAll('.section-card')[2].querySelector('[data-edit-sec]').click();
                  await new Promise(r => setTimeout(r, 140));
                  const emptySecTitleSaved =
                    (document.querySelectorAll('.section-card')[1].querySelector('.section-card-title')?.textContent || '').includes('Slide Intermedia Vuota');
                  document.querySelector('[data-cancel-sec]').click();

                  // Open created Section 1, drag slider to 25s, type markdown, and click "Merge with below" directly inside editor -> merged section MUST start at 25s!
                  document.querySelectorAll('.section-card')[1].querySelector('[data-edit-sec]').click();
                  const editingSec1 = document.querySelectorAll('.section-card')[1];
                  const sec1Slider = editingSec1.querySelector('input[type="range"].block-time-slider');
                  sec1Slider.value = '25';
                  sec1Slider.dispatchEvent(new Event('input', { bubbles: true }));
                  editingSec1.querySelector('textarea').value = '- **Premessa a 25s**';
                  editingSec1.querySelector('[data-merge-sec]').click();
                  await new Promise(r => setTimeout(r, 140));
                  const mergedSec1Pill = document.querySelectorAll('.section-card')[1].querySelector('[data-seek-sec]').textContent.trim();
                  const secMergeKeptSlider25 =
                    document.querySelectorAll('.section-card').length === 2 &&
                    mergedSec1Pill.startsWith('00:25');

                  // 3) Switch back to Tab 4, reopen Summary via its vertical collapsed handle bar, test Filtered Transcript Search + Create New Block!
                  tabs[3].click();
                  await new Promise(r => setTimeout(r, 100));
                  barSum.click();

                  const searchInp = document.getElementById('input-transcript-search');
                  searchInp.value = 'quarantacinque';
                  searchInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const visibleBeforeFilteredCreate = document.querySelectorAll('.sentence-item').length;
                  document.querySelectorAll('.sentence-item')[0].querySelector('[data-create-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const filteredCreatedRow = document.querySelectorAll('.sentence-item')[1];
                  const fSlider = filteredCreatedRow.querySelector('input[type="range"].block-time-slider');
                  fSlider.value = '52';
                  fSlider.dispatchEvent(new Event('input', { bubbles: true }));
                  filteredCreatedRow.querySelector('[data-save-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const stayedVisibleAfterFilteredSave =
                    document.querySelectorAll('.sentence-item').length === visibleBeforeFilteredCreate + 1 &&
                    document.querySelectorAll('.sentence-item')[1].querySelector('[data-seek-sec]')?.textContent.trim() === '00:52';

                  // Changing search query clears pinned state, and clearing search shows all 4 blocks
                  searchInp.value = 'quarantacinque ';
                  searchInp.dispatchEvent(new Event('input', { bubbles: true }));
                  searchInp.value = '';
                  searchInp.dispatchEvent(new Event('input', { bubbles: true }));

                  // 4) Duration boundary guard on final block (create at 130s in 130s lecture -> "+ Create new block" on 130s block MUST be disabled!)
                  const allRowsBefore130 = document.querySelectorAll('.sentence-item');
                  allRowsBefore130[allRowsBefore130.length - 1].querySelector('[data-create-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const row130 = document.querySelectorAll('.sentence-item')[document.querySelectorAll('.sentence-item').length - 1];
                  const slider130 = row130.querySelector('input[type="range"].block-time-slider');
                  slider130.value = '130';
                  slider130.dispatchEvent(new Event('input', { bubbles: true }));
                  row130.querySelector('[data-save-sentence]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const savedRow130 = document.querySelectorAll('.sentence-item')[document.querySelectorAll('.sentence-item').length - 1];
                  const createDisabledAtLectureEnd = savedRow130.querySelector('[data-create-sentence]').disabled === true;

                  // 5) Rapid double-click on "Merge with below" over simulated 120ms latency MUST merge ONLY ONCE (not destroy 2 blocks)!
                  const countBeforeDoubleMerge = document.querySelectorAll('.sentence-item').length;
                  const origFetch = window.fetch.bind(window);
                  window.fetch = async (url, opts) => {
                    if (String(url).includes('/merge-below')) {
                      await new Promise(r => setTimeout(r, 120));
                    }
                    return origFetch(url, opts);
                  };
                  try {
                    const mergeBtn0 = document.querySelectorAll('.sentence-item')[0].querySelector('[data-merge-sentence]');
                    mergeBtn0.click();
                    mergeBtn0.click();
                    await new Promise(r => setTimeout(r, 260));
                  } finally {
                    window.fetch = origFetch;
                  }
                  const countAfterDoubleMerge = document.querySelectorAll('.sentence-item').length;
                  const doubleClickMergedOnlyOne = countAfterDoubleMerge === countBeforeDoubleMerge - 1;

                  done({
                    noSnapReopenDrift,
                    tab3IsolatedOk,
                    secSliderBounds,
                    secCancelRestoredOk,
                    emptySecTitleSaved,
                    secMergeKeptSlider25,
                    stayedVisibleAfterFilteredSave,
                    createDisabledAtLectureEnd,
                    doubleClickMergedOnlyOne,
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert review_edge_cases == {
                "noSnapReopenDrift": True,
                "tab3IsolatedOk": True,
                "secSliderBounds": {"min": "1", "max": "64", "step": "1"},
                "secCancelRestoredOk": True,
                "emptySecTitleSaved": True,
                "secMergeKeptSlider25": True,
                "stayedVisibleAfterFilteredSave": True,
                "createDisabledAtLectureEnd": True,
                "doubleClickMergedOnlyOne": True,
            }, f"Review edge-case E2E checks failed: {review_edge_cases!r}"

            # L4b. Verify collapsible eyeglass search bars on BOTH Transcript and Summary:
            # closed by default on fresh tabs, toggle open & focus via eyeglass button, case-insensitive filtering + <mark>
            # highlighting (uppercase/lowercase/mixed-case across section titles & Markdown bodies), per-tab isolation,
            # Escape-key close + filter reset, and eyeglass toggle close + filter reset!
            eyeglass_search_e2e = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const tabs = document.querySelectorAll('.project-tab');
                  // Switch to Tab 3 (index 2), which has 2 summary sections ("Slide 1–2: Secondo Principio" & "Slide 3–4: Ciclo di Carnot")
                  // and has never had either search bar opened!
                  tabs[2].click();
                  await new Promise(r => setTimeout(r, 100));

                  const tBtn = document.getElementById('btn-toggle-transcript-search');
                  const tBar = document.getElementById('transcript-search-toolbar');
                  const tInp = document.getElementById('input-transcript-search');
                  const sBtn = document.getElementById('btn-toggle-summary-search');
                  const sBar = document.getElementById('summary-search-toolbar');
                  const sInp = document.getElementById('input-summary-search');

                  const tab3InitiallyClosed =
                    tBar.classList.contains('hidden') &&
                    sBar.classList.contains('hidden') &&
                    tBtn.getAttribute('aria-expanded') === 'false' &&
                    sBtn.getAttribute('aria-expanded') === 'false';

                  // 1) Click Transcript eyeglass -> opens #transcript-search-toolbar and focuses #input-transcript-search
                  tBtn.click();
                  const tOpenedAndFocused =
                    !tBar.classList.contains('hidden') &&
                    tBar.offsetParent !== null &&
                    tBtn.getAttribute('aria-expanded') === 'true' &&
                    document.activeElement === tInp;

                  // Case-insensitive search in Transcript: uppercase "TERMODINAMICA" matches lowercase "termodinamica"
                  tInp.value = 'TERMODINAMICA';
                  tInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const tFilteredUpperCount = document.querySelectorAll('.sentence-item').length;
                  const tUpperHighlightPreservesCase =
                    (document.querySelector('.sentence-item .sentence-text')?.innerHTML || '').includes('<mark>termodinamica</mark>');

                  // Press Escape inside #input-transcript-search -> closes bar, resets filter, restores all sentences & focuses eyeglass button
                  tInp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
                  const tClosedOnEscape =
                    tBar.classList.contains('hidden') &&
                    tBtn.getAttribute('aria-expanded') === 'false' &&
                    tInp.value === '' &&
                    document.querySelectorAll('.sentence-item').length === 2 &&
                    document.activeElement === tBtn;

                  // 2) Click Summary eyeglass -> opens #summary-search-toolbar and focuses #input-summary-search
                  sBtn.click();
                  const sOpenedAndFocused =
                    !sBar.classList.contains('hidden') &&
                    sBar.offsetParent !== null &&
                    sBtn.getAttribute('aria-expanded') === 'true' &&
                    document.activeElement === sInp;

                  // Case-insensitive search in Summary section title ("iNtErMeDiA" matches Section 2 "Slide Intermedia Vuota", preserving section number "2.")
                  sInp.value = 'iNtErMeDiA';
                  sInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const sCardsSec2 = document.querySelectorAll('.section-card');
                  const sSec2Count = sCardsSec2.length;
                  const sSec2TitleHtml = sCardsSec2[0]?.querySelector('.section-card-title')?.innerHTML || '';
                  const sCarnotMatchedAndNumberPreserved =
                    sSec2Count === 1 &&
                    sSec2TitleHtml.startsWith('2. ') &&
                    sSec2TitleHtml.includes('<mark>Intermedia</mark>');

                  // Case-insensitive search in Summary Markdown body ("ENTROPIA" matches "**Entropia**", disabling merge-below when Section 2 is filtered out)
                  sInp.value = 'ENTROPIA';
                  sInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const sCardsEntropia = document.querySelectorAll('.section-card');
                  const sEntropiaBodyHtml = sCardsEntropia[0]?.querySelector('.markdown-body')?.innerHTML || '';
                  const sMergeDisabledWhileNextFiltered =
                    sCardsEntropia.length === 1 &&
                    sEntropiaBodyHtml.includes('<mark>Entropia</mark>') &&
                    sCardsEntropia[0]?.querySelector('[data-merge-sec]')?.disabled === true;

                  // Non-matching Summary search shows localized no-matches state
                  sInp.value = 'QUANTISTICA_INESISTENTE';
                  sInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const sNoMatchesShown =
                    document.querySelectorAll('.section-card').length === 0 &&
                    Boolean(document.querySelector('#summary-sections-list .empty-pane-state'));

                  // Keep "RENDIMENTO MASSIMO" active on Tab 3, switch to Tab 2 -> Tab 2's Summary search bar MUST remain closed & unfiltered!
                  sInp.value = 'RENDIMENTO MASSIMO';
                  sInp.dispatchEvent(new Event('input', { bubbles: true }));
                  tabs[1].click();
                  await new Promise(r => setTimeout(r, 100));
                  const tab2SummaryIsolated =
                    sBar.classList.contains('hidden') &&
                    sBtn.getAttribute('aria-expanded') === 'false' &&
                    sInp.value === '' &&
                    document.querySelectorAll('.section-card').length === 1;

                  // Switch back to Tab 3 -> Tab 3's open Summary search bar & "RENDIMENTO MASSIMO" filter are restored!
                  tabs[2].click();
                  await new Promise(r => setTimeout(r, 100));
                  const tab3SummaryRestored =
                    !sBar.classList.contains('hidden') &&
                    sInp.value === 'RENDIMENTO MASSIMO' &&
                    document.querySelectorAll('.section-card').length === 1 &&
                    (document.querySelector('.section-card .markdown-body')?.innerHTML || '').includes('<mark>Rendimento massimo</mark>');

                  // Also verify creating & cancelling a new summary section while Summary filter is active stays visible during edit and cleans up on cancel
                  document.querySelector('.section-card [data-create-sec]').click();
                  await new Promise(r => setTimeout(r, 120));
                  const sVisibleDuringFilteredCreate = document.querySelectorAll('.section-card').length === 2;
                  document.querySelector('[data-cancel-sec]').click();
                  await new Promise(r => setTimeout(r, 120));

                  // Click eyeglass button again -> closes Summary search bar, clears filter & restores all 2 sections!
                  sBtn.click();
                  const sClosedAndResetOnEyeglassClick =
                    sVisibleDuringFilteredCreate &&
                    sBar.classList.contains('hidden') &&
                    sBtn.getAttribute('aria-expanded') === 'false' &&
                    sInp.value === '' &&
                    document.querySelectorAll('.section-card').length === 2;

                  // 3) Attack edge cases:
                  // (a) Stale Merge-with-below bug when cancelling edit on a non-matching block below a matching block (both Transcript & Summary)
                  document.querySelectorAll('.sentence-item')[1].querySelector('[data-edit-sentence]').click();
                  tBtn.click();
                  tInp.value = 'SCHEDA'; // matches Sentence 0 ('Frase salvata cambiando scheda') only; Sentence 1 stays visible only while editing
                  tInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const tMergeEnabledWhileBelowEditing =
                    document.querySelectorAll('.sentence-item').length === 2 &&
                    document.querySelectorAll('.sentence-item')[0].querySelector('[data-merge-sentence]').disabled === false;
                  document.querySelector('[data-cancel-sentence]').click();
                  const tMergeDisabledAfterBelowCancel =
                    document.querySelectorAll('.sentence-item').length === 1 &&
                    document.querySelectorAll('.sentence-item')[0].querySelector('[data-merge-sentence]').disabled === true &&
                    document.getElementById('transcript-count-badge').textContent.trim() === '1 / 2';

                  // (b) Native <input type="search"> clear (`search` event with empty value) keeps search bar OPEN while resetting filter & count badge!
                  tInp.value = '';
                  tInp.dispatchEvent(new Event('search', { bubbles: true }));
                  const tNativeSearchClearKeepsBarOpen =
                    !tBar.classList.contains('hidden') &&
                    tBtn.getAttribute('aria-expanded') === 'true' &&
                    document.querySelectorAll('.sentence-item').length === 2 &&
                    document.getElementById('transcript-count-badge').textContent.trim() === '2';
                  tBtn.click(); // close Transcript search bar

                  // Same stale Merge-with-below cancel check on Summary Section 2 + cross-tag Markdown highlight ("ENTROPIA: `DS" across **Entropia**: `dS >= 0`)
                  document.querySelectorAll('.section-card')[1].querySelector('[data-edit-sec]').click();
                  sBtn.click();
                  sInp.value = 'ENTROPIA: DS';
                  sInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const sMergeEnabledWhileBelowEditing =
                    document.querySelectorAll('.section-card').length === 2 &&
                    document.querySelectorAll('.section-card')[0].querySelector('[data-merge-sec]').disabled === false;
                  document.querySelector('[data-cancel-sec]').click();
                  const sBodyCrossTagHtml = document.querySelector('.section-card .markdown-body')?.innerHTML || '';
                  const sMergeDisabledAndCrossTagHighlighted =
                    document.querySelectorAll('.section-card').length === 1 &&
                    document.querySelectorAll('.section-card')[0].querySelector('[data-merge-sec]').disabled === true &&
                    sBodyCrossTagHtml.includes('<strong><mark>Entropia</mark></strong><mark>: </mark><code><mark>dS</mark>') &&
                    document.getElementById('summary-count-badge').textContent.trim() === '1 / 2';

                  // (c) Light Mode + Dandelion Gold palette <mark> visual contrast check
                  const prevTheme = document.documentElement.getAttribute('data-theme') || 'dark';
                  const prevPalette = document.documentElement.getAttribute('data-color-theme') || 'blue';
                  document.documentElement.setAttribute('data-theme', 'light');
                  document.documentElement.setAttribute('data-color-theme', 'dandelion');
                  const markEl = document.querySelector('.section-card .markdown-body mark');
                  const markStyle = markEl ? window.getComputedStyle(markEl) : null;
                  const cardStyle = window.getComputedStyle(document.querySelector('.section-card'));
                  const lightModeMarkVisible = Boolean(
                    markStyle &&
                      markStyle.backgroundColor !== cardStyle.backgroundColor &&
                      markStyle.boxShadow &&
                      markStyle.boxShadow !== 'none'
                  );
                  document.documentElement.setAttribute('data-theme', prevTheme);
                  document.documentElement.setAttribute('data-color-theme', prevPalette);
                  sBtn.click(); // close Summary search bar

                  // (d) Narrow 200px minimum column width in Italian ('it') UI: eyeglass button MUST stay strictly to the left of Export on the SAME horizontal row!
                  document.getElementById('btn-open-appearance').click();
                  document.getElementById('btn-ui-lang-it').click();
                  document.getElementById('appearance-dialog').close();
                  const transCol = document.getElementById('workspace-col-transcript');
                  const sumCol = document.getElementById('workspace-col-summary');
                  const prevTransFlex = transCol.style.flex;
                  const prevSumFlex = sumCol.style.flex;
                  transCol.style.flex = '0 0 200px';
                  sumCol.style.flex = '0 0 200px';
                  const tBtnRect200 = tBtn.getBoundingClientRect();
                  const tExpRect200 = document.getElementById('btn-export-transcript').getBoundingClientRect();
                  const sBtnRect200 = sBtn.getBoundingClientRect();
                  const sExpRect200 = document.getElementById('btn-export-summary').getBoundingClientRect();
                  const tColRect200 = transCol.getBoundingClientRect();
                  const sColRect200 = sumCol.getBoundingClientRect();
                  const narrow200ItEyeglassLeftOfExport =
                    tBtnRect200.width >= 22 &&
                    tBtnRect200.left >= tColRect200.left &&
                    tBtnRect200.right <= tExpRect200.left + 1 &&
                    Math.abs(tBtnRect200.top - tExpRect200.top) < 6 &&
                    tExpRect200.right <= tColRect200.right + 1 &&
                    sBtnRect200.width >= 22 &&
                    sBtnRect200.left >= sColRect200.left &&
                    sBtnRect200.right <= sExpRect200.left + 1 &&
                    Math.abs(sBtnRect200.top - sExpRect200.top) < 6 &&
                    sExpRect200.right <= sColRect200.right + 1;
                  transCol.style.flex = prevTransFlex;
                  sumCol.style.flex = prevSumFlex;

                  // (e) Closing a tab with an open search filter (`[data-close-tab]`) and reopening it from Projects Library (`[data-lib-open]`)
                  // MUST reopen with both search bars closed by default and unfiltered!
                  tBtn.click();
                  tInp.value = 'TERMODINAMICA';
                  tInp.dispatchEvent(new Event('input', { bubbles: true }));
                  sBtn.click();
                  sInp.value = 'ENTROPIA';
                  sInp.dispatchEvent(new Event('input', { bubbles: true }));
                  const tab3Title = document.getElementById('workspace-project-title').textContent.trim();
                  document.querySelector('.project-tab.active [data-close-tab]').click();
                  await new Promise(r => setTimeout(r, 140));
                  document.getElementById('btn-open-library').click();
                  await new Promise(r => setTimeout(r, 100));
                  const libItems = Array.from(document.querySelectorAll('#library-projects-list .library-item'));
                  const targetLibItem = libItems.find(item => (item.textContent || '').includes(tab3Title));
                  targetLibItem.querySelector('[data-lib-open]').click();
                  await new Promise(r => setTimeout(r, 140));
                  const reopenedFromLibraryClosedByDefault =
                    tBar.classList.contains('hidden') &&
                    sBar.classList.contains('hidden') &&
                    tBtn.getAttribute('aria-expanded') === 'false' &&
                    sBtn.getAttribute('aria-expanded') === 'false' &&
                    tInp.value === '' &&
                    sInp.value === '' &&
                    document.querySelectorAll('.sentence-item').length === 2 &&
                    document.querySelectorAll('.section-card').length === 2;

                  // Return to Tab 4 ('Lezione Senza Riassunto 45-61') so subsequent L5 test deletes Tab 4 as expected
                  const refreshedTabs = Array.from(document.querySelectorAll('.project-tab'));
                  const tab4Btn = refreshedTabs.find(b => (b.textContent || '').includes('45-61')) || refreshedTabs[refreshedTabs.length - 1];
                  tab4Btn.click();
                  await new Promise(r => setTimeout(r, 100));

                  done({
                    tab3InitiallyClosed,
                    tOpenedAndFocused,
                    tFilteredUpperCount,
                    tUpperHighlightPreservesCase,
                    tClosedOnEscape,
                    sOpenedAndFocused,
                    sCarnotMatchedAndNumberPreserved,
                    sMergeDisabledWhileNextFiltered,
                    sNoMatchesShown,
                    tab2SummaryIsolated,
                    tab3SummaryRestored,
                    sClosedAndResetOnEyeglassClick,
                    tMergeEnabledWhileBelowEditing,
                    tMergeDisabledAfterBelowCancel,
                    tNativeSearchClearKeepsBarOpen,
                    sMergeEnabledWhileBelowEditing,
                    sMergeDisabledAndCrossTagHighlighted,
                    lightModeMarkVisible,
                    narrow200ItEyeglassLeftOfExport,
                    reopenedFromLibraryClosedByDefault,
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert eyeglass_search_e2e == {
                "tab3InitiallyClosed": True,
                "tOpenedAndFocused": True,
                "tFilteredUpperCount": 1,
                "tUpperHighlightPreservesCase": True,
                "tClosedOnEscape": True,
                "sOpenedAndFocused": True,
                "sCarnotMatchedAndNumberPreserved": True,
                "sMergeDisabledWhileNextFiltered": True,
                "sNoMatchesShown": True,
                "tab2SummaryIsolated": True,
                "tab3SummaryRestored": True,
                "sClosedAndResetOnEyeglassClick": True,
                "tMergeEnabledWhileBelowEditing": True,
                "tMergeDisabledAfterBelowCancel": True,
                "tNativeSearchClearKeepsBarOpen": True,
                "sMergeEnabledWhileBelowEditing": True,
                "sMergeDisabledAndCrossTagHighlighted": True,
                "lightModeMarkVisible": True,
                "narrow200ItEyeglassLeftOfExport": True,
                "reopenedFromLibraryClosedByDefault": True,
            }, f"Collapsible eyeglass case-insensitive Transcript+Summary search E2E check failed: {eyeglass_search_e2e!r}"

            # L5. Verify Tab-Only Delete Confirmation Modal (#delete-project-dialog) in BOTH Italian ("si" / "Sì" & variations)
            # and English ("yes" / "YES"), permanently deleting data only when the language-appropriate confirmation word is typed!
            delete_confirm_e2e = client.execute_async_js(
                """
                const done = arguments[0];
                (async () => {
                  const dlg = document.getElementById('delete-project-dialog');
                  const inp = document.getElementById('input-delete-project-confirm');
                  const confirmBtn = document.getElementById('btn-confirm-delete-project');
                  const cancelBtn = document.getElementById('btn-cancel-delete-project');
                  const form = document.getElementById('form-delete-project-confirm');
                  const errBox = document.getElementById('delete-project-inline-error');

                  // 1) Switch UI language to English ('en') first and attempt to delete active Tab 4
                  document.getElementById('btn-open-appearance').click();
                  document.getElementById('btn-ui-lang-en').click();
                  document.getElementById('appearance-dialog').close();

                  const tabsBefore = document.querySelectorAll('.project-tab').length;
                  document.querySelector('.project-tab.active [data-delete-tab]').click();
                  await new Promise(r => setTimeout(r, 40));

                  const enModalOpened = dlg.open;
                  const enWarningText = dlg.textContent || '';
                  const enMentionsLostAndUnretrievable =
                    /lost/i.test(enWarningText) && /retriev/i.test(enWarningText);
                  const initiallyDisabled = confirmBtn.disabled === true;

                  // In English UI, typing "si" or "Sì" MUST stay disabled and pressing Enter MUST show inline error without deleting!
                  inp.value = 'Sì';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                  const siRejectedInEn = confirmBtn.disabled === true;
                  inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
                  const enInvalidShowsError = !errBox.classList.contains('hidden') && dlg.open;

                  // Cancel button closes popup without deleting Tab 4
                  cancelBtn.click();
                  await new Promise(r => setTimeout(r, 60));
                  const tabsAfterCancel = document.querySelectorAll('.project-tab').length;

                  // 2) Switch UI language to Italian ('it'), open an unsaved inline sentence editor on Tab 4,
                  // then click tab delete button, verify "yes" is rejected in Italian, verify "si", "Sì", "SÌ", "sí", "si'"
                  // all enable confirmation, and submit with "Sì"!
                  document.getElementById('btn-open-appearance').click();
                  document.getElementById('btn-ui-lang-it').click();
                  document.getElementById('appearance-dialog').close();

                  document.querySelectorAll('[data-edit-sentence]')[0].click();
                  document.querySelector('.sentence-item textarea').value = 'Bozza aperta durante eliminazione definitiva';

                  document.querySelector('.project-tab.active [data-delete-tab]').click();
                  await new Promise(r => setTimeout(r, 40));
                  const itWarningText = dlg.textContent || '';
                  const itMentionsLostAndUnretrievable =
                    /persi/i.test(itWarningText) && /recuperat/i.test(itWarningText);

                  inp.value = 'yes';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                  const yesRejectedInIt = confirmBtn.disabled === true;

                  let allItVariationsAccepted = true;
                  for (const variant of ['si', 'Si', 'SI', 'sì', 'Sì', 'SÌ', 'sí', \"si'\"]) {
                    inp.value = variant;
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    if (confirmBtn.disabled) {
                      allItVariationsAccepted = false;
                    }
                  }

                  inp.value = 'Sì';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                  form.requestSubmit();
                  await new Promise(r => setTimeout(r, 220));

                  const tabsAfterItDelete = document.querySelectorAll('.project-tab').length;
                  const projsAfterItDelete = (await (await fetch('/api/projects')).json()).projects.length;

                  // 3) Switch back to English ('en'), test closing a tab via × while rename input is focused,
                  // then delete loaded-media project from stacked #library-dialog + #delete-project-dialog with zero stale 404 PUTs!
                  document.getElementById('btn-open-appearance').click();
                  document.getElementById('btn-ui-lang-en').click();
                  document.getElementById('appearance-dialog').close();

                  const recordedStatuses = [];
                  const origFetchDel = window.fetch.bind(window);
                  window.fetch = async (url, opts) => {
                    const resp = await origFetchDel(url, opts);
                    recordedStatuses.push({ method: (opts?.method || 'GET').toUpperCase(), url: String(url), status: resp.status });
                    return resp;
                  };

                  let yesEnabledInEn = false;
                  let tabsAfterEnDelete = 0;
                  let projsAfterEnDelete = 0;
                  let noStale404OnLibraryDelete = false;
                  try {
                    // Ensure active Tab 3's media is loaded, switch to '+ New Lecture', then delete Tab 3 from #library-dialog!
                    document.getElementById('btn-new-lecture-tab').click();
                    await new Promise(r => setTimeout(r, 60));
                    document.getElementById('btn-open-library').click();
                    await new Promise(r => setTimeout(r, 80));
                    const libDelBtns = document.querySelectorAll('[data-lib-del]');
                    libDelBtns[libDelBtns.length - 1].click();
                    await new Promise(r => setTimeout(r, 40));
                    inp.value = '  YES  ';
                    inp.dispatchEvent(new Event('input', { bubbles: true }));
                    yesEnabledInEn = confirmBtn.disabled === false;
                    form.requestSubmit();
                    await new Promise(r => setTimeout(r, 220));
                    document.getElementById('library-dialog').close();

                    // Switch back to remaining open project tab -> pauseAndSaveCurrentPlayer() must NOT fire a stale PUT 404!
                    document.querySelector('.project-tab')?.click();
                    await new Promise(r => setTimeout(r, 140));

                    tabsAfterEnDelete = document.querySelectorAll('.project-tab').length;
                    projsAfterEnDelete = (await (await origFetchDel('/api/projects')).json()).projects.length;
                    noStale404OnLibraryDelete = recordedStatuses.every(r => r.status < 400);
                  } finally {
                    window.fetch = origFetchDel;
                  }

                  done({
                    enModalOpened,
                    enMentionsLostAndUnretrievable,
                    initiallyDisabled,
                    siRejectedInEn,
                    enInvalidShowsError,
                    cancelPreservedTabs: tabsAfterCancel === tabsBefore,
                    itMentionsLostAndUnretrievable,
                    yesRejectedInIt,
                    allItVariationsAccepted,
                    itDeletedTabAndDb:
                      tabsAfterItDelete === tabsBefore - 1 &&
                      projsAfterItDelete === tabsBefore - 1,
                    yesEnabledInEn,
                    enDeletedTabAndDb:
                      tabsAfterEnDelete === tabsBefore - 2 &&
                      projsAfterEnDelete === tabsBefore - 2 &&
                      noStale404OnLibraryDelete,
                  });
                })().catch(e => done({ error: String(e) }));
                """
            )
            assert delete_confirm_e2e == {
                "enModalOpened": True,
                "enMentionsLostAndUnretrievable": True,
                "initiallyDisabled": True,
                "siRejectedInEn": True,
                "enInvalidShowsError": True,
                "cancelPreservedTabs": True,
                "itMentionsLostAndUnretrievable": True,
                "yesRejectedInIt": True,
                "allItVariationsAccepted": True,
                "itDeletedTabAndDb": True,
                "yesEnabledInEn": True,
                "enDeletedTabAndDb": True,
            }, f"Permanent delete confirmation dialog E2E check failed: {delete_confirm_e2e!r}"

            # Verify missing-FFmpeg startup banner appears immediately when app opens without ffmpeg
            missing_ff_port = find_free_port()
            missing_ff_dir = os.path.join(tmp, "missing_ffmpeg_data")
            os.makedirs(missing_ff_dir, exist_ok=True)
            missing_env = dict(os.environ)
            missing_env["LECTURE_TRANSCRIBER_FFMPEG"] = "/nonexistent/lecture-transcriber-ffmpeg"
            missing_env["LECTURE_TRANSCRIBER_FFPROBE"] = "/nonexistent/lecture-transcriber-ffprobe"
            missing_proc = subprocess.Popen(
                [bin_path, "--headless-port", str(missing_ff_port), "--data-dir", missing_ff_dir],
                env=missing_env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            try:
                wait_until(
                    lambda: _can_connect("127.0.0.1", missing_ff_port),
                    timeout_sec=10.0,
                    label="missing-ffmpeg headless server",
                )
                client.command("WebDriver:Navigate", {"url": f"http://127.0.0.1:{missing_ff_port}/"})
                ff_banner_info = wait_until(
                    lambda: client.execute_js(
                        "const b = document.getElementById('requirements-warning-banner');"
                        "if (!b || b.classList.contains('hidden')) return false;"
                        "const desc = document.getElementById('requirements-banner-desc')?.textContent || '';"
                        "const hasRecheck = Boolean(document.getElementById('btn-recheck-requirements'));"
                        "const hasLink = document.getElementById('link-ffmpeg-download')?.getAttribute('href') === 'https://ffmpeg.org/download.html';"
                        "return { visible: true, hasFfmpegText: desc.includes('ffmpeg') && desc.includes('ffprobe'), hasRecheck, hasLink };"
                    ),
                    timeout_sec=10.0,
                    label="missing-FFmpeg startup warning banner",
                )
                assert ff_banner_info == {
                    "visible": True,
                    "hasFfmpegText": True,
                    "hasRecheck": True,
                    "hasLink": True,
                }, f"Unexpected missing-FFmpeg startup banner state: {ff_banner_info}"
            finally:
                missing_proc.terminate()
                try:
                    missing_proc.wait(timeout=3)
                except Exception:
                    missing_proc.kill()

            final_js_errors = client.execute_js("return window.__e2eErrors || [];")
            assert final_js_errors == [], f"Uncaught browser JS errors during auth/options flow: {final_js_errors}"

            print(
                "✓ Live headless Firefox E2E passed (EN/IT UI, themes, simplified API key startup prompts, "
                "multi-key save/switch, password rotation, Options stored-key deletion, 2 concurrent tabs, "
                "HTTP 206 <video> sync, inline Markdown editing, and PNG/SRT/MD exports)."
            )
        finally:
            if client is not None:
                client.close()
            ff_proc.terminate()
            server_proc.terminate()
            httpd.shutdown()
            for proc in (ff_proc, server_proc):
                try:
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()


def _can_connect(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.3):
            return True
    except Exception:
        return False


if __name__ == "__main__":
    main()
