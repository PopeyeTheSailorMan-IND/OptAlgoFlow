# OptAlgoFlow - Developer & Maintenance Protocol

## Mandatory Rule for Dependencies & Setup:
Whenever ANY new feature, package, or dependency is introduced to this project:
1. **Python Dependencies:** Always add the package with its version constraint to [`backend/requirements.txt`](file:///c:/Users/Dell/Desktop/OptAlgoFlow/backend/requirements.txt).
2. **Frontend Dependencies:** Always ensure new npm packages are declared in [`frontend/package.json`](file:///c:/Users/Dell/Desktop/OptAlgoFlow/frontend/package.json).
3. **Environment Variables:** Update [`backend/.env.example`](file:///c:/Users/Dell/Desktop/OptAlgoFlow/backend/.env.example) with new keys and default descriptions.
4. **Installer Synchronization:** Ensure [`INSTALL_OPTALGOFLOW.bat`](file:///c:/Users/Dell/Desktop/OptAlgoFlow/INSTALL_OPTALGOFLOW.bat) installs and verifies the newly added prerequisites seamlessly so any new machine can run the project in 1-click.
