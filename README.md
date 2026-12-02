# OptAlgoFlow

Quantitative Option Selling Terminal (FastAPI Backend + React/Vite Frontend).

## Setup on a New PC

1. **Clone the repository:**
   ```bash
   git clone https://github.com/PopeyeTheSailorMan-IND/OptAlgoFlow.git
   cd OptAlgoFlow
   ```
2. **Run the 1-Click Installer:**
   Double-click `INSTALL_OPTALGOFLOW.bat` (requires Python 3.10+; Node.js is optional because `frontend/dist` is pre-built, or installed if you want to rebuild the frontend).
3. **Configure credentials (if needed):**
   The installer creates `backend/.env` from `backend/.env.example` if missing. Update `backend/.env` with your FYERS / XTS / Telegram settings for that machine.
4. **Launch the terminal:**
   Double-click `start_OptAlgoFlow.bat` (or run `python run.py` for dev mode).
