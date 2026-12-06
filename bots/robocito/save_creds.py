#!/usr/bin/python3
"""Saves Robocito's bot password from the clipboard into ~/commons-helper/.creds-robocito.

1. In a private window, log in as Robocito and create the bot password on
   Special:BotPasswords (bot name: Robocito).
2. Copy only the password the page shows.
3. Run:  /usr/bin/python3 ~/commons-helper/robocito/save_creds.py
   (add the bot name at the end if it is not "Robocito").

The clipboard is read here, not by the shell, so nothing in it is interpreted.
The password is never printed, the file is readable only by you, and the
clipboard is emptied afterwards.
"""
import os
import re
import subprocess
import sys

PATH = os.environ.get("ROBOCITO_CREDS", os.path.expanduser("~/commons-helper/.creds-robocito"))
bot_name = sys.argv[1] if len(sys.argv) > 1 else "Robocito"
login = "Robocito@" + bot_name

clip = subprocess.run(["pbpaste"], capture_output=True, text=True).stdout.strip()
if not re.fullmatch(r"[a-z0-9]{32}", clip):
    sys.exit("El portapapeles no tiene solo una contraseña de bot (32 letras minúsculas y números). "
             "Copia únicamente la contraseña y vuelve a ejecutarlo. No se guardó nada.")

fd = os.open(PATH, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w") as f:
    f.write(login + "\n" + clip + "\n")
os.chmod(PATH, 0o600)
subprocess.run(["pbcopy"], input="", text=True)
print("Guardada para %s en ~/commons-helper/.creds-robocito. Portapapeles vaciado." % login)
