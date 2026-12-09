"""Desktop controls for the Media Factory browser watcher (macOS and Linux)."""

import json
import os
from pathlib import Path
from queue import Empty, Queue
import shutil
import signal
import subprocess
import sys
from threading import Thread
import time
import tkinter as tk
from tkinter import messagebox, ttk

ROOT = Path(__file__).resolve().parents[1]
BASES = {"My footage": "owned", "Creator granted permission": "creator_authorized"}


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
            ("Kick channel URL", ttk.Entry(pane, textvariable=self.url, width=52)),
            ("Clip length (2–60 seconds)", ttk.Spinbox(pane, from_=2, to=60, textvariable=self.seconds)),
            ("Editing permission", ttk.Combobox(pane, state="readonly", values=list(BASES), textvariable=self.basis)),
            ("Permission evidence", ttk.Entry(pane, textvariable=self.evidence)),
        ]
        for row, (label, field) in enumerate(fields):
            ttk.Label(pane, text=label).grid(row=row, column=0, sticky="w", padx=(0, 10))
            field.grid(row=row, column=1, sticky="ew", pady=4)
        fields[0][1].focus()
        ttk.Checkbutton(pane, text="Keep capturing clips until stopped", variable=self.repeat).grid(row=4, column=1, sticky="w")
        actions = ttk.Frame(pane)
        actions.grid(row=5, columnspan=2, sticky="w", pady=12)
        self.start_button = ttk.Button(actions, text="Start watching", command=self.start)
        self.stop_button = ttk.Button(actions, text="Stop", command=self.stop, state="disabled")
        self.show_button = ttk.Button(actions, text="Show latest clip", command=self.reveal, state="disabled")
        for button in (self.start_button, self.stop_button, self.show_button):
            button.pack(side="left", padx=(0, 6))
        ttk.Label(pane, textvariable=self.state).grid(row=6, columnspan=2, sticky="w")
        self.log = tk.Text(pane, height=9, width=70, state="disabled", wrap="word")
        self.log.grid(row=7, columnspan=2, sticky="nsew", pady=(6, 0))
        pane.rowconfigure(7, weight=1)
        self.events = Queue()
        self.process = None
        self.latest = None
        self.stop_deadline = None
        self.closing = False
        root.protocol("WM_DELETE_WINDOW", self.close)
        root.after(100, self.poll)

    def start(self):
        if self.process:
            return
        try:
            seconds = self.seconds.get()
            if not 2 <= seconds <= 60:
                raise ValueError
        except (tk.TclError, ValueError):
            return messagebox.showerror("Clip length", "Enter a whole number from 2 to 60.")
        url, evidence = self.url.get().strip(), self.evidence.get().strip()
        basis = BASES.get(self.basis.get())
        if not url or not basis or not 1 <= len(evidence) <= 500:
            return messagebox.showerror("Watch settings", "Enter a URL, choose the permission basis, and describe the evidence in 1–500 characters.")
        bun = shutil.which("bun") or str(Path.home() / ".bun/bin/bun")
        args = [bun, "run", "src/watch.ts", "--url", url, "--seconds", str(seconds), "--basis", basis, "--evidence", evidence]
        if not self.repeat.get():
            args.append("--once")
        try:
            proc = subprocess.Popen(args, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    text=True, errors="replace", start_new_session=True)
        except OSError as error:
            return messagebox.showerror("Could not launch watcher", str(error))
        self.process = proc
        self.stop_deadline = None
        self.state.set("Watching")
        self.start_button.configure(state="disabled")
        self.stop_button.configure(state="normal")
        Thread(target=self.read_output, args=(proc,), daemon=True).start()

    def read_output(self, proc):
        with proc.stdout as stream:
            for line in stream:
                self.events.put(line.rstrip())
        self.events.put(proc.wait())

    def stop(self):
        if self.process and self.stop_deadline is None:
            self.state.set("Stopping")
            self.stop_button.configure(state="disabled")
            self.process.terminate()
            self.stop_deadline = time.monotonic() + 8

    def poll(self):
        if self.stop_deadline and self.process and time.monotonic() >= self.stop_deadline:
            try:
                os.killpg(self.process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        for _ in range(80):
            try:
                event = self.events.get_nowait()
            except Empty:
                break
            if isinstance(event, int):
                stopped = self.stop_deadline is not None
                self.process = self.stop_deadline = None
                self.state.set("Stopped" if stopped else ("Finished" if event == 0 else f"Watcher exited ({event})"))
                self.start_button.configure(state="normal")
                self.stop_button.configure(state="disabled")
                if self.closing:
                    self.root.destroy()
                    return
                continue
            try:
                result = json.loads(event)
                if isinstance(result, dict) and result.get("jobId"):
                    path = Path(result["video"])
                    if path.is_absolute() and path.is_file():
                        self.latest = path
                        self.show_button.configure(state="normal")
                        self.state.set("Edited clip ready")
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

    def close(self):
        if self.process:
            self.closing = True
            self.stop()
        else:
            self.root.destroy()


if __name__ == "__main__":
    window = tk.Tk()
    WatchDesktop(window)
    window.mainloop()
