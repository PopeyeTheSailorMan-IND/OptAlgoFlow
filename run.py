"""
OptAlgoFlow - One-Click Launcher
Starts both the FastAPI Execution Engine & the Glassmorphic Frontend
"""
import subprocess
import sys
import os
import time

def main():
    base_dir = os.path.dirname(os.path.abspath(__file__))
    backend_dir = os.path.join(base_dir, "backend")
    frontend_dir = os.path.join(base_dir, "frontend")

    print("=" * 60)
    print("   ⚡ OptAlgoFlow - Quantitative Option Selling Terminal")
    print("   Institutional High-Speed Execution & FYERS Connector")
    print("=" * 60)

    # 1. Start Backend
    print("\n[1/2] Starting Backend API on http://127.0.0.1:8000 ...")
    backend_env = os.environ.copy()
    backend_env["PYTHONPATH"] = backend_dir
    backend_proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "main:app", "--host", "127.0.0.1", "--port", "8000"],
        cwd=backend_dir,
        env=backend_env
    )

    # 2. Start Frontend
    print("[2/2] Starting Frontend Terminal on http://127.0.0.1:3000 ...")
    frontend_proc = subprocess.Popen(
        ["npm.cmd", "run", "dev"],
        cwd=frontend_dir,
        shell=True
    )

    print("\n>>> System is LIVE! Open your browser at: http://127.0.0.1:3000")
    print(">>> Press Ctrl+C in this terminal to safely shutdown all engines.\n")

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\nShutting down OptAlgoFlow engines...")
        backend_proc.terminate()
        frontend_proc.terminate()
        print("Shutdown complete.")

if __name__ == "__main__":
    main()
