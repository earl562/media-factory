"""Desktop controls for rolling Kick capture and the Media Factory workspace."""

import json
import os
from pathlib import Path
from queue import Empty, Queue
import re
import shutil
import signal
import subprocess
import sys
from threading import Thread
import time
import tkinter as tk
from tkinter import messagebox, ttk
from urllib.error import URLError
from urllib.request import urlopen
from uuid import uuid4
import webbrowser

ROOT = Path(__file__).resolve().parents[1]
BASES = {"My footage": "owned", "Creator granted permission": "creator_authorized"}


def channel_slug(value):
    match = re.fullmatch(r"(?:https://(?:www\.)?kick\.com/)?([a-z0-9_-]{1,100})/?", value.strip(), re.I)
    if not match:
        raise ValueError("Enter a Kick channel name or its https://kick.com channel URL.")
    return match[1].lower()


def bun():
    return shutil.which("bun") or str(Path.home() / ".bun/bin/bun")


def launch(args):
    return subprocess.Popen(args, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, errors="replace", start_new_session=True)


class WatchDesktop:
    def __init__(self, root):
        self.root = root
        root.title("Media Factory")
        pane = ttk.Frame(root, padding=16)
        pane.pack(fill="both", expand=True)
        pane.columnconfigure(1, weight=1)
        self.url = tk.StringVar()
        self.seconds = tk.IntVar(value=30)
        self.basis = tk.StringVar()
        self.evidence = tk.StringVar()
        self.repeat = tk.BooleanVar()
        self.state = tk.StringVar(value="Ready")
        fields = [
            ("Kick channel", ttk.Entry(pane, textvariable=self.url, width=52)),
            ("Short length (2–60 seconds)", ttk.Spinbox(pane, from_=2, to=60, textvariable=self.seconds)),
            ("Editing permission", ttk.Combobox(pane, state="readonly", values=list(BASES), textvariable=self.basis)),
            ("Permission evidence", ttk.Entry(pane, textvariable=self.evidence)),
        ]
        for row, (label, field) in enumerate(fields):
            ttk.Label(pane, text=label).grid(row=row, column=0, sticky="w", padx=(0, 10))
            field.grid(row=row, column=1, sticky="ew", pady=4)
        fields[0][1].focus()
        ttk.Checkbutton(pane, text="Keep watching after the first highlight", variable=self.repeat).grid(row=4, column=1, sticky="w")
        actions = ttk.Frame(pane)
        actions.grid(row=5, columnspan=2, sticky="w", pady=12)
        self.start_button = ttk.Button(actions, text="Start watching", command=self.start)
        self.mark_button = ttk.Button(actions, text="Save moment", command=self.mark, state="disabled")
        self.stop_button = ttk.Button(actions, text="Stop", command=self.stop, state="disabled")
        self.workspace_button = ttk.Button(actions, text="Open workspace", command=self.open_workspace)
        self.show_button = ttk.Button(actions, text="Show latest file", command=self.reveal, state="disabled")
        for button in (self.start_button, self.mark_button, self.stop_button, self.workspace_button, self.show_button):
            button.pack(side="left", padx=(0, 6))
        ttk.Label(pane, textvariable=self.state).grid(row=6, columnspan=2, sticky="w")
        self.log = tk.Text(pane, height=9, width=70, state="disabled", wrap="word")
        self.log.grid(row=7, columnspan=2, sticky="nsew", pady=(6, 0))
        pane.rowconfigure(7, weight=1)
        self.events = Queue()
        self.process = self.consumer = self.workspace = None
        self.session = self.slug = self.latest = None
        self.stop_deadline = None
        self.stopping = self.closing = self.failed = False
        self.workspace_deadline = None
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.after(100, self.poll)

    def start(self):
        if self.process or self.consumer:
            return
        try:
            slug = channel_slug(self.url.get())
            seconds = self.seconds.get()
            if not 2 <= seconds <= 60:
                raise ValueError("Enter a whole number from 2 to 60.")
            evidence = self.evidence.get().strip()
            basis = BASES.get(self.basis.get())
            if not basis or not 1 <= len(evidence) <= 500:
                raise ValueError("Choose a permission basis and describe the evidence in 1–500 characters.")
        except (tk.TclError, ValueError) as error:
            return messagebox.showerror("Watch settings", str(error))
        data = Path(os.getenv("MEDIA_FACTORY_DATA_DIR") or ROOT / "data/media-factory")
        self.session = ROOT / data / "sessions" / str(uuid4())
        self.slug = slug
        self.stopping = self.failed = False
        try:
            self.session.mkdir(parents=True, mode=0o700)
            (self.session / "markers").mkdir()
            recorder = [sys.executable, "-u", "scripts/kick_rolling_watcher.py", "--channels", slug,
                        "--session", str(self.session), "--pre-seconds", str(seconds),
                        "--post-seconds", str(max(4, seconds // 4)),
                        "--segment-seconds", str(min(5, seconds)), "--poll-seconds", "2"]
            if not self.repeat.get():
                recorder.append("--once")
            self.consumer = launch([bun(), "run", "src/rolling-events.ts", "--session", str(self.session),
                                    "--channel", slug, "--seconds", str(seconds), "--basis", basis,
                                    "--evidence", evidence])
            self.read_process("editor", self.consumer)
            self.process = launch(recorder)
            self.read_process("watcher", self.process)
        except OSError as error:
            if self.consumer:
                (self.session / "capture.done").touch()
            return messagebox.showerror("Could not launch capture", str(error))
        self.state.set("Watching")
        self.start_button.configure(state="disabled")
        for button in (self.stop_button, self.mark_button):
            button.configure(state="normal")

    def read_process(self, name, proc):
        def read():
            with proc.stdout as stream:
                for line in stream:
                    self.events.put((name, line.rstrip()))
            self.events.put((name, proc.wait()))
        Thread(target=read, daemon=True).start()

    def mark(self):
        if self.process and self.process.poll() is None and not self.stopping:
            (self.session / "markers" / f"{self.slug}.trigger").touch()
            self.state.set("Moment requested")

    def stop(self):
        if self.process and self.process.poll() is None and not self.stopping:
            self.stopping = True
            self.state.set("Stopping capture")
            self.stop_button.configure(state="disabled")
            self.mark_button.configure(state="disabled")
            try:
                os.killpg(self.process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            self.stop_deadline = time.monotonic() + 8

    def open_workspace(self):
        try:
            port = int(os.getenv("PORT") or 3000)
            if not 1 <= port <= 65535:
                raise ValueError("PORT must be between 1 and 65535.")
            self.workspace_url = f"http://127.0.0.1:{port}"
            self.workspace_deadline = time.monotonic() + 10
            self.workspace_button.configure(state="disabled")
            self.check_workspace()
        except (ValueError, OSError) as error:
            self.workspace_button.configure(state="normal")
            messagebox.showerror("Open workspace", str(error))

    def check_workspace(self):
        try:
            with urlopen(self.workspace_url + "/api/media", timeout=0.25) as response:
                ready = isinstance(json.load(response).get("jobs"), list)
        except (URLError, OSError, ValueError, AttributeError):
            ready = False
        if ready:
            self.workspace_button.configure(state="normal")
            webbrowser.open(self.workspace_url + "/workspace")
        elif self.workspace is None:
            self.workspace = subprocess.Popen([bun(), "run", "src/server.ts"], cwd=ROOT)
            self.root.after(250, self.check_workspace)
        elif self.workspace.poll() is not None or time.monotonic() >= self.workspace_deadline:
            if self.workspace.poll() is not None:
                self.workspace = None
            self.workspace_button.configure(state="normal")
            messagebox.showerror("Open workspace", "The workspace server could not start. Check the configured port and server output.")
        else:
            self.root.after(250, self.check_workspace)

    def on_exit(self, name, code):
        if name == "watcher":
            self.stop_deadline = None
            (self.session / "capture.done").touch()
            self.mark_button.configure(state="disabled")
            self.stop_button.configure(state="disabled")
            if code and not self.stopping:
                self.failed = True
            self.state.set("Finishing queued edits")
            # Keep the watcher handle as the active-session indicator until the editor drains.
        else:
            self.consumer = None
            if code or (self.process and self.process.poll() is None):
                self.failed = True
                self.stop()
        if self.consumer is None and (self.session / "capture.done").exists():
            self.process = None
            self.state.set("Session failed" if self.failed else ("Stopped" if self.stopping else "Finished"))
            self.start_button.configure(state="normal")
            if self.closing:
                self.shutdown()

    def poll(self):
        if self.stop_deadline and self.process and time.monotonic() >= self.stop_deadline:
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            self.stop_deadline = None
        for _ in range(80):
            try:
                name, event = self.events.get_nowait()
            except Empty:
                break
            if isinstance(event, int):
                self.on_exit(name, event)
                if self.closing and self.process is None and self.consumer is None:
                    return
                continue
            if name == "editor":
                try:
                    result = json.loads(event)
                    if isinstance(result, dict) and result.get("jobId"):
                        path = Path(result["video"])
                        if path.is_absolute() and path.is_file():
                            self.latest = path
                            self.show_button.configure(state="normal")
                            self.state.set("Edited short ready")
                except (ValueError, KeyError, TypeError):
                    pass
            self.log.configure(state="normal")
            self.log.insert("end", event + "\n")
            self.log.delete("1.0", "end-101lines")
            self.log.see("end")
            self.log.configure(state="disabled")
        self.root.after(100, self.poll)

    def reveal(self):
        if self.latest and self.latest.is_file():
            try:
                subprocess.Popen(["open", "-R", str(self.latest)] if sys.platform == "darwin"
                                 else ["xdg-open", str(self.latest.parent)])
                return
            except OSError as error:
                return messagebox.showerror("Show clip", str(error))
        messagebox.showerror("Show clip", "The clip file is no longer available.")

    def shutdown(self):
        if self.workspace and self.workspace.poll() is None:
            self.workspace.terminate()
        self.root.destroy()

    def close(self):
        self.closing = True
        if self.process or self.consumer:
            self.stop()
        else:
            self.shutdown()


if __name__ == "__main__":
    window = tk.Tk()
    WatchDesktop(window)
    window.mainloop()
